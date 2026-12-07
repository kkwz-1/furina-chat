import { contextBridge, ipcRenderer } from 'electron'
import type {
  ConversationCommand,
  ConversationCommandResult,
  ConversationSnapshot,
  ConversationUpdate,
  DesktopSnapshotPreview,
  SessionFileChange,
  SpeechAudioPacket,
  SpeechSttState,
} from '../shared/conversation'
import type {
  SettingsUpdate,
  SettingsView,
} from '../shared/settings'
import type {
  LocalSkillSummary,
  McpServerConfig,
  McpServerStatus,
} from '../shared/types'

// Sandboxed Electron preloads cannot require a Rollup-generated sibling
// chunk. Keep this security boundary self-contained instead of importing the
// shared runtime object (type-only imports above are erased).
const IPC_CHANNELS = {
  WORKSPACE_CHOOSE: 'workspace:choose',
  MODELS_LIST: 'models:list',
  CONVERSATION_EXECUTE: 'conversation:execute',
  CONVERSATION_SNAPSHOT: 'conversation:snapshot',
  CONVERSATION_UPDATE: 'conversation:update',
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  SETTINGS_TEST_CONNECTION: 'settings:test-connection',
  HISTORY_LIST: 'history:list',
  MEMORY_LIST: 'memory:list',
  MEMORY_DELETE: 'memory:delete',
  MEMORY_CLEAR: 'memory:clear',
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_MAXIMIZE: 'window:maximize',
  WINDOW_CLOSE: 'window:close',
  MASCOT_TOGGLE: 'mascot:show',
  SESSION_CHANGES_LIST: 'session:changes-list',
  SESSION_CHANGE_REVERT: 'session:change-revert',
  SNAPSHOT_CAPTURE: 'snapshot:capture',
  SNAPSHOT_CLEAR: 'snapshot:clear',
  QUICKBAR_TOGGLE: 'quickbar:toggle',
  QUICKBAR_HIDE: 'quickbar:hide',
  QUICKBAR_OPEN_MAIN: 'quickbar:open-main',
  SPEECH_AUDIO_PLAY: 'speech:audio-play',
  SPEECH_AUDIO_RESET: 'speech:audio-reset',
  SPEECH_PLAYBACK_STATE: 'speech:playback-state',
  SPEECH_MOUTH_LEVEL: 'speech:mouth-level',
  SPEECH_TRANSCRIBE: 'speech:transcribe',
  SPEECH_STT_START: 'speech:stt-start',
  SPEECH_STT_STOP: 'speech:stt-stop',
  SPEECH_STT_STATE: 'speech:stt-state',
  SKILLS_LIST: 'skills:list',
  MCP_TEST_SERVER: 'mcp:test-server',
} as const

let commandSequence = 0

function createCommandId(): string {
  commandSequence += 1
  return `renderer_${Date.now()}_${commandSequence}`
}

function execute(
  command: ConversationCommand,
): Promise<ConversationCommandResult> {
  return ipcRenderer.invoke(IPC_CHANNELS.CONVERSATION_EXECUTE, command)
}

