import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react'
import type { Message, ToolCall } from '../../../shared/types'
import MessageBubble from './MessageBubble'
import ChatInput from './ChatInput'
import { useChatStore } from '../../store/chatStore'
import type { PublicFailure } from '../../../shared/conversation'
import ToolActivity from './ToolActivity'
import SessionChangesDrawer from './SessionChangesDrawer'

interface ChatWindowProps {
  messages: Message[]
  onSend: (
    text: string,
    options?: { origin?: 'text' | 'voice'; snapshotToken?: string },
  ) => void
  onCancel: () => void
  isStreaming: boolean
  failure: PublicFailure | null
}

const ChatWindow: React.FC<ChatWindowProps> = ({
  messages,
  onSend,
  onCancel,
  isStreaming,
  failure,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const [userScrolledUp, setUserScrolledUp] = useState(false)
  const snapshot = useChatStore(s => s.conversation.snapshot)
  const focusMode = useChatStore(s => s.focusMode)
  const [workspaceError, setWorkspaceError] = useState('')
  const [changesDrawerOpen, setChangesDrawerOpen] = useState(false)
  const sessionChangesCount = snapshot.sessionChanges?.length ?? 0

  useEffect(() => {
    setChangesDrawerOpen(false)
  }, [snapshot.sessionId])
  const chooseWorkspace = async () => {
    try {
      const workspacePath = await window.api.chooseWorkspace()
      if (!workspacePath) return
      useChatStore.getState().applyConversationResult(await window.api.newSession({ workspacePath }))
      setWorkspaceError('')
    } catch { setWorkspaceError('无法使用该目录，请选择可访问的非磁盘根目录。') }
  }
  const importLegacy = async () => useChatStore.getState().applyConversationResult(await window.api.importLegacy(snapshot.sessionId))
  const items = useMemo(() => {
    const result: Array<{ key: string; message?: Message; tools?: ToolCall[] }> = []
    for (const message of messages) {
      if (message.content || message.isStreaming) result.push({ key: message.id, message })
      if (message.toolCalls?.length) {
        const previous = result[result.length - 1]
        if (previous?.tools) previous.tools.push(...message.toolCalls)
        else result.push({ key: message.toolCalls[0].id, tools: [...message.toolCalls] })
      }
    }
    return result
  }, [messages])

  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (el) {
      const isUp = el.scrollHeight - el.scrollTop - el.clientHeight > 80
      setUserScrolledUp(isUp)
    }
  }, [])

  const scrollToBottom = useCallback(() => {
    setUserScrolledUp(false)
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [])

  useEffect(() => {
    if (!userScrolledUp) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, userScrolledUp])

  return (
    <div className="flex flex-col h-full relative">
      <div className="flex items-center justify-between gap-3 border-b border-surface-200 px-5 py-3 text-xs text-surface-500 dark:border-surface-800">
        <div className="flex items-center gap-2 min-w-0">
          <span className="truncate" title={snapshot.workspacePath ?? undefined}>{snapshot.legacy ? '旧历史 · 只读' : snapshot.workspacePath ?? '闲聊 · 联网（未绑定工作区）'}</span>
          {focusMode && !snapshot.legacy && (
            <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium bg-cyan-500/15 text-cyan-600 dark:text-cyan-400">
              专注模式
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {sessionChangesCount > 0 && (
            <button
              type="button"
              onClick={() => setChangesDrawerOpen(true)}
              className="shrink-0 rounded-md border border-surface-300 dark:border-surface-700 bg-surface-100 dark:bg-surface-800 px-2 py-0.5 text-[11px] font-medium text-surface-700 dark:text-surface-200 hover:border-amber-500/40 hover:text-amber-600 dark:hover:text-amber-400 transition-colors"
              title="查看并撤销当前会话的文件修改"
            >
              改动 ({sessionChangesCount})
            </button>
          )}
          {!snapshot.legacy && <button className="shrink-0 text-amber-600 dark:text-amber-400" onClick={() => { void chooseWorkspace() }} title="选择目录并新建对话">{snapshot.workspacePath ? '更换工作区' : '选择工作区'}</button>}
        </div>
      </div>
      {workspaceError && <p role="alert" className="px-5 pt-2 text-xs text-red-400">{workspaceError}</p>}
      {/* 消息区域 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-6 py-6 space-y-5"
      >
        {messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full select-none">
            <p className="text-surface-400 dark:text-surface-400 text-sm font-medium">
              {focusMode ? '专注模式 · 直接告诉我需要处理的任务或问题' : '和芙宁娜聊聊，或选择工作区一起处理任务'}
            </p>
          </div>
        ) : (
          items.map(item => item.tools ? <ToolActivity key={item.key} tools={item.tools} /> : <MessageBubble key={item.key} message={item.message!} />)
        )}
        <div ref={bottomRef} />
      </div>

      {/* 回到底部 */}
      {userScrolledUp && messages.length > 4 && (
        <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-10">
          <button
            onClick={scrollToBottom}
            className="px-3 py-1.5 rounded-full bg-surface-100 dark:bg-surface-800 border border-surface-200 dark:border-surface-700 text-xs text-surface-400 dark:text-surface-400 hover:text-surface-700 dark:hover:text-white hover:bg-surface-200 dark:hover:bg-surface-700 shadow-lg transition-all"
          >
            回到底部
          </button>
        </div>
      )}

      {failure && (
        <div
          role="alert"
          className="mx-4 mb-2 rounded-xl border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300"
        >
          {failure.message}
        </div>
      )}

      {snapshot.run && <p role="status" className="px-6 text-xs text-surface-400">{snapshot.run.phase === 'cancelling' ? '正在停止…' : snapshot.run.phase === 'authorizing' ? '等待你的确认…' : snapshot.run.phase === 'tool' ? '正在执行工具…' : '正在处理…'}</p>}
      {snapshot.legacy ? <div className="p-5 text-center"><button className="rounded-lg bg-amber-500 px-4 py-2 text-sm text-white" onClick={() => { void importLegacy() }}>导入已完成的文本并继续</button></div> : (

      <ChatInput
        onSend={onSend}
        onCancel={onCancel}
        isStreaming={isStreaming}
      />
      )}

      <SessionChangesDrawer
        isOpen={changesDrawerOpen}
        onClose={() => setChangesDrawerOpen(false)}
      />
    </div>
  )
}

export default React.memo(ChatWindow)
