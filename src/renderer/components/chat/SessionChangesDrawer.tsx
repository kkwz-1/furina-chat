import React, { useEffect, useState } from 'react'
import type { SessionFileChange } from '../../../shared/conversation'
import { useChatStore } from '../../store/chatStore'

interface SessionChangesDrawerProps {
  isOpen: boolean
  onClose: () => void
}

function formatChangeTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString('zh-CN', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return ''
  }
}

function DiffLines({ diff }: { diff: string }) {
  const lines = diff.split(/\r?\n/)
  return (
    <pre className="mt-2 max-h-72 overflow-auto rounded-lg border border-surface-200 dark:border-surface-700/60 bg-surface-100 dark:bg-surface-950 p-2.5 font-mono text-[11px] leading-relaxed">
      {lines.map((line, index) => {
        let toneClass = 'text-surface-700 dark:text-surface-300'
        if (line.startsWith('+') && !line.startsWith('+++')) {
          toneClass = 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10'
        } else if (line.startsWith('-') && !line.startsWith('---')) {
          toneClass = 'text-red-700 dark:text-red-400 bg-red-500/10'
        } else if (line.startsWith('@@')) {
          toneClass = 'text-cyan-700 dark:text-cyan-400'
        }
        return (
          <div key={index} className={`whitespace-pre-wrap break-all px-1 ${toneClass}`}>
            {line || ' '}
          </div>
        )
      })}
    </pre>
  )
}

const SessionChangesDrawer: React.FC<SessionChangesDrawerProps> = ({
  isOpen,
  onClose,
}) => {
  const snapshot = useChatStore((state) => state.conversation.snapshot)
  const changes: SessionFileChange[] = snapshot.sessionChanges ?? []
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [revertingId, setRevertingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) return
    setError(null)
    let cancelled = false
    const sessionId = snapshot.sessionId
    if (!sessionId) return
    void window.api
      .listSessionChanges()
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          useChatStore.getState().replaceSessionChanges(sessionId, list)
        }
      })
      .catch(() => {
        // Fallback to snapshot.sessionChanges when listSessionChanges is unavailable.
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, snapshot.sessionId])

  if (!isOpen) return null

  const toggleExpanded = (changeId: string) => {
    setExpandedIds((prev) => ({ ...prev, [changeId]: !prev[changeId] }))
  }

  const handleRevert = async (change: SessionFileChange) => {
    if (change.reverted || revertingId) return
    setRevertingId(change.id)
    setError(null)
    try {
      const updated = await window.api.revertSessionChange(change.id)
      useChatStore.getState().applySessionChangeRevert(updated)
      const list = await window.api.listSessionChanges().catch(() => null)
      if (list && Array.isArray(list)) {
        useChatStore.getState().replaceSessionChanges(change.sessionId, list)
      }
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : '撤销文件修改失败，请检查文件状态。'
      setError(message)
    } finally {
      setRevertingId(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/30 dark:bg-black/50 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-changes-title"
        onClick={(e) => e.stopPropagation()}
        className="no-drag h-full w-full max-w-lg border-l border-surface-200 dark:border-surface-700/60 bg-white dark:bg-surface-900 shadow-2xl flex flex-col"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-surface-200 dark:border-surface-700/60">
          <div className="flex items-center gap-2">
            <h2
              id="session-changes-title"
              className="text-sm font-medium text-surface-900 dark:text-white"
            >
              本会话文件改动
            </h2>
            <span className="rounded-full bg-surface-100 dark:bg-surface-800 px-2 py-0.5 text-[11px] text-surface-600 dark:text-surface-300">
              {changes.length}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭改动抽屉"
            className="w-7 h-7 flex items-center justify-center rounded-lg text-surface-400 hover:text-surface-700 dark:hover:text-white hover:bg-surface-100 dark:hover:bg-surface-800 transition-colors"
          >
            ✕
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mx-5 mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400"
          >
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {changes.length === 0 ? (
            <p className="py-12 text-center text-xs text-surface-400 dark:text-surface-500">
              当前会话暂无文件改动记录。
            </p>
          ) : (
            changes.map((change) => {
              const isExpanded = Boolean(expandedIds[change.id])
              const isReverting = revertingId === change.id
              return (
                <div
                  key={change.id}
                  className="rounded-xl border border-surface-200 dark:border-surface-700/60 bg-surface-50 dark:bg-surface-800/40 p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-xs font-medium text-surface-800 dark:text-surface-100 break-all">
                        {change.relativePath}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span
                          className={`rounded px-1.5 py-0.5 font-medium ${
                            change.existedBefore
                              ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {change.existedBefore ? '已修改' : '新建'}
                        </span>
                        {change.reverted && (
                          <span className="rounded bg-surface-200 dark:bg-surface-700 px-1.5 py-0.5 font-medium text-surface-600 dark:text-surface-300">
                            已撤销
                          </span>
                        )}
                        <span className="text-surface-400 dark:text-surface-500">
                          {formatChangeTime(change.timestamp)}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={change.reverted || isReverting}
                      onClick={() => {
                        void handleRevert(change)
                      }}
                      className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-medium border transition-colors ${
                        change.reverted
                          ? 'cursor-not-allowed border-surface-200 dark:border-surface-700 text-surface-400 dark:text-surface-500'
                          : 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 disabled:opacity-50'
                      }`}
                    >
                      {change.reverted ? '已撤销' : isReverting ? '撤销中…' : '撤销修改'}
                    </button>
                  </div>

                  {change.diff && (
                    <div className="mt-2.5">
                      <button
                        type="button"
                        onClick={() => toggleExpanded(change.id)}
                        className="text-[11px] text-amber-600 dark:text-amber-400 hover:underline"
                      >
                        {isExpanded ? '收起 Diff' : '展开 Diff'}
                      </button>
                      {isExpanded && <DiffLines diff={change.diff} />}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </aside>
    </div>
  )
}

export default React.memo(SessionChangesDrawer)
