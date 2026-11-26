import { BrowserWindow } from 'electron'
import { registerChatIpc } from './chat.ipc'
import { registerStorageIpc } from './storage.ipc'
import { registerWindowIpc } from './window.ipc'
import { createWindowRegistry } from '../windows/registry'
import type { DesktopConversationRuntime } from '../conversation/runtime'

export type { WindowRegistry } from '../windows/registry'

export const windows = createWindowRegistry<BrowserWindow>()

export function setMainWindow(window: BrowserWindow | null): void {
  windows.setMain(window)
}

export function setMascotWindow(window: BrowserWindow | null): void {
  windows.setMascot(window)
}

export function getMainWindow(): BrowserWindow | null {
  return windows.getMain()
}

export function getMascotWindow(): BrowserWindow | null {
  return windows.getMascot()
}

export function registerAllIpc(
  mainWindow: BrowserWindow,
  mascotWindow: BrowserWindow | null,
  ensureMascot?: () => BrowserWindow | null,
): DesktopConversationRuntime {
  windows.set({ main: mainWindow, mascot: mascotWindow })
  const runtime = registerChatIpc(windows)
  registerStorageIpc(() => windows.getMain(), () => windows.getMascot()?.close())
  registerWindowIpc({
    getMainWindow: () => windows.getMain(),
    getMascotWindow: () => windows.getMascot(),
    ensureMascot,
  })
  return runtime
}
