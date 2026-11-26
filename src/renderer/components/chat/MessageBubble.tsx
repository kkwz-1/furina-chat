import React from 'react'
import type { Message } from '../../../shared/types'
import StreamingText from './StreamingText'
import { useChatStore } from '../../store/chatStore'

const MessageBubble: React.FC<{ message: Message }> = ({ message }) => {
  const isUser = message.role === 'user'
  const companion = useChatStore(state => state.conversation.snapshot.mode === 'companion')
  return <div className={`flex gap-3 ${isUser ? 'flex-row-reverse' : ''}`}>
    {companion ? <img src={isUser ? './avatars/Aether.jpg' : './avatars/furina.jpg'} alt={isUser ? '我' : '芙宁娜'} className="h-8 w-8 flex-shrink-0 rounded-full object-cover" />
      : <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-surface-200 dark:bg-surface-800 text-xs text-surface-500">{isUser ? '我' : 'F'}</div>}
    <div className={`min-w-0 max-w-[90%] ${isUser ? 'text-right' : ''}`}>
      <div className={`rounded-2xl px-4 py-3 text-left text-sm leading-relaxed text-surface-800 dark:text-surface-200 ${isUser ? 'bg-amber-500/10' : 'bg-surface-100 dark:bg-surface-800/50'}`}>
        <StreamingText text={message.content} isStreaming={!!message.isStreaming} />
      </div>
      {message.finishReason === 'cancelled' && <p className="mt-1 text-xs text-surface-400">已取消</p>}
      {message.finishReason === 'failed' && <p className="mt-1 text-xs text-red-400">生成失败</p>}
    </div>
  </div>
}
export default React.memo(MessageBubble)
