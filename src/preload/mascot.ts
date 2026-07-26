import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS } from '../shared/types'

const AUDIO_RESET_CHANNEL = 'chat:audio-reset'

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
  mascotDrag: (payload: {
    action: string
    screenX: number
    screenY: number
  }) => ipcRenderer.send(IPC_CHANNELS.MASCOT_DRAG, payload),
  mascotResize: (size: {
    width: number
    height: number
    corner?: 'nw' | 'ne' | 'sw' | 'se'
  }) => ipcRenderer.send(IPC_CHANNELS.MASCOT_RESIZE, size),
  mascotInteractive: (interactive: boolean) =>
    ipcRenderer.send(IPC_CHANNELS.MASCOT_INTERACTIVE, interactive),

  onToken: (callback: (payload: unknown) => void) =>
    listen(IPC_CHANNELS.CHAT_TOKEN, callback),
  onToolStart: (callback: (payload: unknown) => void) =>
    listen(IPC_CHANNELS.CHAT_TOOL_START, callback),
  onToolDone: (callback: (payload: unknown) => void) =>
    listen(IPC_CHANNELS.CHAT_TOOL_DONE, callback),
  onDone: (callback: (payload: unknown) => void) =>
    listen(IPC_CHANNELS.CHAT_DONE, callback),
  onError: (callback: (payload: unknown) => void) =>
    listen(IPC_CHANNELS.CHAT_ERROR, callback),
  onAudio: (callback: (payload: unknown) => void) =>
    listen(IPC_CHANNELS.CHAT_AUDIO, callback),
  onAudioDone: (callback: (payload: unknown) => void) =>
    listen(IPC_CHANNELS.CHAT_AUDIO_DONE, callback),
  onAudioReset: (callback: (payload: unknown) => void) =>
    listen(AUDIO_RESET_CHANNEL, callback),
})
