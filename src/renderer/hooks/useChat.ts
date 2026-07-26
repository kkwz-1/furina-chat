import { useCallback, useEffect } from 'react'
import { useChatStore } from '../store/chatStore'

export function useChat() {
  const store = useChatStore

  // === IPC 事件监听 ===

  useEffect(() => {
    const unsubs = [
      window.api.onToken((token) => {
        store.getState().appendToLastMessage(token)
      }),

      window.api.onDone(() => {
        const s = store.getState()
        s.finishLastMessage()
        s.setIsStreaming(false)
        s.setStatus('idle')
        s.setExpression('happy')
        setTimeout(() => s.setExpression('idle'), 2000)
      }),

      window.api.onError((msg) => {
        const s = store.getState()
        s.finishLastMessage()
        const msgs = s.messages
        const last = msgs[msgs.length - 1]
        // 只在消息为空时注入错误文本（避免覆盖已流式输出的内容）
        if (last && last.role === 'assistant' && !last.content) {
          s.appendToLastMessage(`❌ ${msg}`)
          s.finishLastMessage()
        }
        s.setIsStreaming(false)
        s.setStatus('error')
        s.setExpression('confused')
        setTimeout(() => {
          s.setStatus('idle')
          s.setExpression('idle')
        }, 4000)
      }),

      window.api.onToolStart(() => {
        store.getState().setStatus('tool_calling')
        store.getState().setExpression('thinking')
      }),

      window.api.onToolDone(() => {
        store.getState().setStatus('streaming')
        store.getState().setExpression('talking')
      }),
    ]

    return () => unsubs.forEach((unsub) => unsub())
  }, []) // 空依赖：store 是模块级单例，稳定引用

  // === 发送消息 ===

  const sendMessage = useCallback(
    async (text: string) => {
      const s = store.getState()
      if (!text.trim() || s.isStreaming) return

      const fullText = text.trim()

      // 用户消息
      s.addMessage({
        id: `msg_${Date.now()}`,
        role: 'user',
        content: text.trim(),
        timestamp: Date.now(),
      })

      // AI 占位
      s.addMessage({
        id: `msg_${Date.now() + 1}`,
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        isStreaming: true,
      })

      s.setStatus('sending')
      s.setExpression('thinking')
      s.setIsStreaming(true)

      try {
        await window.api.sendMessage(fullText)
        s.setStatus('streaming')
        s.setExpression('talking')
      } catch (err) {
        // 预检错误（如 API Key 缺失）：IPC 直接抛异常
        const message = err instanceof Error ? err.message : String(err ?? '')
        s.appendToLastMessage(`❌ ${message}`)
        s.finishLastMessage()
        s.setIsStreaming(false)
        s.setStatus('error')
        s.setExpression('confused')
        setTimeout(() => {
          s.setStatus('idle')
          s.setExpression('idle')
        }, 4000)
      }
    },
    [], // store 是稳定引用
  )

  // === 取消 ===

  const cancelMessage = useCallback(() => {
    window.api.cancelMessage()
    const s = store.getState()
    s.setIsStreaming(false)
    s.setStatus('idle')
    s.setExpression('idle')
  }, [])

  return {
    messages: useChatStore((s) => s.messages),
    sendMessage,
    cancelMessage,
    isStreaming: useChatStore((s) => s.isStreaming),
    status: useChatStore((s) => s.status),
  }
}
