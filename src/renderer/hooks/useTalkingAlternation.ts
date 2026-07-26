import { useEffect, useRef } from 'react'
import type { Expression } from '../../shared/types'

/**
 * Alternates mascot expressions while a reply streams.
 *
 * Callback refs keep the timer tied only to the streaming lifecycle: renderer
 * re-renders cannot restart it or leave a callback closing over stale state.
 */
export function useTalkingAlternation(
  isStreaming: boolean,
  setExpression: (expression: Expression) => void,
  getExpression: () => Expression,
): void {
  const setExpressionRef = useRef(setExpression)
  const getExpressionRef = useRef(getExpression)

  setExpressionRef.current = setExpression
  getExpressionRef.current = getExpression

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let disposed = false
    let nextIsTalking = false

    const restoreIdle = () => {
      const current = getExpressionRef.current()
      if (current === 'talking' || current === 'thinking') {
        setExpressionRef.current('idle')
      }
    }

    if (!isStreaming) {
      restoreIdle()
      return
    }

    const schedule = () => {
      timer = setTimeout(() => {
        if (disposed) return
        setExpressionRef.current(
          nextIsTalking ? 'talking' : 'thinking',
        )
        nextIsTalking = !nextIsTalking
        schedule()
      }, 2_000 + Math.random() * 3_000)
    }
    schedule()

    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
      restoreIdle()
    }
  }, [isStreaming])
}
