import { useChatStore } from '../store/chatStore'
import type { Expression } from '../../shared/types'
import { useTalkingAlternation } from './useTalkingAlternation'

export function useAvatar() {
  const expression = useChatStore((s) => s.expression)
  const setExpression = useChatStore((s) => s.setExpression)
  const isStreaming = useChatStore((s) => s.isStreaming)

  useTalkingAlternation(isStreaming, setExpression, () => useChatStore.getState().expression)

  const setExpressionWithTimeout = (expr: Expression, duration?: number) => {
    setExpression(expr)
    if (duration && expr !== 'idle' && expr !== 'talking') {
      setTimeout(() => {
        const current = useChatStore.getState()
        if (current.isStreaming) {
          setExpression('talking')
        } else {
          setExpression('idle')
        }
      }, duration)
    }
  }

  return {
    expression,
    isStreaming,
    setExpression: setExpressionWithTimeout,
  }
}
