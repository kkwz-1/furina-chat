/**
 * Genie-TTS HTTP 客户端
 *
 * Genie-TTS 是 GPT-SoVITS 的 ONNX 推理引擎，CPU 推理、轻量（~230MB 模型）。
 * 提供 FastAPI HTTP 服务，运行时由 Electron 主进程以子进程方式管理。
 *
 * 与 GPT-SoVITS API 的差异：
 * - 需要先 /load_character 再 /set_reference_audio，之后才能 /tts
 * - /tts 返回 StreamingResponse（WAV chunks），需收集拼接
 * - 参考音频和语速在 set_reference_audio 时设定，不在每次 /tts 调用中传递
 */

import { spawn, type ChildProcess } from 'child_process'
import { join } from 'path'
import type { AppSettings } from '../../shared/types'
import { FURINA_MANIFEST } from '../../shared/character'
import { resolveAssetPath, findOnnxModelDir, findRefAudio } from '../utils/paths'
import { killProcessTree } from '../utils/process'
import {
  createRunAbortScope,
  createRunSerialQueue,
  fetchConfiguration,
  invalidateCacheOnRunAbort,
} from './run-abort'

const DEFAULT_PORT = 9881
const DEFAULT_HOST = '127.0.0.1'
const TTS_TIMEOUT_MS = 120000
const HEALTH_CHECK_TIMEOUT_MS = 5000

let serverProcess: ChildProcess | null = null
const serverUrl = `http://${DEFAULT_HOST}:${DEFAULT_PORT}`

// 当前已加载的角色状态（避免重复加载）
let loadedCharacter: {
  name: string
  onnxDir: string
  lang: string
  refAudio: string
  refText: string
} | null = null
const characterConfigurationQueue = createRunSerialQueue()

// ===== 服务器生命周期 =====

/**
 * 启动 Genie-TTS Python 服务器
 *
 * 优先使用 genieTtsWorkPath 指定的 Python；若为空则尝试系统 python。
 */
export function startGenieServer(settings: AppSettings): void {
  if (serverProcess) return

  const workPath = settings.genieTtsWorkPath?.trim()
  const pythonExe = workPath
    ? join(workPath, 'runtime', 'python.exe')
    : 'python'

  const args = [
    '-m', 'uvicorn',
    'genie_tts.Server:app',
    '--host', DEFAULT_HOST,
    '--port', String(DEFAULT_PORT),
  ]

  console.log(`[Genie-TTS] Starting server: ${pythonExe} ${args.join(' ')}`)

  serverProcess = spawn(pythonExe, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false,
  })

  serverProcess.stdout?.on('data', (data: Buffer) => {
    console.log(`[Genie-TTS] ${data.toString().trim()}`)
  })

  serverProcess.stderr?.on('data', (data: Buffer) => {
    console.warn(`[Genie-TTS] ${data.toString().trim()}`)
  })

  serverProcess.on('exit', (code) => {
    console.log(`[Genie-TTS] Server exited with code ${code}`)
    serverProcess = null
    loadedCharacter = null
  })

  serverProcess.on('error', (err) => {
    console.error(`[Genie-TTS] Server process error:`, err.message)
    serverProcess = null
  })
}

/**
 * 停止 Genie-TTS 服务器
 *
 * @param force 退出时传 true：同步杀进程树，避免 setTimeout/异步 kill 在进程退出后不触发
 */
export function stopGenieServer(force = false): void {
  if (!serverProcess) return
  const proc = serverProcess

  console.log('[Genie-TTS] Stopping server...')
  if (force) {
    killProcessTree(proc)
  } else {
    try {
      proc.kill('SIGTERM')
    } catch {
      try {
        proc.kill('SIGKILL')
      } catch { /* already dead */ }
    }
  }
  serverProcess = null
  loadedCharacter = null
}

/**
 * 健康检查：验证 Genie-TTS 服务是否可达
 */
