import React, { useRef, useEffect, useState, useCallback } from 'react'
import type { Message } from '../../../shared/types'
import MessageBubble from './MessageBubble'
import ChatInput from './ChatInput'
import { useChatStore } from '../../store/chatStore'
import type { PublicFailure } from '../../../shared/conversation'
import VoiceControls from '../voice/VoiceControls'

interface ChatWindowProps {
  messages: Message[]
  onSend: (text: string) => void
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
  const characterName = useChatStore((s) => s.characterName)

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
      {/* 消息区域 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-6 py-6 space-y-5"
      >
        {messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full select-none">
<p className="text-surface-400 dark:text-surface-400 text-sm font-medium">
             跟{characterName}聊聊
            </p>
          </div>
        ) : (
          messages.map((msg) => (
            <MessageBubble key={msg.id} message={msg} />
          ))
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

      <VoiceControls />

      <ChatInput
        onSend={onSend}
        onCancel={onCancel}
        isStreaming={isStreaming}
      />
    </div>
  )
}

export default React.memo(ChatWindow)
