import * as fs from 'node:fs'
import * as path from 'node:path'
import { spawn } from 'node:child_process'
import type { AppSettings } from '../../shared/types'
import type {
  VoiceHealthCheck,
  VoiceHealthReport,
  VoiceRuntimeManifestV1,
  VoiceRuntimeResolution,
} from '../../shared/voice-environment'

const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_CHECK_MESSAGE_LENGTH = 500

export type VoiceEnvironmentSettings = Pick<
  AppSettings,
  | 'voicePythonPath'
  | 'voiceModelPath'
  | 'voiceDevice'
  | 'voiceComputeType'
  | 'voiceLanguage'
  | 'ttsEnabled'
  | 'ttsEngine'
  | 'gptSovitsWorkPath'
  | 'genieTtsWorkPath'
>

export interface VoiceInspectionRequest {
  runtime: VoiceRuntimeResolution
  tts: {
    enabled: boolean
    engine: AppSettings['ttsEngine']
    workPath: string
  }
}

export interface VoiceEnvironment {
  resolve(settings: VoiceEnvironmentSettings): VoiceRuntimeResolution
  probe(settings: VoiceEnvironmentSettings): Promise<VoiceHealthReport>
}

interface VoiceEnvironmentOptions {
  manifestPath: string
  now?: () => number
  inspect(
    request: VoiceInspectionRequest,
  ): Promise<readonly VoiceHealthCheck[]>
}

interface VoiceProbeProcessResult {
  exitCode: number | null
  stdout: string
  stderr: string
}

interface SystemVoiceInspectorOptions {
  sidecarPath: string
  exists?: (filePath: string) => boolean
  run?: (
    executable: string,
    args: readonly string[],
  ) => Promise<VoiceProbeProcessResult>
  checkTts?: (
    tts: VoiceInspectionRequest['tts'],
  ) => Promise<boolean>
}

export function createVoiceEnvironment(
  options: VoiceEnvironmentOptions,
): VoiceEnvironment {
  const now = options.now ?? Date.now

  const resolve = (
    settings: VoiceEnvironmentSettings,
  ): VoiceRuntimeResolution => {
    const hasExplicitPath = Boolean(
      settings.voicePythonPath.trim()
      || settings.voiceModelPath.trim(),
    )
    if (hasExplicitPath) {
      return {
        source: 'settings',
        pythonPath: settings.voicePythonPath.trim(),
        modelPath: settings.voiceModelPath.trim(),
        device: settings.voiceDevice,
        computeType: settings.voiceComputeType,
        language: normalizedLanguage(settings.voiceLanguage),
      }
    }

    const manifest = loadManifest(options.manifestPath)
    if (manifest) {
      return {
        source: 'manifest',
        pythonPath: manifest.pythonPath,
        modelPath: manifest.modelPath,
        device: manifest.device,
        computeType: manifest.computeType,
        language: normalizedLanguage(settings.voiceLanguage),
      }
    }

    return {
      source: 'none',
      pythonPath: '',
      modelPath: '',
      device: settings.voiceDevice,
      computeType: settings.voiceComputeType,
      language: normalizedLanguage(settings.voiceLanguage),
    }
  }

  return {
    resolve,
    async probe(settings): Promise<VoiceHealthReport> {
      const runtime = resolve(settings)
      if (!runtime.pythonPath || !runtime.modelPath) {
        return {
          status: 'blocked',
          source: runtime.source,
          checkedAt: now(),
          runtime,
          checks: [{
            id: 'configuration',
            status: 'fail',
            message: '未找到可用的本地语音 Python 与模型配置。',
          }],
        }
      }

      let checks: VoiceHealthCheck[]
      try {
        const inspected = await options.inspect({
          runtime,
          tts: {
            enabled: settings.ttsEnabled,
            engine: settings.ttsEngine,
            workPath: settings.ttsEngine === 'genie'
              ? settings.genieTtsWorkPath
              : settings.gptSovitsWorkPath,
          },
        })
        checks = inspected.map(normalizeCheck)
      } catch {
        checks = [{
          id: 'sidecar',
          status: 'fail',
          message: '本地语音环境检测未能完成。',
        }]
      }

      return {
        status: checks.some((check) => check.status === 'fail')
          ? 'blocked'
          : checks.some((check) => check.status === 'warn')
            ? 'degraded'
            : 'ready',
        source: runtime.source,
        checkedAt: now(),
        runtime,
        checks,
      }
    },
  }
}

