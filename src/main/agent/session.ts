import {
  createAgentSession, DefaultResourceLoader, SettingsManager,
  type SessionManager,
} from '@earendil-works/pi-coding-agent'
import type { AppSettings } from '../../shared/types'
import { createRunModel } from './models'
import { createDesktopTools, type WebTools, type TerminalResult } from './tools'
import { resolveWorkspacePath, resolveWorkspaceRoot } from './workspace'

export interface DesktopSessionOptions {
  manager: SessionManager
  agentDir: string
  workspacePath: string | null
  settings: AppSettings
  signal: AbortSignal
  systemPrompt?: string
  proactive?: boolean
  web: WebTools
  authorize(input: { toolCallId: string; name: string; command?: string; url?: string; cwd: string }, signal?: AbortSignal): Promise<boolean>
}

export async function createDesktopSession(options: DesktopSessionOptions) {
  const { manager, settings, signal } = options
  const workspace = options.workspacePath ? await resolveWorkspaceRoot(options.workspacePath) : null
  // A changed junction or mapped drive must never silently move an existing workspace.
  if (workspace !== options.workspacePath) throw new Error('WORKSPACE_CHANGED')
  const { runtime, model } = await createRunModel(settings, signal)
  const cwd = manager.getCwd()
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } })
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir: options.agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: options.systemPrompt,
    appendSystemPrompt: [workspace
      ? `User-selected workspace: ${workspace}. File tools are restricted to this workspace. Every PowerShell command requires approval. The working directory is not an OS sandbox; commands may affect other locations. Do not ask PowerShell to bypass denied file access.`
      : 'No workspace is selected. Only conversation and web tools are available.'],
  })
  await resourceLoader.reload()
  signal.throwIfAborted()
  const terminalResults = new Map<string, TerminalResult>()
  const tools = options.proactive ? [] : createDesktopTools(workspace, options.web, (id, result) => terminalResults.set(id, result))
  const { session } = await createAgentSession({
    cwd, agentDir: options.agentDir, modelRuntime: runtime, model,
    tools: tools.map(tool => tool.name), customTools: tools,
    sessionManager: manager, settingsManager, resourceLoader,
  })
  session.agent.toolExecution = 'sequential'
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
    if (['read', 'edit', 'write', 'ls', 'find', 'grep'].includes(name)) {
      if (!workspace) return { block: true, reason: 'No workspace selected.' }
      try {
        args.path = await resolveWorkspacePath(workspace, typeof args.path === 'string' ? args.path : '.', name === 'write')
      } catch {
        return { block: true, reason: 'Path is missing or outside the authorized workspace.' }
      }
    }
    if (name === 'powershell' || name === 'open_webpage') {
      const allowed = await options.authorize({
        toolCallId: context.toolCall.id, name, cwd,
        command: typeof args.command === 'string' ? args.command : undefined,
        url: typeof args.url === 'string' ? args.url : undefined,
      }, toolSignal)
      signal.throwIfAborted()
      toolSignal?.throwIfAborted()
      if (!allowed) return { block: true, reason: 'The user denied this operation. Do not retry or use another tool to perform it.' }
    }
    return before?.(context, toolSignal)
  }
  return session
}
