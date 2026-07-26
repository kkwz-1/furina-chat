import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import type { MemoryFact, MemoryStore } from './types'
import { APP_DATA_DIR } from '../../shared/constants'

const MEMORY_FILE = 'memory.json'
const MAX_FACTS = 500

// ===== 路径 =====

function getMemoryPath(): string {
  const dir = path.join(app.getPath('userData'), APP_DATA_DIR)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, MEMORY_FILE)
}

// ===== 文件读写 =====

// 文件大小上限（约 10MB），防止异常或损坏文件撑爆内存
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024

// 上次 load 遇到 IO 错误时为 true：禁止 save 用空 store 覆盖无法读取的原文件
let loadFailed = false

function load(): MemoryStore {
  let rawText: string
  try {
    const p = getMemoryPath()
    if (!fs.existsSync(p)) {
      loadFailed = false
      return { version: 2, facts: [], lastExtractedAt: 0 }
    }
    const stat = fs.statSync(p)
    if (stat.size > MAX_FILE_SIZE_BYTES) {
      console.warn(`[MemoryStore] File too large (${stat.size} bytes), starting fresh`)
      loadFailed = false
      return { version: 2, facts: [], lastExtractedAt: 0 }
    }
    rawText = fs.readFileSync(p, 'utf-8')
  } catch (err) {
    // IO 错误（权限/磁盘满等）：标记失败，避免后续 save 用空 store 覆盖原文件
    console.error('[MemoryStore] Failed to read memory file:', err)
    loadFailed = true
    return { version: 2, facts: [], lastExtractedAt: 0 }
  }

  try {
    const raw = JSON.parse(rawText)
    loadFailed = false
    // v1 → v2 迁移：旧 facts 没有 embedding 字段
    if (raw.version === 1) {
      const facts = Array.isArray((raw as any).facts) ? (raw as any).facts : []
      return {
        version: 2,
        facts: facts.map((f: any) => ({
          ...f,
          embedding: undefined as number[] | undefined,
        })),
        lastExtractedAt: (raw as any).lastExtractedAt || 0,
      }
    }
    // v2：校验结构，避免损坏文件炸调用方
    if (!raw || !Array.isArray(raw.facts)) {
      console.warn('[MemoryStore] Invalid store structure, starting fresh')
      return { version: 2, facts: [], lastExtractedAt: 0 }
    }
    return raw as MemoryStore
  } catch {
    // JSON 解析失败：文件已损坏，无法恢复，重新开始（允许 save 覆盖损坏文件）
    console.warn('[MemoryStore] memory.json is corrupted, starting fresh')
    loadFailed = false
    return { version: 2, facts: [], lastExtractedAt: 0 }
  }
}

function save(store: MemoryStore): void {
  // 上次读取失败时拒绝写入：否则空 store 会覆盖无法读取的原文件，永久丢记忆
  if (loadFailed) {
    console.warn('[MemoryStore] Skipped save: last load failed (would overwrite unreadable file)')
    return
  }
  const filePath = getMemoryPath()
  const tmpPath = filePath + '.tmp'
  // 原子写入：先写临时文件，再 rename，防止中途崩溃导致文件损坏丢失全部记忆
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf-8')
  fs.renameSync(tmpPath, filePath)
}

// ===== 公共 API =====

/** 批量添加或更新记忆（按 content 去重） */
export function upsertFacts(
  incoming: Array<{
    content: string
    category: MemoryFact['category']
    importance: number
    source: string
    embedding?: number[]
  }>,
): MemoryFact[] {
  if (incoming.length === 0) return []

  const store = load()
  const now = Date.now()
  const results: MemoryFact[] = []

  for (const item of incoming) {
    const existing = store.facts.find((f) => f.content === item.content)
    if (existing) {
      // 只更新重要性（取最高）、来源和分类，不覆盖原始创建时间
      existing.importance = Math.max(existing.importance, item.importance)
      existing.source = item.source || existing.source
      existing.category = item.category
      // 重新提取时更新嵌入（内容可能更精确了）
      if (item.embedding && item.embedding.length > 0) {
        existing.embedding = item.embedding
      }
      results.push(existing)
    } else {
      const fact: MemoryFact = {
        id: generateId(),
        content: item.content,
        category: item.category,
        importance: item.importance,
        createdAt: now,
        lastRetrievedAt: 0,
        retrieveCount: 0,
        source: item.source,
        embedding:
          item.embedding && item.embedding.length > 0
            ? item.embedding
            : undefined,
      }
      store.facts.push(fact)
      results.push(fact)
    }
  }

  store.lastExtractedAt = now
  pruneIfNeeded(store)
  try { save(store) } catch (err) { console.error('[MemoryStore] Failed to save upsertFacts:', err) }
  return results
}

/** 标记记忆被检索（批量） */
export function markRetrieved(factIds: string[]): void {
  if (factIds.length === 0) return
  const store = load()
  const now = Date.now()
  const idSet = new Set(factIds)
  let changed = false

  for (const f of store.facts) {
    if (idSet.has(f.id)) {
      f.lastRetrievedAt = now
      f.retrieveCount++
      changed = true
    }
  }
  if (!changed) return
  try { save(store) } catch (err) { console.error('[MemoryStore] Failed to save markRetrieved:', err) }
}

/** 获取所有记忆 */
export function getAllFacts(): MemoryFact[] {
  return load().facts
}

/** 获取上次提取时间 */
export function getLastExtractedAt(): number {
  return load().lastExtractedAt
}

/** 删除单条记忆 */
export function deleteFact(id: string): boolean {
  const store = load()
  const idx = store.facts.findIndex((f) => f.id === id)
  if (idx === -1) return false
  store.facts.splice(idx, 1)
  try { save(store) } catch (err) { console.error('[MemoryStore] Failed to save deleteFact:', err) }
  return true
}

// ===== 内部 =====

function generateId(): string {
  return `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function pruneIfNeeded(store: MemoryStore): void {
  if (store.facts.length <= MAX_FACTS) return

  const removed = store.facts.length - MAX_FACTS
  console.warn(`[MemoryStore] Pruning ${removed} low-score facts (total: ${store.facts.length}, max: ${MAX_FACTS})`)

  // 算分后按索引删掉得分最低的若干条，不重排其余事实，保留创建顺序
  // importance 主导（×10 = 10~100），检索次数封顶 10 避免旧数据失衡，嵌入 +2 轻微保护
  const scored = store.facts.map((f, i) => ({
    i,
    score: f.importance * 10 + Math.min(f.retrieveCount, 10) + (f.embedding ? 2 : 0),
  }))
  scored.sort((a, b) => a.score - b.score)
  const toRemove = new Set(scored.slice(0, removed).map((s) => s.i))
  store.facts = store.facts.filter((_, i) => !toRemove.has(i))
}
