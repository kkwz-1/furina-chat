import { loadSettings } from '../storage/settings'
import { computeEmbeddings, cosineSimilarity } from './embedding'
import { getAllFacts, markRetrieved } from './store'
import type { MemoryFact } from './types'

const MIN_KEYWORD_SCORE = 6
const MIN_COSINE_SIMILARITY = 0.35

export interface MemoryRetrievalSettings {
  memoryEnabled?: boolean
  embeddingEnabled: boolean
  vectorWeight: number
}

export interface MemoryRetrieverDependencies {
  getFacts(): MemoryFact[]
  markRetrieved(factIds: string[]): void
  getSettings(): MemoryRetrievalSettings
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>
  now?: () => number
}

export interface MemoryRetriever {
  retrieveRelevantFacts(
    currentMessage: string,
    recentMessages: Array<{ role: string; content: string }>,
    limit?: number,
    signal?: AbortSignal,
  ): Promise<MemoryFact[]>
}

/**
 * Relevance eligibility is decided only by direct keyword evidence or vector
 * similarity. Importance and freshness can reorder eligible facts, but can
 * never make an unrelated fact eligible.
 */
export function createMemoryRetriever(
  dependencies: MemoryRetrieverDependencies,
): MemoryRetriever {
  const now = dependencies.now ?? Date.now

  return {
    async retrieveRelevantFacts(
      currentMessage,
      recentMessages,
      limit = 8,
      signal,
    ) {
      const settings = dependencies.getSettings()
      if (settings.memoryEnabled === false) return []

      const facts = dependencies.getFacts()
      if (facts.length === 0 || limit <= 0) return []

      const context = [
        currentMessage,
        ...recentMessages.slice(-5).map(({ content }) => content),
      ].join(' ')
      const keywords = extractKeywords(context)
      const hasStoredEmbeddings = facts.some(
        ({ embedding }) => Boolean(embedding?.length),
      )
      const vectorsRequested =
        settings.embeddingEnabled && hasStoredEmbeddings

      let queryEmbedding: number[] = []
      if (vectorsRequested) {
        throwIfAborted(signal)
        const vectors = await dependencies.embed([context], signal)
        throwIfAborted(signal)
        queryEmbedding = vectors[0] ?? []
      }
      const vectorsAvailable =
        vectorsRequested && queryEmbedding.length > 0
      const vectorWeight = clamp(settings.vectorWeight ?? 0.7, 0, 1)

      const evidence = facts.map((fact) => {
        const rawKeywordScore = keywordScore(fact, keywords)
        const vectorScore =
          vectorsAvailable && fact.embedding?.length
            ? cosineSimilarity(queryEmbedding, fact.embedding)
            : 0
        return { fact, rawKeywordScore, vectorScore }
      })
      const eligible = evidence.filter(
        ({ rawKeywordScore, vectorScore }) =>
          rawKeywordScore >= MIN_KEYWORD_SCORE ||
          vectorScore >= MIN_COSINE_SIMILARITY,
      )
      if (eligible.length === 0) return []

      const maxKeywordScore = Math.max(
        1,
        ...eligible.map(({ rawKeywordScore }) => rawKeywordScore),
      )
      const timestamp = now()
      const ranked = eligible.map(
        ({ fact, rawKeywordScore, vectorScore }) => {
          const normalizedKeyword = rawKeywordScore / maxKeywordScore
          const relevance = vectorsAvailable
            ? vectorWeight * Math.max(0, vectorScore) +
              (1 - vectorWeight) * normalizedKeyword
            : normalizedKeyword
          const ageDays =
            (timestamp - fact.createdAt) / (24 * 60 * 60 * 1_000)
          const freshnessBonus =
            ageDays < 1
              ? 0.15
              : ageDays < 7
                ? 0.1
                : ageDays < 30
                  ? 0.05
                  : 0
          const orderingBonus =
            fact.importance / 30 +
            freshnessBonus +
            Math.min(fact.retrieveCount, 10) / 100
          return { fact, score: relevance + orderingBonus }
        },
      )

      const selected = ranked
        .sort((left, right) => right.score - left.score)
        .slice(0, limit)
        .map(({ fact }) => fact)
      if (selected.length > 0) {
        dependencies.markRetrieved(selected.map(({ id }) => id))
      }
      return selected
    },
  }
}

const defaultRetriever = createMemoryRetriever({
  getFacts: getAllFacts,
  markRetrieved,
  getSettings: loadSettings,
  embed: computeEmbeddings,
})

export async function retrieveRelevantFacts(
  currentMessage: string,
  recentMessages: Array<{ role: string; content: string }>,
  limit = 8,
  signal?: AbortSignal,
): Promise<MemoryFact[]> {
  return defaultRetriever.retrieveRelevantFacts(
    currentMessage,
    recentMessages,
    limit,
    signal,
  )
}

function keywordScore(fact: MemoryFact, keywords: readonly string[]): number {
  const content = fact.content.toLocaleLowerCase()
  let score = 0
  for (const keyword of keywords) {
    if (content.includes(keyword)) {
      score += 6
      if (
        keyword.length >= 2 &&
        content.length - keyword.length <= 3
      ) {
        score += 4
      }
    }
  }
  return score
}

function extractKeywords(text: string): string[] {
  const keywords = new Set<string>()
  const segments =
    text
      .normalize('NFKC')
      .toLocaleLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []

  for (const segment of segments) {
    if (segment.length < 2 || STOP_WORDS.has(segment)) continue
    keywords.add(segment)
    if (/[\p{Script=Han}]/u.test(segment) && segment.length >= 3) {
      for (let index = 0; index <= segment.length - 2; index++) {
        const pair = segment.slice(index, index + 2)
        if (!STOP_WORDS.has(pair)) keywords.add(pair)
      }
    }
  }
  return [...keywords]
}

const STOP_WORDS = new Set([
  '这个',
  '那个',
  '什么',
  '怎么',
  '为什么',
  '可以',
  '已经',
  '还是',
  '因为',
  '所以',
  '但是',
  '然后',
  '如果',
  '就是',
  '没有',
  '不是',
  '知道',
  '觉得',
  '可能',
  '应该',
  '现在',
  '今天',
  '我们',
  '你们',
  '他们',
  '自己',
])

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value))
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return
  if (signal.reason instanceof Error) throw signal.reason
  const error = new Error('The operation was aborted', {
    cause: signal.reason,
  })
  error.name = 'AbortError'
  throw error
}
