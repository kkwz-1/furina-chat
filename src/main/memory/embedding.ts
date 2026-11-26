/**
 * 向量嵌入模块
 *
 * 使用独立的 OpenAI 兼容客户端（baseURL / apiKey 可配置），
 * 支持 OpenAI、Ollama 或任何兼容的嵌入 API。
 * 所有错误都降级处理——失败返回空数组，不影响主流程。
 */

import OpenAI from 'openai'
import { loadSettings } from '../storage/settings'
import type { AppSettings } from '../../shared/types'

// ===== 缓存的嵌入客户端 =====

let cachedClient: OpenAI | null = null
let cachedKey = ''
let cachedURL = ''

export function resolveEmbeddingConfig(
  settings: Pick<
    AppSettings,
    'provider' | 'apiKey' | 'baseURL' | 'openaiApiKey' | 'embeddingApiKey' | 'embeddingBaseURL'
  >,
): { apiKey: string; baseURL: string } | null {
  let apiKey = (settings.embeddingApiKey ?? '').trim()
  let baseURL = (settings.embeddingBaseURL ?? '').trim()
  if (settings.provider === 'openai') {
    apiKey ||= (settings.openaiApiKey ?? '').trim()
    baseURL ||= 'https://api.openai.com/v1'
  } else if (settings.provider === 'custom') {
    apiKey ||= (settings.apiKey ?? '').trim()
    baseURL ||= (settings.baseURL ?? '').trim()
  }
  if (!apiKey || !baseURL) return null
  return { apiKey, baseURL }
}

export function getEmbeddingClient(
  settings: AppSettings = loadSettings(),
): OpenAI | null {
  if (!settings.embeddingEnabled) return null

  const resolved = resolveEmbeddingConfig(settings)
  if (!resolved) return null

  if (resolved.apiKey !== cachedKey || resolved.baseURL !== cachedURL || !cachedClient) {
    cachedClient = new OpenAI({
      apiKey: resolved.apiKey,
      baseURL: resolved.baseURL,
      timeout: 30000,
    })
    cachedKey = resolved.apiKey
    cachedURL = resolved.baseURL
  }
  return cachedClient
}

export function resetEmbeddingClient(): void {
  cachedClient = null
  cachedKey = ''
  cachedURL = ''
}

// ===== 批量嵌入计算 =====

/**
 * 计算一批文本的嵌入向量
 * 失败返回空数组（不抛异常），调用方降级到关键词模式
 */
export async function computeEmbeddings(
  texts: string[],
  signal?: AbortSignal,
  settings: AppSettings = loadSettings(),
): Promise<number[][]> {
  const client = getEmbeddingClient(settings)
  if (!client || texts.length === 0) return texts.map(() => [])

  const model = settings.embeddingModel || 'text-embedding-3-small'

  try {
    const response = await client.embeddings.create(
      {
        model,
        input: texts,
      },
      { signal },
    )

    // 按 index 排序，确保输出顺序与输入一致
    const sorted = [...response.data].sort((a, b) => a.index - b.index)
    return sorted.map((d) => d.embedding)
  } catch (err: unknown) {
    if (signal?.aborted) {
      const reason: unknown = signal.reason
      throw reason instanceof Error
        ? reason
        : new DOMException('cancelled', 'AbortError')
    }
    if (err instanceof Error && err.name === 'AbortError') throw err
    const msg = err instanceof Error ? err.message : String(err)
    // 温和降级：不打断用户，只记日志
    if (msg.includes('401') || msg.includes('403')) {
      console.warn('[Embedding] API Key 无效，嵌入功能已降级')
    } else if (msg.includes('404')) {
      console.warn(
        `[Embedding] 模型 "${model}" 不支持嵌入或端点不存在，已降级`,
      )
    } else {
      console.warn('[Embedding] 计算失败，已降级:', msg.slice(0, 100))
    }
    return texts.map(() => [])
  }
}

// ===== 余弦相似度（纯同步，无依赖） =====

let dimensionMismatchWarned = false

/**
 * 计算两个向量的余弦相似度
 * 维度不匹配 → 0；任一为空 → 0
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0) return 0
  if (a.length !== b.length) {
    // 嵌入模型可能已切换，维度不匹配意味着向量检索完全失效
    if (!dimensionMismatchWarned) {
      console.warn(`[Embedding] Dimension mismatch: query(${a.length}) vs fact(${b.length}). Vector search degraded.`)
      dimensionMismatchWarned = true
    }
    return 0
  }

  let dot = 0
  let magA = 0
  let magB = 0

  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    magA += a[i] * a[i]
    magB += b[i] * b[i]
  }

  const denom = Math.sqrt(magA) * Math.sqrt(magB)
  return denom === 0 ? 0 : dot / denom
}
