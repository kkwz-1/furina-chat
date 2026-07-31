import { app } from 'electron'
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

export function createLocalVoicePipeline(
  now: () => number = Date.now,
): VoicePipeline {
  return new LocalVoicePipeline(now)
}

class LocalVoicePipeline implements VoicePipeline {
  private child: ChildProcessWithoutNullStreams | null = null
  private socket: WebSocket | null = null
  private listener: ((event: VoicePipelineEvent) => void) | null = null
  private stopping = false
  private connectionUrl = ''
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempts = 0

  constructor(private readonly now: () => number) {}

  async start(
    config: VoicePipelineConfig,
    listener: (event: VoicePipelineEvent) => void,
  ): Promise<void> {
    await this.stop()
    validateConfig(config)
    this.stopping = false
    this.listener = listener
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
    this.child = child
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      const line = chunk.trim()
      if (line) console.warn('[Voice sidecar]', line.slice(0, 500))
    })

    try {
      const port = await waitForReady(child, START_TIMEOUT_MS)
      if (this.child !== child || this.stopping) {
        throw new Error('Voice pipeline start was cancelled')
      }
      this.connectionUrl =
        `ws://127.0.0.1:${port}/voice?token=${token}`
      await this.connectSocket(child)
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  appendAudio(chunk: PcmChunk): void {
    if (!isPcmChunk(chunk)) return
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    socket.send(chunk.data)
  }

  cancel(utteranceId: string): void {
    if (!utteranceId) return
    this.sendControl({ type: 'cancel', utterance_id: utteranceId })
  }

  stop(): Promise<void> {
    this.stopping = true
    const socket = this.socket
    const child = this.child
    this.socket = null
    this.child = null
    this.listener = null
    this.connectionUrl = ''
    this.reconnectAttempts = 0
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }

    if (socket) {
      if (socket.readyState === WebSocket.OPEN) {
        try {
          socket.send(JSON.stringify({ type: 'shutdown' }))
        } catch {
          // The socket may have closed between the readyState check and send.
        }
      }
      try {
        socket.close()
      } catch {
        // Already closed.
      }
    }
    if (child && !child.killed) {
      child.kill()
    }
    return Promise.resolve()
  }

  private sendControl(value: Record<string, unknown>): void {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify(value))
  }

  private async connectSocket(
    child: ChildProcessWithoutNullStreams,
  ): Promise<void> {
    const socket = new WebSocket(this.connectionUrl)
    socket.binaryType = 'arraybuffer'
    try {
      await waitForSocketOpen(socket)
    } catch (error) {
      try {
        socket.close()
      } catch {
        // The failed connection may already be closed.
      }
      throw error
    }
    if (this.child !== child || this.stopping) {
      socket.close()
      throw new Error('Voice pipeline start was cancelled')
    }
    this.socket = socket
    this.reconnectAttempts = 0
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return
      let parsed: unknown
      try {
        parsed = JSON.parse(event.data) as unknown
      } catch {
        return
      }
      const mapped = mapRealtimeVoiceEvent(parsed, this.now())
      if (mapped) this.listener?.(mapped)
    })
    socket.addEventListener('close', () => {
      if (this.stopping || this.socket !== socket) return
      this.socket = null
      this.emitFailure(
        'VOICE_SIDECAR_DISCONNECTED',
        '本地语音管线连接已断开，正在重连。',
        true,
      )
      this.scheduleReconnect(child)
    })
    socket.addEventListener('error', () => {
      if (this.stopping || this.socket !== socket) return
      this.emitFailure(
        'VOICE_SIDECAR_SOCKET_ERROR',
        '本地语音管线连接失败。',
        true,
      )
    })
  }

  private scheduleReconnect(
    child: ChildProcessWithoutNullStreams,
  ): void {
    if (
      this.stopping
      || this.child !== child
      || !this.connectionUrl
      || this.reconnectTimer
    ) {
      return
    }
    if (this.reconnectAttempts >= 3) {
      this.emitFailure(
        'VOICE_SIDECAR_RECONNECT_FAILED',
        '本地语音管线重连失败，请关闭后重新开启语音模式。',
        false,
      )
      return
    }
    this.reconnectAttempts += 1
    const delay = 250 * (2 ** (this.reconnectAttempts - 1))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connectSocket(child).catch(() => {
        this.scheduleReconnect(child)
      })
    }, delay)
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
      reject(new Error(`Voice sidecar exited before ready (${code ?? 'signal'})`))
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
