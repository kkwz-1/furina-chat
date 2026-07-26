import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS } from '../shared/types'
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
  send: (text: string) =>
    execute({ type: 'send', commandId: createCommandId(), text }),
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
    callback: (
      payload:
        | Uint8Array
        | { runId: string; audioData: Uint8Array }
    ) => void,
  ) => listen(IPC_CHANNELS.CHAT_AUDIO, callback),
  onAudioDone: (
    callback: (payload?: { runId?: string }) => void,
  ) => listen(IPC_CHANNELS.CHAT_AUDIO_DONE, callback),
  onAudioReset: (
    callback: (payload: { runId?: string }) => void,
  ) => listen(IPC_CHANNELS.CHAT_AUDIO_RESET, callback),
})
