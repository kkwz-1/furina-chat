import { loadSettings } from '../storage/settings'
import { completeText, selectedModel } from '../agent/models'
import { cleanJsonResponse } from '../utils/text'
import { computeEmbeddings } from './embedding'
import {
  getExtractionState,
  recordExtractionAttempt,
  upsertFacts,
  type IncomingMemoryFact,
} from './store'
import type { MemoryFact } from './types'

const MIN_NEW_USER_TURNS = 5
const MIN_ATTEMPT_INTERVAL_MS = 2 * 60 * 1_000

export interface MemoryExtractionMessage {
  id?: string
  role: string
  content: string
}

export interface MemoryExtractionSettings {
  memoryEnabled?: boolean
  apiKey: string
  model: string
  embeddingEnabled: boolean
}

export interface ExtractedCharacterDelta {
  mood?: string
  relationshipDelta?: number
}

export interface MemoryExtractionResult {
  facts: MemoryFact[]
  characterDelta?: ExtractedCharacterDelta
}

export interface MemoryExtractorDependencies {
  getSettings(): MemoryExtractionSettings
  getExtractionState(): {
    lastAttemptAt: number
    lastMessageCount: number
    lastMessageMarker?: string | null
  }
  recordExtractionAttempt(
    messageCount: number,
    messageMarker?: string,
  ): void
  generate(
    prompt: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<string>
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>
  upsertFacts(facts: IncomingMemoryFact[]): MemoryFact[]
  onCharacterDelta?: (delta: ExtractedCharacterDelta) => void
  now?: () => number
}

export interface MemoryExtractor {
  extractFacts(
    messages: MemoryExtractionMessage[],
    signal?: AbortSignal,
  ): Promise<MemoryFact[]>
  extractBatch(
    messages: MemoryExtractionMessage[],
    signal?: AbortSignal,
  ): Promise<MemoryExtractionResult>
}

/**
 * Extraction attempts are gated before the model seam. Recording the attempt
 * before generation ensures empty and failed extractions are throttled too.
 */
export function createMemoryExtractor(
  dependencies: MemoryExtractorDependencies,
): MemoryExtractor {
  const now = dependencies.now ?? Date.now

  async function extractBatch(
    messages: MemoryExtractionMessage[],
    signal?: AbortSignal,
  ): Promise<MemoryExtractionResult> {
    const settings = dependencies.getSettings()
    if (settings.memoryEnabled === false || !settings.apiKey) {
      return { facts: [] }
    }

    const userMessages = messages.filter(({ role }) => role === 'user')
    const state = dependencies.getExtractionState()
    const newTurns = countNewUserTurns(userMessages, state)
    if (newTurns < MIN_NEW_USER_TURNS) return { facts: [] }
    if (
      state.lastAttemptAt > 0 &&
      now() - state.lastAttemptAt < MIN_ATTEMPT_INTERVAL_MS
    ) {
      return { facts: [] }
    }

    const recent = messages.slice(-12)
    const totalText = recent
      .map(({ content }) => content)
      .join('')
      .trim()
    if (totalText.length < 30) return { facts: [] }

    throwIfAborted(signal)
    const lastUserMessage = userMessages.at(-1)
    dependencies.recordExtractionAttempt(
      userMessages.length,
      lastUserMessage?.id,
    )

    try {
      const responseText = await dependencies.generate(
        buildPrompt(recent),
        settings.model,
        signal,
      )
      throwIfAborted(signal)
      const parsed = JSON.parse(cleanJsonResponse(responseText)) as unknown
      const { rawFacts, characterDelta } = parseExtractionPayload(parsed)

      const valid = rawFacts
        .map(normalizeGeneratedFact)
        .filter(
          (fact): fact is Omit<IncomingMemoryFact, 'embedding'> =>
            fact !== null,
        )

      let upserted: MemoryFact[] = []
      if (valid.length > 0) {
        let embeddings: number[][] = []
        if (settings.embeddingEnabled) {
          embeddings = await dependencies.embed(
            valid.map(({ content }) => content),
            signal,
          )
          throwIfAborted(signal)
        }

        upserted = dependencies.upsertFacts(
          valid.map((fact, index) => ({
            ...fact,
            embedding: embeddings[index]?.length
              ? embeddings[index]
              : undefined,
          })),
        )
      }

      if (characterDelta) {
        dependencies.onCharacterDelta?.(characterDelta)
      }

      return { facts: upserted, characterDelta }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        throw asAbortError(signal?.reason ?? error)
      }
      if (
        error instanceof SyntaxError ||
        (error instanceof Error && error.message.includes('JSON'))
      ) {
        console.warn('[Memory] Model returned invalid JSON')
      } else {
        console.error('[Memory] Extraction failed')
      }
      return { facts: [] }
    }
  }

  return {
    extractBatch,
    async extractFacts(messages, signal) {
      const result = await extractBatch(messages, signal)
      return result.facts
    },
  }
}

const defaultExtractor = createMemoryExtractor({
  getSettings: () => { const settings = loadSettings(); return { ...settings, apiKey: selectedModel(settings).key } },
  getExtractionState,
  recordExtractionAttempt,
  generate: (prompt, _model, signal) => completeText(loadSettings(), '你是个人长期记忆与角色状态提取器。只返回 JSON 对象。', prompt, signal),
  embed: computeEmbeddings,
  upsertFacts,
})

