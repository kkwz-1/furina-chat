import {
  ipcMain,
  dialog,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MessagePortMain,
} from 'electron'
import {
  IPC_CHANNELS,
} from '../../shared/types'
import type { CompanionCommand } from '../../shared/companion'
import {
  MAX_MESSAGE_LENGTH,
  type ConversationCommand,
  type ConversationUpdate,
} from '../../shared/conversation'
import {
  createProductionConversationRuntime,
} from '../conversation/production'
import type { DesktopConversationRuntime } from '../conversation/runtime'
import { resolveWorkspaceRoot } from '../agent/workspace'
import { createModelCatalog } from '../agent/models'
import type { CompanionRuntime } from '../companion/runtime'
import type { VoicePipeline } from '../voice/pipeline'
import { isPcmChunk } from '../voice/pipeline'
import { loadSettings } from '../storage/settings'
import type { WindowRegistry } from '../windows/registry'
import { isValidSessionId } from '../storage/history'
import { isTrustedMainFrameSender } from './trust'
import {
  getMascotTerminalOutcome,
} from '../windows/mascot-terminal'
import type { VoiceSessionDiagnostics } from '../voice/diagnostics'
let diagnostics: VoiceSessionDiagnostics | undefined

let conversationRuntime: DesktopConversationRuntime | null = null
let companionRuntime: CompanionRuntime | null = null
let controller: CompanionRuntime | null = null
let audioPort: MessagePortMain | null = null

