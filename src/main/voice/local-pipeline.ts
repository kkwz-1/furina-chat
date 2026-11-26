import electron from 'electron'
const { app } = electron
import {
  type ChildProcessWithoutNullStreams,
  spawn,
} from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import {
  isPcmChunk,
  mapRealtimeVoiceEvent,
  type PcmChunk,
  type VoicePipeline,
  type VoicePipelineConfig,
  type VoicePipelineEvent,
} from './pipeline'

const START_TIMEOUT_MS = 180_000
const RESTART_DELAY_MS = 250

export type LocalVoiceSessionEvent =
  | VoicePipelineEvent
  | {
      type: 'session.disconnected'
      code: 'VOICE_SIDECAR_EXITED' | 'VOICE_SIDECAR_SOCKET_ERROR'
    }

export interface LocalVoiceSession {
  appendAudio(chunk: PcmChunk): void
  cancel(utteranceId: string): void
  close(): Promise<void>
}

export interface LocalVoicePipelineAdapter {
  launch(
    config: VoicePipelineConfig,
    listener: (event: LocalVoiceSessionEvent) => void,
  ): Promise<LocalVoiceSession>
}

type Schedule = (callback: () => void, delayMs: number) => unknown
type CancelSchedule = (handle: unknown) => void

export function createLocalVoicePipeline(
  now: () => number = Date.now,
  adapter: LocalVoicePipelineAdapter = createSidecarAdapter(now),
  schedule: Schedule = (callback, delayMs) =>
    setTimeout(callback, delayMs),
  cancelSchedule: CancelSchedule = (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
): VoicePipeline {
  return new LocalVoicePipeline(now, adapter, schedule, cancelSchedule)
}

class LocalVoicePipeline implements VoicePipeline {
  private session: LocalVoiceSession | null = null
  private listener: ((event: VoicePipelineEvent) => void) | null = null
  private config: VoicePipelineConfig | null = null
  private restartTimer: unknown = null
  private restartUsed = false
  private stopping = false
  private epoch = 0

  constructor(
    private readonly now: () => number,
    private readonly adapter: LocalVoicePipelineAdapter,
    private readonly schedule: Schedule,
    private readonly cancelSchedule: CancelSchedule,
  ) {}

  async start(
    config: VoicePipelineConfig,
    listener: (event: VoicePipelineEvent) => void,
  ): Promise<void> {
    await this.stop()
    validateConfig(config)
    this.stopping = false
    this.config = { ...config }
    this.listener = listener
    this.restartUsed = false
    try {
      await this.launchCurrentSession()
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  appendAudio(chunk: PcmChunk): void {
    if (!isPcmChunk(chunk)) return
    this.session?.appendAudio(chunk)
  }

  cancel(utteranceId: string): void {
    if (utteranceId) this.session?.cancel(utteranceId)
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.epoch += 1
    if (this.restartTimer !== null) {
      this.cancelSchedule(this.restartTimer)
      this.restartTimer = null
    }
    const session = this.session
    this.session = null
    this.listener = null
    this.config = null
    this.restartUsed = false
    await session?.close().catch(() => {})
  }

  private async launchCurrentSession(): Promise<void> {
    const config = this.config
    if (!config || this.stopping) return
    const epoch = ++this.epoch
    const session = await this.adapter.launch(config, (event) => {
      if (this.stopping || epoch !== this.epoch) return
      this.handleSessionEvent(event)
    })
    if (this.stopping || epoch !== this.epoch) {
      await session.close().catch(() => {})
      return
    }
    this.session = session
  }

  private handleSessionEvent(event: LocalVoiceSessionEvent): void {
    if (event.type !== 'session.disconnected') {
      this.listener?.(event)
      return
    }

    if (this.restartUsed) {
      this.emitFailure(
        'VOICE_SIDECAR_RESTART_FAILED',
        '本地语音管线恢复失败，请手动重新开启语音模式。',
        false,
      )
      return
    }

    this.restartUsed = true
    this.emitFailure(
      event.code,
      '本地语音管线已断开，正在尝试恢复。',
      true,
    )
    const previous = this.session
    this.session = null
    this.restartTimer = this.schedule(() => {
      this.restartTimer = null
      void previous?.close().catch(() => {})
      void this.launchCurrentSession().catch(() => {
        this.emitFailure(
          'VOICE_SIDECAR_RESTART_FAILED',
          '本地语音管线恢复失败，请手动重新开启语音模式。',
          false,
        )
      })
    }, RESTART_DELAY_MS)
  }

  private emitFailure(
    code: string,
    message: string,
    recoverable: boolean,
  ): void {
    this.listener?.({
      type: 'pipeline.error',
      utteranceId: '',
      revision: 0,
      at: this.now(),
      code,
      message,
      recoverable,
    })
  }
}

function createSidecarAdapter(
  now: () => number,
): LocalVoicePipelineAdapter {
  return {
    launch: (config, listener) =>
      launchSidecarSession(now, config, listener),
  }
}

async function launchSidecarSession(
  now: () => number,
  config: VoicePipelineConfig,
  listener: (event: LocalVoiceSessionEvent) => void,
): Promise<LocalVoiceSession> {
  const token = randomBytes(24).toString('hex')
  const scriptPath = app.isPackaged
    ? join(process.resourcesPath, 'voice', 'voice_sidecar.py')
    : join(process.cwd(), 'scripts', 'voice_sidecar.py')
  const child = spawn(
    config.pythonPath,
    [
      scriptPath,
      '--model',
      config.modelPath,
      '--device',
      config.device,
      '--compute-type',
      config.computeType,
      '--language',
      config.language,
      '--min-silence-ms',
      String(config.minSilenceMs),
      '--min-speech-ms',
      String(config.minSpeechMs),
      '--max-speech-ms',
      String(config.maxSpeechMs),
      '--port',
      '0',
    ],
    {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        FURINA_VOICE_TOKEN: token,
        PYTHONUNBUFFERED: '1',
      },
    },
  )
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    const line = chunk.trim()
    if (line) console.warn('[Voice sidecar]', line.slice(0, 500))
  })

  let socket: WebSocket | null = null
  let closed = false
  let disconnected = false
  const disconnect = (
    code: 'VOICE_SIDECAR_EXITED' | 'VOICE_SIDECAR_SOCKET_ERROR',
  ) => {
    if (closed || disconnected) return
    disconnected = true
    listener({ type: 'session.disconnected', code })
  }

  try {
    const port = await waitForReady(child, START_TIMEOUT_MS)
    const connectionUrl =
      `ws://127.0.0.1:${port}/voice?token=${token}`
    socket = new WebSocket(connectionUrl)
    socket.binaryType = 'arraybuffer'
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return
      let parsed: unknown
      try {
        parsed = JSON.parse(event.data) as unknown
      } catch {
        return
      }
      const mapped = mapRealtimeVoiceEvent(parsed, now())
      if (mapped) listener(mapped)
    })
    await waitForSocketOpen(socket)
    child.once('exit', () => disconnect('VOICE_SIDECAR_EXITED'))
    socket.addEventListener('close', () =>
      disconnect('VOICE_SIDECAR_EXITED'))
    socket.addEventListener('error', () =>
      disconnect('VOICE_SIDECAR_SOCKET_ERROR'))
  } catch (error) {
    closed = true
    closeSocket(socket)
    if (!child.killed) child.kill()
    throw error
  }

  return {
    appendAudio(chunk) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(chunk.data)
    },
    cancel(utteranceId) {
      if (socket?.readyState !== WebSocket.OPEN) return
      socket.send(JSON.stringify({
        type: 'cancel',
        utterance_id: utteranceId,
      }))
    },
    close() {
      if (closed) return Promise.resolve()
      closed = true
      if (socket?.readyState === WebSocket.OPEN) {
        try {
          socket.send(JSON.stringify({ type: 'shutdown' }))
        } catch {
          // The socket may close between readyState and send.
        }
      }
      closeSocket(socket)
      if (!child.killed) child.kill()
      return Promise.resolve()
    },
  }
}

