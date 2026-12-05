import { useState, useEffect, useRef } from 'react'
import type { Expression } from '../../../shared/types'
import type { MascotStatusBubble } from '../../../shared/conversation'
import { useTalkingAlternation } from '../../hooks/useTalkingAlternation'

const DEFAULT_TRANSIENT_BUBBLE_TTL_MS = 4000

/**
 * 桌面精灵窗口的表情、口型标量与状态气泡管理
 * 监听广播 IPC 事件，独立维护 expression + isStreaming + mouthLevel + statusBubble。
 */
export function useMascotState() {
  const [expression, setExpression] = useState<Expression>('idle')
  const [isStreaming, setIsStreaming] = useState(false)
  const [mouthLevel, setMouthLevel] = useState(0)
  const [statusBubble, setStatusBubble] = useState<MascotStatusBubble | null>(null)
  const expressionRef = useRef<Expression>(expression)
  const activeRunIdRef = useRef<string | null>(null)
  expressionRef.current = expression

  useTalkingAlternation(
    isStreaming && !(mouthLevel > 0.01),
    setExpression,
    () => expressionRef.current,
  )

  // === IPC 事件监听 ===
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = []
    let bubbleTimer: ReturnType<typeof setTimeout> | null = null

    const clearBubbleTimer = () => {
      if (bubbleTimer) {
        clearTimeout(bubbleTimer)
        bubbleTimer = null
      }
    }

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

      window.api.onMouthLevel((level) => {
        if (typeof level !== 'number' || !Number.isFinite(level)) {
          setMouthLevel(0)
          return
        }
        setMouthLevel(Math.min(1, Math.max(0, level)))
      }),

      window.api.onStatusBubble((bubble) => {
        clearBubbleTimer()
        if (!bubble || !bubble.text) {
          setStatusBubble(null)
          return
        }
        setStatusBubble(bubble)
        const ttl =
          typeof bubble.ttlMs === 'number'
            ? bubble.ttlMs
            : bubble.tone === 'done' || bubble.tone === 'error' || bubble.tone === 'idle'
              ? DEFAULT_TRANSIENT_BUBBLE_TTL_MS
              : 0
        if (ttl > 0) {
          bubbleTimer = setTimeout(() => {
            bubbleTimer = null
            setStatusBubble(null)
          }, ttl)
        }
      }),
    ]

    return () => {
      unsubs.forEach((fn) => fn())
      timers.forEach((t) => clearTimeout(t))
      clearBubbleTimer()
    }
  }, []) // useState setters are stable

  return { expression, isStreaming, mouthLevel, statusBubble }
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
