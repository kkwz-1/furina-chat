import { BrowserWindow } from 'electron'
import { registerChatIpc } from './chat.ipc'
import { registerSpeechIpc } from './speech.ipc'
import { registerStorageIpc } from './storage.ipc'
import { registerWindowIpc } from './window.ipc'
import { loadResolvedSettings } from '../storage/settings'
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

export function setQuickBarWindow(window: BrowserWindow | null): void {
  windows.setQuickBar(window)
}

export function getMainWindow(): BrowserWindow | null {
  return windows.getMain()
}

export function getMascotWindow(): BrowserWindow | null {
  return windows.getMascot()
}

export function getQuickBarWindow(): BrowserWindow | null {
  return windows.getQuickBar()
}

export function registerAllIpc(
  mainWindow: BrowserWindow,
  mascotWindow: BrowserWindow | null,
  ensureMascot?: () => BrowserWindow | null,
  ensureQuickBar?: () => BrowserWindow | null,
  showMainWindow?: () => void,
): DesktopConversationRuntime {
  windows.set({ main: mainWindow, mascot: mascotWindow })
  const runtime = registerChatIpc(windows, {
    onAuthorizing: showMainWindow,
  })
  registerStorageIpc(() => windows.getMain())
  registerWindowIpc({
    getMainWindow: () => windows.getMain(),
    getMascotWindow: () => windows.getMascot(),
    ensureMascot,
    getQuickBarWindow: () => windows.getQuickBar(),
    ensureQuickBar,
  })
  registerSpeechIpc({
    windows,
    loadSettings: loadResolvedSettings,
  })
  return runtime
}
