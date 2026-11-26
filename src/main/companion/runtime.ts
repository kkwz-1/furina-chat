import type {
  CompanionCommand,
  CompanionCommandResult,
  CompanionFailure,
  CompanionPhase,
  CompanionSnapshot,
  CompanionUpdate,
} from '../../shared/companion'
import type {
  ConversationCommand,
  ConversationCommandResult,
  ConversationUpdate,
} from '../../shared/conversation'
import type {
  ConversationRuntime,
  ConversationTurnRequest,
} from '../conversation/runtime'
import type {
  VoicePipeline,
  VoicePipelineConfig,
  VoicePipelineEvent,
} from '../voice/pipeline'
import { decideProactiveTurn } from './proactive-policy'
import type { VoiceSessionDiagnostics } from '../voice/diagnostics'

export interface CompanionVoiceSettings {
  voicePythonPath: string
  voiceModelPath: string
  voiceDevice: VoicePipelineConfig['device']
  voiceComputeType: VoicePipelineConfig['computeType']
  voiceLanguage: string
  voiceProactivityEnabled?: boolean
  voiceDoNotDisturb?: boolean
  voiceQuietHoursStart?: number
  voiceQuietHoursEnd?: number
  voiceSilenceMinutes?: number
}

export interface CompanionRuntimeDependencies {
  conversation: ConversationRuntime
  voice: VoicePipeline
  settingsSnapshot(): CompanionVoiceSettings
  createId(prefix: string): string
  now(): number
  localHour?(timestamp: number): number
  schedule?(
    callback: () => void,
    delayMs: number,
  ): unknown
  cancelSchedule?(handle: unknown): void
  diagnostics?: VoiceSessionDiagnostics
}

export interface CompanionRuntime {
  execute(command: CompanionCommand): Promise<CompanionCommandResult>
  snapshot(): CompanionSnapshot
  subscribe(listener: (update: CompanionUpdate) => void): () => void
  shutdown(): Promise<void>
}

const DEFAULT_VOICE_CONFIG = {
  minSilenceMs: 600,
  minSpeechMs: 384,
  maxSpeechMs: 30_000,
} as const

export function createCompanionRuntime(
  dependencies: CompanionRuntimeDependencies,
): CompanionRuntime {
  return new CompanionRuntimeImpl(dependencies)
}

class CompanionRuntimeImpl implements CompanionRuntime {
  private readonly listeners = new Set<(update: CompanionUpdate) => void>()
  private readonly latestRevisions = new Map<string, number>()
  private readonly unsubscribeConversation: () => void
  private commandTail: Promise<void> = Promise.resolve()
  private revision = 0
  private phase: CompanionPhase = 'off'
  private voiceEnabled = false
  private activeUtteranceId: string | null = null
  private lastTranscript = ''
  private failure: CompanionFailure | null = null
  private shuttingDown = false
  private voiceEnabledAt = 0
  private lastActivityAt = 0
  private lastProactiveAt = 0
  private recentProactiveAt: number[] = []
  private greeted = false
  private proactiveTimer: unknown = null
  private playbackActive = false

  constructor(
    private readonly dependencies: CompanionRuntimeDependencies,
  ) {
    this.lastActivityAt = dependencies.now()
    this.unsubscribeConversation = dependencies.conversation.subscribe(
      (update) => this.handleConversationUpdate(update),
    )
  }

