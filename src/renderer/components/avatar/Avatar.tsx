import React from 'react'
import Live2DAvatar from './Live2DAvatar'
import { useAvatar } from '../../hooks/useAvatar'
import { useTTS } from '../../hooks/useTTS'
import { useChatStore } from '../../store/chatStore'
import type { Expression } from '../../../shared/types'

const Avatar: React.FC = () => {
  const { expression, isStreaming } = useAvatar()
  const { isPlaying, analyserNode } = useTTS(true)
  const characterName = useChatStore((s) => s.characterName)

  // TTS 播放时覆写表情为 talking
  const effectiveExpression: Expression = isPlaying ? 'talking' : expression

  const getStatusText = (): string => {
    if (isPlaying) return '正在说话...'
    if (isStreaming) return '正在输入...'
    switch (expression) {
      case 'thinking': return '思考中...'
      case 'happy': return '开心~'
      case 'surprised': return '哇！'
      case 'confused': return '嗯？'
      case 'blush': return '⁄(⁄ ⁄•⁄ω⁄•⁄ ⁄)⁄'
      default: return ''
    }
  }

  const getStatusColor = (): string => {
    if (isPlaying) return 'text-cyan-400'
    if (isStreaming) return 'text-pink-400'
    switch (expression) {
      case 'happy': return 'text-pink-400'
      case 'surprised': return 'text-yellow-400'
      case 'confused': return 'text-blue-300'
      default: return 'text-slate-400'
    }
  }

  const statusText = getStatusText()

  return (
    <div className="flex flex-col items-center justify-center h-full select-none">
      {/* Live2D 模型画布 */}
      <div className="flex-1 w-full min-h-0">
        <Live2DAvatar
          expression={effectiveExpression}
          isStreaming={isStreaming}
          audioAnalyser={analyserNode}
        />
      </div>

      {/* 状态标签 */}
      {statusText && (
        <div className={`text-xs font-medium transition-colors duration-300 pb-2 ${getStatusColor()}`}>
          {statusText}
        </div>
      )}

      {/* 名字牌 */}
      <div className="px-4 py-1.5 mb-2 rounded-full bg-white/5 border border-white/10 backdrop-blur-sm">
        <span className="text-sm font-medium text-surface-400 dark:text-surface-400">{characterName}</span>
      </div>
    </div>
  )
}

export default React.memo(Avatar)
