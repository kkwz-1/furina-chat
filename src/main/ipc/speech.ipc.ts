import electron from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import type {
  SpeechAudioPacket,
  SpeechSttState,
} from '../../shared/conversation'
import {
  isTrustedMainFrameSender,
  type MainFrameEvent,
  type MainFrameSender,
} from './trust'
import {
  DEFAULT_MAX_SPEECH_BYTES,
  HttpSpeechError,
  SpeechConfigError,
  resolveHttpSttConfig,
  resolveHttpTtsConfig,
  splitSpeechSentences,
  synthesizeHttpSpeech,
  transcribeHttpSpeech,
  type SpeechSettingsInput,
  type SynthesizeHttpSpeechInput,
  type SynthesizedSpeechResult,
  type TranscribeHttpSpeechInput,
} from '../ai/http-speech'

const MAX_MIME_TYPE_LENGTH = 128
const MAX_LANGUAGE_LENGTH = 32
const MAX_STT_ERROR_LENGTH = 300

export interface SpeechIpcSender extends MainFrameSender {
  send(channel: string, ...args: unknown[]): void
}

export interface SpeechIpcWindow<Sender extends SpeechIpcSender = SpeechIpcSender> {
  readonly webContents: Sender
  isDestroyed(): boolean
}

export type SpeechIpcEvent<Sender extends SpeechIpcSender = SpeechIpcSender> =
  MainFrameEvent<Sender>

export interface SpeechIpcMainLike {
  handle(
    channel: string,
    listener: (event: SpeechIpcEvent, ...args: unknown[]) => unknown,
  ): void
  on(
    channel: string,
    listener: (event: SpeechIpcEvent, ...args: unknown[]) => void,
  ): void
}

export interface SpeechWindowRegistryLike {
  getMain(): SpeechIpcWindow | null
  getMascot(): SpeechIpcWindow | null
  getQuickBar?(): SpeechIpcWindow | null
}

export interface SpeechIpcDependencies {
  windows?: SpeechWindowRegistryLike
  getMainWindow?: () => SpeechIpcWindow | null
  getMascotWindow?: () => SpeechIpcWindow | null
  getQuickBarWindow?: () => SpeechIpcWindow | null
  loadSettings: () => SpeechSettingsInput
  transcribe?: (input: TranscribeHttpSpeechInput) => Promise<string>
  ipcMain?: SpeechIpcMainLike
}

export interface SpeechIpcController {
  isPlaybackActive(): boolean
}

export interface SpeechTranscribeResult {
  ok: boolean
  text?: string
  message?: string
  error?: string
}

export interface SpeechCoordinatorDependencies {
  windows?: SpeechWindowRegistryLike
  getMainWindow?: () => SpeechIpcWindow | null
  getMascotWindow?: () => SpeechIpcWindow | null
  loadSettings: () => SpeechSettingsInput
  synthesize?: (input: SynthesizeHttpSpeechInput) => Promise<SynthesizedSpeechResult>
}

export interface SpeechCoordinator {
  speak(runId: string, text: string, signal?: AbortSignal): Promise<void>
  reset(runId?: string): void
}