export function registerChatIpc(
  windows: WindowRegistry<BrowserWindow>,
): CompanionRuntime {
  if (controller) return controller

  let mascotRunId: string | null = null
  let mascotAssistantMessageId: string | null = null
  let mascotPhase: ConversationUpdate['phase'] = 'idle'
  conversationRuntime = createProductionConversationRuntime({
    update: (update) => {
      sendToWindow(
        windows.getMain(),
        IPC_CHANNELS.CONVERSATION_UPDATE,
        update,
      )
      reflectUpdateToMascot(update, windows, {
        get runId() {
          return mascotRunId
        },
        set runId(value) {
          mascotRunId = value
        },
        get assistantMessageId() {
          return mascotAssistantMessageId
        },
        set assistantMessageId(value) {
          mascotAssistantMessageId = value
        },
        get phase() {
          return mascotPhase
        },
        set phase(value) {
          mascotPhase = value
        },
      })
    },
    audio: (payload) => {
      diagnostics?.record({
        type: 'audio.first',
        at: Date.now(),
      })
      sendToWindow(windows.getMain(), IPC_CHANNELS.CHAT_AUDIO, payload)
      sendToWindow(windows.getMascot(), IPC_CHANNELS.CHAT_AUDIO, payload)
    },
    audioDone: (payload) => {
      sendToWindow(
        windows.getMain(),
        IPC_CHANNELS.CHAT_AUDIO_DONE,
        payload,
      )
      sendToWindow(
        windows.getMascot(),
        IPC_CHANNELS.CHAT_AUDIO_DONE,
        payload,
      )
    },
    audioReset: (payload) => {
      sendToWindow(
        windows.getMain(),
        IPC_CHANNELS.CHAT_AUDIO_RESET,
        payload,
      )
      sendToWindow(
        windows.getMascot(),
        IPC_CHANNELS.CHAT_AUDIO_RESET,
        payload,
      )
    },
  })
  let voicePipeline: VoicePipeline | null = null
  const offSnapshot = { revision: 0, phase: 'off' as const, voiceEnabled: false, activeUtteranceId: null, lastTranscript: '', failure: null }
  const ensureCompanion = async () => {
    if (companionRuntime) return companionRuntime
    const [{ createCompanionRuntime }, { createLocalVoicePipeline }, { resolveConfiguredVoiceSettings }, { getVoiceSessionDiagnostics }] = await Promise.all([
      import('../companion/runtime'), import('../voice/local-pipeline'), import('../voice/production-environment'), import('../voice/production-diagnostics'),
    ])
    diagnostics = getVoiceSessionDiagnostics()
    voicePipeline = createLocalVoicePipeline()
    companionRuntime = createCompanionRuntime({
      conversation: conversationRuntime!, voice: voicePipeline,
      settingsSnapshot: () => resolveConfiguredVoiceSettings(loadSettings()),
      createId: createRuntimeId, now: Date.now, diagnostics: getVoiceSessionDiagnostics(),
    })
    companionRuntime.subscribe(update => {
      sendToWindow(windows.getMain(), IPC_CHANNELS.COMPANION_UPDATE, update)
      sendToWindow(windows.getMascot(), IPC_CHANNELS.COMPANION_UPDATE, update)
    })
    return companionRuntime
  }
  controller = {
    async execute(command) {
      if (command.type === 'submitText') {
        if (companionRuntime?.snapshot().voiceEnabled) return companionRuntime.execute(command)
        const conversationResult = await conversationRuntime!.execute({ type: 'send', commandId: createRuntimeId('text'), text: command.text })
        return { ok: conversationResult.ok, snapshot: controller!.snapshot(), conversationResult }
      }
      if (command.type === 'enableVoice') {
        if (!loadSettings().companionEnabled || conversationRuntime!.snapshot().mode !== 'companion' || conversationRuntime!.snapshot().legacy) {
          return { ok: false, snapshot: controller!.snapshot() }
        }
        const companion = await ensureCompanion()
        const { prewarmConfiguredSpeech } = await import('../voice/speech-output')
        void prewarmConfiguredSpeech(loadSettings()).catch(() => console.warn('[TTS] Prewarm unavailable'))
        return companion.execute(command)
      }
      return companionRuntime ? companionRuntime.execute(command) : { ok: true, snapshot: offSnapshot }
    },
    snapshot: () => companionRuntime?.snapshot() ?? offSnapshot,
    subscribe: listener => companionRuntime?.subscribe(listener) ?? (() => {}),
    async shutdown() { audioPort?.close(); if (companionRuntime) await companionRuntime.shutdown(); else await conversationRuntime!.shutdown() },
  }
  const selectedWorkspaces = new Set<string>()
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CHOOSE, async event => {
    assertTrustedMainRenderer(event, windows)
    const choice = await dialog.showOpenDialog(windows.getMain()!, { title: '选择此任务的工作区', properties: ['openDirectory'] })
    if (choice.canceled || !choice.filePaths[0]) return null
    const path = await resolveWorkspaceRoot(choice.filePaths[0])
    selectedWorkspaces.add(path)
    return path
  })
  ipcMain.handle(IPC_CHANNELS.MODELS_LIST, async event => {
    assertTrustedMainRenderer(event, windows)
    const catalog = await createModelCatalog()
    return catalog.getModels().filter(model => ['openai', 'anthropic', 'google'].includes(model.provider)).map(model => ({ provider: model.provider, id: model.id, name: model.name }))
  })

  ipcMain.handle(
    IPC_CHANNELS.CONVERSATION_EXECUTE,
    async (event, input: unknown) => {
      assertTrustedMainRenderer(event, windows)
      const command = parseConversationCommand(input)
      if (command.type === 'send') {
        const result = await controller!.execute({
          type: 'submitText',
          text: command.text,
        })
        if (!result.conversationResult) {
          throw new Error('TEXT_TURN_DID_NOT_START')
        }
        return result.conversationResult
      }
      if (command.type === 'newSession' && command.workspacePath && !selectedWorkspaces.has(command.workspacePath)) throw new Error('WORKSPACE_NOT_SELECTED')
      if (['newSession', 'switchSession', 'importLegacy'].includes(command.type)) await disableOptionalCompanion()
      return conversationRuntime!.execute(command)
    },
  )
  ipcMain.handle(IPC_CHANNELS.CONVERSATION_SNAPSHOT, (event) => {
    assertTrustedMainRenderer(event, windows)
    return conversationRuntime!.snapshot()
  })
  ipcMain.handle(
    IPC_CHANNELS.COMPANION_EXECUTE,
    async (event, input: unknown) => {
      assertTrustedMainRenderer(event, windows)
      const command = parseCompanionCommand(input)
      return controller!.execute(command)
    },
  )
  ipcMain.handle(IPC_CHANNELS.COMPANION_SNAPSHOT, (event) => {
    assertTrustedMainRenderer(event, windows)
    return controller!.snapshot()
  })
  ipcMain.on(
    IPC_CHANNELS.VOICE_AUDIO_PORT,
    (event) => {
      assertTrustedMainRendererEvent(event, windows)
      if (event.ports.length !== 1) return
      audioPort?.close()
      const port = event.ports[0]
      audioPort = port
      port.on('message', ({ data }) => {
        if (companionRuntime?.snapshot().voiceEnabled && isPcmChunk(data)) voicePipeline?.appendAudio(data)
      })
      port.on('close', () => {
        if (audioPort === port) audioPort = null
      })
      port.start()
    },
  )

  return controller
}

