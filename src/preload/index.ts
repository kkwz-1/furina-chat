import { contextBridge, ipcRenderer } from 'electron'
import type {
  ConversationCommand,
  ConversationCommandResult,
  ConversationSnapshot,
  ConversationUpdate,
} from '../shared/conversation'
import type {
  SettingsUpdate,
  SettingsView,
} from '../shared/settings'
import type {
  CompanionCommand,
  CompanionCommandResult,
  CompanionSnapshot,
  CompanionUpdate,
} from '../shared/companion'
import type { AudioPacket } from '../shared/audio'

// Sandboxed Electron preloads cannot require a Rollup-generated sibling
// chunk. Keep this security boundary self-contained instead of importing the
// shared runtime object (type-only imports above are erased).
const IPC_CHANNELS = {
  CONVERSATION_EXECUTE: 'conversation:execute',
  CONVERSATION_SNAPSHOT: 'conversation:snapshot',
  CONVERSATION_UPDATE: 'conversation:update',
  COMPANION_EXECUTE: 'companion:execute',
  COMPANION_SNAPSHOT: 'companion:snapshot',
  COMPANION_UPDATE: 'companion:update',
  VOICE_AUDIO_PORT: 'voice:audio-port',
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
  CHAT_AUDIO: 'chat:audio',
  CHAT_AUDIO_DONE: 'chat:audio-done',
  CHAT_AUDIO_RESET: 'chat:audio-reset',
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

function executeCompanion(
  command: CompanionCommand,
): Promise<CompanionCommandResult> {
  return ipcRenderer.invoke(IPC_CHANNELS.COMPANION_EXECUTE, command)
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
  send: async (text: string) => {
    const result = await executeCompanion({ type: 'submitText', text })
    if (!result.conversationResult) {
      throw new Error('TEXT_TURN_DID_NOT_START')
    }
    return result.conversationResult
  },
  cancel: () =>
    execute({ type: 'cancel', commandId: createCommandId() }),
  switchSession: (sessionId: string) =>
    execute({
      type: 'switchSession',
      commandId: createCommandId(),
      sessionId,
    }),
  newSession: () =>
    execute({ type: 'newSession', commandId: createCommandId() }),
  deleteSession: (sessionId: string) =>
    execute({
      type: 'deleteSession',
      commandId: createCommandId(),
      sessionId,
    }),
  deleteMessage: (messageId: string) =>
    execute({
      type: 'deleteMessage',
      commandId: createCommandId(),
      messageId,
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
  enableVoice: () => executeCompanion({ type: 'enableVoice' }),
  disableVoice: () => executeCompanion({ type: 'disableVoice' }),
  setVoicePlaybackActive: (active: boolean) =>
    executeCompanion({ type: 'setPlaybackActive', active }),
  getCompanionSnapshot: (): Promise<CompanionSnapshot> =>
    ipcRenderer.invoke(IPC_CHANNELS.COMPANION_SNAPSHOT),
  onCompanionUpdate: (
    callback: (update: CompanionUpdate) => void,
  ) => listen(IPC_CHANNELS.COMPANION_UPDATE, callback),

  getSettings: (): Promise<SettingsView> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  setSettings: (settings: SettingsUpdate): Promise<SettingsView> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET, settings),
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

  onAudio: (
    callback: (payload: AudioPacket) => void,
  ) => listen(IPC_CHANNELS.CHAT_AUDIO, callback),
  onAudioDone: (
    callback: (payload?: { runId?: string }) => void,
  ) => listen(IPC_CHANNELS.CHAT_AUDIO_DONE, callback),
  onAudioReset: (
    callback: (payload: { runId?: string }) => void,
  ) => listen(IPC_CHANNELS.CHAT_AUDIO_RESET, callback),
})

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (
    event.source !== window
    || !isRecord(event.data)
    || event.data.type !== 'furina:voice-audio-port'
    || event.ports.length !== 1
  ) {
    return
  }
  ipcRenderer.postMessage(
    IPC_CHANNELS.VOICE_AUDIO_PORT,
    null,
    [event.ports[0]],
  )
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
