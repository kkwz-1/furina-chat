import React, { useState } from 'react'
import type { Message } from '../../../shared/types'
import StreamingText from './StreamingText'
import { useChatStore } from '../../store/chatStore'

interface MessageBubbleProps { message: Message }

const MessageBubble: React.FC<MessageBubbleProps> = ({ message }) => {
  const isUser = message.role === 'user'
  const [hovered, setHovered] = useState(false)
  const removeMessage = useChatStore((s) => s.removeMessage)
  const characterName = useChatStore((s) => s.characterName)

  const handleDelete = () => {
    removeMessage(message.id)
  }

  return (
    <div
      className={`flex gap-3 ${isUser ? 'flex-row-reverse' : 'flex-row'} animate-fade-in group`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* 头像 — 顶部对齐 */}
      <img
        src={isUser ? './avatars/Aether.jpg' : './avatars/furina.jpg'}
        alt={isUser ? '我' : characterName}
        className="flex-shrink-0 w-8 h-8 rounded-full object-cover border border-surface-200 dark:border-surface-600/30 self-start"
      />

      {/* 气泡 */}
      <div className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} max-w-[75%]`}>
        {/* 工具调用 */}
        {message.toolCalls && message.toolCalls.length > 0 && (
          <div className="mb-2 space-y-1 w-full">
            {message.toolCalls.map((tc) => (
              <div
                key={tc.id}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs
                  ${tc.status === 'running' ? 'bg-yellow-500/10 border border-yellow-500/20 text-yellow-600 dark:text-yellow-400'
                  : tc.status === 'done' ? 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                  : tc.status === 'error' ? 'bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400'
                  : 'bg-surface-100 dark:bg-surface-800/50 border border-surface-200 dark:border-surface-700/30 text-surface-500 dark:text-surface-400'}`}
              >
                <span>{tc.name === 'web_search' ? '🔍' : '🌐'}</span>
                <span className="flex-1 truncate">
                  {tc.name === 'web_search' ? `搜索: ${tc.arguments?.query || ''}` : `打开: ${tc.arguments?.url || ''}`}
                </span>
                {tc.status === 'running' && (
                  <span className="flex gap-0.5">
                    <span className="w-1 h-1 rounded-full bg-yellow-400 animate-pulse-soft" />
                    <span className="w-1 h-1 rounded-full bg-yellow-400 animate-pulse-soft" style={{ animationDelay: '0.2s' }} />
                    <span className="w-1 h-1 rounded-full bg-yellow-400 animate-pulse-soft" style={{ animationDelay: '0.4s' }} />
                  </span>
                )}
                {tc.status === 'done' && <span className="text-emerald-500 dark:text-emerald-400">✓</span>}
                {tc.status === 'error' && <span className="text-red-500 dark:text-red-400">✗</span>}
              </div>
            ))}
          </div>
        )}

        {/* 消息内容 */}
        <div
          className={`relative px-4 py-2.5 rounded-2xl text-sm leading-relaxed
            ${isUser
              ? 'bg-amber-500/10 dark:bg-amber-500/15 text-surface-800 dark:text-surface-100 rounded-tr-md'
              : 'bg-surface-100 dark:bg-surface-800/70 text-surface-800 dark:text-surface-200 rounded-tl-md'
            }`}
        >
          <StreamingText text={message.content} isStreaming={!!message.isStreaming} />

          {/* 删除按钮 */}
          {hovered && !message.isStreaming && (
            <button
              onClick={handleDelete}
              className={`absolute -top-1.5 w-5 h-5 flex items-center justify-center rounded-full
                bg-surface-100 dark:bg-surface-700 border border-surface-300 dark:border-surface-600 text-surface-400 dark:text-surface-400 hover:text-red-500 hover:border-red-500/50
                transition-all ${isUser ? '-left-1.5' : '-right-1.5'}`}
              title="删除此消息"
            >
              <svg width="9" height="9" viewBox="0 0 16 16" fill="currentColor">
                <path d="M5 2h6l1 1h3v1H1V3h3l1-1zM3 6h10l-.7 8.4a1 1 0 01-1 .6H4.7a1 1 0 01-1-.6L3 6z" />
              </svg>
            </button>
          )}
        </div>

        {/* 时间 */}
        <span className="mt-1 text-[10px] text-surface-400 dark:text-surface-600 px-1">
          {formatTime(message.timestamp)}
          {message.finishReason === 'cancelled' && ' · 已取消'}
          {message.finishReason === 'failed' && ' · 失败'}
        </span>
      </div>
    </div>
  )
}

function formatTime(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  const d = new Date(ts)
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
}

export default React.memo(MessageBubble)
