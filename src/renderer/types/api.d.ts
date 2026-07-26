import type { Message } from '../../shared/types'

declare global {
  interface Window {
    /** 缩放拖拽中——Live2DAvatar 感知此标志跳过 renderer.resize() 避免频闪 */
    __mascotResizing?: boolean
    api: {
      sendMessage: (text: string) => Promise<void>
      cancelMessage: () => void
      deleteMessage: (messageId: string, role: string, content: string) => Promise<void>
      newSession: () => Promise<void>
      getSettings: () => Promise<{
        apiKey: string
        tavilyApiKey: string
        characterName: string
        model: string
        baseURL: string
        embeddingEnabled: boolean
        embeddingModel: string
        embeddingApiKey: string
        embeddingBaseURL: string
        vectorWeight: number
        theme: 'light' | 'dark'
        ttsEnabled: boolean
        ttsEngine: 'gpt-sovits' | 'genie'
        gptSovitsWorkPath: string
        gptModelPath: string
        sovitsModelPath: string
        textLang: string
        genieTtsWorkPath: string
        onnxModelDir: string
        refAudioPath: string
        promptText: string
        promptLang: string
        speedFactor: number
      }>
      setSettings: (s: Record<string, unknown>) => Promise<void>
      testConnection: (s: Record<string, unknown>, service: string) => Promise<{ ok: boolean; message: string }>
      getHistoryList: () => Promise<
        Array<{
          id: string
          title: string
          messageCount: number
          createdAt: number
          updatedAt: number
        }>
      >
      loadHistory: (id: string) => Promise<{
        title: string
        messages: Message[]
      } | null>
      deleteHistory: (id: string) => Promise<boolean>
      onToken: (cb: (token: string) => void) => () => void
      onToolStart: (cb: (name: string) => void) => () => void
      onToolDone: (cb: (name: string, result: string) => void) => () => void
      onDone: (cb: () => void) => () => void
      onError: (cb: (msg: string) => void) => () => void
      onAudio: (cb: (audioData: Uint8Array) => void) => () => void
      onAudioDone: (cb: () => void) => () => void
      getAllFacts: () => Promise<
        Array<{
          id: string
          content: string
          category: string
          importance: number
          createdAt: number
          lastRetrievedAt: number
          retrieveCount: number
          source: string
          embedding?: number[]
        }>
      >
      deleteFact: (id: string) => Promise<boolean>
      minimizeWindow: () => void
      maximizeWindow: () => void
      closeWindow: () => void
      closeMascot: () => void
      hideMascot: () => void
      toggleMascot: () => void
      mascotDrag: (payload: { action: string; screenX: number; screenY: number }) => void
      mascotResize: (size: { width: number; height: number; corner?: 'nw' | 'ne' | 'sw' | 'se' }) => void
      mascotInteractive: (interactive: boolean) => void
    }
  }
}
