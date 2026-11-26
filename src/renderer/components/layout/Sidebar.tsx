import React, { useState, useEffect, useCallback, useRef } from 'react'
import type { AgentSessionSummary } from '../../../shared/conversation'
import { useChatStore } from '../../store/chatStore'

interface SidebarProps {
  isOpen: boolean
  onSelectSession: (id: string) => void
  onNewSession: () => void
  onDeleteSession: (id: string) => void
  activeSessionId: string
  onOpenSettings: () => void
  onOpenMemoryViewer: () => void
}

function Sidebar({ isOpen, onSelectSession, onNewSession, onDeleteSession, activeSessionId, onOpenSettings, onOpenMemoryViewer }: SidebarProps) {
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([])
  const companionEnabled = useChatStore(state => state.companionEnabled)
  const running = useChatStore(state => state.isStreaming)
  const prevRef = useRef<{ isOpen: boolean; activeSessionId: string; running: boolean } | null>(null)
  const load = useCallback(async () => { setSessions(await window.api.getHistoryList()) }, [])
  useEffect(() => {
    const prev = prevRef.current
    prevRef.current = { isOpen, activeSessionId, running }
    if (!isOpen) return
    const opened = !prev || !prev.isOpen
    const sessionChanged = Boolean(prev && prev.activeSessionId !== activeSessionId)
    const runCompleted = Boolean(prev && prev.running && !running)
    if (opened || sessionChanged || runCompleted) {
      void load().catch(() => setSessions([]))
    }
  }, [isOpen, load, activeSessionId, running])
  const newCompanion = async () => {
    useChatStore.getState().applyConversationResult(await window.api.newSession({ mode: 'companion' }))
  }
  if (!isOpen) return null
  const button = 'rounded-lg px-3 py-2 text-left text-xs hover:bg-surface-200 dark:hover:bg-surface-800'
  return <aside className="flex h-full w-60 flex-shrink-0 flex-col border-r border-surface-200 bg-surface-50 text-surface-600 dark:border-surface-800 dark:bg-surface-900/30 dark:text-surface-300">
    <div className="flex flex-col gap-1 border-b border-surface-200 p-3 dark:border-surface-800">
      <button className={button} onClick={onNewSession}>＋ 新任务</button>
      {companionEnabled && <button className={button} onClick={() => { void newCompanion() }}>＋ 陪伴会话</button>}
    </div>
    <nav aria-label="任务列表" className="flex-1 space-y-1 overflow-y-auto p-2">
      {sessions.map(session => <div key={session.id} className={`group flex items-center rounded-lg ${session.id === activeSessionId ? 'bg-surface-200 dark:bg-surface-800' : 'hover:bg-surface-100 dark:hover:bg-surface-800/50'}`}>
        <button onClick={() => onSelectSession(session.id)} className="min-w-0 flex-1 px-3 py-3 text-left" title={session.workspacePath ?? session.title}>
          <span className="block truncate text-xs">{session.title}</span>
          <span className="mt-1 block truncate text-[10px] text-surface-400">{session.legacy ? '旧历史 · 只读' : session.mode === 'companion' ? '陪伴' : session.workspacePath ? session.workspacePath.split(/[\\/]/).pop() : '无工作区'}</span>
        </button>
        {!session.legacy && <button aria-label={`删除 ${session.title}`} className="mr-2 px-1 text-surface-400 opacity-0 hover:text-red-500 focus:opacity-100 group-hover:opacity-100" onClick={() => onDeleteSession(session.id)}>×</button>}
      </div>)}
    </nav>
    <div className="flex flex-col border-t border-surface-200 p-3 dark:border-surface-800">
      {companionEnabled && <><button className={button} onClick={() => window.api.toggleMascot()}>桌面精灵</button><button className={button} onClick={onOpenMemoryViewer}>记忆</button></>}
      <button className={button} onClick={onOpenSettings}>设置</button>
    </div>
  </aside>
}
export default React.memo(Sidebar)
