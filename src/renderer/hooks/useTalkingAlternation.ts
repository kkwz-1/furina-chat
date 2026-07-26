import { useEffect, useRef } from 'react'
import type { Expression } from '../../shared/types'

/**
 * Streaming 时在 'talking' 和 'thinking' 之间交替切换表情
 * 使用递归 setTimeout 确保每次间隔重新随机（2-5 秒）
 * 当 isStreaming 变为 false 时自动切回 'idle'
 *
 * 复用于主窗口 Avatar 和桌面精灵 Mascot
 *
 * @param getExpression - 获取当前表情的函数，用于在重置前检查是否已被 onDone/onError 等设置为其他表情
 */
export function useTalkingAlternation(
  isStreaming: boolean,
  setExpression: (expr: Expression) => void,
  getExpression: () => Expression,
): void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 安全切回 idle：仅当表情仍是 talking/thinking（本 hook 设置的状态）时才重置，
  // 避免覆盖 onDone 设置的 happy 或 onError 设置的 confused
  const safeSetIdle = () => {
    const current = getExpression()
    if (current === 'talking' || current === 'thinking') {
      setExpression('idle')
    }
  }

  useEffect(() => {
    if (isStreaming) {
      let isTalking = true
      const tick = () => {
        isTalking = !isTalking
        setExpression(isTalking ? 'talking' : 'thinking')
        timerRef.current = setTimeout(tick, 2000 + Math.random() * 3000)
      }
      timerRef.current = setTimeout(tick, 2000 + Math.random() * 3000)

      return () => {
        if (timerRef.current) {
          clearTimeout(timerRef.current)
          timerRef.current = null
        }
        safeSetIdle()
      }
    } else {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      safeSetIdle()
    }
  }, [isStreaming, setExpression, getExpression])
}