  execute(command: CompanionCommand): Promise<CompanionCommandResult> {
    if (this.shuttingDown) {
      return Promise.resolve({ ok: false, snapshot: this.snapshot() })
    }
    const result = this.commandTail.then(
      () => this.handleCommand(command),
      () => this.handleCommand(command),
    )
    this.commandTail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  snapshot(): CompanionSnapshot {
    return {
      revision: this.revision,
      phase: this.phase,
      voiceEnabled: this.voiceEnabled,
      activeUtteranceId: this.activeUtteranceId,
      lastTranscript: this.lastTranscript,
      failure: this.failure ? { ...this.failure } : null,
    }
  }

  subscribe(listener: (update: CompanionUpdate) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return
    this.shuttingDown = true
    this.cancelProactiveSchedule()
    this.unsubscribeConversation()
    await this.dependencies.voice.stop().catch(() => {})
    await this.dependencies.conversation.shutdown()
    this.voiceEnabled = false
    this.phase = 'off'
    this.publish()
  }

  private async handleCommand(
    command: CompanionCommand,
  ): Promise<CompanionCommandResult> {
    switch (command.type) {
      case 'enableVoice':
        return this.enableVoice()
      case 'disableVoice':
        return this.disableVoice()
      case 'recoverVoice':
        return this.recoverVoice()
      case 'submitText':
        this.recordActivity()
        return this.submitTurn({
          origin: 'text',
          prompt: command.text,
          visibleUserText: command.text,
        })
      case 'setPlaybackActive':
        return this.setPlaybackActive(command.active)
      case 'captureFailed':
        return this.captureFailed(command.reason)
    }
  }

  private async enableVoice(): Promise<CompanionCommandResult> {
    if (this.voiceEnabled) return this.okResult()
    const settings = this.dependencies.settingsSnapshot()
    if (!settings.voicePythonPath.trim() || !settings.voiceModelPath.trim()) {
      this.failure = {
        code: 'VOICE_NOT_CONFIGURED',
        message: '请先配置本地语音 Python 与 faster-whisper 模型目录。',
        recoverable: true,
      }
      this.phase = 'error'
      this.publish()
      return { ok: false, snapshot: this.snapshot() }
    }

    this.phase = 'starting'
    this.failure = null
    this.publish()
    try {
      await this.dependencies.voice.start(
        {
          pythonPath: settings.voicePythonPath,
          modelPath: settings.voiceModelPath,
          device: settings.voiceDevice,
          computeType: settings.voiceComputeType,
          language: settings.voiceLanguage,
          ...DEFAULT_VOICE_CONFIG,
        },
        (event) => {
          void this.handleVoiceEvent(event)
        },
      )
      const now = this.dependencies.now()
      this.voiceEnabledAt = now
      this.lastActivityAt = now
      this.greeted = false
      this.voiceEnabled = true
      this.scheduleProactiveCheck(3_000)
      this.publish()
      return this.okResult()
    } catch {
      this.failure = {
        code: 'VOICE_START_FAILED',
        message: '本地语音管线启动失败，请检查 Python、依赖和模型目录。',
        recoverable: true,
      }
      this.phase = 'error'
      this.publish()
      return { ok: false, snapshot: this.snapshot() }
    }
  }

  private async disableVoice(): Promise<CompanionCommandResult> {
    await this.dependencies.voice.stop().catch(() => {})
    this.cancelProactiveSchedule()
    this.voiceEnabled = false
    this.activeUtteranceId = null
    this.latestRevisions.clear()
    this.failure = null
    this.phase = 'off'
    this.publish()
    return this.okResult()
  }

  private async recoverVoice(): Promise<CompanionCommandResult> {
    if (!this.voiceEnabled) return this.okResult()
    await this.dependencies.voice.stop().catch(() => {})
    this.cancelProactiveSchedule()
    this.voiceEnabled = false
    this.activeUtteranceId = null
    this.latestRevisions.clear()
    this.playbackActive = false
    return this.enableVoice()
  }

  private async captureFailed(
    reason:
      | 'permission_denied'
      | 'device_lost'
      | 'audio_context_failed',
  ): Promise<CompanionCommandResult> {
    const command: ConversationCommand = {
      type: 'cancel',
      commandId: this.dependencies.createId('capture_failure'),
    }
    await this.dependencies.conversation.execute(command).catch(() => {})
    await this.dependencies.voice.stop().catch(() => {})
    this.cancelProactiveSchedule()
    this.voiceEnabled = false
    this.activeUtteranceId = null
    this.latestRevisions.clear()
    this.playbackActive = false
    this.failure = captureFailure(reason)
    this.phase = 'error'
    this.publish()
    return { ok: false, snapshot: this.snapshot() }
  }

  private setPlaybackActive(active: boolean): CompanionCommandResult {
    if (this.playbackActive === active) return this.okResult()
    this.playbackActive = active
    if (active) {
      this.cancelProactiveSchedule()
      if (this.voiceEnabled) this.phase = 'speaking'
    } else {
      this.dependencies.diagnostics?.record({
        type: 'playback.stopped',
        at: this.dependencies.now(),
      })
      this.lastActivityAt = this.dependencies.now()
      if (
        this.voiceEnabled
        && !this.activeUtteranceId
        && !this.dependencies.conversation.snapshot().run
      ) {
        this.phase = 'listening'
      }
      this.scheduleProactiveCheck()
    }
    this.publish()
    return this.okResult()
  }

  private async handleVoiceEvent(event: VoicePipelineEvent): Promise<void> {
    if (this.shuttingDown) return
    switch (event.type) {
      case 'session.ready':
        if (!this.voiceEnabled) this.voiceEnabled = true
        this.failure = null
        this.phase = 'listening'
        this.publish()
        this.scheduleProactiveCheck(3_000)
        return
      case 'speech.started': {
        this.dependencies.diagnostics?.record({
          type: 'speech.started',
          utteranceId: event.utteranceId,
          at: event.at,
          interruptedPlayback: this.playbackActive,
        })
        this.recordActivity()
        const latest = this.latestRevisions.get(event.utteranceId) ?? -1
        if (event.revision < latest) return
        this.latestRevisions.set(event.utteranceId, event.revision)
        if (
          this.activeUtteranceId
          && this.activeUtteranceId !== event.utteranceId
        ) {
          this.dependencies.voice.cancel(this.activeUtteranceId)
        }
        this.activeUtteranceId = event.utteranceId
        this.phase = 'capturing'
        this.publish()
        const command: ConversationCommand = {
          type: 'cancel',
          commandId: this.dependencies.createId('voice_interrupt'),
        }
        await this.dependencies.conversation.execute(command)
        return
      }
      case 'speech.stopped': {
        this.dependencies.diagnostics?.record({
          type: 'speech.stopped',
          utteranceId: event.utteranceId,
          at: event.at,
          segmentationMs: event.segmentationMs ?? DEFAULT_VOICE_CONFIG.minSilenceMs,
        })
        const latest = this.latestRevisions.get(event.utteranceId) ?? -1
        if (event.revision < latest) return
        this.latestRevisions.set(event.utteranceId, event.revision)
        this.phase = 'transcribing'
        this.publish()
        return
      }
      case 'transcription.completed': {
        this.dependencies.diagnostics?.record({
          type: 'transcription.completed',
          utteranceId: event.utteranceId,
          at: event.at,
        })
        const latest = this.latestRevisions.get(event.utteranceId) ?? -1
        if (event.revision < latest) return
        this.latestRevisions.set(event.utteranceId, event.revision)
        const text = event.text.trim()
        if (!text) {
          this.finishUtterance(event.utteranceId)
          return
        }
        this.lastTranscript = text
        this.recordActivity()
        this.phase = 'thinking'
        this.publish()
        this.dependencies.diagnostics?.record({
          type: 'turn.started',
          utteranceId: event.utteranceId,
          at: this.dependencies.now(),
        })
        await this.submitTurn({
          origin: 'voice',
          prompt: text,
          visibleUserText: text,
        })
        this.finishUtterance(event.utteranceId)
        return
      }
      case 'pipeline.error':
        this.dependencies.diagnostics?.record({
          type: 'pipeline.failure',
          at: event.at,
          code: event.code,
        })
        this.cancelProactiveSchedule()
        if (!event.recoverable) {
          await this.dependencies.voice.stop().catch(() => {})
          this.voiceEnabled = false
          this.activeUtteranceId = null
          this.latestRevisions.clear()
          this.playbackActive = false
        }
        this.failure = {
          code: 'VOICE_PIPELINE_FAILED',
          message: event.message,
          recoverable: event.recoverable,
        }
        this.phase = 'error'
        this.publish()
    }
  }

  private finishUtterance(utteranceId: string): void {
    if (this.activeUtteranceId === utteranceId) {
      this.activeUtteranceId = null
    }
    if (!this.dependencies.conversation.snapshot().run && this.voiceEnabled) {
      this.phase = 'listening'
      this.publish()
      this.scheduleProactiveCheck()
    }
  }

  private async submitTurn(
    request: ConversationTurnRequest,
  ): Promise<CompanionCommandResult> {
    const conversationResult =
      await this.dependencies.conversation.startTurn(request)
    if (!conversationResult.ok && this.voiceEnabled) {
      this.scheduleProactiveCheck()
    }
    return {
      ok: conversationResult.ok,
      snapshot: this.snapshot(),
      conversationResult,
    }
  }

  private handleConversationUpdate(update: ConversationUpdate): void {
    if (!this.voiceEnabled || this.activeUtteranceId) return
    if (update.terminal || update.phase === 'idle') {
      this.phase = 'listening'
      this.lastActivityAt = this.dependencies.now()
      this.scheduleProactiveCheck()
    } else if (update.phase === 'tts') {
      this.phase = 'speaking'
    } else {
      this.phase = 'thinking'
    }
    this.publish()
  }

  private publish(): void {
    this.revision += 1
    const update = { snapshot: this.snapshot() }
    for (const listener of this.listeners) listener(update)
  }

  private recordActivity(): void {
    this.lastActivityAt = this.dependencies.now()
    this.cancelProactiveSchedule()
  }

  private scheduleProactiveCheck(delayMs = 1_000): void {
    if (!this.voiceEnabled || this.shuttingDown) return
    if (
      this.dependencies.settingsSnapshot()
        .voiceProactivityEnabled !== true
    ) {
      return
    }
    this.cancelProactiveSchedule()
    const schedule = this.dependencies.schedule
      ? (callback: () => void, delay: number) =>
        this.dependencies.schedule!(callback, delay)
      : (callback: () => void, delay: number) =>
        setTimeout(callback, delay)
    this.proactiveTimer = schedule(() => {
      this.proactiveTimer = null
      const task = this.commandTail.then(
        () => this.maybeStartProactiveTurn(),
        () => this.maybeStartProactiveTurn(),
      )
      this.commandTail = task.then(
        () => undefined,
        () => undefined,
      )
    }, Math.max(250, delayMs))
  }

  private cancelProactiveSchedule(): void {
    if (this.proactiveTimer === null) return
    const cancel = this.dependencies.cancelSchedule
      ? (handle: unknown) =>
        this.dependencies.cancelSchedule!(handle)
      : (handle: unknown) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>)
    cancel(this.proactiveTimer)
    this.proactiveTimer = null
  }

