import { useCallback, useEffect } from 'react'
import type { ConversationUpdate } from '../../shared/conversation'
import { useChatStore } from '../store/chatStore'
import {
  isAcceptedConversationUpdate,
} from '../store/webpageAuthorization'

export function useChat() {
  useEffect(() => {
    let disposed = false
    const expressionTimers = new Set<ReturnType<typeof setTimeout>>()

    const applyUpdate = (update: ConversationUpdate): void => {
      const store = useChatStore.getState()
      const previousConversation = store.conversation
      const previousRunId = previousConversation.snapshot.run?.runId
      store.applyConversationUpdate(update)
      const canonical = useChatStore.getState()
      if (
        !isAcceptedConversationUpdate(
          previousConversation,
          canonical.conversation,
          update,
        )
      ) {
        return
      }
      const acceptedSnapshot = canonical.conversation.snapshot

      if (
        acceptedSnapshot.run === null
        && previousRunId
        && !acceptedSnapshot.failure
      ) {
        const terminalRevision = acceptedSnapshot.revision
        const timer = setTimeout(() => {
          expressionTimers.delete(timer)
          const current = useChatStore.getState()
          if (
            !current.isStreaming
            && current.conversation.snapshot.revision === terminalRevision
          ) {
            current.setExpression('idle')
          }
        }, 2_000)
        expressionTimers.add(timer)
      }
    }

    const unsubscribe = window.api.onConversationUpdate(applyUpdate)
    void window.api.getConversationSnapshot().then((snapshot) => {
      if (disposed) return
      useChatStore.getState().applyConversationSnapshot(snapshot)
    })

    return () => {
      disposed = true
      unsubscribe()
      for (const timer of expressionTimers) clearTimeout(timer)
      expressionTimers.clear()
    }
  }, [])

  const sendMessage = useCallback(async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || useChatStore.getState().isStreaming) return
    const result = await window.api.send(trimmed)
    useChatStore.getState().applyConversationResult(result)
  }, [])

  const cancelMessage = useCallback(async () => {
    const result = await window.api.cancel()
    useChatStore.getState().applyConversationResult(result)
  }, [])

  return {
    messages: useChatStore((state) => state.messages),
    sendMessage,
    cancelMessage,
    isStreaming: useChatStore((state) => state.isStreaming),
    status: useChatStore((state) => state.status),
    failure: useChatStore((state) => state.failure),
  }
}
