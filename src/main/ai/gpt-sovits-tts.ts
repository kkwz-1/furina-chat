/**
 * GPT-SoVITS HTTP 客户端
 *
 * 通过 api_v2.py FastAPI 服务通信（端口 9880）。
 * 使用 Furina v2 微调模型（Funina-e15.ckpt + Funina_e8_s464.pth）。
 */

import { spawn, type ChildProcess } from 'child_process'
import { join } from 'path'
import type { AppSettings } from '../../shared/types'
import { resolveAssetPath, findRefAudio } from '../utils/paths'
import { killProcessTree } from '../utils/process'
import {
  createRunAbortScope,
  createRunSerialQueue,
  fetchConfiguration,
  invalidateCacheOnRunAbort,
} from './run-abort'

const DEFAULT_PORT = 9880
const DEFAULT_HOST = '127.0.0.1'
const TTS_TIMEOUT_MS = 30000

let serverProcess: ChildProcess | null = null
const serverUrl = `http://${DEFAULT_HOST}:${DEFAULT_PORT}`

let currentGptPath = ''
let currentSovitsPath = ''
let stopTimers: ReturnType<typeof setTimeout>[] = []
const modelConfigurationQueue = createRunSerialQueue()

// ===== 服务器生命周期 =====

export function startGptSovitsServer(settings: AppSettings): void {
  // 清理正在停止的旧进程（如果有），解除 5 秒重启阻塞
  if (serverProcess) {
    try { serverProcess.kill('SIGKILL') } catch { /* already dead */ }
    serverProcess = null
  }
  stopTimers.forEach((t) => clearTimeout(t))
  stopTimers = []

  const workPath = settings.gptSovitsWorkPath?.trim()
  if (!workPath) {
    console.warn('[GPT-SoVITS] gptSovitsWorkPath not configured')
    return
  }

  const pythonExe = join(workPath, 'runtime', 'python.exe')
  const args = ['api_v2.py', '-a', DEFAULT_HOST, '-p', String(DEFAULT_PORT),
    '-c', 'GPT_SoVITS/configs/tts_infer.yaml']

  console.log(`[GPT-SoVITS] Starting: ${pythonExe} ${args.join(' ')}`)

  serverProcess = spawn(pythonExe, args, {
    cwd: workPath, stdio: ['ignore', 'pipe', 'pipe'], detached: false,
  })

  serverProcess.stdout?.on('data', (data: unknown) => {
    console.log(`[GPT-SoVITS] ${String(data).trim()}`)
  })
  serverProcess.stderr?.on('data', (data: unknown) => {
    console.warn(`[GPT-SoVITS] ${String(data).trim()}`)
  })

  serverProcess.on('exit', (code) => {
    console.log(`[GPT-SoVITS] Server exited with code ${code}`)
    serverProcess = null; currentGptPath = ''; currentSovitsPath = ''
  })
  serverProcess.on('error', (err) => { console.error(`[GPT-SoVITS] ${err.message}`); serverProcess = null })
}

export function stopGptSovitsServer(force = false): void {
  if (!serverProcess) return
  const proc = serverProcess
  // 取消之前的停止定时器（如果有）
  stopTimers.forEach((t) => clearTimeout(t))
  stopTimers = []

  // 退出时同步杀进程树：setTimeout 在进程退出后不会触发，会留下占端口的孙进程
  if (force) {
    killProcessTree(proc)
    serverProcess = null
    currentGptPath = ''
    currentSovitsPath = ''
    return
  }

  fetch(`${serverUrl}/control?command=exit`, { method: 'GET' }).catch(() => {})
  // 用闭包捕获 proc 而非读模块变量，避免定时器误杀期间新启动的服务器
  stopTimers.push(setTimeout(() => { try { proc?.kill('SIGTERM') } catch { /* */ } }, 2000))
  // exit 事件处理器会在进程真正退出时设 serverProcess = null，这里作为安全兜底
  stopTimers.push(setTimeout(() => { try { proc?.kill('SIGKILL') } catch { /* */ }; serverProcess = null; currentGptPath = ''; currentSovitsPath = '' }, 5000))
}

export function isGptSovitsRunning(): boolean {
  return serverProcess !== null && serverProcess.exitCode === null
}

export async function checkGptSovitsHealth(): Promise<boolean> {
  // 先检查进程，避免对已停止的服务器发起 HTTP 请求
  if (!isGptSovitsRunning()) return false
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 5000)
    // 只访问根路径验证 HTTP 连通性，不调用 /control?command=restart（会重启 worker 中断正在进行的合成）
    await fetch(serverUrl, { signal: ctrl.signal })
    clearTimeout(t)
    return true
  } catch { return false }
}

// ===== 模型切换 =====