function listen<T>(
  channel: string,
  callback: (payload: T) => void,
): () => void {
  const handler = (
    _event: Electron.IpcRendererEvent,
    payload: T,
  ) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('api', {
  send: (
    text: string,
    options?: { origin?: 'text' | 'voice'; snapshotToken?: string },
  ) =>
    execute({
      type: 'send',
      commandId: createCommandId(),
      text,
      ...(options?.origin ? { origin: options.origin } : {}),
      ...(options?.snapshotToken ? { snapshotToken: options.snapshotToken } : {}),
    }),
  cancel: () =>
    execute({ type: 'cancel', commandId: createCommandId() }),
  switchSession: (sessionId: string) =>
    execute({
      type: 'switchSession',
      commandId: createCommandId(),
      sessionId,
    }),
  newSession: (options: { workspacePath?: string | null } = {}) =>
    execute({ workspacePath: options.workspacePath, type: 'newSession', commandId: createCommandId() }),
  chooseWorkspace: (): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CHOOSE),
  getModels: () => ipcRenderer.invoke(IPC_CHANNELS.MODELS_LIST),
  importLegacy: (sessionId: string) => execute({ type: 'importLegacy', commandId: createCommandId(), sessionId }),
  authorizeTool: (requestId: string, allowed: boolean, trustSession?: boolean) =>
    execute({
      type: 'authorizeTool',
      commandId: createCommandId(),
      requestId,
      allowed,
      ...(typeof trustSession === 'boolean' ? { trustSession } : {}),
    }),
  deleteSession: (sessionId: string) =>
    execute({
      type: 'deleteSession',
      commandId: createCommandId(),
      sessionId,
    }),
  authorizeWebpage: (requestId: string, allowed: boolean) =>
    execute({
      type: 'authorizeWebpage',
      commandId: createCommandId(),
      requestId,
      allowed,
    }),
  getConversationSnapshot: (): Promise<ConversationSnapshot> =>
    ipcRenderer.invoke(IPC_CHANNELS.CONVERSATION_SNAPSHOT),
  onConversationUpdate: (
    callback: (update: ConversationUpdate) => void,
  ) => listen(IPC_CHANNELS.CONVERSATION_UPDATE, callback),
  captureDesktopSnapshot: (
    mode: 'screen' | 'clipboard' = 'screen',
  ): Promise<DesktopSnapshotPreview | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.SNAPSHOT_CAPTURE, mode),
  clearDesktopSnapshot: (token?: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.SNAPSHOT_CLEAR, token),
  listSessionChanges: (): Promise<SessionFileChange[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_CHANGES_LIST),
  revertSessionChange: (changeId: string): Promise<SessionFileChange> =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_CHANGE_REVERT, changeId),

  getSettings: (): Promise<SettingsView> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  setSettings: (settings: SettingsUpdate): Promise<SettingsView> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET, settings),
  listLocalSkills: (): Promise<LocalSkillSummary[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.SKILLS_LIST),
  testMcpServer: (config: McpServerConfig): Promise<McpServerStatus> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_TEST_SERVER, config),
  testConnection: (
    settings: Record<string, unknown>,
    service: string,
  ): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(
      IPC_CHANNELS.SETTINGS_TEST_CONNECTION,
      settings,
      service,
    ),

  getHistoryList: () => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_LIST),
  getAllFacts: () => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_LIST),
  deleteFact: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEMORY_DELETE, id),
  clearAllFacts: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MEMORY_CLEAR),

  minimizeWindow: () =>
    ipcRenderer.send(IPC_CHANNELS.WINDOW_MINIMIZE),
  maximizeWindow: () =>
    ipcRenderer.send(IPC_CHANNELS.WINDOW_MAXIMIZE),
  closeWindow: () =>
    ipcRenderer.send(IPC_CHANNELS.WINDOW_CLOSE),
  toggleMascot: () =>
    ipcRenderer.send(IPC_CHANNELS.MASCOT_TOGGLE),
  toggleQuickBar: () =>
    ipcRenderer.send(IPC_CHANNELS.QUICKBAR_TOGGLE),
  hideQuickBar: () =>
    ipcRenderer.send(IPC_CHANNELS.QUICKBAR_HIDE),
  openMainFromQuickBar: () =>
    ipcRenderer.send(IPC_CHANNELS.QUICKBAR_OPEN_MAIN),
  onSpeechAudioPlay: (
    callback: (packet: SpeechAudioPacket) => void,
  ) => listen(IPC_CHANNELS.SPEECH_AUDIO_PLAY, callback),
  onSpeechAudioReset: (
    callback: (payload?: { runId?: string | null }) => void,
  ) => listen(IPC_CHANNELS.SPEECH_AUDIO_RESET, callback),
  reportSpeechPlayback: (
    state: { playing: boolean; runId?: string | null },
  ) => ipcRenderer.send(IPC_CHANNELS.SPEECH_PLAYBACK_STATE, state),
  reportMouthLevel: (level: number) =>
    ipcRenderer.send(IPC_CHANNELS.SPEECH_MOUTH_LEVEL, level),
  transcribeSpeech: (
    audio: Uint8Array,
    mimeType: string,
    language?: string,
  ): Promise<{ ok: boolean; text?: string; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SPEECH_TRANSCRIBE, {
      audio,
      mimeType,
      ...(language !== undefined ? { language } : {}),
    }),
  onSpeechSttStart: (callback: () => void) =>
    listen(IPC_CHANNELS.SPEECH_STT_START, () => callback()),
  onSpeechSttStop: (callback: () => void) =>
    listen(IPC_CHANNELS.SPEECH_STT_STOP, () => callback()),
  reportSpeechSttState: (state: SpeechSttState) =>
    ipcRenderer.send(IPC_CHANNELS.SPEECH_STT_STATE, state),
})
