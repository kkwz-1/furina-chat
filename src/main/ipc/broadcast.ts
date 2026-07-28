import { BrowserWindow } from 'electron'

/** 向所有打开的窗口广播 IPC 事件 */
export function broadcast(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && win.webContents) {
      try {
        win.webContents.send(channel, ...args)
      } catch { /* 窗口可能处于不良状态 */ }
    }
  }
}
