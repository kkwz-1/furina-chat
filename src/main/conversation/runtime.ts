import { randomUUID } from 'node:crypto'
import type { AgentSession, AgentSessionEvent, SessionManager } from '@earendil-works/pi-coding-agent'
import type { Message, ToolCall } from '../../shared/types'
import type { ResolvedAppSettings } from '../../shared/settings'
import {
  MAX_MESSAGE_LENGTH, type ConversationCommand, type ConversationCommandResult,
  type ConversationSnapshot, type ConversationUpdate, type AgentSessionSummary,
  type PublicFailure,
} from '../../shared/conversation'
import { PiSessionStore } from '../agent/sessions'
import { createDesktopSession, type DesktopSessionOptions } from '../agent/session'
import { projectSession } from '../agent/projection'
import { selectedModel } from '../agent/models'
import type { WebTools } from '../agent/tools'

export interface SessionDocument {
  title: string
  messages: Message[]
  createdAt: number
  updatedAt: number
}
export interface ConversationRuntime {
  execute(command: ConversationCommand): Promise<ConversationCommandResult>
  startTurn(request: ConversationTurnRequest): Promise<ConversationCommandResult>
  snapshot(): ConversationSnapshot
  subscribe(listener: (update: ConversationUpdate) => void): () => void
  shutdown(): Promise<void>
}
export interface DesktopConversationRuntime extends ConversationRuntime {
  listSessions(): Promise<AgentSessionSummary[]>
}
export type ConversationTurnOrigin = 'text' | 'voice' | 'proactive'
export interface ConversationTurnRequest {
  origin: ConversationTurnOrigin
  prompt: string
  visibleUserText?: string
}
export interface CompanionTurnContext {
  runId: string
  text: string
  origin: ConversationTurnOrigin
  history: Message[]
  settings: Readonly<ResolvedAppSettings>
  signal: AbortSignal
}
export interface CompanionTurnHooks {
  systemPrompt: string
  onText?(delta: string): void
  finish(text: string): Promise<void>
  reset?(): void
}
export interface ConversationRuntimeDependencies {
  sessions: PiSessionStore
  settingsSnapshot(): ResolvedAppSettings
  web(settings: ResolvedAppSettings): WebTools
  legacy?: { list(): AgentSessionSummary[]; load(id: string): SessionDocument | null }
  createSession?(options: DesktopSessionOptions): Promise<AgentSession>
  prepareCompanion?(context: CompanionTurnContext): Promise<CompanionTurnHooks>
  onAudioReset?(runId: string): void
  authorizationTimeoutMs?: number
}
export class ConversationCancelledError extends Error {
  constructor() { super('Conversation cancelled'); this.name = 'AbortError' }
}
export function isConversationCancelled(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'ConversationCancelledError')
}
interface Run {
  id: string
  controller: AbortController
  session?: AgentSession
  task?: Promise<void>
  hooks?: CompanionTurnHooks
  live?: AgentSession['messages'][number]
  updates: Map<string, Partial<ToolCall>>
}

function mapGenerationFailure(error: unknown): PublicFailure {
  const code = error instanceof Error ? error.message : ''
  switch (code) {
    case 'MODEL_NOT_CONFIGURED':
      return { code: 'GENERATION_FAILED', message: '请先在设置中配置模型和 API Key。' }
    case 'MODEL_NOT_FOUND':
      return { code: 'GENERATION_FAILED', message: '找不到所选模型，请检查设置中的模型名称。' }
    case 'INVALID_MODEL_ENDPOINT':
      return { code: 'GENERATION_FAILED', message: '模型服务地址无效，请检查设置中的 API 地址。' }
    case 'WORKSPACE_CHANGED':
      return { code: 'GENERATION_FAILED', message: '工作区目录已变更或不可用，请重新选择工作区或新建会话。' }
    default:
      return { code: 'GENERATION_FAILED', message: '任务失败，请检查模型配置、工作区或网络后重试。' }
  }
}

