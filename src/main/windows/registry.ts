export interface RegisteredWindow<Sender = unknown> {
  webContents: Sender
  isDestroyed(): boolean
}

export interface WindowRegistry<Window extends RegisteredWindow> {
  set(windows: { main: Window | null; mascot: Window | null }): void
  setMain(window: Window | null): void
  setMascot(window: Window | null): void
  getMain(): Window | null
  getMascot(): Window | null
  isMainSender(sender: Window['webContents']): boolean
  isMascotSender(sender: Window['webContents']): boolean
}

export function createWindowRegistry<Window extends RegisteredWindow>(): WindowRegistry<Window> {
  let main: Window | null = null
  let mascot: Window | null = null

  const live = (window: Window | null): Window | null =>
    window && !window.isDestroyed() ? window : null

  return {
    set(windows) {
      main = windows.main
      mascot = windows.mascot
    },
    setMain(window) {
      main = window
    },
    setMascot(window) {
      mascot = window
    },
    getMain() {
      return live(main)
    },
    getMascot() {
      return live(mascot)
    },
    isMainSender(sender) {
      return live(main)?.webContents === sender
    },
    isMascotSender(sender) {
      return live(mascot)?.webContents === sender
    },
  }
}
