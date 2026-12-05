import { contextBridge, ipcRenderer } from 'electron'
import type { MascotStatusBubble } from '../shared/conversation'

// This preload is intentionally standalone. Electron's sandboxed preload
// loader supports `require("electron")`, but not local bundle chunks.
const IPC_CHANNELS = {
  MASCOT_DRAG: 'mascot:drag',
  MASCOT_RESIZE: 'mascot:resize',
  MASCOT_INTERACTIVE: 'mascot:interactive',
  MASCOT_OPEN_QUICKBAR: 'mascot:open-quickbar',
  MASCOT_MOUTH_LEVEL: 'mascot:mouth-level',
  MASCOT_STATUS_BUBBLE: 'mascot:status-bubble',
  CHAT_TOKEN: 'chat:token',
  CHAT_TOOL_START: 'chat:tool-start',
  CHAT_TOOL_DONE: 'chat:tool-done',
  CHAT_DONE: 'chat:done',
  CHAT_ERROR: 'chat:error',
} as const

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
  openQuickBar: () =>
    ipcRenderer.send(IPC_CHANNELS.MASCOT_OPEN_QUICKBAR),
  onMouthLevel: (callback: (level: number) => void) =>
    listen(IPC_CHANNELS.MASCOT_MOUTH_LEVEL, callback),
  onStatusBubble: (callback: (bubble: MascotStatusBubble | null) => void) =>
    listen(IPC_CHANNELS.MASCOT_STATUS_BUBBLE, callback),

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
})
