import type {
  SettingsUpdate,
  SettingsView,
} from '../../shared/settings'
import type {
  LocalSkillSummary,
  McpServerConfig,
  McpServerStatus,
} from '../../shared/types'
import type {
  ConversationCommandResult,
  AgentSessionSummary,
  ConversationSnapshot,
  ConversationUpdate,
  DesktopSnapshotPreview,
  MascotStatusBubble,
  SessionFileChange,
  SpeechAudioPacket,
  SpeechSttState,
} from '../../shared/conversation'

declare global {
  interface Window {
    /** 缩放拖拽中——Live2DAvatar 感知此标志跳过 renderer.resize() 避免频闪 */
    __mascotResizing?: boolean
    api: {
      send: (
        text: string,
        options?: { origin?: 'text' | 'voice'; snapshotToken?: string },
      ) => Promise<ConversationCommandResult>
      cancel: () => Promise<ConversationCommandResult>
      switchSession: (
        sessionId: string,
      ) => Promise<ConversationCommandResult>
      newSession: (options?: { workspacePath?: string | null }) => Promise<ConversationCommandResult>
      chooseWorkspace: () => Promise<string | null>
      getModels: () => Promise<Array<{ provider: string; id: string; name: string }>>
      importLegacy: (sessionId: string) => Promise<ConversationCommandResult>
      authorizeTool: (
        requestId: string,
        allowed: boolean,
        trustSession?: boolean,
      ) => Promise<ConversationCommandResult>
      deleteSession: (
        sessionId: string,
      ) => Promise<ConversationCommandResult>
      authorizeWebpage: (
        requestId: string,
        allowed: boolean,
      ) => Promise<ConversationCommandResult>
      getConversationSnapshot: () => Promise<ConversationSnapshot>
      onConversationUpdate: (
        cb: (update: ConversationUpdate) => void,
      ) => () => void
      captureDesktopSnapshot: (
        mode?: 'screen' | 'clipboard',
      ) => Promise<DesktopSnapshotPreview | null>
      clearDesktopSnapshot: (token?: string) => Promise<void>
      listSessionChanges: () => Promise<SessionFileChange[]>
      revertSessionChange: (changeId: string) => Promise<SessionFileChange>
      getSettings: () => Promise<SettingsView>
      setSettings: (s: SettingsUpdate) => Promise<SettingsView>
      listLocalSkills: () => Promise<LocalSkillSummary[]>
      testMcpServer: (config: McpServerConfig) => Promise<McpServerStatus>
      testConnection: (s: Record<string, unknown>, service: string) => Promise<{ ok: boolean; message: string }>
      getHistoryList: () => Promise<AgentSessionSummary[]>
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
      getAllFacts: () => Promise<
        Array<{
          id: string
          kind: 'user_fact' | 'shared_episode'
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
      toggleMascot: () => void
      mascotDrag: (payload: { action: string; screenX: number; screenY: number }) => void
      mascotResize: (size: { width: number; height: number; corner?: 'nw' | 'ne' | 'sw' | 'se' }) => void
      mascotInteractive: (interactive: boolean) => void
      openQuickBar: () => void
      onMouthLevel: (cb: (level: number) => void) => () => void
      onStatusBubble: (cb: (bubble: MascotStatusBubble | null) => void) => () => void
      toggleQuickBar: () => void
      hideQuickBar: () => void
      openMainFromQuickBar: () => void
      onSpeechAudioPlay: (cb: (packet: SpeechAudioPacket) => void) => () => void
      onSpeechAudioReset: (cb: (payload?: { runId?: string | null }) => void) => () => void
      reportSpeechPlayback: (state: { playing: boolean; runId?: string | null }) => void
      reportMouthLevel: (level: number) => void
      transcribeSpeech: (
        audio: Uint8Array,
        mimeType: string,
        language?: string,
      ) => Promise<{ ok: boolean; text?: string; error?: string }>
      onSpeechSttStart: (cb: () => void) => () => void
      onSpeechSttStop: (cb: () => void) => () => void
      reportSpeechSttState: (state: SpeechSttState) => void
    }
  }
}