export function createConversationRuntime(deps: ConversationRuntimeDependencies): DesktopConversationRuntime {
  let manager: SessionManager
  let run: Run | undefined
  let legacy: SessionDocument | null = null
  let closed = false
  let tail: Promise<unknown> = Promise.resolve()
  let approval: { id: string; settle(allowed: boolean): void } | undefined
  let state: ConversationSnapshot = {
    revision: 0, sessionId: 'initial', messages: [], run: null, failure: null,
    webpageAuthorization: null, toolAuthorization: null, workspacePath: null, mode: 'agent', legacy: false,
  }
  const listeners = new Set<(update: ConversationUpdate) => void>()
  const snapshot = () => structuredClone(state)
  const publish = (terminal = false, runId: string | null = run?.id ?? null, audioReset = false) => {
    state.revision++
    const current = snapshot()
    const update: ConversationUpdate = {
      revision: current.revision, runId, sessionId: current.sessionId,
      phase: current.run?.phase ?? 'idle', snapshot: current,
      messageUpserts: current.messages, terminal, audioReset,
    }
    for (const listener of listeners) listener(update)
  }
  const project = () => {
    state.messages = legacy ? structuredClone(legacy.messages)
      : projectSession(manager.getBranch(), run?.live, Boolean(run), run?.updates)
  }
  const select = (next: SessionManager) => {
    manager = next
    legacy = null
    state = { ...state, sessionId: manager.getSessionId(), ...deps.sessions.metadata(manager),
      legacy: false, failure: null, run: null, toolAuthorization: null, webpageAuthorization: null }
    project()
  }
  const ready = deps.sessions.create().then(next => { select(next); publish() })
  const result = (ok = true): ConversationCommandResult => ({ ok, snapshot: snapshot(), ...(state.failure ? { failure: state.failure } : {}) })
  const fail = (code: PublicFailure['code'], message: string) => {
    state.failure = { code, message }; publish(); return result(false)
  }
  const cancel = async () => {
    const current = run
    if (!current) return
    state.run!.phase = 'cancelling'
    current.controller.abort(new ConversationCancelledError())
    approval?.settle(false)
    current.hooks?.reset?.()
    deps.onAudioReset?.(current.id)
    publish(false, current.id, true)
    await current.session?.abort()
    await current.task
  }
  const authorize: DesktopSessionOptions['authorize'] = (input, signal) => {
    const current = run
    if (!current || current.controller.signal.aborted || signal?.aborted) throw new ConversationCancelledError()
    const id = randomUUID()
    const expiresAt = Date.now() + (deps.authorizationTimeoutMs ?? 180_000)
    return new Promise<boolean>(resolve => {
      const abort = () => settle(false)
      const settle = (allowed: boolean) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        current.controller.signal.removeEventListener('abort', abort)
        if (approval?.id === id) {
          approval = undefined
          state.toolAuthorization = null; state.webpageAuthorization = null
          if (state.run) state.run.phase = 'tool'
          publish()
        }
        resolve(allowed)
      }
      const timer = setTimeout(() => settle(false), Math.max(0, expiresAt - Date.now()))
      approval = { id, settle }
      signal?.addEventListener('abort', abort, { once: true })
      current.controller.signal.addEventListener('abort', abort, { once: true })
      if (input.name === 'powershell') state.toolAuthorization = {
        requestId: id, runId: current.id, toolCallId: input.toolCallId,
        command: input.command ?? '', cwd: input.cwd, expiresAt,
      }
      else state.webpageAuthorization = { requestId: id, runId: current.id, url: input.url ?? '', expiresAt }
      state.run!.phase = 'authorizing'
      publish()
    })
  }
  const onEvent = (current: Run, event: AgentSessionEvent) => {
    if (run !== current) return
    if (event.type === 'message_start' || event.type === 'message_update') {
      current.live = event.message
      if (
        event.message.role === 'assistant'
        && event.type === 'message_update'
        && event.assistantMessageEvent.type === 'text_delta'
      ) {
        current.hooks?.onText?.(event.assistantMessageEvent.delta)
      }
    }
    if (event.type === 'message_end') current.live = undefined
    if (event.type === 'tool_execution_start') {
      state.run!.phase = 'tool'
      current.updates.set(event.toolCallId, { status: 'running' })
    }
    if (event.type === 'tool_execution_update') {
      const partial = event.partialResult as { content?: Array<{ type: string; text?: string }> }
      current.updates.set(event.toolCallId, { status: 'running', result: partial.content?.map(block => block.text ?? '').join('').slice(-50_000) })
    }
    if (event.type === 'tool_execution_end') {
      current.updates.delete(event.toolCallId)
      state.run!.phase = 'generating'
    }
    project()
    if ((event.type === 'message_start' || event.type === 'message_update') && event.message.role === 'assistant') {
      const assistant = [...state.messages].reverse().find(message => message.role === 'assistant' && message.isStreaming)
        ?? [...state.messages].reverse().find(message => message.role === 'assistant')
      if (assistant) state.run!.assistantMessageId = assistant.id
    }
    publish()
  }
  const begin = (request: ConversationTurnRequest): ConversationCommandResult => {
    if (closed || run) return fail('INVALID_COMMAND', '请先停止当前任务。')
    if (!request.prompt.trim() || request.prompt.length > MAX_MESSAGE_LENGTH) return fail('MESSAGE_TOO_LONG', '请输入 1–8000 个字符。')
    if (legacy) return fail('INVALID_COMMAND', '旧历史为只读，请先导入为新会话。')
    const settings = Object.freeze({ ...deps.settingsSnapshot() })
    if (state.mode === 'companion' && !settings.companionEnabled) return fail('INVALID_COMMAND', '请先在设置中启用陪伴模式。')
    if (request.origin !== 'text' && state.mode !== 'companion') return fail('INVALID_COMMAND', '当前任务未启用陪伴模式。')
    const current: Run = { id: randomUUID(), controller: new AbortController(), updates: new Map() }
    run = current
    state.failure = null
    state.model = selectedModel(settings).id
    state.run = { runId: current.id, sessionId: state.sessionId, assistantMessageId: '', origin: request.origin, phase: 'generating', startedAt: Date.now() }
    const history = structuredClone(state.messages)
    publish()
    current.task = (async () => {
      let unsubscribe: (() => void) | undefined
      try {
        const signal = current.controller.signal
        if (state.mode === 'companion') current.hooks = await deps.prepareCompanion?.({
          runId: current.id, text: request.prompt, origin: request.origin, history, settings, signal,
        })
        signal.throwIfAborted()
        current.session = await (deps.createSession ?? createDesktopSession)({
          manager, agentDir: deps.sessions.agentDir, workspacePath: state.workspacePath ?? null,
          settings, signal, systemPrompt: current.hooks?.systemPrompt,
          proactive: request.origin === 'proactive', web: deps.web(settings), authorize,
        })
        signal.throwIfAborted()
        unsubscribe = current.session.subscribe(event => onEvent(current, event))
        manager.appendCustomEntry('furina-turn', { runId: current.id, origin: request.origin, visibleUserText: request.visibleUserText })
        if (!manager.getSessionName()) manager.appendSessionInfo(request.visibleUserText?.slice(0, 40) || request.prompt.slice(0, 40))
        await current.session.prompt(request.prompt, { expandPromptTemplates: false })
        signal.throwIfAborted()
        const last = [...current.session.messages].reverse().find(message => message.role === 'assistant')
        if (last?.role === 'assistant' && last.stopReason === 'error') throw new Error('MODEL_REQUEST_FAILED')
        if (current.hooks) {
          const response = last?.role === 'assistant' ? last.content.filter(block => block.type === 'text').map(block => block.text).join('') : ''
          await current.hooks.finish(response)
        }
      } catch (error) {
        if (!current.controller.signal.aborted && !isConversationCancelled(error)) {
          state.failure = mapGenerationFailure(error)
        }
      } finally {
        unsubscribe?.()
        current.session?.dispose()
        current.live = undefined
        approval?.settle(false)
        try {
          manager.appendCustomEntry('furina-run-end', { runId: current.id,
            outcome: current.controller.signal.aborted ? 'cancelled' : state.failure ? 'failed' : 'completed' })
        } catch {
          state.failure = { code: 'STORAGE_FAILED', message: '会话保存失败，请检查磁盘空间与权限。' }
        }
        run = undefined
        state.run = null
        project()
        publish(true, current.id, current.controller.signal.aborted)
      }
    })()
    return result()
  }
  const handle = async (command: ConversationCommand) => {
    await ready
    if (closed) return result(false)
    if (command.type === 'send') return begin({ origin: 'text', prompt: command.text, visibleUserText: command.text })
    if (command.type === 'deleteMessage') return fail('INVALID_COMMAND', 'Pi 会话不支持删除单条消息。')
    await cancel()
    try {
      if (command.type === 'newSession') {
        if (command.mode === 'companion' && !deps.settingsSnapshot().companionEnabled) return fail('INVALID_COMMAND', '陪伴模式尚未启用。')
        select(await deps.sessions.create(command.workspacePath ?? null, command.mode ?? 'agent'))
      } else if (command.type === 'switchSession') {
        if (command.sessionId.startsWith('chat_')) {
          const document = deps.legacy?.load(command.sessionId)
          if (!document) return fail('SESSION_NOT_FOUND', '找不到该历史。')
          legacy = document
          state = { ...state, sessionId: command.sessionId, mode: 'companion', workspacePath: null, legacy: true, failure: null }
          project()
        } else select(await deps.sessions.open(command.sessionId))
      } else if (command.type === 'importLegacy') {
        const document = deps.legacy?.load(command.sessionId)
        if (!document) return fail('SESSION_NOT_FOUND', '找不到该历史。')
        const next = await deps.sessions.create(null, deps.settingsSnapshot().companionEnabled ? 'companion' : 'agent')
        deps.sessions.importText(next, document.messages)
        next.appendSessionInfo(document.title)
        select(next)
      } else if (command.type === 'deleteSession') {
        if (command.sessionId.startsWith('chat_')) return fail('INVALID_COMMAND', '旧历史为只读。')
        await deps.sessions.delete(command.sessionId)
        if (command.sessionId === state.sessionId) select(await deps.sessions.create())
      }
      publish(); return result()
    } catch { return fail('SESSION_NOT_FOUND', '无法打开会话或工作区，请检查路径与权限。') }
  }
  const enqueue = <T>(work: () => Promise<T>) => {
    const task = tail.then(work, work)
    tail = task.catch(() => undefined)
    return task
  }
  return {
    snapshot,
    execute(command) {
      if (command.type === 'authorizeWebpage' || command.type === 'authorizeTool') {
        if (approval?.id === command.requestId) approval.settle(command.allowed)
        return Promise.resolve(result())
      }
      if (command.type === 'cancel') return cancel().then(() => result())
      return enqueue(() => handle(command))
    },
    startTurn: request => enqueue(async () => { await ready; return begin(request) }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    async listSessions() { await ready; return [...await deps.sessions.list(), ...(deps.legacy?.list() ?? []).map(row => ({ ...row, legacy: true }))].sort((a, b) => b.updatedAt - a.updatedAt) },
    async shutdown() { closed = true; await ready; await cancel(); await tail; listeners.clear() },
  }
}
