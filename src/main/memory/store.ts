import electron from 'electron'
const { app } = electron
import * as fs from 'node:fs'
import * as path from 'node:path'
import { APP_DATA_DIR } from '../../shared/constants'
import type {
  MemoryExtractionState,
  MemoryFact,
  MemoryStore as MemoryStoreDocument,
} from './types'

const MEMORY_FILE = 'memory.json'
const MAX_FACTS = 500
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024

export interface IncomingMemoryFact {
  kind: MemoryFact['kind']
  content: string
  category: MemoryFact['category']
  importance: number
  source: string
  embedding?: number[]
}

export interface MemoryStoreModule {
  upsertFacts(incoming: IncomingMemoryFact[]): MemoryFact[]
  markRetrieved(factIds: string[]): void
  getAllFacts(): MemoryFact[]
  getLastExtractedAt(): number
  getExtractionState(): MemoryExtractionState
  recordExtractionAttempt(messageCount: number, messageMarker?: string): void
  deleteFact(id: string): boolean
  clearAll(): void
}

export interface MemoryStoreOptions {
  filePath: string
  now?: () => number
  createId?: () => string
}

/**
 * File-backed memory module. The file path, clock and ID adapter form the seam
 * used by both production and tests; migration, corruption recovery, pruning
 * and atomic writes remain hidden inside the module.
 */
export function createMemoryStore(
  options: MemoryStoreOptions,
): MemoryStoreModule {
  const now = options.now ?? Date.now
  const createId =
    options.createId ??
    (() => `mem_${now()}_${Math.random().toString(36).slice(2, 8)}`)
  let readFailure = false

  function emptyDocument(): MemoryStoreDocument {
    return {
      version: 4,
      facts: [],
      lastExtractedAt: 0,
      lastExtractionAttemptAt: 0,
      lastExtractionMessageCount: 0,
      lastExtractionMessageMarker: null,
    }
  }

  function load(): MemoryStoreDocument {
    if (!fs.existsSync(options.filePath)) {
      readFailure = false
      return emptyDocument()
    }

    let rawText: string
    try {
      const stat = fs.statSync(options.filePath)
      if (stat.size > MAX_FILE_SIZE_BYTES) {
        preserveCorruptedFile(options.filePath, now())
        readFailure = false
        return emptyDocument()
      }
      rawText = fs.readFileSync(options.filePath, 'utf8')
    } catch (error) {
      console.error('[MemoryStore] Failed to read memory file:', error)
      readFailure = true
      return emptyDocument()
    }

    try {
      const raw = JSON.parse(rawText) as unknown
      const migrated = migrateDocument(raw)
      if (!migrated) throw new Error('Invalid memory store structure')
      readFailure = false
      return migrated
    } catch {
      try {
        preserveCorruptedFile(options.filePath, now())
        readFailure = false
      } catch (error) {
        console.error(
          '[MemoryStore] Failed to preserve corrupted memory file:',
          error,
        )
        readFailure = true
      }
      return emptyDocument()
    }
  }

  function save(document: MemoryStoreDocument): void {
    if (readFailure) {
      console.warn(
        '[MemoryStore] Skipped save because the existing file could not be read',
      )
      return
    }
    const directory = path.dirname(options.filePath)
    fs.mkdirSync(directory, { recursive: true })
    const temporaryPath = `${options.filePath}.tmp`
    fs.writeFileSync(
      temporaryPath,
      JSON.stringify(document, null, 2),
      'utf8',
    )
    fs.renameSync(temporaryPath, options.filePath)
  }

  return {
    upsertFacts(incoming) {
      if (incoming.length === 0) return []
      const document = load()
      const timestamp = now()
      const results: MemoryFact[] = []

      for (const item of incoming) {
        const existing = document.facts.find(
          (fact) =>
            fact.kind === item.kind && fact.content === item.content,
        )
        if (existing) {
          existing.importance = Math.max(
            existing.importance,
            clamp(item.importance, 1, 10),
          )
          existing.source = item.source || existing.source
          existing.kind = item.kind
          existing.category = item.category
          if (item.embedding?.length) {
            existing.embedding = [...item.embedding]
          }
          results.push(existing)
          continue
        }

        const fact: MemoryFact = {
          id: createId(),
          kind: item.kind,
          content: item.content,
          category: item.category,
          importance: clamp(item.importance, 1, 10),
          createdAt: timestamp,
          lastRetrievedAt: 0,
          retrieveCount: 0,
          source: item.source,
          embedding: item.embedding?.length
            ? [...item.embedding]
            : undefined,
        }
        document.facts.push(fact)
        results.push(fact)
      }

      document.lastExtractedAt = timestamp
      pruneIfNeeded(document)
      save(document)
      return results
    },

    markRetrieved(factIds) {
      if (factIds.length === 0) return
      const document = load()
      const ids = new Set(factIds)
      const timestamp = now()
      let changed = false
      for (const fact of document.facts) {
        if (!ids.has(fact.id)) continue
        fact.lastRetrievedAt = timestamp
        fact.retrieveCount++
        changed = true
      }
      if (changed) save(document)
    },

    getAllFacts() {
      return load().facts
    },

    getLastExtractedAt() {
      const document = load()
      return Math.max(
        document.lastExtractedAt,
        document.lastExtractionAttemptAt,
      )
    },

    getExtractionState() {
      const document = load()
      return {
        lastAttemptAt: document.lastExtractionAttemptAt,
        lastMessageCount: document.lastExtractionMessageCount,
        lastMessageMarker: document.lastExtractionMessageMarker,
      }
    },

    recordExtractionAttempt(messageCount, messageMarker) {
      const document = load()
      document.lastExtractionAttemptAt = now()
      document.lastExtractionMessageCount = Math.max(
        0,
        Math.floor(messageCount),
      )
      document.lastExtractionMessageMarker = messageMarker || null
      save(document)
    },

    deleteFact(id) {
      const document = load()
      const index = document.facts.findIndex((fact) => fact.id === id)
      if (index === -1) return false
      document.facts.splice(index, 1)
      save(document)
      return true
    },

    clearAll() {
      save(emptyDocument())
    },
  }
}