export async function checkGenieServerHealth(): Promise<boolean> {
  // 先检查进程，避免对已停止的服务器发起 HTTP 请求
  if (!isGenieServerRunning()) return false
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), HEALTH_CHECK_TIMEOUT_MS)
    // 只访问根路径验证 HTTP 连通性，不调用任何有副作用的端点（/stop 会取消正在进行的合成）
    await fetch(serverUrl, { signal: controller.signal })
    clearTimeout(timeout)
    return true
  } catch {
    return false
  }
}

/**
 * 返回 Genie-TTS 服务是否正在运行
 */
export function isGenieServerRunning(): boolean {
  return serverProcess !== null && serverProcess.exitCode === null
}

// ===== 角色管理 =====

/**
 * 加载角色 ONNX 模型
 */
async function loadCharacter(
  name: string,
  onnxDir: string,
  lang: string,
): Promise<void> {
  const response = await fetchConfiguration(
    `${serverUrl}/load_character`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        character_name: name,
        onnx_model_dir: onnxDir,
        language: lang || 'zh',
      }),
    },
    TTS_TIMEOUT_MS,
  )

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(
      `Genie-TTS /load_character HTTP ${response.status}: ${detail.slice(0, 200)}`,
    )
  }

  console.log(`[Genie-TTS] Character '${name}' loaded (onnx: ${onnxDir})`)
}

/**
 * 设置角色参考音频
 */
async function setReferenceAudio(
  name: string,
  audioPath: string,
  audioText: string,
  lang: string,
): Promise<void> {
  const response = await fetchConfiguration(
    `${serverUrl}/set_reference_audio`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        character_name: name,
        audio_path: audioPath,
        audio_text: audioText || '',
        language: lang || 'zh',
      }),
    },
    TTS_TIMEOUT_MS,
  )

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(
      `Genie-TTS /set_reference_audio HTTP ${response.status}: ${detail.slice(0, 200)}`,
    )
  }

  console.log(`[Genie-TTS] Reference audio set for '${name}'`)
}

/**
 * 确保角色已加载且参考音频已设置。
 * 仅在配置变更时重新加载，避免每次 TTS 都重复调用。
 */
export async function ensureCharacter(
  settings: AppSettings,
  signal?: AbortSignal,
): Promise<void> {
  const runSignal = signal ?? new AbortController().signal
  const disposeInvalidation = invalidateCacheOnRunAbort(
    runSignal,
    () => {
      loadedCharacter = null
    },
  )
  try {
    return await characterConfigurationQueue.run(
      runSignal,
      async (lease) => {
        lease.assertCurrent()
        const name = FURINA_MANIFEST.voice.characterName
        const onnxDir =
          resolveAssetPath(settings.onnxModelDir?.trim() || '')
          || findOnnxModelDir()
        const refAudio =
          resolveAssetPath(settings.refAudioPath?.trim() || '')
          || findRefAudio()
        const refText =
          settings.promptText?.trim()
          || FURINA_MANIFEST.voice.promptText
        const lang = settings.promptLang?.trim() || 'zh'

        if (!onnxDir) {
          throw new Error(
            '未找到 ONNX 模型——请在设置中填写路径，'
            + '或将 genie-tts-model 放在应用目录下',
          )
        }
        if (!refAudio) {
          throw new Error(
            '未找到参考音频——请在设置中填写路径，'
            + '或将 ref_normal.wav 放在应用目录下',
          )
        }

        const needsReload =
          !loadedCharacter
          || loadedCharacter.name !== name
          || loadedCharacter.onnxDir !== onnxDir
          || loadedCharacter.lang !== lang

        const needsRefAudio =
          needsReload
          || loadedCharacter!.refAudio !== refAudio
          || loadedCharacter!.refText !== refText

        if (needsReload) {
          await loadCharacter(name, onnxDir, lang)
          lease.assertCurrent()
          loadedCharacter = {
            name,
            onnxDir,
            lang,
            refAudio: '',
            refText: '',
          }
        }

        if (needsRefAudio) {
          await setReferenceAudio(
            name,
            refAudio,
            refText,
            lang,
          )
          lease.assertCurrent()
          if (loadedCharacter) {
            loadedCharacter.refAudio = refAudio
            loadedCharacter.refText = refText
          }
        }
        lease.assertCurrent()
      },
    )
  } finally {
    disposeInvalidation()
  }
}

