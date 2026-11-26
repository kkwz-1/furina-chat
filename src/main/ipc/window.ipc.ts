import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import { isTrustedMainFrameSender } from './trust'

type WindowGetter = () => BrowserWindow | null

export interface WindowIpcDependencies {
  getMainWindow: WindowGetter
  getMascotWindow: WindowGetter
  ensureMascot?: WindowGetter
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

  const mascotFromMain = (event: IpcMainEvent): BrowserWindow | null => {
    const main = getMainWindow()
    return fromWindow(event, main) ? getMascotWindow() : null
  }

  ipcMain.on(IPC_CHANNELS.MASCOT_CLOSE, (event) => {
    mascotFromMain(event)?.hide()
  })
  ipcMain.on(IPC_CHANNELS.MASCOT_HIDE, (event) => {
    mascotFromMain(event)?.hide()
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
}
