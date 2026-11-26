import { SessionManager } from '@earendil-works/pi-coding-agent'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { Message } from '../../shared/types'
import type { AgentSessionSummary, SessionMode } from '../../shared/conversation'
import { resolveWorkspaceRoot } from './workspace'

interface SessionMetadata {
  workspacePath: string | null
  mode: SessionMode
}

async function readSessionMetadata(filePath: string): Promise<SessionMetadata> {
  const stream = createReadStream(filePath, { encoding: 'utf8' })
  const rl = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of rl) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line) as { type?: string; customType?: string; data?: Record<string, unknown> }
        if (entry.type === 'custom' && entry.customType === 'furina-session') {
          return {
            workspacePath: typeof entry.data?.workspacePath === 'string' ? entry.data.workspacePath : null,
            mode: entry.data?.mode === 'companion' ? 'companion' : 'agent',
          }
        }
      } catch {
        // Ignore malformed JSONL lines while scanning metadata.
      }
    }
    return { workspacePath: null, mode: 'agent' }
  } finally {
    rl.close()
    stream.destroy()
  }
}

export class PiSessionStore {
  readonly directory: string
  private readonly opened = new Map<string, SessionManager>()
  private readonly metadataCache = new Map<string, SessionMetadata>()
  private activeId: string | null = null

  constructor(readonly agentDir: string) {
    this.directory = join(resolve(agentDir), 'sessions')
  }

  private evictInactive(nextId: string): void {
    if (!this.activeId || this.activeId === nextId) return
    const previous = this.opened.get(this.activeId)
    if (!previous) return
    const hasMessages = previous.getBranch().some(entry => entry.type === 'message')
    const file = previous.getSessionFile()
    const persisted = Boolean(file && existsSync(file))
    if (!hasMessages || persisted) {
      this.opened.delete(this.activeId)
    }
  }

  private summarizeOpened(manager: SessionManager): AgentSessionSummary {
    const messages = manager.getBranch().filter(entry => entry.type === 'message')
    const firstUser = messages.find(entry => entry.message.role === 'user')?.message
    const firstText = firstUser?.role === 'user' && typeof firstUser.content === 'string' ? firstUser.content : ''
    return {
      id: manager.getSessionId(), title: manager.getSessionName() || firstText.slice(0, 40) || '新任务',
      messageCount: messages.length,
      createdAt: Date.parse(manager.getHeader()?.timestamp ?? '') || Date.now(),
      updatedAt: Date.parse(manager.getLeafEntry()?.timestamp ?? '') || Date.now(),
      ...this.metadata(manager), legacy: false,
    }
  }

  async create(workspacePath: string | null = null, mode: SessionMode = 'agent') {
    await mkdir(this.agentDir, { recursive: true })
    const workspace = workspacePath ? await resolveWorkspaceRoot(workspacePath) : null
    const manager = SessionManager.create(workspace ?? resolve(this.agentDir), this.directory)
    manager.appendCustomEntry('furina-session', { workspacePath: workspace, mode })
    const id = manager.getSessionId()
    this.evictInactive(id)
    this.activeId = id
    this.opened.set(id, manager)
    this.metadataCache.set(id, { workspacePath: workspace, mode })
    return manager
  }

  metadata(manager: SessionManager): SessionMetadata {
    const entry = manager.getEntries().find(entry => entry.type === 'custom' && entry.customType === 'furina-session')
    const data = entry?.type === 'custom' ? entry.data as Record<string, unknown> | undefined : undefined
    return {
      workspacePath: typeof data?.workspacePath === 'string' ? data.workspacePath : null,
      mode: data?.mode === 'companion' ? 'companion' : 'agent',
    }
  }

  async open(id: string): Promise<SessionManager> {
    const existing = this.opened.get(id)
    if (existing) {
      this.evictInactive(id)
      this.activeId = id
      return existing
    }
    const info = (await SessionManager.listAll(this.directory)).find(item => item.id === id)
    if (!info) throw new Error('SESSION_NOT_FOUND')
    const manager = SessionManager.open(info.path, this.directory)
    this.evictInactive(id)
    this.activeId = id
    this.opened.set(id, manager)
    return manager
  }

  async list(): Promise<AgentSessionSummary[]> {
    const persisted = await SessionManager.listAll(this.directory)
    const seen = new Set<string>()
    const summaries: AgentSessionSummary[] = []

    for (const info of persisted) {
      seen.add(info.id)
      const opened = this.opened.get(info.id)
      if (opened) {
        summaries.push(this.summarizeOpened(opened))
        continue
      }
      let meta = this.metadataCache.get(info.id)
      if (!meta) {
        meta = await readSessionMetadata(info.path)
        this.metadataCache.set(info.id, meta)
      }
      const firstText = info.firstMessage && info.firstMessage !== '(no messages)' ? info.firstMessage : ''
      summaries.push({
        id: info.id,
        title: info.name || firstText.slice(0, 40) || '新任务',
        messageCount: info.messageCount,
        createdAt: info.created.getTime() || Date.now(),
        updatedAt: info.modified.getTime() || Date.now(),
        ...meta,
        legacy: false,
      })
    }

    for (const [id, manager] of [...this.opened.entries()]) {
      if (seen.has(id)) continue
      const summary = this.summarizeOpened(manager)
      if (summary.messageCount === 0 && id !== this.activeId) {
        this.opened.delete(id)
        continue
      }
      summaries.push(summary)
    }

    return summaries.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async delete(id: string) {
    const opened = this.opened.get(id)
    let file = opened?.getSessionFile()
    if (!opened) {
      const info = (await SessionManager.listAll(this.directory)).find(item => item.id === id)
      if (!info) throw new Error('SESSION_NOT_FOUND')
      file = info.path
    }
    if (file) await unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    this.opened.delete(id)
    this.metadataCache.delete(id)
    if (this.activeId === id) this.activeId = null
  }

  importText(manager: SessionManager, messages: readonly Message[]) {
    for (const message of messages) {
      if (message.isStreaming || (message.finishReason && message.finishReason !== 'completed')) continue
      if (message.role === 'user') {
        manager.appendMessage({ role: 'user', content: message.content, timestamp: message.timestamp })
      } else if (message.role === 'assistant' && message.content.trim()) {
        manager.appendMessage({
          role: 'assistant', content: [{ type: 'text', text: message.content }],
          api: 'openai-completions', provider: 'legacy', model: 'imported-text',
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: 'stop', timestamp: message.timestamp,
        })
      }
    }
  }
}
