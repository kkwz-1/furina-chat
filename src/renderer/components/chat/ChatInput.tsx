import React, { useState, useCallback, useRef, useEffect, type KeyboardEvent } from 'react'
import { useChatStore } from '../../store/chatStore'

interface ChatInputProps {
  onSend: (text: string) => void
  onCancel: () => void
  isStreaming: boolean
}

const ChatInput: React.FC<ChatInputProps> = ({
  onSend,
  onCancel,
  isStreaming,
}) => {
  const [text, setText] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const focusMode = useChatStore(s => s.focusMode)
  const sessionId = useChatStore(s => s.activeSessionId)
  useEffect(() => { setText('') }, [sessionId])

  useEffect(() => {
    const el = textareaRef.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = Math.min(el.scrollHeight, 120) + 'px'
    }
  }, [text])

  useEffect(() => {
    if (!isStreaming) textareaRef.current?.focus()
  }, [isStreaming])

  const handleSend = useCallback(() => {
    if (!text.trim() || isStreaming) return
    onSend(text)
    setText('')
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
  }, [text, isStreaming, onSend])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        handleSend()
      }
    },
    [handleSend],
  )

  return (
    <div className="px-4 pb-4 pt-2">
      <div className="flex items-end gap-2 bg-surface-100 dark:bg-surface-800/60 border border-surface-200 dark:border-surface-700/40 rounded-2xl px-2 py-1.5 focus-within:border-amber-500/40 focus-within:bg-surface-50 dark:focus-within:bg-surface-800/80 transition-all duration-200">
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={focusMode ? '专注模式：直接输入问题或任务…' : '和芙宁娜聊聊，或交给她一项任务…'}
          maxLength={8000}
          rows={1}
          disabled={isStreaming}
          className="flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-surface-900 dark:text-white placeholder-surface-400 dark:placeholder-surface-500 focus:outline-none disabled:opacity-50"
        />
        {isStreaming ? (
          <button
            onClick={onCancel}
            className="flex-shrink-0 mb-1 mr-1 px-3 py-1 rounded-lg text-xs font-medium bg-red-500/10 text-red-500 dark:text-red-400 hover:bg-red-500/20 dark:hover:bg-red-500/25 transition-colors"
          >
            停止
          </button>
        ) : (
          <button
            onClick={handleSend}
            disabled={!text.trim()}
            className="flex-shrink-0 mb-1 mr-1 w-8 h-8 flex items-center justify-center rounded-lg bg-amber-500/80 text-white hover:bg-amber-500 disabled:opacity-20 disabled:cursor-not-allowed transition-all"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
              <path d="M1.5 1.5L14.5 8L1.5 14.5L3.5 8Z" />
            </svg>
          </button>
        )}
      </div>
      <p className="text-[10px] text-surface-400 dark:text-surface-600 mt-1.5 text-center">
        {focusMode ? '专注模式已开启 · Enter 发送 · Shift + Enter 换行' : 'Enter 发送 · Shift + Enter 换行'}
      </p>
    </div>
  )
}

export default React.memo(ChatInput)
