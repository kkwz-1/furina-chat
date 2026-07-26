import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS } from '../shared/types'
import type { AppSettings } from '../shared/types'

// 暴露给渲染进程的安全 API
contextBridge.exposeInMainWorld('api', {
  // === 聊天 ===
  sendMessage: (text: string) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_SEND, text),
  cancelMessage: () => ipcRenderer.send(IPC_CHANNELS.CHAT_CANCEL),
  deleteMessage: (messageId: string, role: string, content: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.CHAT_DELETE_MESSAGE, messageId, role, content),
  newSession: () => ipcRenderer.invoke(IPC_CHANNELS.CHAT_NEW_SESSION),

  // === 设置 ===
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  setSettings: (settings: Partial<AppSettings>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET, settings),
  testConnection: (settings: Record<string, unknown>, service: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_TEST_CONNECTION, settings, service),

  // === 历史 ===
  getHistoryList: () => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_LIST),
  loadHistory: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_LOAD, sessionId),
  deleteHistory: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_DELETE, sessionId),

  // === 记忆 ===
  getAllFacts: () => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_LIST),
  deleteFact: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_DELETE, id),

  // === 窗口控制 ===
  minimizeWindow: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_MINIMIZE),
  maximizeWindow: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_MAXIMIZE),
  closeWindow: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_CLOSE),

  // === 桌面精灵窗口控制 ===
  closeMascot: () => ipcRenderer.send(IPC_CHANNELS.MASCOT_CLOSE),
  hideMascot: () => ipcRenderer.send(IPC_CHANNELS.MASCOT_HIDE),
  toggleMascot: () => ipcRenderer.send(IPC_CHANNELS.MASCOT_TOGGLE),
  mascotDrag: (payload: { action: string; screenX: number; screenY: number }) =>
    ipcRenderer.send(IPC_CHANNELS.MASCOT_DRAG, payload),
  mascotResize: (size: { width: number; height: number; corner?: 'nw' | 'ne' | 'sw' | 'se' }) =>
    ipcRenderer.send(IPC_CHANNELS.MASCOT_RESIZE, size),
  mascotInteractive: (interactive: boolean) => ipcRenderer.send(IPC_CHANNELS.MASCOT_INTERACTIVE, interactive),

  // === 事件监听 (Main -> Renderer) ===
  onToken: (cb: (token: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, token: string) => cb(token)
    ipcRenderer.on(IPC_CHANNELS.CHAT_TOKEN, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_TOKEN, handler)
  },
  onToolStart: (cb: (toolName: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, toolName: string) => cb(toolName)
    ipcRenderer.on(IPC_CHANNELS.CHAT_TOOL_START, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_TOOL_START, handler)
  },
  onToolDone: (cb: (toolName: string, result: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, toolName: string, result: string) =>
      cb(toolName, result)
    ipcRenderer.on(IPC_CHANNELS.CHAT_TOOL_DONE, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_TOOL_DONE, handler)
  },
  onDone: (cb: () => void) => {
    ipcRenderer.on(IPC_CHANNELS.CHAT_DONE, cb)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_DONE, cb)
  },
  onError: (cb: (message: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, message: string) => cb(message)
    ipcRenderer.on(IPC_CHANNELS.CHAT_ERROR, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_ERROR, handler)
  },

  // === TTS 音频 ===
  onAudio: (cb: (audioData: Uint8Array) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, audioData: Uint8Array) => cb(audioData)
    ipcRenderer.on(IPC_CHANNELS.CHAT_AUDIO, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_AUDIO, handler)
  },
  onAudioDone: (cb: () => void) => {
    ipcRenderer.on(IPC_CHANNELS.CHAT_AUDIO_DONE, cb)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_AUDIO_DONE, cb)
  },
})