function migrateDocument(raw: unknown): MemoryStoreDocument | null {
  if (!isRecord(raw) || !Array.isArray(raw.facts)) return null
  const version = raw.version === undefined ? 1 : raw.version
  if (
    typeof version !== 'number' ||
    ![1, 2, 3, 4].includes(version)
  ) {
    return null
  }

  const normalizedFacts = raw.facts.map(normalizeFact)
  if (normalizedFacts.some((fact) => fact === null)) return null
  const facts = normalizedFacts as MemoryFact[]
  return {
    version: 4,
    facts,
    lastExtractedAt: nonNegativeNumber(raw.lastExtractedAt),
    lastExtractionAttemptAt: nonNegativeNumber(
      raw.lastExtractionAttemptAt,
    ),
    lastExtractionMessageCount: nonNegativeNumber(
      raw.lastExtractionMessageCount,
    ),
    lastExtractionMessageMarker:
      typeof raw.lastExtractionMessageMarker === 'string'
        ? raw.lastExtractionMessageMarker
        : null,
  }
}

function normalizeFact(value: unknown): MemoryFact | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.content !== 'string' ||
    !isMemoryCategory(value.category)
  ) {
    return null
  }
  return {
    id: value.id,
    kind: isMemoryKind(value.kind) ? value.kind : 'user_fact',
    content: value.content,
    category: value.category,
    importance: clamp(numberOr(value.importance, 5), 1, 10),
    createdAt: nonNegativeNumber(value.createdAt),
    lastRetrievedAt: nonNegativeNumber(value.lastRetrievedAt),
    retrieveCount: nonNegativeNumber(value.retrieveCount),
    source: typeof value.source === 'string' ? value.source : '',
    embedding: isFiniteNumberArray(value.embedding)
      ? [...value.embedding]
      : undefined,
  }
}

function isFiniteNumberArray(value: unknown): value is number[] {
  return (
    Array.isArray(value)
    && value.every(
         (coordinate) =>
           typeof coordinate === 'number' && Number.isFinite(coordinate),
      )
  )
}

function preserveCorruptedFile(filePath: string, timestamp: number): void {
  if (!fs.existsSync(filePath)) return
  const extension = path.extname(filePath)
  const base = filePath.slice(0, filePath.length - extension.length)
  let backupPath = `${base}.corrupt-${Math.floor(timestamp)}${extension}`
  let suffix = 1
  while (fs.existsSync(backupPath)) {
    backupPath = `${base}.corrupt-${Math.floor(timestamp)}-${suffix++}${extension}`
  }
  fs.renameSync(filePath, backupPath)
}

function pruneIfNeeded(document: MemoryStoreDocument): void {
  if (document.facts.length <= MAX_FACTS) return
  const removeCount = document.facts.length - MAX_FACTS
  const ranked = document.facts.map((fact, index) => ({
    index,
    score:
      fact.importance * 10 +
      Math.min(fact.retrieveCount, 10) +
      (fact.embedding ? 2 : 0),
  }))
  ranked.sort((left, right) => left.score - right.score)
  const removed = new Set(
    ranked.slice(0, removeCount).map(({ index }) => index),
  )
  document.facts = document.facts.filter(
    (_fact, index) => !removed.has(index),
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : fallback
}

function nonNegativeNumber(value: unknown): number {
  return Math.max(0, numberOr(value, 0))
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value))
}

function isMemoryCategory(
  value: unknown,
): value is MemoryFact['category'] {
  return (
    typeof value === 'string' &&
    MEMORY_CATEGORIES.has(value as MemoryFact['category'])
  )
}

function isMemoryKind(value: unknown): value is MemoryFact['kind'] {
  return value === 'user_fact' || value === 'shared_episode'
}

const MEMORY_CATEGORIES = new Set<MemoryFact['category']>([
  'identity',
  'preference',
  'habit',
  'relationship',
  'event',
  'opinion',
  'goal',
  'other',
])

let defaultStore: MemoryStoreModule | null = null

function getDefaultStore(): MemoryStoreModule {
  if (!defaultStore) {
    const directory = path.join(app.getPath('userData'), APP_DATA_DIR)
    defaultStore = createMemoryStore({
      filePath: path.join(directory, MEMORY_FILE),
    })
  }
  return defaultStore
}

export function upsertFacts(incoming: IncomingMemoryFact[]): MemoryFact[] {
  return getDefaultStore().upsertFacts(incoming)
}

export function markRetrieved(factIds: string[]): void {
  getDefaultStore().markRetrieved(factIds)
}

export function getAllFacts(): MemoryFact[] {
  return getDefaultStore().getAllFacts()
}

export function getLastExtractedAt(): number {
  return getDefaultStore().getLastExtractedAt()
}

export function getExtractionState(): MemoryExtractionState {
  return getDefaultStore().getExtractionState()
}

export function recordExtractionAttempt(
  messageCount: number,
  messageMarker?: string,
): void {
  getDefaultStore().recordExtractionAttempt(messageCount, messageMarker)
}

export function deleteFact(id: string): boolean {
  return getDefaultStore().deleteFact(id)
}

export function clearAllFacts(): void {
  getDefaultStore().clearAll()
}
