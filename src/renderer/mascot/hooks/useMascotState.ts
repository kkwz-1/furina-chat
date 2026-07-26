import { useState, useEffect, useRef } from 'react'
import type { Expression } from '../../../shared/types'
import { useTalkingAlternation } from '../../hooks/useTalkingAlternation'

/**
 * 桌面精灵窗口的表情状态管理
 * 监听广播 IPC 事件，独立维护 expression + isStreaming。
 */
export function useMascotState() {
  const [expression, setExpression] = useState<Expression>('idle')
  const [isStreaming, setIsStreaming] = useState(false)
  const expressionRef = useRef<Expression>(expression)
  expressionRef.current = expression

  useTalkingAlternation(isStreaming, setExpression, () => expressionRef.current)

  // === IPC 事件监听 ===
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = []

    const unsubs = [
      window.api.onToken(() => {
        setIsStreaming(true)
      }),

      window.api.onDone(() => {
        setIsStreaming(false)
        setExpression('happy')
        timers.push(setTimeout(() => setExpression('idle'), 2000))
      }),

      window.api.onError(() => {
        setIsStreaming(false)
        setExpression('confused')
        timers.push(setTimeout(() => setExpression('idle'), 4000))
      }),

      window.api.onToolStart(() => {
        setIsStreaming(true)
        setExpression('thinking')
      }),

      window.api.onToolDone(() => {
        setIsStreaming(true)
        setExpression('talking')
      }),
    ]

    return () => {
      unsubs.forEach((fn) => fn())
      timers.forEach((t) => clearTimeout(t))
    }
  }, []) // useState setters are stable

  return { expression, isStreaming }
}
