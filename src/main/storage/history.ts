import type { Message } from '../../shared/types'
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { APP_DATA_DIR, HISTORY_DIR, MAX_HISTORY_MESSAGES } from '../../shared/constants'

const SESSION_ID_RE = /^chat_\d+_[a-z0-9]+$/i

function getHistoryDir(): string {
  const userDataPath = app.getPath('userData')
  const dir = path.join(userDataPath, APP_DATA_DIR, HISTORY_DIR)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  return dir
}

export function isValidSessionId(sessionId: string): boolean {
  return typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId)
}

function getSessionPath(sessionId: string): string {
  if (!isValidSessionId(sessionId)) {
    throw new Error('Invalid session id')
  }

  const dir = getHistoryDir()
  const filePath = path.resolve(dir, `${sessionId}.json`)
  const normalizedDir = path.resolve(dir).toLowerCase()
  const normalizedFile = filePath.toLowerCase()

  if (!normalizedFile.startsWith(normalizedDir + path.sep)) {
    throw new Error('Invalid session path')
  }

  return filePath
}

export interface SessionSummary {
  id: string
  title: string
  messageCount: number
  createdAt: number
  updatedAt: number
}

export function listSessions(): SessionSummary[] {
  const dir = getHistoryDir()
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
  const sessions: SessionSummary[] = []

  for (const file of files) {
    const filePath = path.join(dir, file)
    try {
      const id = path.basename(file, '.json')
      if (!isValidSessionId(id)) continue

      const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
      const messages: Message[] = data.messages || []
      sessions.push({
        id,
        title: data.title || '新对话',
        messageCount: messages.length,
        createdAt: data.createdAt || 0,
        updatedAt: data.updatedAt || 0,
      })
    } catch {
      // skip corrupted files
    }
  }

  return sessions.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function loadSession(sessionId: string): { title: string; messages: Message[]; createdAt?: number; updatedAt?: number } | null {
  try {
    const filePath = getSessionPath(sessionId)
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    }
  } catch (err) {
    console.error('Failed to load session:', err)
  }
  return null
}

export function saveSession(
  sessionId: string,
  title: string,
  messages: Message[],
): void {
  try {
    const filePath = getSessionPath(sessionId)
    const existing = loadSession(sessionId)
    const trimmed = messages.slice(-MAX_HISTORY_MESSAGES)
    const data = {
      title,
      messages: trimmed,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
    }
    // 原子写入：先写临时文件再 rename，防止中途崩溃导致会话 JSON 截断损坏
    const tmpPath = filePath + '.tmp'
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8')
    fs.renameSync(tmpPath, filePath)
  } catch (err) {
    console.error('Failed to save session:', err)
  }
}

export function deleteSession(sessionId: string): boolean {
  try {
    const filePath = getSessionPath(sessionId)
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
      return true
    }
  } catch (err) {
    console.error('Failed to delete session:', err)
  }
  return false
}
