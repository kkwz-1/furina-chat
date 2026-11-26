import {
  ipcMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from 'electron'
import OpenAI from 'openai'
import type { SettingsUpdate, SettingsView } from '../../shared/settings'
import { IPC_CHANNELS } from '../../shared/types'
import type { VoiceHealthReport } from '../../shared/voice-environment'
import type { VoiceDiagnosticsReport } from '../../shared/voice-diagnostics'
import {
  loadResolvedSettings,
  loadSettingsView,
  saveSettings,
} from '../storage/settings'
import { getConversationRuntime, disableOptionalCompanion } from './chat.ipc'
import { completeText, selectedModel } from '../agent/models'
import { isTrustedMainFrameSender } from './trust'

const MAX_SETTING_STRING_LENGTH = 32_768
const MAX_PROMPT_LENGTH = 8_000

type MainWindowSource =
  | BrowserWindow
  | (() => BrowserWindow | null)

export function registerStorageIpc(
  mainWindowSource?: MainWindowSource,
  onCompanionDisabled?: () => void,
): void {
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, (event) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    return viewSettings(loadSettingsView())
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET, async (event, input: unknown) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    const settings = saveSettings(parseSettingsUpdate(input))
    if (!settings.companionEnabled) {
      await disableOptionalCompanion()
      if (getConversationRuntime().snapshot().mode === 'companion' && getConversationRuntime().snapshot().run) await getConversationRuntime().execute({ type: 'cancel', commandId: createCommandId() })
      onCompanionDisabled?.()
    }
    return viewSettings(settings)
  })

  ipcMain.handle(
    IPC_CHANNELS.VOICE_ENVIRONMENT_PROBE,
    async (event): Promise<VoiceHealthReport> => {
      assertTrustedMainRenderer(event, mainWindowSource)
      const { probeConfiguredVoiceEnvironment } = await import('../voice/production-environment')
      return probeConfiguredVoiceEnvironment(loadResolvedSettings())
    },
  )
  ipcMain.handle(
    IPC_CHANNELS.VOICE_DIAGNOSTICS_GET,
    (event): Promise<VoiceDiagnosticsReport> => {
      assertTrustedMainRenderer(event, mainWindowSource)
      return import('../voice/production-diagnostics').then(module => module.getVoiceSessionDiagnostics().snapshot())
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_TEST_CONNECTION,
    async (
      event,
      input: unknown,
      requestedService: unknown,
    ) => {
      assertTrustedMainRenderer(event, mainWindowSource)
      const service = parseService(requestedService)
      const supplied = parseConnectionSettings(input)
      const saved = loadResolvedSettings()
      const settings = {
        ...saved,
        ...supplied,
        openaiApiKey: nonEmptyString(supplied.openaiApiKey) || saved.openaiApiKey,
        anthropicApiKey: nonEmptyString(supplied.anthropicApiKey) || saved.anthropicApiKey,
        geminiApiKey: nonEmptyString(supplied.geminiApiKey) || saved.geminiApiKey,
        apiKey: nonEmptyString(supplied.apiKey) || saved.apiKey,
        tavilyApiKey:
          nonEmptyString(supplied.tavilyApiKey) ||
          saved.tavilyApiKey,
        embeddingApiKey:
          nonEmptyString(supplied.embeddingApiKey) ||
          saved.embeddingApiKey,
      }

      try {
        if (service === 'chat') {
          if (!selectedModel(settings).key) return { ok: false, message: '尚未配置 API Key' }
          const start = Date.now()
          await completeText(settings, 'Reply briefly.', 'hi', AbortSignal.timeout(15_000))
          return {
            ok: true,
            message: `连接成功 (${Date.now() - start}ms)`,
          }
        }

        if (service === 'tavily') {
          if (!settings.tavilyApiKey) {
            return {
              ok: false,
              message: '尚未配置 Tavily API Key',
            }
          }

          const start = Date.now()
          const response = await fetch('https://api.tavily.com/search', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${settings.tavilyApiKey}`,
            },
            body: JSON.stringify({
              query: 'test',
              max_results: 1,
              search_depth: 'basic',
            }),
            signal: AbortSignal.timeout(8_000),
          })
          if (response.ok) {
            return {
              ok: true,
              message: `连接成功 (${Date.now() - start}ms)`,
            }
          }
          if (response.status === 401 || response.status === 403) {
            return { ok: false, message: 'Key 无效' }
          }
          return { ok: false, message: '搜索服务连接失败' }
        }

        if (service === 'embedding') {
          const embeddingKey =
            settings.embeddingApiKey || settings.apiKey
          const embeddingURL =
            settings.embeddingBaseURL || settings.baseURL
          if (!embeddingKey) {
            return {
              ok: false,
              message: '尚未配置嵌入 API Key',
            }
          }
          if (!embeddingURL) {
            return {
              ok: false,
              message: '尚未配置嵌入 API 地址',
            }
          }

          const client = new OpenAI({
            apiKey: embeddingKey,
            baseURL: embeddingURL,
            timeout: 10_000,
          })
          const start = Date.now()
          await client.embeddings.create({
            model: settings.embeddingModel,
            input: '测试',
          })
          return {
            ok: true,
            message: `连接成功 (${Date.now() - start}ms)`,
          }
        }

        const start = Date.now()
        const [{ checkGenieServerHealth }, { checkGptSovitsHealth }] = await Promise.all([import('../ai/genie-tts'), import('../ai/gpt-sovits-tts')])
        if (settings.ttsEngine === 'genie') {
          if (await checkGenieServerHealth()) {
            return {
              ok: true,
              message: `Genie-TTS 连接成功 (${Date.now() - start}ms)`,
            }
          }
          if (await checkGptSovitsHealth()) {
            return {
              ok: true,
              message: `GPT-SoVITS 连接成功 (${Date.now() - start}ms)`,
            }
          }
        } else {
          if (await checkGptSovitsHealth()) {
            return {
              ok: true,
              message: `GPT-SoVITS 连接成功 (${Date.now() - start}ms)`,
            }
          }
          if (await checkGenieServerHealth()) {
            return {
              ok: true,
              message: `Genie-TTS 连接成功 (${Date.now() - start}ms)`,
            }
          }
        }
        return { ok: false, message: '无法连接 TTS 服务' }
      } catch (error: unknown) {
        return connectionFailure(error)
      }
    },
  )

  ipcMain.handle(IPC_CHANNELS.HISTORY_LIST, (event) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    return getConversationRuntime().listSessions()
  })

  ipcMain.handle(
    IPC_CHANNELS.HISTORY_DELETE,
    async (event, sessionId: unknown) => {
      assertTrustedMainRenderer(event, mainWindowSource)
      if (
        typeof sessionId !== 'string'
        || !/^[a-z0-9_-]{1,160}$/i.test(sessionId)
      ) {
        throw new Error('INVALID_HISTORY_REQUEST')
      }
      const result = await getConversationRuntime().execute({
        type: 'deleteSession',
        commandId: createCommandId(),
        sessionId,
      })
      return result.ok
    },
  )

  ipcMain.handle(IPC_CHANNELS.MEMORY_LIST, (event) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    return import('../memory/store').then(module => module.getAllFacts())
  })

  ipcMain.handle(
    IPC_CHANNELS.MEMORY_DELETE,
    (event, memoryId: unknown) => {
      assertTrustedMainRenderer(event, mainWindowSource)
      if (
        typeof memoryId !== 'string' ||
        memoryId.length > 128 ||
        !/^mem_[a-z0-9_]+$/i.test(memoryId)
      ) {
        throw new Error('INVALID_MEMORY_REQUEST')
      }
      return import('../memory/store').then(module => module.deleteFact(memoryId))
    },
  )

  ipcMain.handle(IPC_CHANNELS.MEMORY_CLEAR, (event) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    return import('../memory/store').then(module => { module.clearAllFacts(); return true })
  })
}

function createCommandId(): string {
  return `command_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function assertTrustedMainRenderer(
  event: IpcMainInvokeEvent,
  mainWindowSource?: MainWindowSource,
): void {
  const mainWindow =
    typeof mainWindowSource === 'function'
      ? mainWindowSource()
      : mainWindowSource
  if (mainWindowSource !== undefined) {
    if (
      !mainWindow
      || mainWindow.isDestroyed()
      || !isTrustedMainFrameSender(event, mainWindow.webContents)
    ) {
      throw new Error('FORBIDDEN_IPC_SENDER')
    }
    return
  }

  if (event.senderFrame !== event.sender.mainFrame) {
    throw new Error('FORBIDDEN_IPC_SENDER')
  }

  const senderURL = event.senderFrame?.url
  if (!senderURL) throw new Error('FORBIDDEN_IPC_SENDER')
  try {
    const parsed = new URL(senderURL)
    const isMainFile =
      parsed.protocol === 'file:' &&
      parsed.pathname.toLowerCase().endsWith('/index.html')
    const isDevelopmentMain =
      (parsed.protocol === 'http:' ||
        parsed.protocol === 'https:') &&
      !parsed.pathname.toLowerCase().endsWith('/mascot.html')
    if (isMainFile || isDevelopmentMain) return
  } catch {
    // Fall through to the fixed public error below.
  }
  throw new Error('FORBIDDEN_IPC_SENDER')
}

function parseSettingsUpdate(input: unknown): SettingsUpdate {
  if (!isRecord(input)) throw new Error('INVALID_SETTINGS')
  const output: Record<string, unknown> = {}
  const stringKeys = [
    'apiKey', 'openaiApiKey', 'anthropicApiKey', 'geminiApiKey',
    'openaiModel', 'anthropicModel', 'geminiModel',
    'tavilyApiKey',
    'characterName',
    'model',
    'baseURL',
    'embeddingModel',
    'embeddingApiKey',
    'embeddingBaseURL',
    'gptSovitsWorkPath',
    'gptModelPath',
    'sovitsModelPath',
    'textLang',
    'genieTtsWorkPath',
    'onnxModelDir',
    'refAudioPath',
    'promptText',
    'promptLang',
    'voicePythonPath',
    'voiceModelPath',
    'voiceLanguage',
  ] as const
  const booleanKeys = [
    'companionEnabled', 'clearOpenaiApiKey', 'clearAnthropicApiKey', 'clearGeminiApiKey',
    'embeddingEnabled',
    'memoryEnabled',
    'ttsEnabled',
    'voiceProactivityEnabled',
    'voiceDoNotDisturb',
    'clearApiKey',
    'clearTavilyApiKey',
    'clearEmbeddingApiKey',
  ] as const

  for (const key of stringKeys) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue
    const value = input[key]
    const limit =
      key === 'promptText'
        ? MAX_PROMPT_LENGTH
        : MAX_SETTING_STRING_LENGTH
    if (typeof value !== 'string' || value.length > limit) {
      throw new Error('INVALID_SETTINGS')
    }
    output[key] = value
  }
  for (const key of booleanKeys) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue
    if (typeof input[key] !== 'boolean') {
      throw new Error('INVALID_SETTINGS')
    }
    output[key] = input[key]
  }

  for (
    const key of [
      'vectorWeight',
      'speedFactor',
      'voiceQuietHoursStart',
      'voiceQuietHoursEnd',
      'voiceSilenceMinutes',
    ] as const
  ) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue
    const value = input[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error('INVALID_SETTINGS')
    }
    output[key] = value
  }

  if (Object.prototype.hasOwnProperty.call(input, 'provider')) {
    if (!['custom', 'openai', 'anthropic', 'google'].includes(String(input.provider))) throw new Error('INVALID_SETTINGS')
    output.provider = input.provider
  }
  if (Object.prototype.hasOwnProperty.call(input, 'theme')) {
    if (input.theme !== 'light' && input.theme !== 'dark') {
      throw new Error('INVALID_SETTINGS')
    }
    output.theme = input.theme
  }
  if (Object.prototype.hasOwnProperty.call(input, 'ttsEngine')) {
    if (
      input.ttsEngine !== 'gpt-sovits' &&
      input.ttsEngine !== 'genie'
    ) {
      throw new Error('INVALID_SETTINGS')
    }
    output.ttsEngine = input.ttsEngine
  }
  if (Object.prototype.hasOwnProperty.call(input, 'voiceDevice')) {
    if (
      input.voiceDevice !== 'auto'
      && input.voiceDevice !== 'cpu'
      && input.voiceDevice !== 'cuda'
    ) {
      throw new Error('INVALID_SETTINGS')
    }
    output.voiceDevice = input.voiceDevice
  }
  if (Object.prototype.hasOwnProperty.call(input, 'voiceComputeType')) {
    if (
      input.voiceComputeType !== 'auto'
      && input.voiceComputeType !== 'int8'
      && input.voiceComputeType !== 'int8_float16'
      && input.voiceComputeType !== 'float16'
    ) {
      throw new Error('INVALID_SETTINGS')
    }
    output.voiceComputeType = input.voiceComputeType
  }

  return output as SettingsUpdate
}

function parseConnectionSettings(
  input: unknown,
): Record<string, unknown> {
  if (!isRecord(input)) throw new Error('INVALID_SETTINGS')
  const update = parseSettingsUpdate(input) as Record<string, unknown>
  return update
}

function parseService(
  service: unknown,
): 'chat' | 'tavily' | 'embedding' | 'tts' {
  if (
    service === 'chat' ||
    service === 'tavily' ||
    service === 'embedding' ||
    service === 'tts'
  ) {
    return service
  }
  throw new Error('INVALID_SERVICE')
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim()
    ? value.trim()
    : ''
}

function connectionFailure(
  error: unknown,
): { ok: false; message: string } {
  const candidate = error as {
    status?: unknown
    name?: unknown
    message?: unknown
  }
  const message =
    typeof candidate?.message === 'string'
      ? candidate.message
      : ''
  if (
    candidate?.status === 401 ||
    candidate?.status === 403 ||
    message.includes('401') ||
    message.includes('403')
  ) {
    return { ok: false, message: 'Key 无效' }
  }
  if (
    candidate?.status === 404 ||
    message.includes('404')
  ) {
    return {
      ok: false,
      message: '模型不存在或服务地址错误',
    }
  }
  if (
    candidate?.name === 'TimeoutError' ||
    /timeout|ETIMEDOUT|ECONNREFUSED|ENOTFOUND/i.test(message)
  ) {
    return {
      ok: false,
      message: '连接超时，请检查服务地址与网络',
    }
  }
  return {
    ok: false,
    message: '连接失败，请检查配置与服务状态',
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

async function viewSettings(settings: SettingsView): Promise<SettingsView> {
  if (!settings.companionEnabled) return settings
  const { resolveVoiceSettingsView } = await import('../voice/production-environment')
  return resolveVoiceSettingsView(settings)
}
