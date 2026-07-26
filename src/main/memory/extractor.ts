import { loadSettings } from '../storage/settings'
import { getOrCreateClient } from '../ai/client'
import { upsertFacts } from './store'
import { computeEmbeddings } from './embedding'
import { cleanJsonResponse } from '../utils/text'
import type { MemoryFact } from './types'

/**
 * 从对话中异步提取用户记忆
 * 非阻塞，失败不影响主流程
 */
export async function extractFacts(
  messages: Array<{ role: string; content: string }>,
): Promise<MemoryFact[]> {
  const settings = loadSettings()
  if (!settings.apiKey) return []

  const recent = messages.slice(-8)
  const client = getOrCreateClient()

  // 快速检查：跳过只有短消息的对话
  const totalText = recent
    .map((m) => m.content)
    .join('')
    .trim()
  if (totalText.length < 30) return []

  const prompt = `从对话中提取关于"用户"的可长期记忆的事实。

规则：
1. 只提取关于用户的（不是关于AI的）
2. 每条事实简短（≤20字），例如"用户喜欢吃火锅""用户是程序员"
3. 不提取临时性信息（"用户今天有点困"）
4. category: identity/preference/habit/relationship/event/opinion/goal/other
5. importance: 1-10，越高越重要、越持久
6. 无值得记忆的内容时返回 []

返回纯 JSON 数组：
[{"content":"...","category":"...","importance":7,"source":"..."}]

对话：
${recent.map((m) => `${m.role === 'user' ? '用户' : 'AI'}: ${m.content}`).join('\n')}`

  try {
    const response = await client.chat.completions.create({
      model: settings.model,
      messages: [
        {
          role: 'system',
          content: '你是记忆提取器。只返回纯 JSON 数组，不要其他内容。',
        },
        { role: 'user', content: prompt },
      ],
      temperature: 0.3,
      max_tokens: 1024,
    })

    const text = response.choices[0]?.message?.content?.trim() || '[]'
    const items = JSON.parse(cleanJsonResponse(text)) as Array<{
      content: string
      category: string
      importance: number
      source: string
    }>

    // 过滤 + 规范化
    const valid = items.filter(
      (item) =>
        item.content &&
        item.content.length >= 2 &&
        item.content.length <= 40,
    )

    if (valid.length === 0) return []

    // 计算嵌入向量（如果启用了语义记忆）
    let embeddings: number[][] = []
    if (settings.embeddingEnabled) {
      const contents = valid.map((item) => item.content)
      embeddings = await computeEmbeddings(contents)
    }

    // 批量写入（一次文件 I/O）
    const facts = upsertFacts(
      valid.map((item, i) => ({
        content: item.content.slice(0, 40),
        category: isValidCategory(item.category)
          ? item.category
          : 'other',
        importance: clamp(item.importance || 5, 1, 10),
        source: item.source || '',
        embedding:
          embeddings[i] && embeddings[i].length > 0
            ? embeddings[i]
            : undefined,
      })),
    )

    return facts
  } catch (err: any) {
    // 区分真正的错误和空结果
    if (
      err instanceof SyntaxError ||
      err?.message?.includes('JSON')
    ) {
      console.warn(
        '[Memory] JSON parse failed (model may have returned non-JSON)',
      )
    } else {
      console.error(
        '[Memory] Extraction failed:',
        err?.message || err,
      )
    }
    return []
  }
}

// ===== 工具函数 =====

const VALID_CATEGORIES = new Set([
  'identity',
  'preference',
  'habit',
  'relationship',
  'event',
  'opinion',
  'goal',
  'other',
])

function isValidCategory(
  c: string,
): c is MemoryFact['category'] {
  return VALID_CATEGORIES.has(c)
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