  private async maybeStartProactiveTurn(): Promise<void> {
    if (this.shuttingDown || !this.voiceEnabled) return
    const settings = this.dependencies.settingsSnapshot()
    const now = this.dependencies.now()
    this.recentProactiveAt = this.recentProactiveAt.filter(
      (timestamp) => timestamp > now - 60 * 60_000,
    )
    const snapshot = this.dependencies.conversation.snapshot()
    const decision = decideProactiveTurn({
      now,
      localHour:
        this.dependencies.localHour?.(now)
        ?? new Date(now).getHours(),
      enabled: settings.voiceProactivityEnabled === true,
      voiceEnabled: this.voiceEnabled,
      doNotDisturb: settings.voiceDoNotDisturb === true,
      quietHoursStart: settings.voiceQuietHoursStart ?? 23,
      quietHoursEnd: settings.voiceQuietHoursEnd ?? 8,
      busy: Boolean(
        this.activeUtteranceId
        || this.playbackActive
        || snapshot.run
        || snapshot.webpageAuthorization,
      ),
      greeted: this.greeted,
      voiceEnabledAt: this.voiceEnabledAt,
      lastActivityAt: this.lastActivityAt,
      lastProactiveAt: this.lastProactiveAt,
      recentProactiveAt: this.recentProactiveAt,
      silenceMinutes: settings.voiceSilenceMinutes ?? 10,
    })
    if (decision.kind === 'none') {
      this.scheduleProactiveCheck(decision.retryAfterMs)
      return
    }

    if (decision.kind === 'greeting') this.greeted = true
    this.lastProactiveAt = now
    this.recentProactiveAt.push(now)
    this.lastActivityAt = now
    this.phase = 'thinking'
    this.publish()
    const prompt = decision.kind === 'greeting'
      ? '语音模式刚刚开启。自然地向旅行者问候一次，简短一些。'
      : '已经安静了一阵。自然地找一个轻松的话题和旅行者聊聊，简短一些。'
    await this.submitTurn({ origin: 'proactive', prompt })
  }

  private okResult(
    conversationResult?: ConversationCommandResult,
  ): CompanionCommandResult {
    return {
      ok: true,
      snapshot: this.snapshot(),
      conversationResult,
    }
  }
}

function captureFailure(
  reason:
    | 'permission_denied'
    | 'device_lost'
    | 'audio_context_failed',
): CompanionFailure {
  switch (reason) {
    case 'permission_denied':
      return {
        code: 'MIC_PERMISSION_DENIED',
        message: '麦克风权限被拒绝，请允许访问后手动开启语音。',
        recoverable: true,
      }
    case 'device_lost':
      return {
        code: 'MIC_DEVICE_LOST',
        message: '麦克风设备已断开，请重新连接后手动开启语音。',
        recoverable: true,
      }
    case 'audio_context_failed':
      return {
        code: 'AUDIO_CAPTURE_FAILED',
        message: '音频采集无法继续，请检查系统音频设备后重试。',
        recoverable: true,
      }
  }
}