// ===== TTS 合成 =====

/** Genie-TTS 音频参数（硬编码，与 TTSPlayer 一致） */
export const GENIE_SAMPLE_RATE = 32000
const BYTES_PER_SAMPLE = 2   // 16-bit
const NUM_CHANNELS = 1       // mono

/**
 * 为原始 PCM 数据添加 WAV 文件头
 */
function buildWavHeader(pcmLength: number): Buffer {
  const header = Buffer.alloc(44)
  const byteRate = GENIE_SAMPLE_RATE * NUM_CHANNELS * BYTES_PER_SAMPLE
  const blockAlign = NUM_CHANNELS * BYTES_PER_SAMPLE
  const dataSize = pcmLength

  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + dataSize, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)          // fmt chunk size
  header.writeUInt16LE(1, 20)           // PCM format
  header.writeUInt16LE(NUM_CHANNELS, 22)
  header.writeUInt32LE(GENIE_SAMPLE_RATE, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(blockAlign, 32)
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(dataSize, 40)

  return header
}

/**
 * 将文本合成为 WAV 音频 Buffer
 *
 * Genie-TTS /tts 返回 StreamingResponse（原始 PCM），
 * 本函数收集所有 chunk 拼接后添加 WAV 头。
 */
export async function synthesizeSpeech(
  text: string,
  settings: AppSettings,
  signal?: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of synthesizePcmStream(text, settings, signal)) {
    chunks.push(Buffer.from(chunk))
  }
  if (chunks.length === 0) {
    throw new Error('Genie-TTS returned empty audio stream')
  }
  const pcm = Buffer.concat(chunks)
  return Buffer.concat([buildWavHeader(pcm.length), pcm])
}

/**
 * Exposes the server's existing raw PCM stream without buffering the complete
 * utterance. Packets are always aligned to signed 16-bit mono samples.
 */
export async function* synthesizePcmStream(
  text: string,
  settings: AppSettings,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array, void, void> {
  const scope = createRunAbortScope(signal, TTS_TIMEOUT_MS)
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null

  try {
    const response = await scope.race(
      fetch(`${serverUrl}/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          character_name: FURINA_MANIFEST.voice.characterName,
          text,
          split_sentence: false,
        }),
        signal: scope.signal,
      }),
    )

    if (!response.ok) {
      const detail = await scope.race(response.text()).catch(() => '')
      throw new Error(
        `Genie-TTS /tts HTTP ${response.status}: ${detail.slice(0, 200)}`,
      )
    }

    reader = response.body?.getReader() ?? null
    if (!reader) {
      throw new Error('Genie-TTS response body is not readable')
    }

    let carry: number | null = null
    while (true) {
      const { done, value } = await scope.race(reader.read())
      if (done) break
      if (!value?.byteLength) continue
      let bytes = value
      if (carry !== null) {
        const combined = new Uint8Array(value.byteLength + 1)
        combined[0] = carry
        combined.set(value, 1)
        bytes = combined
        carry = null
      }
      if (bytes.byteLength % 2 !== 0) {
        carry = bytes[bytes.byteLength - 1]
        bytes = bytes.subarray(0, bytes.byteLength - 1)
      }
      if (bytes.byteLength > 0) {
        yield new Uint8Array(bytes)
      }
    }
    if (carry !== null) {
      throw new Error('Genie-TTS returned unaligned PCM audio')
    }
  } finally {
    await reader?.cancel().catch(() => {})
    scope.dispose()
  }
}

/**
 * 停止当前 TTS 合成
 */
export async function stopTTS(): Promise<void> {
  try {
    await fetch(`${serverUrl}/stop`, { method: 'POST' })
  } catch {
    // 服务器可能已停止，忽略
  }
}
