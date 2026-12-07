import { contextBridge, ipcRenderer } from 'electron'
import type {
  ConversationCommand,
  ConversationCommandResult,
  ConversationSnapshot,
  ConversationUpdate,
  DesktopSnapshotPreview,
  SpeechSttState,
} from '../shared/conversation'

// Sandboxed Electron preloads cannot require a Rollup-generated sibling
// chunk. Keep this security boundary self-contained instead of importing the
// shared runtime object (type-only imports above are erased).
const IPC_CHANNELS = {
  CONVERSATION_EXECUTE: 'conversation:execute',
  CONVERSATION_SNAPSHOT: 'conversation:snapshot',
  CONVERSATION_UPDATE: 'conversation:update',
  SNAPSHOT_CAPTURE: 'snapshot:capture',
  SNAPSHOT_CLEAR: 'snapshot:clear',
  SPEECH_STT_START: 'speech:stt-start',
  SPEECH_STT_STOP: 'speech:stt-stop',
  SPEECH_STT_STATE: 'speech:stt-state',
  QUICKBAR_HIDE: 'quickbar:hide',
  QUICKBAR_OPEN_MAIN: 'quickbar:open-main',
} as const

let commandSequence = 0

function createCommandId(): string {
  commandSequence += 1
  return `quickbar_${Date.now()}_${commandSequence}`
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

contextBridge.exposeInMainWorld('quickbarApi', {
  send: (
    text: string,
    options?: { origin?: 'text' | 'voice'; snapshotToken?: string },
  ): Promise<ConversationCommandResult> =>
    execute({
      type: 'send',
      commandId: createCommandId(),
      text,
      ...(options?.origin ? { origin: options.origin } : {}),
      ...(options?.snapshotToken ? { snapshotToken: options.snapshotToken } : {}),
    }),
  cancel: (): Promise<ConversationCommandResult> =>
    execute({ type: 'cancel', commandId: createCommandId() }),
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
  startStt: () => ipcRenderer.send(IPC_CHANNELS.SPEECH_STT_START),
  stopStt: () => ipcRenderer.send(IPC_CHANNELS.SPEECH_STT_STOP),
  onSpeechSttState: (
    callback: (state: SpeechSttState) => void,
  ) => listen(IPC_CHANNELS.SPEECH_STT_STATE, callback),
  hide: () => ipcRenderer.send(IPC_CHANNELS.QUICKBAR_HIDE),
  openMain: () => ipcRenderer.send(IPC_CHANNELS.QUICKBAR_OPEN_MAIN),
})