export function getConversationRuntime(): DesktopConversationRuntime {
  if (!conversationRuntime) {
    throw new Error('Conversation runtime is not initialized')
  }
  return conversationRuntime
}

function parseConversationCommand(input: unknown): ConversationCommand {
  if (!isRecord(input)) throw new Error('INVALID_CONVERSATION_COMMAND')
  const commandId = parseIdentifier(input.commandId, 'commandId')

  switch (input.type) {
    case 'send': {
      if (
        typeof input.text !== 'string'
        || input.text.length === 0
        || input.text.length > MAX_MESSAGE_LENGTH
      ) {
        throw new Error('INVALID_CONVERSATION_COMMAND')
      }
      return { type: 'send', commandId, text: input.text.trim() }
    }
    case 'cancel':
      return { type: 'cancel', commandId }
    case 'importLegacy':
    case 'switchSession':
      return {
        type: input.type,
        commandId,
        sessionId: parseHistorySessionId(input.sessionId),
      }
    case 'newSession':
      if (input.workspacePath != null && (typeof input.workspacePath !== 'string' || input.workspacePath.length > 4096)) throw new Error('INVALID_WORKSPACE')
      if (input.mode !== undefined && input.mode !== 'agent' && input.mode !== 'companion') throw new Error('INVALID_MODE')
      return { type: 'newSession', commandId, workspacePath: input.workspacePath, mode: input.mode }
    case 'deleteSession':
      return {
        type: 'deleteSession',
        commandId,
        sessionId: parseHistorySessionId(input.sessionId),
      }
    case 'deleteMessage':
      return {
        type: 'deleteMessage',
        commandId,
        messageId: parseIdentifier(input.messageId, 'messageId'),
      }
    case 'authorizeTool':
    case 'authorizeWebpage':
      if (typeof input.allowed !== 'boolean') {
        throw new Error('INVALID_CONVERSATION_COMMAND')
      }
      return {
        type: input.type,
        commandId,
        requestId: parseIdentifier(input.requestId, 'requestId'),
        allowed: input.allowed,
      }
    default:
      throw new Error('INVALID_CONVERSATION_COMMAND')
  }
}

function parseCompanionCommand(input: unknown): CompanionCommand {
  if (!isRecord(input)) throw new Error('INVALID_COMPANION_COMMAND')
  if (input.type === 'enableVoice' || input.type === 'disableVoice') {
    return { type: input.type }
  }
  if (
    input.type === 'setPlaybackActive'
    && typeof input.active === 'boolean'
  ) {
    return { type: 'setPlaybackActive', active: input.active }
  }
  if (
    input.type === 'captureFailed'
    && (
      input.reason === 'permission_denied'
      || input.reason === 'device_lost'
      || input.reason === 'audio_context_failed'
    )
  ) {
    return { type: 'captureFailed', reason: input.reason }
  }
  if (
    input.type === 'submitText'
    && typeof input.text === 'string'
    && input.text.trim().length > 0
    && input.text.length <= MAX_MESSAGE_LENGTH
  ) {
    return { type: 'submitText', text: input.text.trim() }
  }
  throw new Error('INVALID_COMPANION_COMMAND')
}

