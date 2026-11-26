import { SessionManager } from '@earendil-works/pi-coding-agent'
import { mkdir, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Message } from '../../shared/types'
import type { AgentSessionSummary, SessionMode } from '../../shared/conversation'
import { resolveWorkspaceRoot } from './workspace'

export class PiSessionStore {
  readonly directory: string
  private readonly opened = new Map<string, SessionManager>()

  constructor(readonly agentDir: string) {
    this.directory = join(resolve(agentDir), 'sessions')
  }

  async create(workspacePath: string | null = null, mode: SessionMode = 'agent') {
    await mkdir(this.agentDir, { recursive: true })
    const workspace = workspacePath ? await resolveWorkspaceRoot(workspacePath) : null
    const manager = SessionManager.create(workspace ?? resolve(this.agentDir), this.directory)
    manager.appendCustomEntry('furina-session', { workspacePath: workspace, mode })
    this.opened.set(manager.getSessionId(), manager)
    return manager
  }

  metadata(manager: SessionManager): { workspacePath: string | null; mode: SessionMode } {
    const entry = manager.getEntries().find(entry => entry.type === 'custom' && entry.customType === 'furina-session')
    const data = entry?.type === 'custom' ? entry.data as Record<string, unknown> | undefined : undefined
    return {
      workspacePath: typeof data?.workspacePath === 'string' ? data.workspacePath : null,
      mode: data?.mode === 'companion' ? 'companion' : 'agent',
    }
  }

  async open(id: string): Promise<SessionManager> {
    const existing = this.opened.get(id)
    if (existing) return existing
    const info = (await SessionManager.listAll(this.directory)).find(item => item.id === id)
    if (!info) throw new Error('SESSION_NOT_FOUND')
    const manager = SessionManager.open(info.path, this.directory)
    this.opened.set(id, manager)
    return manager
  }

  async list(): Promise<AgentSessionSummary[]> {
    const persisted = await SessionManager.listAll(this.directory)
    for (const info of persisted) {
      if (!this.opened.has(info.id)) this.opened.set(info.id, SessionManager.open(info.path, this.directory))
    }
    return [...this.opened.values()].map(manager => {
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
    }).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async delete(id: string) {
    const manager = await this.open(id)
    const file = manager.getSessionFile()
    if (file) await unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    this.opened.delete(id)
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
