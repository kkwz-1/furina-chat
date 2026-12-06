import {
  app,
  ipcMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from 'electron'
import { join } from 'node:path'
import OpenAI from 'openai'
import { APP_DATA_DIR } from '../../shared/constants'
import type { SettingsUpdate } from '../../shared/settings'
import { IPC_CHANNELS, type McpServerConfig } from '../../shared/types'
import {
  loadResolvedSettings,
  loadSettingsView,
  saveSettings,
} from '../storage/settings'
import { getConversationRuntime } from './chat.ipc'
import { completeText, selectedModel } from '../agent/models'
import {
  HttpSpeechError,
  SpeechConfigError,
  resolveHttpSttConfig,
  resolveHttpTtsConfig,
  synthesizeHttpSpeech,
  transcribeHttpSpeech,
} from '../ai/http-speech'
import { resolveEmbeddingConfig } from '../memory/embedding'
import {
  testMcpServerConnection,
  validateMcpServerConfig,
} from '../agent/mcp-client'
import { isValidSkillId, listLocalSkills } from '../agent/skills'
import { isTrustedMainFrameSender } from './trust'

const MAX_SETTING_STRING_LENGTH = 32_768
const MAX_ENABLED_SKILL_IDS = 64
const MAX_MCP_SERVERS = 16

type MainWindowSource =
  | BrowserWindow
  | (() => BrowserWindow | null)

export function registerStorageIpc(
  mainWindowSource?: MainWindowSource,
): void {
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, (event) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    return loadSettingsView()
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET, (event, input: unknown) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    return saveSettings(parseSettingsUpdate(input))
  })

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
        ttsApiKey: nonEmptyString(supplied.ttsApiKey) || saved.ttsApiKey,
        sttApiKey: nonEmptyString(supplied.sttApiKey) || saved.sttApiKey,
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
          const resolved = resolveEmbeddingConfig(settings)
          if (!resolved) {
            const hasKey = Boolean(
              (settings.embeddingApiKey ?? '').trim() ||
                (settings.provider === 'openai' && (settings.openaiApiKey ?? '').trim()) ||
                (settings.provider === 'custom' && (settings.apiKey ?? '').trim()),
            )
            return {
              ok: false,
              message: hasKey ? '尚未配置嵌入 API 地址' : '尚未配置嵌入 API Key',
            }
          }

          const client = new OpenAI({
            apiKey: resolved.apiKey,
            baseURL: resolved.baseURL,
            timeout: 10_000,
          })
          const start = Date.now()
          await client.embeddings.create({
            model: settings.embeddingModel || 'text-embedding-3-small',
            input: '测试',
          })
          return {
            ok: true,
            message: `连接成功 (${Date.now() - start}ms)`,
          }
        }

        if (service === 'tts') {
          const config = resolveHttpTtsConfig(settings, { ignoreDisabled: true })
          if (!config) {
            const hasKey = Boolean(
              nonEmptyString(settings.ttsApiKey) ||
                (settings.provider === 'openai' && nonEmptyString(settings.openaiApiKey)) ||
                (settings.provider === 'custom' && nonEmptyString(settings.apiKey)),
            )
            return {
              ok: false,
              message: hasKey ? '尚未配置有效的 TTS API 地址' : '尚未配置 TTS API Key',
            }
          }

          const start = Date.now()
          await synthesizeHttpSpeech({ text: '你好', config, timeoutMs: 10_000 })
          return {
            ok: true,
            message: `连接成功 (${Date.now() - start}ms)`,
          }
        }

        if (service === 'stt') {
          const config = resolveHttpSttConfig(settings, { ignoreDisabled: true })
          if (!config) {
            const hasKey = Boolean(
              nonEmptyString(settings.sttApiKey) ||
                (settings.provider === 'openai' && nonEmptyString(settings.openaiApiKey)) ||
                (settings.provider === 'custom' && nonEmptyString(settings.apiKey)),
            )
            return {
              ok: false,
              message: hasKey ? '尚未配置有效的 STT API 地址' : '尚未配置 STT API Key',
            }
          }

          const start = Date.now()
          await transcribeHttpSpeech({
            audio: createSilentWavBuffer(100),
            mimeType: 'audio/wav',
            filename: 'test.wav',
            config,
            timeoutMs: 10_000,
          })
          return {
            ok: true,
            message: `连接成功 (${Date.now() - start}ms)`,
          }
        }

        return { ok: false, message: '不支持的测试服务' }
      } catch (error: unknown) {
        return connectionFailure(error)
      }
    },
  )

  ipcMain.handle(IPC_CHANNELS.HISTORY_LIST, (event) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    return getConversationRuntime().listSessions()
  })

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

  ipcMain.handle(IPC_CHANNELS.SKILLS_LIST, (event) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    return listLocalSkills(join(app.getPath('userData'), APP_DATA_DIR, 'skills'))
  })

  ipcMain.handle(IPC_CHANNELS.MCP_TEST_SERVER, async (event, input: unknown) => {
    assertTrustedMainRenderer(event, mainWindowSource)
    const validated = validateMcpServerConfig(input)
    if (!validated) {
      return {
        id: isRecord(input) && typeof input.id === 'string' ? input.id : '',
        name: isRecord(input) && typeof input.name === 'string' ? input.name : '',
        ok: false,
        toolCount: 0,
        error: 'MCP 服务配置无效。',
      }
    }
    return testMcpServerConnection(validated)
  })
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
      !parsed.pathname.toLowerCase().endsWith('/mascot.html') &&
      !parsed.pathname.toLowerCase().endsWith('/quickbar.html')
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
    'ttsBaseURL',
    'ttsModel',
    'ttsVoice',
    'ttsApiKey',
    'sttBaseURL',
    'sttModel',
    'sttApiKey',
  ] as const
  const booleanKeys = [
    'focusMode', 'clearOpenaiApiKey', 'clearAnthropicApiKey', 'clearGeminiApiKey',
    'embeddingEnabled',
    'memoryEnabled',
    'clearApiKey',
    'clearTavilyApiKey',
    'clearEmbeddingApiKey',
    'customSupportsVision',
    'ttsEnabled',
    'sttEnabled',
    'clearTtsApiKey',
    'clearSttApiKey',
    'workspaceContextEnabled',
  ] as const

  for (const key of stringKeys) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue
    const value = input[key]
    if (typeof value !== 'string' || value.length > MAX_SETTING_STRING_LENGTH) {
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

  if (Object.prototype.hasOwnProperty.call(input, 'vectorWeight')) {
    const value = input.vectorWeight
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error('INVALID_SETTINGS')
    }
    output.vectorWeight = value
  }

  if (Object.prototype.hasOwnProperty.call(input, 'customContextWindow')) {
    const value = input.customContextWindow
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 4_096 ||
      value > 2_000_000
    ) {
      throw new Error('INVALID_SETTINGS')
    }
    output.customContextWindow = value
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

  if (Object.prototype.hasOwnProperty.call(input, 'enabledSkillIds')) {
    const rawIds = input.enabledSkillIds
    if (!Array.isArray(rawIds) || rawIds.length > MAX_ENABLED_SKILL_IDS) {
      throw new Error('INVALID_SETTINGS')
    }
    const seen = new Set<string>()
    const validIds: string[] = []
    for (const id of rawIds) {
      if (typeof id !== 'string' || !isValidSkillId(id)) {
        throw new Error('INVALID_SETTINGS')
      }
      if (!seen.has(id)) {
        seen.add(id)
        validIds.push(id)
      }
    }
    output.enabledSkillIds = validIds
  }

  if (Object.prototype.hasOwnProperty.call(input, 'mcpServers')) {
    const rawServers = input.mcpServers
    if (!Array.isArray(rawServers) || rawServers.length > MAX_MCP_SERVERS) {
      throw new Error('INVALID_SETTINGS')
    }
    const validatedServers: McpServerConfig[] = []
    const seenServerIds = new Set<string>()
    for (const entry of rawServers) {
      const validated = validateMcpServerConfig(entry)
      if (!validated) {
        throw new Error('INVALID_SETTINGS')
      }
      const normalizedId = validated.id.toLowerCase()
      if (seenServerIds.has(normalizedId)) {
        throw new Error('INVALID_SETTINGS')
      }
      seenServerIds.add(normalizedId)
      validatedServers.push(validated)
    }
    output.mcpServers = validatedServers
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
): 'chat' | 'tavily' | 'embedding' | 'tts' | 'stt' {
  if (
    service === 'chat' ||
    service === 'tavily' ||
    service === 'embedding' ||
    service === 'tts' ||
    service === 'stt'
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
  if (error instanceof SpeechConfigError) {
    return { ok: false, message: '尚未配置有效的语音服务地址' }
  }
  if (error instanceof HttpSpeechError) {
    if (error.code === 'INVALID_KEY') {
      return { ok: false, message: 'Key 无效' }
    }
    if (error.code === 'TIMEOUT') {
      return { ok: false, message: '连接超时，请检查服务地址与网络' }
    }
    if (error.status === 404) {
      return { ok: false, message: '模型不存在或服务地址错误' }
    }
  }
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

function createSilentWavBuffer(durationMs: number): Uint8Array {
  const sampleRate = 16_000
  const channels = 1
  const bitsPerSample = 16
  const sampleCount = Math.max(1, Math.round((sampleRate * durationMs) / 1000))
  const dataBytes = sampleCount * channels * (bitsPerSample / 8)
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)

  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * (bitsPerSample / 8), true)
  view.setUint16(32, channels * (bitsPerSample / 8), true)
  view.setUint16(34, bitsPerSample, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataBytes, true)

  return new Uint8Array(buffer)
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i))
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
