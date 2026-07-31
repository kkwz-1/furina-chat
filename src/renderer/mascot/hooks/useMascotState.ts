import { useState, useEffect, useRef } from 'react'
import type { Expression } from '../../../shared/types'
import { useTalkingAlternation } from '../../hooks/useTalkingAlternation'
import type { CompanionUpdate } from '../../../shared/companion'

/**
 * 桌面精灵窗口的表情状态管理
 * 监听广播 IPC 事件，独立维护 expression + isStreaming。
 */
export function useMascotState() {
  const [expression, setExpression] = useState<Expression>('idle')
  const [isStreaming, setIsStreaming] = useState(false)
  const expressionRef = useRef<Expression>(expression)
  const activeRunIdRef = useRef<string | null>(null)
  expressionRef.current = expression

  useTalkingAlternation(isStreaming, setExpression, () => expressionRef.current)

  // === IPC 事件监听 ===
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = []

    const unsubs = [
      window.api.onToken((payload) => {
        const runId = readRunId(payload)
        if (runId) activeRunIdRef.current = runId
        setIsStreaming(true)
      }),

      window.api.onDone((payload) => {
        const runId = readRunId(payload)
        if (
          runId
          && activeRunIdRef.current
          && runId !== activeRunIdRef.current
        ) {
          return
        }
        activeRunIdRef.current = null
        setIsStreaming(false)
        if (readOutcome(payload) === 'cancelled') {
          setExpression('idle')
          return
        }
        setExpression('happy')
        timers.push(setTimeout(() => setExpression('idle'), 2000))
      }),

      window.api.onError((payload) => {
        const runId = readRunId(payload)
        if (
          runId
          && activeRunIdRef.current
          && runId !== activeRunIdRef.current
        ) {
          return
        }
        activeRunIdRef.current = null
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

      window.api.onCompanionUpdate((update: CompanionUpdate) => {
        const phase = update.snapshot.phase
        if (
          phase === 'listening'
          || phase === 'capturing'
          || phase === 'transcribing'
          || phase === 'interrupted'
        ) {
          setIsStreaming(false)
          setExpression('idle')
        } else if (phase === 'thinking') {
          setIsStreaming(true)
          setExpression('thinking')
        } else if (phase === 'speaking') {
          setIsStreaming(true)
          setExpression('talking')
        }
      }),
    ]

    return () => {
      unsubs.forEach((fn) => fn())
      timers.forEach((t) => clearTimeout(t))
    }
  }, []) // useState setters are stable

  return { expression, isStreaming }
}

function readRunId(payload: unknown): string | null {
  if (
    payload
    && typeof payload === 'object'
    && typeof (payload as { runId?: unknown }).runId === 'string'
  ) {
    return (payload as { runId: string }).runId
  }
  return null
}

function readOutcome(payload: unknown): string | null {
  if (
    payload
    && typeof payload === 'object'
    && typeof (payload as { outcome?: unknown }).outcome === 'string'
  ) {
    return (payload as { outcome: string }).outcome
  }
  return null
}
