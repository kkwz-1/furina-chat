import {
  createAgentSession, DefaultResourceLoader, SettingsManager,
  type SessionManager,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import type { ImageContent } from '@earendil-works/pi-ai/compat'
import type { AppSettings } from '../../shared/types'
import {
  classifyToolApproval,
  type ApprovalTier,
  type TrustScope,
  type TurnOrigin,
} from './approval-policy'
import type { EditSnapshotStore } from './edit-snapshots'
import { createRunModel } from './models'
import { createDesktopTools, type WebTools, type TerminalResult } from './tools'
import { resolveWorkspacePath, resolveWorkspaceRoot } from './workspace'

const WORKSPACE_PATH_TOOLS = new Set(['read', 'edit', 'write', 'ls', 'find', 'grep'])
const APPROVAL_GUARDED_TOOLS = new Set(['write', 'edit', 'powershell', 'open_webpage'])

export interface DesktopSessionOptions {
  manager: SessionManager
  agentDir: string
  workspacePath: string | null
  settings: AppSettings
  signal: AbortSignal
  systemPrompt?: string
  extraSystemPrompts?: string[]
  extraTools?: ToolDefinition[]
  proactive?: boolean
  origin?: TurnOrigin
  ephemeralImages?: ImageContent[]
  trustedScopes?: ReadonlySet<TrustScope>
  editSnapshots?: EditSnapshotStore
  sessionId?: string
  web: WebTools
  authorize(input: {
    toolCallId: string
    name: string
    command?: string
    url?: string
    cwd: string
    tier?: ApprovalTier
    trustScope?: TrustScope
    origin?: TurnOrigin
    path?: string
    argsSummary?: string
  }, signal?: AbortSignal): Promise<boolean>
}

export async function createDesktopSession(options: DesktopSessionOptions) {
  const { manager, settings, signal } = options
  const workspace = options.workspacePath ? await resolveWorkspaceRoot(options.workspacePath) : null
  // A changed junction or mapped drive must never silently move an existing workspace.
  if (workspace !== options.workspacePath) throw new Error('WORKSPACE_CHANGED')
  const { runtime, model } = await createRunModel(settings, signal)
  const ephemeralImages = options.ephemeralImages?.length ? [...options.ephemeralImages] : null
  if (ephemeralImages && !model.input.includes('image')) {
    throw new Error('VISION_NOT_SUPPORTED')
  }
  const cwd = manager.getCwd()
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } })
  const extraSystemPrompts = (options.extraSystemPrompts ?? [])
    .map(text => text.trim())
    .filter(Boolean)
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir: options.agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: options.systemPrompt,
    appendSystemPrompt: [
      workspace
        ? `User-selected workspace: ${workspace}. File tools are restricted to this workspace. Every PowerShell command requires approval. The working directory is not an OS sandbox; commands may affect other locations. Do not ask PowerShell to bypass denied file access.`
        : 'No workspace is selected. Only conversation and web tools are available.',
      ...extraSystemPrompts,
    ],
  })
  await resourceLoader.reload()
  signal.throwIfAborted()
  const terminalResults = new Map<string, TerminalResult>()
  const baseTools = options.proactive
    ? []
    : createDesktopTools(
        workspace,
        options.web,
        (id, result) => terminalResults.set(id, result),
        { editSnapshots: options.editSnapshots, sessionId: options.sessionId },
      )
  const baseToolNames = new Set(baseTools.map(tool => tool.name))
  const safeExtraTools = options.proactive
    ? []
    : (options.extraTools ?? []).filter(tool => !baseToolNames.has(tool.name))
  const tools = [...baseTools, ...safeExtraTools]
  const { session } = await createAgentSession({
    cwd, agentDir: options.agentDir, modelRuntime: runtime, model,
    tools: tools.map(tool => tool.name), customTools: tools,
    sessionManager: manager, settingsManager, resourceLoader,
  })
  session.agent.toolExecution = 'sequential'

  if (ephemeralImages) {
    const initialMessageCount = session.messages.length
    const baseTransform = session.agent.transformContext
    session.agent.transformContext = async (messages, transformSignal) => {
      const transformed = baseTransform ? await baseTransform(messages, transformSignal) : messages
      let targetIndex = -1
      for (let i = transformed.length - 1; i >= initialMessageCount; i -= 1) {
        if (transformed[i]?.role === 'user') {
          targetIndex = i
          break
        }
      }
      if (targetIndex === -1) return transformed
      const target = transformed[targetIndex]
      if (target.role !== 'user') return transformed
      const baseContent = typeof target.content === 'string'
        ? [{ type: 'text' as const, text: target.content }]
        : [...target.content]
      const next = [...transformed]
      next[targetIndex] = {
        ...target,
        content: [...baseContent, ...ephemeralImages],
      }
      return next
    }
  }

  const after = session.agent.afterToolCall
  session.agent.afterToolCall = async (context, signal) => {
    const result = await after?.(context, signal)
    const terminal = terminalResults.get(context.toolCall.id)
    if (!terminal) return result
    terminalResults.delete(context.toolCall.id)
    const details: unknown = result?.details ?? context.result.details
    return { ...result, details: { ...(details && typeof details === 'object' ? details : {}), ...terminal } }
  }
  const before = session.agent.beforeToolCall
  session.agent.beforeToolCall = async (context, toolSignal) => {
    signal.throwIfAborted()
    toolSignal?.throwIfAborted()
    const name = context.toolCall.name
    const args = context.args as Record<string, unknown>
    if (WORKSPACE_PATH_TOOLS.has(name)) {
      if (!workspace) return { block: true, reason: 'No workspace selected.' }
      try {
        args.path = await resolveWorkspacePath(workspace, typeof args.path === 'string' ? args.path : '.', name === 'write')
      } catch {
        return { block: true, reason: 'Path is missing or outside the authorized workspace.' }
      }
    }
    if (APPROVAL_GUARDED_TOOLS.has(name) || name.startsWith('mcp__')) {
      const origin = options.origin ?? 'text'
      const decision = classifyToolApproval({
        toolName: name,
        args,
        origin,
        trustedScopes: options.trustedScopes ?? new Set(),
      })
      if (decision.decision === 'ask') {
        let argsSummary: string | undefined
        if (name.startsWith('mcp__')) {
          try {
            argsSummary = JSON.stringify(args ?? {}, null, 2).slice(0, 4000)
          } catch {
            argsSummary = '[unserializable arguments]'
          }
        }
        const allowed = await options.authorize({
          toolCallId: context.toolCall.id,
          name,
          cwd,
          command: typeof args.command === 'string' ? args.command : undefined,
          url: typeof args.url === 'string' ? args.url : undefined,
          tier: decision.tier,
          trustScope: decision.trustScope,
          origin,
          path: typeof args.path === 'string' ? args.path : undefined,
          ...(argsSummary !== undefined ? { argsSummary } : {}),
        }, toolSignal)
        signal.throwIfAborted()
        toolSignal?.throwIfAborted()
        if (!allowed) return { block: true, reason: 'The user denied this operation. Do not retry or use another tool to perform it.' }
      }
    }
    return before?.(context, toolSignal)
  }
  return session
}