export function createSystemVoiceInspector(
  options: SystemVoiceInspectorOptions,
): VoiceEnvironmentOptions['inspect'] {
  const exists = options.exists ?? fs.existsSync
  const run = options.run ?? runVoiceProbeProcess
  const checkTts = options.checkTts ?? (() => Promise.resolve(false))

  return async (request) => {
    if (!exists(request.runtime.pythonPath)) {
      return [{
        id: 'python',
        status: 'fail',
        message: 'Python 可执行文件不存在。',
      }]
    }
    if (!exists(request.runtime.modelPath)) {
      return [{
        id: 'model',
        status: 'fail',
        message: 'Whisper 模型目录不存在。',
      }]
    }
    if (!exists(options.sidecarPath)) {
      return [{
        id: 'sidecar',
        status: 'fail',
        message: '本地语音 sidecar 脚本不存在。',
      }]
    }

    let result: VoiceProbeProcessResult
    try {
      result = await run(request.runtime.pythonPath, [
        options.sidecarPath,
        '--probe',
        '--model',
        request.runtime.modelPath,
        '--device',
        request.runtime.device,
        '--compute-type',
        request.runtime.computeType,
        '--language',
        request.runtime.language,
      ])
    } catch {
      return [{
        id: 'sidecar',
        status: 'fail',
        message: '本地语音环境检测进程无法启动。',
      }]
    }

    const probe = parseProbeResult(result.stdout)
    if (result.exitCode !== 0 || !probe || probe.ok !== true) {
      return [{
        id: probe?.stage === 'python' ? 'python'
          : probe?.stage === 'dependencies' ? 'dependencies'
            : probe?.stage === 'model' ? 'model'
              : probe?.stage === 'accelerator' ? 'accelerator'
                : 'sidecar',
        status: 'fail',
        message: failureMessage(probe?.stage),
      }]
    }

    const acceleratorMatches = request.runtime.device !== 'cuda'
      || (
        probe.device === 'cuda'
        && probe.computeType === request.runtime.computeType
      )
    const ttsReady = request.tts.enabled
      ? await checkTts(request.tts).catch(() => false)
      : false
    const engineName = request.tts.engine === 'genie'
      ? 'Genie-TTS'
      : 'GPT-SoVITS'

    return [
      {
        id: 'python',
        status: 'pass',
        message: `Python ${boundedVersion(probe.pythonVersion)}`,
      },
      {
        id: 'dependencies',
        status: 'pass',
        message:
          `faster-whisper ${boundedVersion(probe.fasterWhisperVersion)}`
          + `；Silero VAD ${boundedVersion(probe.sileroVadVersion)}`,
      },
      {
        id: 'model',
        status: 'pass',
        message: 'Whisper 模型加载成功',
      },
      {
        id: 'accelerator',
        status: acceleratorMatches && request.runtime.device === 'cuda'
          ? 'pass'
          : 'warn',
        message: acceleratorMatches && request.runtime.device === 'cuda'
          ? `CUDA ${request.runtime.computeType} 推理可用`
          : '当前使用 CPU int8 推理。',
      },
      {
        id: 'sidecar',
        status: 'pass',
        message: '本地语音 sidecar 可用',
      },
      {
        id: 'tts',
        status: ttsReady ? 'pass' : 'warn',
        message: request.tts.enabled
          ? `${engineName}${ttsReady ? ' 可用' : ' 当前不可用'}`
          : 'TTS 已关闭，将使用文字回复。',
      },
    ]
  }
}

export function defaultVoiceRuntimeManifestPath(
  localAppData = process.env.LOCALAPPDATA ?? '',
): string {
  return path.join(
    localAppData,
    'ai-companion',
    'voice-runtime',
    'runtime.json',
  )
}

function loadManifest(filePath: string): VoiceRuntimeManifestV1 | null {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_MANIFEST_BYTES) {
      return null
    }
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
    return isVoiceRuntimeManifest(value) ? value : null
  } catch {
    return null
  }
}

interface ParsedProbeResult {
  type?: unknown
  ok?: unknown
  stage?: unknown
  pythonVersion?: unknown
  fasterWhisperVersion?: unknown
  sileroVadVersion?: unknown
  device?: unknown
  computeType?: unknown
}

function parseProbeResult(stdout: string): ParsedProbeResult | null {
  const lines = stdout.split(/\r?\n/).reverse()
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line) as unknown
      if (
        isRecord(value)
        && value.type === 'probe.result'
      ) {
        return value
      }
    } catch {
      // Dependency startup logs are not part of the probe result.
    }
  }
  return null
}

function failureMessage(stage: unknown): string {
  switch (stage) {
    case 'python':
      return 'Python 版本不受支持。'
    case 'dependencies':
      return '本地语音依赖缺失或版本不兼容。'
    case 'model':
      return 'Whisper 模型无法加载。'
    case 'accelerator':
      return 'CUDA 推理环境不可用，请修复后重试或改用 CPU。'
    default:
      return '本地语音 sidecar 检测失败。'
  }
}

function boundedVersion(value: unknown): string {
  return typeof value === 'string' && value.length > 0
    ? value.slice(0, 50)
    : 'unknown'
}

async function runVoiceProbeProcess(
  executable: string,
  args: readonly string[],
): Promise<VoiceProbeProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    })
    let stdout = ''
    let stderr = ''
    const append = (current: string, chunk: Buffer | string) =>
      `${current}${chunk.toString()}`.slice(-64 * 1024)
    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout = append(stdout, chunk)
    })
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr = append(stderr, chunk)
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('Voice environment probe timed out'))
    }, 180_000)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('exit', (exitCode) => {
      clearTimeout(timer)
      resolve({ exitCode, stdout, stderr })
    })
  })
}

function isVoiceRuntimeManifest(
  value: unknown,
): value is VoiceRuntimeManifestV1 {
  if (!isRecord(value) || value.schemaVersion !== 1) return false
  if (
    !isAbsolutePath(value.pythonPath)
    || !isAbsolutePath(value.modelPath)
    || (value.device !== 'cpu' && value.device !== 'cuda')
    || !['int8', 'int8_float16', 'float16'].includes(
      String(value.computeType),
    )
    || typeof value.installedAt !== 'string'
    || !Number.isFinite(Date.parse(value.installedAt))
    || !isRecord(value.versions)
  ) {
    return false
  }
  return Object.values(value.versions).every(
    (version) => typeof version === 'string' && version.length <= 100,
  )
}

function isAbsolutePath(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 32_768
    && (
      path.win32.isAbsolute(value)
      || path.posix.isAbsolute(value)
    )
}

function normalizeCheck(check: VoiceHealthCheck): VoiceHealthCheck {
  const message = typeof check.message === 'string'
    ? check.message.slice(0, MAX_CHECK_MESSAGE_LENGTH)
    : '检测结果不可用。'
  return {
    id: check.id,
    status: check.status,
    message,
  }
}

function normalizedLanguage(language: string): string {
  const trimmed = language.trim()
  return trimmed.length > 0 && trimmed.length <= 32 ? trimmed : 'zh'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
