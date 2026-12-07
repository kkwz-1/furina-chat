import { useEffect, useState } from 'react'
import { useChatStore } from '../../store/chatStore'
import type { ToolAuthorizationPrompt, TrustScope } from '../../../shared/conversation'

function formatMcpToolLabel(name: string): string {
  const rest = name.slice('mcp__'.length)
  const separator = rest.indexOf('__')
  if (separator > 0) {
    return `${rest.slice(0, separator)} / ${rest.slice(separator + 2)}`
  }
  return rest
}

function titleForPrompt(prompt: ToolAuthorizationPrompt): string {
  if (prompt.toolName === 'write') return '允许写入工作区文件？'
  if (prompt.toolName === 'edit') return '允许编辑工作区文件？'
  if (prompt.toolName?.startsWith('mcp__')) {
    return `允许调用 MCP 工具 ${formatMcpToolLabel(prompt.toolName)}？`
  }
  if (prompt.toolName && prompt.toolName !== 'powershell') {
    return `允许执行工具 ${prompt.toolName}？`
  }
  return '允许执行这条 PowerShell 命令？'
}

function trustScopeDescription(scope: TrustScope): string {
  if (scope === 'workspace_edit') {
    return '本会话信任作用域：工作区文件修改（write / edit）。信任后，当前会话后续工作区写入将自动放行。'
  }
  return '本会话信任作用域：只读安全命令。信任后，当前会话后续只读检查命令将自动放行。'
}

export default function ToolAuthorizationDialog() {
  const snapshot = useChatStore((state) => state.conversation.snapshot)
  const prompt = snapshot.toolAuthorization
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    setSubmitting(false)
  }, [prompt?.requestId])

  if (!prompt || prompt.runId !== snapshot.run?.runId) return null

  const isVoiceOrigin = prompt.origin === 'voice'
  const canTrustSession =
    prompt.tier === 'session_trustable' &&
    Boolean(prompt.trustScope) &&
    !isVoiceOrigin

  const isFileTool = prompt.toolName === 'write' || prompt.toolName === 'edit'
  const isMcpTool = Boolean(prompt.toolName?.startsWith('mcp__'))
  const showCommandBlock = Boolean(
    !isMcpTool &&
    prompt.command &&
    (!isFileTool || prompt.command.trim() !== (prompt.path ?? '').trim()),
  )
  const showArgsSummary = Boolean(prompt.argsSummary && prompt.argsSummary.trim().length > 0)

  const respond = async (allowed: boolean, trustSession = false) => {
    if (submitting) return
    setSubmitting(true)
    try {
      const result = await window.api.authorizeTool(
        prompt.requestId,
        allowed,
        canTrustSession ? trustSession : false,
      )
      useChatStore.getState().applyConversationResult(result)
    } catch {
      setSubmitting(false)
    }
  }

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/50 p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="tool-authorization-title"
        className="no-drag w-full max-w-2xl rounded-2xl border border-surface-300 dark:border-surface-700 bg-white dark:bg-surface-900 p-5 text-surface-800 dark:text-surface-200 shadow-xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="tool-authorization-title" className="font-medium">
            {titleForPrompt(prompt)}
          </h2>
          {prompt.toolName && (
            <span className="rounded-md bg-surface-100 dark:bg-surface-800 px-2 py-0.5 font-mono text-[11px] text-surface-600 dark:text-surface-300">
              {prompt.toolName}
            </span>
          )}
        </div>

        <div className="mt-3 space-y-1.5 text-xs">
          {prompt.path && (
            <p className="break-all">
              <span className="text-surface-500 dark:text-surface-400">目标路径：</span>
              <span className="font-mono">{prompt.path}</span>
            </p>
          )}
          {prompt.cwd && (
            <p className="break-all">
              <span className="text-surface-500 dark:text-surface-400">工作目录：</span>
              <span className="font-mono">{prompt.cwd}</span>
            </p>
          )}
        </div>

        {showCommandBlock && (
          <pre className="my-4 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-100 dark:bg-surface-950 p-3 text-xs">
            {prompt.command}
          </pre>
        )}

        {showArgsSummary && (
          <div className="my-4 space-y-1">
            <p className="text-[11px] font-medium text-surface-500 dark:text-surface-400">
              调用参数
            </p>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-100 dark:bg-surface-950 p-3 font-mono text-xs">
              {prompt.argsSummary}
            </pre>
          </div>
        )}

        {isVoiceOrigin ? (
          <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300">
            语音触发的操作必须逐次确认
          </p>
        ) : canTrustSession && prompt.trustScope ? (
          <p className="mt-4 rounded-lg border border-cyan-500/25 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-700 dark:text-cyan-300">
            {trustScopeDescription(prompt.trustScope)}
          </p>
        ) : (
          <p className="mt-4 text-xs text-surface-500">
            {isFileTool
              ? '此修改将直接作用于工作区文件，确认后可随时在「改动」抽屉中撤销。此确认仅对本次调用有效。'
              : isMcpTool
                ? 'MCP 工具由本地配置的外部进程提供，可能读取或修改外部数据。此确认仅对本次调用有效。'
                : '命令可能访问工作区以外的文件、网络或系统。此确认仅对本次调用有效。'}
          </p>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-2.5">
          <button
            type="button"
            disabled={submitting}
            className="rounded-lg border border-surface-300 dark:border-surface-600 px-4 py-2 text-sm hover:bg-surface-100 dark:hover:bg-surface-800 disabled:opacity-50 transition-colors"
            onClick={() => {
              void respond(false, false)
            }}
          >
            拒绝
          </button>
          <button
            type="button"
            disabled={submitting}
            className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-medium text-white hover:bg-amber-600 disabled:opacity-50 transition-colors"
            onClick={() => {
              void respond(true, false)
            }}
          >
            允许本次
          </button>
          {canTrustSession && (
            <button
              type="button"
              disabled={submitting}
              className="rounded-lg bg-cyan-600 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-500 disabled:opacity-50 transition-colors"
              onClick={() => {
                void respond(true, true)
              }}
            >
              本会话信任
            </button>
          )}
        </div>
      </section>
    </div>
  )
}
