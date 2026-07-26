import type {
  SettingsUpdate,
  SettingsView,
} from '../../shared/settings'
import type {
  ConversationCommandResult,
  ConversationSnapshot,
  ConversationUpdate,
} from '../../shared/conversation'

type AudioPayload =
  | Uint8Array
  | { runId: string; audioData: Uint8Array }
type AudioResetPayload = { runId?: string }

declare global {
  interface Window {
    /** 缩放拖拽中——Live2DAvatar 感知此标志跳过 renderer.resize() 避免频闪 */
    __mascotResizing?: boolean
    api: {
      send: (text: string) => Promise<ConversationCommandResult>
      cancel: () => Promise<ConversationCommandResult>
      switchSession: (
        sessionId: string,
      ) => Promise<ConversationCommandResult>
      newSession: () => Promise<ConversationCommandResult>
      deleteSession: (
        sessionId: string,
      ) => Promise<ConversationCommandResult>
      deleteMessage: (
        messageId: string,
      ) => Promise<ConversationCommandResult>
      authorizeWebpage: (
        requestId: string,
        allowed: boolean,
      ) => Promise<ConversationCommandResult>
      getConversationSnapshot: () => Promise<ConversationSnapshot>
      onConversationUpdate: (
        cb: (update: ConversationUpdate) => void,
      ) => () => void
      getSettings: () => Promise<SettingsView>
      setSettings: (s: SettingsUpdate) => Promise<SettingsView>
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
      onToken: (cb: (payload: unknown) => void) => () => void
      onToolStart: (cb: (name: string) => void) => () => void
      onToolDone: (cb: (name: string, result: string) => void) => () => void
      onDone: (
        cb: (payload?: {
          runId?: string
          outcome?: 'completed' | 'cancelled'
        }) => void,
      ) => () => void
      onError: (
        cb: (payload?: {
          runId?: string
          outcome?: 'failed'
        }) => void,
      ) => () => void
      onAudio: (cb: (payload: AudioPayload) => void) => () => void
      onAudioDone: (cb: (payload?: { runId?: string }) => void) => () => void
      onAudioReset: (cb: (payload: AudioResetPayload) => void) => () => void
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
      clearAllFacts: () => Promise<boolean>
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
