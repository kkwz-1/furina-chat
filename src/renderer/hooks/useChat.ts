import { useCallback, useEffect } from 'react'
import type { ConversationUpdate } from '../../shared/conversation'
import { useChatStore } from '../store/chatStore'

export interface SendMessageOptions {
  origin?: 'text' | 'voice'
  snapshotToken?: string
}

export function useChat() {
  useEffect(() => {
    let disposed = false

    const applyUpdate = (update: ConversationUpdate): void => {
      useChatStore.getState().applyConversationUpdate(update)
    }

    const unsubscribe = window.api.onConversationUpdate(applyUpdate)
    void window.api.getConversationSnapshot().then((snapshot) => {
      if (disposed) return
      useChatStore.getState().applyConversationSnapshot(snapshot)
    })
    void window.api
      .getSettings()
      .then((settings) => {
        if (disposed) return
        useChatStore.setState({
          ttsEnabled: Boolean(settings.ttsEnabled),
          sttEnabled: Boolean(settings.sttEnabled),
        })
      })
      .catch(() => {
        // Ignore initial settings sync errors here; App/SettingsDialog also handle errors.
      })

    return () => {
      disposed = true
      unsubscribe()
    }
  }, [])

  const sendMessage = useCallback(
    async (text: string, options?: SendMessageOptions) => {
      const trimmed = text.trim()
      if (!trimmed || useChatStore.getState().isStreaming) return
      const result = await window.api.send(trimmed, options)
      useChatStore.getState().applyConversationResult(result)
    },
    [],
  )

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
    sttEnabled: useChatStore((state) => state.sttEnabled),
    speechSttState: useChatStore((state) => state.speechSttState),
    startStt: useChatStore((state) => state.startStt),
    stopStt: useChatStore((state) => state.stopStt),
    toggleStt: useChatStore((state) => state.toggleStt),
  }
}