export function registerSpeechIpc(
  deps: SpeechIpcDependencies,
): SpeechIpcController {
  const ipc = deps.ipcMain ?? electron.ipcMain
  if (!ipc) {
    throw new Error('ipcMain is unavailable')
  }

  const getMain = (): SpeechIpcWindow | null =>
    deps.getMainWindow ? deps.getMainWindow() : (deps.windows?.getMain() ?? null)
  const getMascot = (): SpeechIpcWindow | null =>
    deps.getMascotWindow ? deps.getMascotWindow() : (deps.windows?.getMascot() ?? null)
  const getQuickBar = (): SpeechIpcWindow | null =>
    deps.getQuickBarWindow
      ? deps.getQuickBarWindow()
      : (deps.windows?.getQuickBar?.() ?? null)

  const transcribe = deps.transcribe ?? transcribeHttpSpeech
  let playbackActive = false

  ipc.handle(
    IPC_CHANNELS.SPEECH_TRANSCRIBE,
    async (event, input: unknown): Promise<SpeechTranscribeResult> => {
      if (!isTrustedWindowSender(event, getMain())) {
        throw new Error('FORBIDDEN_IPC_SENDER')
      }

      const parsed = parseTranscribeInput(input)
      if (!parsed.ok) {
        return {
          ok: false,
          message: parsed.message,
          error: parsed.message,
        }
      }

      const config = resolveHttpSttConfig(deps.loadSettings())
      if (!config) {
        const message = '语音输入未开启或未配置有效的 STT 服务'
        return { ok: false, message, error: message }
      }

      try {
        const text = await transcribe({
          audio: parsed.audio,
          mimeType: parsed.mimeType,
          language: parsed.language,
          config,
          maxAudioBytes: DEFAULT_MAX_SPEECH_BYTES,
        })
        return { ok: true, text }
      } catch (error: unknown) {
        const message = sanitizeSttError(error)
        return { ok: false, message, error: message }
      }
    },
  )

  ipc.on(IPC_CHANNELS.SPEECH_PLAYBACK_STATE, (event, payload: unknown) => {
    if (!isTrustedWindowSender(event, getMain())) return
    if (typeof payload === 'boolean') {
      playbackActive = payload
      return
    }
    if (isRecord(payload) && typeof payload.playing === 'boolean') {
      playbackActive = payload.playing
    }
  })

  ipc.on(IPC_CHANNELS.SPEECH_MOUTH_LEVEL, (event, level: unknown) => {
    if (!isTrustedWindowSender(event, getMain())) return
    if (typeof level !== 'number' || !Number.isFinite(level)) return
    const clamped = Math.min(1, Math.max(0, level))
    sendToWindow(getMascot(), IPC_CHANNELS.MASCOT_MOUTH_LEVEL, clamped)
  })

  ipc.on(IPC_CHANNELS.SPEECH_STT_START, (event) => {
    if (
      !isTrustedWindowSender(event, getMain()) &&
      !isTrustedWindowSender(event, getQuickBar())
    ) {
      return
    }
    sendToWindow(getMain(), IPC_CHANNELS.SPEECH_STT_START)
  })

  ipc.on(IPC_CHANNELS.SPEECH_STT_STOP, (event) => {
    if (
      !isTrustedWindowSender(event, getMain()) &&
      !isTrustedWindowSender(event, getQuickBar())
    ) {
      return
    }
    sendToWindow(getMain(), IPC_CHANNELS.SPEECH_STT_STOP)
  })

  ipc.on(IPC_CHANNELS.SPEECH_STT_STATE, (event, payload: unknown) => {
    if (!isTrustedWindowSender(event, getMain())) return
    const state = parseSpeechSttState(payload)
    if (!state) return
    sendToWindow(getMain(), IPC_CHANNELS.SPEECH_STT_STATE, state)
    sendToWindow(getQuickBar(), IPC_CHANNELS.SPEECH_STT_STATE, state)
  })

  return {
    isPlaybackActive: () => playbackActive,
  }
}

export function createSpeechCoordinator(
  deps: SpeechCoordinatorDependencies,
): SpeechCoordinator {
  const getMain = (): SpeechIpcWindow | null =>
    deps.getMainWindow ? deps.getMainWindow() : (deps.windows?.getMain() ?? null)
  const getMascot = (): SpeechIpcWindow | null =>
    deps.getMascotWindow ? deps.getMascotWindow() : (deps.windows?.getMascot() ?? null)
  const synthesize = deps.synthesize ?? synthesizeHttpSpeech

  interface ActiveRunState {
    runId: string
    controller: AbortController
    nextSequence: number
    tail: Promise<void>
  }

  let activeRun: ActiveRunState | null = null
  let lastResetRunId: string | null = null

  const emitReset = (runId: string | null): void => {
    sendToWindow(getMain(), IPC_CHANNELS.SPEECH_AUDIO_RESET, { runId })
    sendToWindow(getMascot(), IPC_CHANNELS.MASCOT_MOUTH_LEVEL, 0)
  }

  const reset = (runId?: string): void => {
    if (runId !== undefined && activeRun !== null && activeRun.runId !== runId) {
      return
    }

    if (runId !== undefined && activeRun === null && lastResetRunId === runId) {
      return
    }

    const targetRunId = runId ?? activeRun?.runId ?? null
    if (activeRun && (runId === undefined || activeRun.runId === runId)) {
      const current = activeRun
      activeRun = null
      current.controller.abort()
    }

    lastResetRunId = targetRunId
    emitReset(targetRunId)
  }

  const speak = async (
    runId: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (!runId || signal?.aborted) return

    const settings = deps.loadSettings()
    if (settings.ttsEnabled !== true) return

    const config = resolveHttpTtsConfig(settings)
    if (!config) return

    const sentences = splitSpeechSentences(text)
    if (sentences.length === 0) return

    if (lastResetRunId === runId) {
      lastResetRunId = null
    }

    if (activeRun && activeRun.runId !== runId) {
      reset(activeRun.runId)
    }

    if (!activeRun) {
      activeRun = {
        runId,
        controller: new AbortController(),
        nextSequence: 0,
        tail: Promise.resolve(),
      }
    }

    const run = activeRun
    const onCallerAbort = (): void => {
      reset(runId)
    }
    signal?.addEventListener('abort', onCallerAbort, { once: true })

    const task = run.tail.then(async () => {
      try {
        for (const sentence of sentences) {
          if (
            run.controller.signal.aborted ||
            signal?.aborted ||
            activeRun !== run
          ) {
            break
          }

          const synthesized = await synthesize({
            text: sentence,
            config,
            signal: run.controller.signal,
          })

          if (
            run.controller.signal.aborted ||
            signal?.aborted ||
            activeRun !== run
          ) {
            break
          }

          const packet: SpeechAudioPacket = {
            runId,
            sequence: run.nextSequence,
            mimeType: synthesized.mimeType,
            data: synthesized.audio,
          }
          run.nextSequence += 1
          sendToWindow(getMain(), IPC_CHANNELS.SPEECH_AUDIO_PLAY, packet)
        }
      } catch (error: unknown) {
        if (
          !isSpeechAbortError(error) &&
          !run.controller.signal.aborted &&
          !signal?.aborted
        ) {
          const code = error instanceof HttpSpeechError ? error.code : 'ERROR'
          console.warn(`[Speech] TTS synthesis skipped (${code})`)
        }
      } finally {
        signal?.removeEventListener('abort', onCallerAbort)
        if (activeRun === run && run.tail === task) {
          activeRun = null
        }
      }
    })

    run.tail = task
    return task
  }

  return {
    speak,
    reset,
  }
}

