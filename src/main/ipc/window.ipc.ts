import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import { isTrustedMainFrameSender } from './trust'

type WindowGetter = () => BrowserWindow | null

export interface WindowIpcDependencies {
  getMainWindow: WindowGetter
  getMascotWindow: WindowGetter
  ensureMascot?: WindowGetter
  getQuickBarWindow?: WindowGetter
  ensureQuickBar?: WindowGetter
}

function fromWindow(event: IpcMainEvent, window: BrowserWindow | null): boolean {
  return Boolean(
      window &&
      !window.isDestroyed() &&
      isTrustedMainFrameSender(event, window.webContents),
  )
}

export function registerWindowIpc({
  getMainWindow,
  getMascotWindow,
  ensureMascot,
  getQuickBarWindow,
  ensureQuickBar,
}: WindowIpcDependencies): void {
  ipcMain.on(IPC_CHANNELS.WINDOW_MINIMIZE, (event) => {
    const main = getMainWindow()
    if (!fromWindow(event, main)) return
    main?.minimize()
  })

  ipcMain.on(IPC_CHANNELS.WINDOW_MAXIMIZE, (event) => {
    const main = getMainWindow()
    if (!fromWindow(event, main)) return
    if (main?.isMaximized()) main.unmaximize()
    else main?.maximize()
  })

  ipcMain.on(IPC_CHANNELS.WINDOW_CLOSE, (event) => {
    const main = getMainWindow()
    if (!fromWindow(event, main)) return
    main?.close()
  })

  ipcMain.on(IPC_CHANNELS.MASCOT_TOGGLE, (event) => {
    if (!fromWindow(event, getMainWindow())) return
    const existing = getMascotWindow()
    const mascot = existing ?? ensureMascot?.()
    if (!mascot) return
    if (!existing) { mascot.show(); return }
    if (mascot.isVisible()) mascot.hide()
    else mascot.show()
  })

  ipcMain.on(IPC_CHANNELS.QUICKBAR_TOGGLE, (event) => {
    const existing = getQuickBarWindow?.() ?? null
    if (!fromWindow(event, getMainWindow()) && !fromWindow(event, existing)) return
    const quickbar = existing ?? ensureQuickBar?.() ?? null
    if (!quickbar || quickbar.isDestroyed()) return
    if (!existing || !quickbar.isVisible()) {
      quickbar.show()
      quickbar.focus()
      return
    }
    quickbar.hide()
  })

  ipcMain.on(IPC_CHANNELS.QUICKBAR_HIDE, (event) => {
    const quickbar = getQuickBarWindow?.() ?? null
    if (!fromWindow(event, getMainWindow()) && !fromWindow(event, quickbar)) return
    if (quickbar && !quickbar.isDestroyed()) {
      quickbar.hide()
    }
  })

  ipcMain.on(IPC_CHANNELS.QUICKBAR_OPEN_MAIN, (event) => {
    const quickbar = getQuickBarWindow?.() ?? null
    if (!fromWindow(event, quickbar)) return
    if (quickbar && !quickbar.isDestroyed()) {
      quickbar.hide()
    }
    const main = getMainWindow()
    if (!main || main.isDestroyed()) return
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
  })
}