export async function extractFacts(
  messages: MemoryExtractionMessage[],
  signal?: AbortSignal,
): Promise<MemoryFact[]> {
  return defaultExtractor.extractFacts(messages, signal)
}

function countNewUserTurns(
  userMessages: MemoryExtractionMessage[],
  state: {
    lastMessageCount: number
    lastMessageMarker?: string | null
  },
): number {
  if (state.lastMessageMarker) {
    const markerIndex = userMessages.findIndex(
      ({ id }) => id === state.lastMessageMarker,
    )
    // A missing marker means a new or truncated session; all visible turns are
    // new relative to the previous extraction position.
    return markerIndex === -1
      ? userMessages.length
      : userMessages.length - markerIndex - 1
  }
  return Math.max(0, userMessages.length - state.lastMessageCount)
}

function buildPrompt(messages: MemoryExtractionMessage[]): string {
  const conversation = messages
    .map(
      ({ role, content }) =>
        `${role === 'user' ? '用户' : '角色'}：${content}`,
    )
    .join('\n')
  return `从以下对话中提取值得长期保存的【个人用户事实】与【共同经历】，并可选给出角色情绪与关系变化。
规则：
1. 只提取与用户本人或双方关系相关的长期信息（kind 只能是 user_fact 或 shared_episode）。
2. 明确排除所有代码仓库、项目与技术实现细节：不要提取文件路径、目录结构、依赖包、构建或测试命令、代码架构、Git 分支/提交记录、接口字段、临时报错日志或项目约定（这些属于工作区上下文 Workspace Context，绝不写入个人长期记忆）。
3. user_fact 只描述用户本人；shared_episode 描述用户与角色共同完成、约定或经历的具体生活/情感事件。
4. user_fact 不超过 40 个字符，shared_episode 不超过 80 个字符。
5. 不提取只在当下有效的临时信息。
6. category 只能是 identity/preference/habit/relationship/event/opinion/goal/other；importance 是 1 到 10 的整数。
7. characterDelta 可选，字段仅限 mood(composed/playful/warm/concerned/pensive) 和 relationshipDelta(-1/0/1)；只在明显影响双方关系的共同经历中调整 relationshipDelta，否则为 0；不要输出任何身份字段。
8. 没有值得记忆的个人内容时，facts 返回 []。

只返回 JSON 对象，例如：
{"facts":[{"kind":"user_fact","content":"用户喜欢咖啡","category":"preference","importance":7,"source":"用户说喜欢咖啡"},{"kind":"shared_episode","content":"我们一起完成了首次语音测试","category":"event","importance":8,"source":"一起测试语音"}],"characterDelta":{"mood":"warm","relationshipDelta":0}}

对话：
${conversation}`
}

function parseExtractionPayload(parsed: unknown): {
  rawFacts: unknown[]
  characterDelta?: ExtractedCharacterDelta
} {
  if (Array.isArray(parsed)) {
    return { rawFacts: parsed }
  }
  if (!isRecord(parsed)) {
    return { rawFacts: [] }
  }
  const rawFacts = Array.isArray(parsed.facts) ? parsed.facts : []
  const characterDelta = normalizeCharacterDelta(parsed.characterDelta)
  return { rawFacts, characterDelta }
}

function normalizeCharacterDelta(
  value: unknown,
): ExtractedCharacterDelta | undefined {
  if (!isRecord(value)) return undefined
  const delta: ExtractedCharacterDelta = {}
  if (typeof value.mood === 'string' && VALID_MOODS.has(value.mood)) {
    delta.mood = value.mood
  }
  if (
    typeof value.relationshipDelta === 'number' &&
    Number.isFinite(value.relationshipDelta)
  ) {
    delta.relationshipDelta = clamp(Math.trunc(value.relationshipDelta), -1, 1)
  }
  if (delta.mood === undefined && delta.relationshipDelta === undefined) {
    return undefined
  }
  return delta
}

function normalizeGeneratedFact(
  value: unknown,
): Omit<IncomingMemoryFact, 'embedding'> | null {
  if (
    !isRecord(value) ||
    typeof value.content !== 'string' ||
    value.content.trim().length < 2
  ) {
    return null
  }
  const kind =
    value.kind === 'shared_episode' ? 'shared_episode' : 'user_fact'
  const content = value.content
    .trim()
    .slice(0, kind === 'shared_episode' ? 80 : 40)
  const category = isValidCategory(value.category)
    ? value.category
    : 'other'
  const numericImportance =
    typeof value.importance === 'number' &&
    Number.isFinite(value.importance)
      ? value.importance
      : 5
  return {
    kind,
    content,
    category,
    importance: clamp(Math.round(numericImportance), 1, 10),
    source:
      typeof value.source === 'string'
        ? value.source.trim().slice(0, 200)
        : '',
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isValidCategory(
  value: unknown,
): value is MemoryFact['category'] {
  return (
    typeof value === 'string' &&
    VALID_CATEGORIES.has(value as MemoryFact['category'])
  )
}

const VALID_CATEGORIES = new Set<MemoryFact['category']>([
  'identity',
  'preference',
  'habit',
  'relationship',
  'event',
  'opinion',
  'goal',
  'other',
])

const VALID_MOODS = new Set<string>([
  'composed',
  'playful',
  'warm',
  'concerned',
  'pensive',
])

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value))
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw asAbortError(signal.reason)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function asAbortError(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  const error = new Error('The operation was aborted', { cause: reason })
  error.name = 'AbortError'
  return error
}
