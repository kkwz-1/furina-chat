import type { Message } from '../../shared/types'
import electron from 'electron'
const { app } = electron
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  APP_DATA_DIR,
  HISTORY_DIR,
  MAX_HISTORY_MESSAGES,
} from '../../shared/constants'

const SESSION_ID_RE = /^chat_\d+_[a-z0-9]+$/i
const MAX_SESSION_FILE_BYTES = 8 * 1024 * 1024

export interface StoredSession {
  title: string
  messages: Message[]
  createdAt: number
  updatedAt: number
}

export interface SessionSummary {
  id: string
  title: string
  messageCount: number
  createdAt: number
  updatedAt: number
}

export interface HistoryStoreOptions {
  directory: string
  now?: () => number
  maxMessages?: number
}

export class HistoryStore {
  private readonly directory: string
  private readonly now: () => number
  private readonly maxMessages: number

  constructor(options: HistoryStoreOptions) {
    this.directory = path.resolve(options.directory)
    this.now = options.now ?? Date.now
    this.maxMessages = options.maxMessages ?? MAX_HISTORY_MESSAGES
  }

  list(): SessionSummary[] {
    this.ensureDirectory()
    const sessions: SessionSummary[] = []
    for (const filename of fs.readdirSync(this.directory)) {
      if (!filename.endsWith('.json')) continue
      const id = path.basename(filename, '.json')
      if (!isValidSessionId(id)) continue
      const document = this.load(id)
      if (!document) continue
      sessions.push({
        id,
        title: document.title,
        messageCount: document.messages.length,
        createdAt: document.createdAt,
        updatedAt: document.updatedAt,
      })
    }
    return sessions.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  load(sessionId: string): StoredSession | null {
    const filePath = this.sessionPath(sessionId)
    if (!fs.existsSync(filePath)) return null
    try {
      const stat = fs.statSync(filePath)
      if (stat.size > MAX_SESSION_FILE_BYTES) {
        throw new Error('Session file is too large')
      }
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
      return normalizeSession(parsed)
    } catch {
      this.preserveCorrupted(filePath)
      return null
    }
  }

  save(sessionId: string, document: StoredSession): void {
    const filePath = this.sessionPath(sessionId)
    const normalized: StoredSession = {
      title: document.title || titleFromMessages(document.messages),
      messages: document.messages
        .slice(-this.maxMessages)
        .map(cloneMessage),
      createdAt: document.createdAt || this.now(),
      updatedAt: document.updatedAt || this.now(),
    }
    this.atomicWrite(filePath, normalized)
  }

  delete(sessionId: string): boolean {
    const filePath = this.sessionPath(sessionId)
    if (!fs.existsSync(filePath)) return false
    fs.unlinkSync(filePath)
    return true
  }

  private sessionPath(sessionId: string): string {
    if (!isValidSessionId(sessionId)) {
      throw new Error('Invalid session id')
    }
    this.ensureDirectory()
    const filePath = path.resolve(this.directory, `${sessionId}.json`)
    const relative = path.relative(this.directory, filePath)
    if (
      !relative
      || relative.startsWith('..')
      || path.isAbsolute(relative)
    ) {
      throw new Error('Invalid session path')
    }
    return filePath
  }

  private ensureDirectory(): void {
    fs.mkdirSync(this.directory, { recursive: true })
  }

  private atomicWrite(filePath: string, document: StoredSession): void {
    const temporaryPath =
      `${filePath}.${process.pid}.${this.now()}.tmp`
    try {
      fs.writeFileSync(
        temporaryPath,
        JSON.stringify(document, null, 2),
        'utf8',
      )
      fs.renameSync(temporaryPath, filePath)
    } catch (error) {
      try {
        fs.unlinkSync(temporaryPath)
      } catch {
        // The temporary file may not exist.
      }
      throw error
    }
  }

  private preserveCorrupted(filePath: string): void {
    const recoveryPath = `${filePath}.corrupt-${this.now()}`
    try {
      fs.copyFileSync(filePath, recoveryPath, fs.constants.COPYFILE_EXCL)
    } catch {
      // Never overwrite the damaged source or an existing recovery copy.
    }
  }
}

let defaultStore: HistoryStore | null = null

function getDefaultStore(): HistoryStore {
  if (!defaultStore) {
    defaultStore = new HistoryStore({
      directory: path.join(
        app.getPath('userData'),
        APP_DATA_DIR,
        HISTORY_DIR,
      ),
    })
  }
  return defaultStore
}

export function isValidSessionId(sessionId: string): boolean {
  return typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId)
}

export function listSessions(): SessionSummary[] {
  return getDefaultStore().list()
}

export function loadSession(sessionId: string): StoredSession | null {
  return getDefaultStore().load(sessionId)
}

export function saveSession(
  sessionId: string,
  title: string,
  messages: Message[],
): void {
  const existing = getDefaultStore().load(sessionId)
  getDefaultStore().save(sessionId, {
    title,
    messages,
    createdAt: existing?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  })
}

export function saveSessionDocument(
  sessionId: string,
  document: StoredSession,
): void {
  getDefaultStore().save(sessionId, document)
}

export function deleteSession(sessionId: string): boolean {
  return getDefaultStore().delete(sessionId)
}

function normalizeSession(value: unknown): StoredSession {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Session must be an object')
  }
  const raw = value as Record<string, unknown>
  const messages = Array.isArray(raw.messages)
    ? raw.messages.filter(isMessage).map(cloneMessage)
    : []
  return {
    title:
      typeof raw.title === 'string' && raw.title
        ? raw.title
        : titleFromMessages(messages),
    messages,
    createdAt:
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
        ? raw.createdAt
        : 0,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : 0,
  }
}

function isMessage(value: unknown): value is Message {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const raw = value as Partial<Message>
  return (
    typeof raw.id === 'string'
    && (
      raw.role === 'user'
      || raw.role === 'assistant'
      || raw.role === 'system'
      || raw.role === 'tool'
    )
    && typeof raw.content === 'string'
    && typeof raw.timestamp === 'number'
  )
}

function cloneMessage(message: Message): Message {
  return {
    ...message,
    toolCalls: message.toolCalls?.map((tool) => ({
      ...tool,
      arguments: { ...tool.arguments },
    })),
  }
}

function titleFromMessages(messages: readonly Message[]): string {
  const firstUser = messages.find((message) => message.role === 'user')
  return firstUser?.content.trim().slice(0, 30) || '新对话'
}