function validateConfig(config: VoicePipelineConfig): void {
  if (!config.pythonPath.trim() || !config.modelPath.trim()) {
    throw new Error('Voice Python and model paths are required')
  }
  if (
    config.minSilenceMs < 100
    || config.minSpeechMs < 100
    || config.maxSpeechMs < config.minSpeechMs
  ) {
    throw new Error('Voice activity settings are invalid')
  }
}

async function waitForReady(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('Voice sidecar start timed out'))
    }, timeoutMs)
    const onData = (chunk: Buffer | string) => {
      buffer += chunk.toString()
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        try {
          const value = JSON.parse(line) as {
            type?: unknown
            port?: unknown
          }
          if (
            value.type === 'ready'
            && typeof value.port === 'number'
            && Number.isSafeInteger(value.port)
            && value.port > 0
            && value.port <= 65_535
          ) {
            cleanup()
            resolve(value.port)
            return
          }
        } catch {
          // Dependency logs may be written to stdout before readiness.
        }
        newline = buffer.indexOf('\n')
      }
    }
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    const onExit = (code: number | null) => {
      cleanup()
      reject(new Error(
        `Voice sidecar exited before ready (${code ?? 'signal'})`,
      ))
    }
    const cleanup = () => {
      clearTimeout(timer)
      child.stdout.off('data', onData)
      child.off('error', onError)
      child.off('exit', onExit)
    }
    child.stdout.on('data', onData)
    child.once('error', onError)
    child.once('exit', onExit)
  })
}

async function waitForSocketOpen(socket: WebSocket): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('Voice sidecar WebSocket timed out'))
    }, 10_000)
    const onOpen = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('Voice sidecar WebSocket failed'))
    }
    const cleanup = () => {
      clearTimeout(timer)
      socket.removeEventListener('open', onOpen)
      socket.removeEventListener('error', onError)
    }
    socket.addEventListener('open', onOpen, { once: true })
    socket.addEventListener('error', onError, { once: true })
  })
}

function closeSocket(socket: WebSocket | null): void {
  if (!socket) return
  try {
    socket.close()
  } catch {
    // Already closed.
  }
}