function isTrustedWindowSender(
  event: SpeechIpcEvent,
  window: SpeechIpcWindow | null,
): boolean {
  if (!window || window.isDestroyed()) return false
  return isTrustedMainFrameSender(event, window.webContents)
}

function sendToWindow(
  window: SpeechIpcWindow | null,
  channel: string,
  ...args: unknown[]
): void {
  if (!window || window.isDestroyed()) return
  try {
    window.webContents.send(channel, ...args)
  } catch {
    // The window may be navigating or closing.
  }
}

function parseTranscribeInput(
  input: unknown,
):
  | { ok: true; audio: Uint8Array; mimeType: string; language?: string }
  | { ok: false; message: string } {
  if (!isRecord(input)) {
    return { ok: false, message: '语音输入参数无效' }
  }

  if (!(input.audio instanceof Uint8Array)) {
    return { ok: false, message: '语音输入参数无效' }
  }

  if (input.audio.byteLength === 0) {
    return { ok: false, message: '未检测到有效语音内容' }
  }

  if (input.audio.byteLength > DEFAULT_MAX_SPEECH_BYTES) {
    return { ok: false, message: '录音体积超过 10 MB 限制' }
  }

  if (
    typeof input.mimeType !== 'string' ||
    input.mimeType.length > MAX_MIME_TYPE_LENGTH ||
    /[\r\n]/.test(input.mimeType) ||
    !input.mimeType.trim()
  ) {
    return { ok: false, message: '音频格式不受支持' }
  }

  let language: string | undefined
  if (input.language !== undefined) {
    if (
      typeof input.language !== 'string' ||
      input.language.length > MAX_LANGUAGE_LENGTH ||
      /[\r\n]/.test(input.language)
    ) {
      return { ok: false, message: '语言参数无效' }
    }
    const trimmedLang = input.language.trim()
    if (trimmedLang) {
      language = trimmedLang
    }
  }

  return {
    ok: true,
    audio: input.audio,
    mimeType: input.mimeType.trim(),
    language,
  }
}

function parseSpeechSttState(payload: unknown): SpeechSttState | null {
  if (!isRecord(payload)) return null
  if (
    typeof payload.recording !== 'boolean' ||
    typeof payload.transcribing !== 'boolean'
  ) {
    return null
  }
  if (
    payload.error !== undefined &&
    payload.error !== null &&
    typeof payload.error !== 'string'
  ) {
    return null
  }

  const state: SpeechSttState = {
    recording: payload.recording,
    transcribing: payload.transcribing,
  }
  if (payload.error !== undefined) {
    state.error =
      payload.error === null
        ? null
        : payload.error.slice(0, MAX_STT_ERROR_LENGTH)
  }
  return state
}

function sanitizeSttError(error: unknown): string {
  if (error instanceof SpeechConfigError) {
    return '尚未配置有效的语音识别服务地址'
  }
  if (error instanceof HttpSpeechError) {
    switch (error.code) {
      case 'INVALID_KEY':
        return '语音识别 API Key 无效'
      case 'TIMEOUT':
        return '语音识别请求超时，请检查服务地址与网络'
      case 'AUDIO_TOO_LARGE':
        return '录音体积超过 10 MB 限制'
      case 'RESPONSE_TOO_LARGE':
        return '语音识别返回结果过大'
      case 'ABORTED':
        return '语音识别已取消'
      case 'ENDPOINT_ERROR':
        return error.status === 404
          ? '语音识别模型不存在或服务地址错误'
          : '语音识别服务返回异常，请稍后重试'
      case 'REQUEST_FAILED':
        return '语音识别请求失败，请检查配置与服务状态'
    }
  }
  return '语音识别失败，请检查配置与服务状态'
}

function isSpeechAbortError(error: unknown): boolean {
  if (error instanceof HttpSpeechError && error.code === 'ABORTED') {
    return true
  }
  return error instanceof Error && error.name === 'AbortError'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
