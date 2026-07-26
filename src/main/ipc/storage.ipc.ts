import { ipcMain } from 'electron'
import OpenAI from 'openai'
import { IPC_CHANNELS } from '../../shared/types'
import { loadSettings, saveSettings } from '../storage/settings'
import { listSessions, loadSession, deleteSession } from '../storage/history'
import { getAllFacts, deleteFact } from '../memory'
import { checkGenieServerHealth } from '../ai/genie-tts'
import { checkGptSovitsHealth } from '../ai/gpt-sovits-tts'
import { getSessionId, newSession, setConversationSession } from './chat.ipc'

export function registerStorageIpc(): void {
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, () => {
    return loadSettings()
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET, (_event, settings: Record<string, unknown>) => {
    return saveSettings(settings as any)
  })

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_TEST_CONNECTION,
    async (_event, s: Record<string, unknown>, service: string) => {
      // 单服务测试：'chat' | 'tavily' | 'embedding'
      try {
        if (service === 'chat') {
          const key = (s.apiKey || '') as string
          const url = (s.baseURL || 'https://api.deepseek.com/v1') as string
          const model = (s.model || 'deepseek-v4-pro') as string
          if (!key) return { ok: false, message: '未填写 API Key' }

          const client = new OpenAI({ apiKey: key, baseURL: url, timeout: 10000 })
          const start = Date.now()
          await client.chat.completions.create({
            model, messages: [{ role: 'user' as const, content: 'hi' }],
            max_tokens: 1, temperature: 0,
          })
          return { ok: true, message: `连接成功 (${Date.now() - start}ms)` }
        }

        if (service === 'tavily') {
          const tavilyKey = (s.tavilyApiKey || '') as string
          if (!tavilyKey) return { ok: false, message: '未填写 Tavily API Key' }

          const start = Date.now()
          const res = await fetch('https://api.tavily.com/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tavilyKey}` },
            body: JSON.stringify({ query: 'test', max_results: 1, search_depth: 'basic' }),
            signal: AbortSignal.timeout(8000),
          })
          if (res.ok) return { ok: true, message: `连接成功 (${Date.now() - start}ms)` }
          if (res.status === 401 || res.status === 403) return { ok: false, message: 'Key 无效' }
          return { ok: false, message: `HTTP ${res.status}` }
        }

        if (service === 'embedding') {
          const embKey = ((s.embeddingApiKey || s.apiKey || '') as string)
          const embURL = ((s.embeddingBaseURL || s.baseURL || '') as string)
          const embModel = ((s.embeddingModel || 'text-embedding-3-small') as string)
          if (!embKey) return { ok: false, message: '未填写嵌入 API Key' }
          if (!embURL) return { ok: false, message: '未填写嵌入 API 地址' }

          const embClient = new OpenAI({ apiKey: embKey, baseURL: embURL, timeout: 10000 })
          const start = Date.now()
          await embClient.embeddings.create({ model: embModel, input: '测试' })
          return { ok: true, message: `连接成功 (${Date.now() - start}ms)` }
        }

        if (service === 'tts') {
          const start = Date.now()
          const engine = (s.ttsEngine || 'gpt-sovits') as string
          // 优先测试用户配置的引擎
          if (engine === 'genie') {
            if (await checkGenieServerHealth()) return { ok: true, message: `Genie-TTS 连接成功 (${Date.now() - start}ms)` }
            if (await checkGptSovitsHealth()) return { ok: true, message: `GPT-SoVITS 连接成功 (${Date.now() - start}ms)` }
          } else {
            if (await checkGptSovitsHealth()) return { ok: true, message: `GPT-SoVITS 连接成功 (${Date.now() - start}ms)` }
            if (await checkGenieServerHealth()) return { ok: true, message: `Genie-TTS 连接成功 (${Date.now() - start}ms)` }
          }
          return { ok: false, message: '无法连接 TTS 服务' }
        }

        return { ok: false, message: '未知服务类型' }
      } catch (err: any) {
        const msg = err?.message || String(err)
        if (err?.status === 401 || msg.includes('401')) return { ok: false, message: 'Key 无效' }
        if (err?.status === 404 || msg.includes('404')) return { ok: false, message: '模型不存在或端点错误' }
        if (msg.includes('timeout') || msg.includes('ETIMEDOUT') || msg.includes('ECONNREFUSED') || msg.includes('ENOTFOUND') || err?.name === 'TimeoutError')
          return { ok: false, message: '连接超时，请检查地址' }
        return { ok: false, message: msg.slice(0, 100) }
      }
    },
  )

  ipcMain.handle(IPC_CHANNELS.HISTORY_LIST, () => {
    return listSessions()
  })

  ipcMain.handle(IPC_CHANNELS.HISTORY_LOAD, (_event, id: string) => {
    const data = loadSession(id)
    if (data) {
      setConversationSession(id, data.messages)
    }
    return data
  })

  ipcMain.handle(IPC_CHANNELS.HISTORY_DELETE, (_event, id: string) => {
    const result = deleteSession(id)
    if (result && id === getSessionId()) {
      newSession()
    }
    return result
  })

  ipcMain.handle(IPC_CHANNELS.MEMORY_LIST, () => {
    return getAllFacts()
  })

  ipcMain.handle(IPC_CHANNELS.MEMORY_DELETE, (_event, id: string) => {
    return deleteFact(id)
  })
}