async function ensureModelLoaded(
  settings: AppSettings,
  signal?: AbortSignal,
): Promise<void> {
  const runSignal = signal ?? new AbortController().signal
  const disposeInvalidation = invalidateCacheOnRunAbort(
    runSignal,
    () => {
      currentGptPath = ''
      currentSovitsPath = ''
    },
  )
  try {
    return await modelConfigurationQueue.run(
      runSignal,
      async (lease) => {
        lease.assertCurrent()
        const gpt = settings.gptModelPath?.trim()
        const sovits = settings.sovitsModelPath?.trim()

        if (gpt && gpt !== currentGptPath) {
          const r = await fetchConfiguration(
            `${serverUrl}/set_gpt_weights?weights_path=${encodeURIComponent(gpt)}`,
            {},
            TTS_TIMEOUT_MS,
          )
          if (!r.ok) {
            throw new Error(`set_gpt_weights failed: ${r.status}`)
          }
          lease.assertCurrent()
          currentGptPath = gpt
          console.log('[GPT-SoVITS] GPT model loaded')
        }
        if (sovits && sovits !== currentSovitsPath) {
          const r = await fetchConfiguration(
            `${serverUrl}/set_sovits_weights?weights_path=${encodeURIComponent(sovits)}`,
            {},
            TTS_TIMEOUT_MS,
          )
          if (!r.ok) {
            throw new Error(`set_sovits_weights failed: ${r.status}`)
          }
          lease.assertCurrent()
          currentSovitsPath = sovits
          console.log('[GPT-SoVITS] SoVITS model loaded')
        }
        lease.assertCurrent()
      },
    )
  } finally {
    disposeInvalidation()
  }
}

export async function prewarmGptSovits(
  settings: AppSettings,
  signal?: AbortSignal,
): Promise<void> {
  await ensureModelLoaded(settings, signal)
}

// ===== TTS 合成 =====

function resolveRefAudio(settings: AppSettings): string {
  return resolveAssetPath(settings.refAudioPath?.trim() || '') || findRefAudio()
}

export async function synthesizeSentence(
  text: string, settings: AppSettings, signal?: AbortSignal,
): Promise<Buffer> {
  await ensureModelLoaded(settings, signal)
  const scope = createRunAbortScope(signal, TTS_TIMEOUT_MS)

  try {
    const r = await scope.race(
      fetch(`${serverUrl}/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text, text_lang: settings.textLang || 'zh',
          ref_audio_path: resolveRefAudio(settings),
          prompt_text: settings.promptText || '',
          prompt_lang: settings.promptLang || 'zh',
          text_split_method: 'cut0', batch_size: 1,
          speed_factor: settings.speedFactor ?? 1.0,
          streaming_mode: 0, media_type: 'wav',
          parallel_infer: true, split_bucket: true,
        }),
        signal: scope.signal,
      }),
    )
    if (!r.ok) throw new Error(`GPT-SoVITS /tts HTTP ${r.status}`)
    const buf = await scope.race(r.arrayBuffer())
    if (buf.byteLength === 0) throw new Error('Empty audio')
    return Buffer.from(buf)
  } finally {
    scope.dispose()
  }
}

/**
 * 流式合成：全文交给 GPT-SoVITS 内部 cut5 分句，返回完整 WAV。
 * 不再用 streaming_mode=1（PCM 拼接格式依赖服务端版本，容易炸麦）。
 */
export async function* synthesizeStream(
  text: string, settings: AppSettings, signal?: AbortSignal,
): AsyncGenerator<Buffer, void, void> {
  await ensureModelLoaded(settings, signal)
  const scope = createRunAbortScope(signal, 120_000)

  try {
    const resp = await scope.race(
      fetch(`${serverUrl}/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text, text_lang: settings.textLang || 'zh',
          ref_audio_path: resolveRefAudio(settings),
          prompt_text: settings.promptText || '',
          prompt_lang: settings.promptLang || 'zh',
          text_split_method: 'cut5',
          batch_size: 4,
          speed_factor: settings.speedFactor ?? 1.0,
          streaming_mode: 0,        // 完整 WAV，不走 fragment 流
          media_type: 'wav',
          parallel_infer: true,
          split_bucket: true,
        }),
        signal: scope.signal,
      }),
    )

    if (!resp.ok) {
      const err = await scope.race(resp.text()).catch(() => '')
      throw new Error(`GPT-SoVITS stream HTTP ${resp.status}: ${err.slice(0, 200)}`)
    }

    const buf = await scope.race(resp.arrayBuffer())
    if (buf.byteLength === 0) throw new Error('Empty audio')
    yield Buffer.from(buf)
  } finally {
    scope.dispose()
  }
}

export async function stopTTS(): Promise<void> {
  await fetch(`${serverUrl}/control?command=restart`, { method: 'GET' }).catch(() => {})
}
