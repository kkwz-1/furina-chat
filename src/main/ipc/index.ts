import { BrowserWindow, ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import { registerChatIpc } from './chat.ipc'
import { registerStorageIpc } from './storage.ipc'

let mascotRef: BrowserWindow | null = null

export function getMascotWindow(): BrowserWindow | null {
  return mascotRef
}

export function registerAllIpc(mainWindow: BrowserWindow, mascotWindow: BrowserWindow | null): void {
  mascotRef = mascotWindow
  registerChatIpc(mainWindow)
  registerStorageIpc()

  // 窗口控制
  ipcMain.on(IPC_CHANNELS.WINDOW_MINIMIZE, () => mainWindow.minimize())
  ipcMain.on(IPC_CHANNELS.WINDOW_MAXIMIZE, () => {
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on(IPC_CHANNELS.WINDOW_CLOSE, () => mainWindow.close())

  // 桌面精灵窗口控制
  // 注意：close=hide 是既定契约（只有 before-quit 才 destroy），这里不能用 destroy
  ipcMain.on(IPC_CHANNELS.MASCOT_CLOSE, () => {
    if (mascotWindow && !mascotWindow.isDestroyed()) mascotWindow.hide()
  })
  ipcMain.on(IPC_CHANNELS.MASCOT_HIDE, () => {
    mascotWindow?.hide()
  })
  ipcMain.on(IPC_CHANNELS.MASCOT_TOGGLE, () => {
    if (mascotWindow && !mascotWindow.isDestroyed()) {
      if (mascotWindow.isVisible()) {
        mascotWindow.hide()
      } else {
        mascotWindow.show()
      }
    }
  })
}
