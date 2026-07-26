import React, { useState, useEffect, useCallback } from 'react'

interface SessionItem {
  id: string
  title: string
  messageCount: number
  updatedAt: number
}

interface SidebarProps {
  isOpen: boolean
  onToggle: () => void
  onSelectSession: (id: string) => void
  onNewSession: () => void
  onDeleteSession: (id: string) => void
  activeSessionId: string
  onOpenSettings: () => void
  onOpenMemoryViewer: () => void
}

const Sidebar: React.FC<SidebarProps> = ({
  isOpen,
  onToggle,
  onSelectSession,
  onNewSession,
  onDeleteSession,
  activeSessionId,
  onOpenSettings,
  onOpenMemoryViewer,
}) => {
  const [sessions, setSessions] = useState<SessionItem[]>([])

  const loadSessions = useCallback(async () => {
    try {
      const list = await window.api.getHistoryList()
      setSessions(list)
    } catch {
      setSessions([])
    }
  }, [])

  useEffect(() => {
    if (isOpen) loadSessions()
  }, [isOpen, loadSessions])

  const handleDeleteClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    const id = (e.currentTarget as HTMLElement).dataset['sessionId']
    if (id) {
      onDeleteSession(id)
      loadSessions()
    }
  }, [onDeleteSession, loadSessions])

  if (!isOpen) return null

  return (
    <div className="w-60 flex-shrink-0 border-r border-surface-200 dark:border-surface-800/50 bg-surface-50 dark:bg-surface-900/30 flex flex-col h-full">
      {/* 头部 */}
      <div className="px-4 py-3 border-b border-surface-200 dark:border-surface-800/40 flex items-center justify-between">
        <span className="text-xs font-medium text-surface-500 dark:text-surface-400">对话记录</span>
        <button
          onClick={onNewSession}
          className="w-6 h-6 flex items-center justify-center rounded-md text-surface-400 dark:text-surface-500 hover:text-surface-700 dark:hover:text-white hover:bg-surface-200 dark:hover:bg-surface-700/50 transition-colors"
          title="新对话"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {/* 列表 */}
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
        {sessions.length === 0 ? (
          <p className="text-[11px] text-surface-400 dark:text-surface-600 text-center mt-8">暂无对话</p>
        ) : (
          sessions.map((s) => (
            <div
              key={s.id}
              onClick={() => onSelectSession(s.id)}
              className={`group flex items-center gap-2 px-3 py-2 rounded-lg cursor-pointer transition-all
                ${s.id === activeSessionId
                  ? 'bg-surface-200 dark:bg-surface-800/80 text-surface-900 dark:text-surface-200'
                  : 'text-surface-500 dark:text-surface-400 hover:bg-surface-100 dark:hover:bg-surface-800/40 hover:text-surface-700 dark:hover:text-surface-300'
                }`}
            >
              <span className="flex-1 text-xs truncate">{s.title || '新对话'}</span>
              <span className="text-[10px] text-surface-400 dark:text-surface-600 flex-shrink-0">{s.messageCount}</span>
              <button
                data-session-id={s.id}
                onClick={handleDeleteClick}
                className="w-5 h-5 flex items-center justify-center rounded text-surface-400 dark:text-surface-600 hover:text-red-500 opacity-0 group-hover:opacity-100 transition-all"
              >
                <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M5 2h6l1 1h3v1H1V3h3l1-1zM3 6h10l-.7 8.4a1 1 0 01-1 .6H4.7a1 1 0 01-1-.6L3 6z" />
                </svg>
              </button>
            </div>
          ))
        )}
      </div>

      {/* 底部操作 */}
      <div className="px-3 py-3 border-t border-surface-200 dark:border-surface-800/40 space-y-1">
        <button
          onClick={() => window.api.toggleMascot()}
          className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs text-surface-400 dark:text-surface-500 hover:text-surface-700 dark:hover:text-surface-300 hover:bg-surface-100 dark:hover:bg-surface-800/40 transition-colors"
          title="显示/隐藏桌面精灵"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
            <circle cx="8" cy="5" r="3" />
            <path d="M1 14c0-3.3 3.1-6 7-6s7 2.7 7 6" fill="none" stroke="currentColor" strokeWidth="1.2" />
          </svg>
          桌面精灵
        </button>
        <button
          onClick={onOpenMemoryViewer}
          className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs text-surface-400 dark:text-surface-500 hover:text-surface-700 dark:hover:text-surface-300 hover:bg-surface-100 dark:hover:bg-surface-800/40 transition-colors"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
            <path d="M2 3a1 1 0 011-1h2.586a1 1 0 01.707.293l1.414 1.414a1 1 0 00.707.293H13a1 1 0 011 1v7a1 1 0 01-1 1H3a1 1 0 01-1-1V3z" />
            <path d="M5.5 8.5h5M8 6v5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" opacity="0.5" />
          </svg>
          记忆
        </button>
        <button
          onClick={onOpenSettings}
          className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs text-surface-400 dark:text-surface-500 hover:text-surface-700 dark:hover:text-surface-300 hover:bg-surface-100 dark:hover:bg-surface-800/40 transition-colors"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 10a2 2 0 100-4 2 2 0 000 4z" />
            <path fillRule="evenodd" d="M7.25 0a.75.75 0 01.75.75v.79a5.9 5.9 0 011.61.68l.57-.57a.75.75 0 011.06 1.06l-.57.57a5.94 5.94 0 01.68 1.54h.9a.75.75 0 010 1.5h-.9a5.94 5.94 0 01-.68 1.61l.57.57a.75.75 0 11-1.06 1.06l-.57-.57a5.9 5.9 0 01-1.61.68v.79a.75.75 0 01-1.5 0v-.9a5.9 5.9 0 01-1.61-.68l-.57.57a.75.75 0 01-1.06-1.06l.57-.57a5.94 5.94 0 01-.68-1.61H1.5a.75.75 0 010-1.5h.9c.16-.56.39-1.07.68-1.54l-.57-.57a.75.75 0 011.06-1.06l.57.57A5.9 5.9 0 015.5 2.36V.75A.75.75 0 017.25 0z" clipRule="evenodd" />
          </svg>
          设置
        </button>
      </div>
    </div>
  )
}

export default React.memo(Sidebar)