function parseIdentifier(value: unknown, _name: string): string {
  if (
    typeof value !== 'string'
    || value.length === 0
    || value.length > 160
    || !/^[a-z0-9_-]+$/i.test(value)
  ) {
    throw new Error('INVALID_CONVERSATION_COMMAND')
  }
  return value
}

function parseHistorySessionId(value: unknown): string {
  const sessionId = parseIdentifier(value, 'sessionId')
  if (!isValidSessionId(sessionId) && !/^[a-f0-9-]{36}$/i.test(sessionId)) {
    throw new Error('INVALID_CONVERSATION_COMMAND')
  }
  return sessionId
}

function assertTrustedMainRenderer(
  event: IpcMainInvokeEvent,
  windows: WindowRegistry<BrowserWindow>,
): void {
  const main = windows.getMain()
  if (
    !main
    || !windows.isMainSender(event.sender)
    || !isTrustedMainFrameSender(event, main.webContents)
  ) {
    throw new Error('FORBIDDEN_IPC_SENDER')
  }
}

function assertTrustedMainRendererEvent(
  event: IpcMainEvent,
  windows: WindowRegistry<BrowserWindow>,
): void {
  const main = windows.getMain()
  if (
    !main
    || !windows.isMainSender(event.sender)
    || !isTrustedMainFrameSender(event, main.webContents)
  ) {
    throw new Error('FORBIDDEN_IPC_SENDER')
  }
}

function sendToWindow(
  window: BrowserWindow | null,
  channel: string,
  payload: unknown,
): void {
  if (!window || window.isDestroyed()) return
  try {
    window.webContents.send(channel, payload)
  } catch {
    // The window may be navigating or closing.
  }
}

interface MascotReflectionState {
  runId: string | null
  assistantMessageId: string | null
  phase: ConversationUpdate['phase']
}

function reflectUpdateToMascot(
  update: ConversationUpdate,
  windows: WindowRegistry<BrowserWindow>,
  state: MascotReflectionState,
): void {
  const mascot = windows.getMascot()
  if (!mascot) return

  if (update.runId) {
    if (!state.runId) {
      sendToWindow(mascot, IPC_CHANNELS.CHAT_TOKEN, {
        runId: update.runId,
      })
    }
    state.runId = update.runId
    state.assistantMessageId =
      update.snapshot.run?.assistantMessageId
      ?? state.assistantMessageId
  }
  if (update.phase === 'tool' && state.phase !== 'tool') {
    sendToWindow(mascot, IPC_CHANNELS.CHAT_TOOL_START, {
      runId: update.runId,
    })
  } else if (
    state.phase === 'tool'
    && update.phase !== 'tool'
    && update.runId
  ) {
    sendToWindow(mascot, IPC_CHANNELS.CHAT_TOOL_DONE, {
      runId: update.runId,
    })
  }

  if (update.terminal && state.runId) {
    const outcome = getMascotTerminalOutcome(
      update,
      state.assistantMessageId,
    )
    const channel = outcome === 'failed'
      ? IPC_CHANNELS.CHAT_ERROR
      : IPC_CHANNELS.CHAT_DONE
    sendToWindow(mascot, channel, {
      runId: state.runId,
      outcome,
    })
    state.runId = null
    state.assistantMessageId = null
  }
  state.phase = update.phase
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function createRuntimeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

export async function disableOptionalCompanion(): Promise<void> {
  if (companionRuntime?.snapshot().voiceEnabled) await companionRuntime.execute({ type: 'disableVoice' })
}
