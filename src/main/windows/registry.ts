export interface RegisteredWindow<Sender = unknown> {
  webContents: Sender
  isDestroyed(): boolean
}

export interface WindowRegistry<Window extends RegisteredWindow> {
  set(windows: {
    main: Window | null
    mascot: Window | null
    quickbar?: Window | null
  }): void
  setMain(window: Window | null): void
  setMascot(window: Window | null): void
  setQuickBar(window: Window | null): void
  getMain(): Window | null
  getMascot(): Window | null
  getQuickBar(): Window | null
  isMainSender(sender: Window['webContents']): boolean
  isMascotSender(sender: Window['webContents']): boolean
  isQuickBarSender(sender: Window['webContents']): boolean
}

export function createWindowRegistry<Window extends RegisteredWindow>(): WindowRegistry<Window> {
  let main: Window | null = null
  let mascot: Window | null = null
  let quickbar: Window | null = null

  const live = (window: Window | null): Window | null =>
    window && !window.isDestroyed() ? window : null

  return {
    set(windows) {
      main = windows.main
      mascot = windows.mascot
      if (windows.quickbar !== undefined) {
        quickbar = windows.quickbar
      }
    },
    setMain(window) {
      main = window
    },
    setMascot(window) {
      mascot = window
    },
    setQuickBar(window) {
      quickbar = window
    },
    getMain() {
      return live(main)
    },
    getMascot() {
      return live(mascot)
    },
    getQuickBar() {
      return live(quickbar)
    },
    isMainSender(sender) {
      return live(main)?.webContents === sender
    },
    isMascotSender(sender) {
      return live(mascot)?.webContents === sender
    },
    isQuickBarSender(sender) {
      return live(quickbar)?.webContents === sender
    },
  }
}
