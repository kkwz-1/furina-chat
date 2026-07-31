import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray,
} from 'electron'
import { join } from 'node:path'
import {
  getMainWindow,
  getMascotWindow,
  registerAllIpc,
  setMainWindow,
  setMascotWindow,
} from './ipc'
import { registerMascotIpc } from './ipc/mascot.ipc'
import {
  startGenieServer,
  stopGenieServer,
} from './ai/genie-tts'
import {
  startGptSovitsServer,
  stopGptSovitsServer,
} from './ai/gpt-sovits-tts'
import { loadSettings } from './storage/settings'
import { configureSingleInstance } from './windows/single-instance'
import { isTrustedAudioMediaRequest } from './security/microphone'

const isDev = !app.isPackaged
const SHUTDOWN_TIMEOUT_MS = 2_000

export type DesktopShutdownHook = () => void | Promise<void>

let tray: Tray | null = null
let ipcRegistered = false
let shutdownHook: DesktopShutdownHook = () => {}
let shutdownStarted = false
let shutdownComplete = false

const ownsSingleInstance = configureSingleInstance(app, () => {
  if (app.isReady()) {
    showMainWindow()
    return
  }
  void app.whenReady().then(showMainWindow)
})

export function setDesktopShutdownHook(hook: DesktopShutdownHook): void {
  shutdownHook = hook
}

function showMainWindow(): void {
  const main = getMainWindow()
  if (!main) return
  if (main.isMinimized()) main.restore()
  main.show()
  main.focus()
}

function createMainWindow(): BrowserWindow {
  const main = new BrowserWindow({
    width: 1000,
    height: 680,
    minWidth: 800,
    minHeight: 560,
    frame: false,
    backgroundColor: '#0f172a',
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })
  setMainWindow(main)
  main.center()
  configureMicrophonePermissions(main)

  main.webContents.setWindowOpenHandler(({ url: rawUrl }) => {
    try {
      const url = new URL(rawUrl)
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        void shell.openExternal(url.href)
      }
    } catch {
      // Invalid external URLs are denied.
    }
    return { action: 'deny' }
  })

  main.on('close', (event) => {
    if (shutdownComplete) return
    event.preventDefault()
    main.hide()
  })
  main.on('closed', () => {
    if (getMainWindow() === main) setMainWindow(null)
  })

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    void main.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void main.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return main
}

function configureMicrophonePermissions(main: BrowserWindow): void {
  const appSession = main.webContents.session
  appSession.setPermissionCheckHandler(
    (webContents, permission, _origin, details) =>
      isTrustedAudioMediaRequest({
        trustedSender: webContents === main.webContents,
        permission,
        isMainFrame: details.isMainFrame,
        mediaTypes: details.mediaType ? [details.mediaType] : [],
      }),
  )
  appSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const mediaTypes =
        'mediaTypes' in details && Array.isArray(details.mediaTypes)
          ? details.mediaTypes
          : []
      callback(
        isTrustedAudioMediaRequest({
          trustedSender: webContents === main.webContents,
          permission,
          isMainFrame: details.isMainFrame,
          mediaTypes,
        }),
      )
    },
  )
}

function createMascotWindow(): BrowserWindow {
  const { width: screenWidth, height: screenHeight } =
    screen.getPrimaryDisplay().workAreaSize
  const width = 800
  const height = 1080

  const mascot = new BrowserWindow({
    width,
    height,
    x: screenWidth - width - 20,
    y: Math.round((screenHeight - height) / 2),
    minWidth: 300,
    minHeight: 450,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    hasShadow: false,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/mascot.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  })
  setMascotWindow(mascot)

  mascot.setAspectRatio(width / height)
  mascot.setIgnoreMouseEvents(true, { forward: true })
  mascot.on('close', (event) => {
    if (shutdownComplete) return
    event.preventDefault()
    mascot.hide()
  })
  mascot.on('closed', () => {
    if (getMascotWindow() === mascot) setMascotWindow(null)
  })

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    const baseUrl =
      process.env['ELECTRON_RENDERER_URL'].replace(/\/?$/, '/')
    void mascot.loadURL(`${baseUrl}mascot.html`)
  } else {
    void mascot.loadFile(join(__dirname, '../renderer/mascot.html'))
  }
  return mascot
}

function createTray(): void {
  if (tray) return

  const iconPath = isDev
    ? join(process.cwd(), 'build/tray.png')
    : join(process.resourcesPath, 'tray.png')
  const icon = nativeImage.createFromPath(iconPath)

  tray = new Tray(icon)
  tray.setToolTip('Furina')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: '打开聊天',
        click: showMainWindow,
      },
      {
        label: '显示/隐藏桌宠',
        click: () => {
          const mascot = getMascotWindow()
          if (!mascot) return
          if (mascot.isVisible()) mascot.hide()
          else mascot.show()
        },
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          void requestQuit()
        },
      },
    ]),
  )
  tray.on('double-click', showMainWindow)
}

async function requestQuit(): Promise<void> {
  if (shutdownStarted) return
  shutdownStarted = true

  try {
    await Promise.race([
      Promise.resolve().then(() => shutdownHook()),
      new Promise<void>((resolve) => {
        setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)
      }),
    ])
  } catch (error) {
    console.warn('[Desktop] Shutdown hook failed:', error)
  }

  stopGptSovitsServer(true)
  stopGenieServer(true)
  shutdownComplete = true
  app.quit()
}

function startOptionalTts(): void {
  const settings = loadSettings()
  if (!settings.ttsEnabled) return

  try {
    if (settings.ttsEngine === 'gpt-sovits') {
      startGptSovitsServer(settings)
    } else {
      startGenieServer(settings)
    }
  } catch (error) {
    console.warn('[TTS] Auto-start failed:', error)
  }
}

if (ownsSingleInstance) {
  void app.whenReady().then(() => {
    const mascot = createMascotWindow()
    const main = createMainWindow()
    createTray()

    if (!ipcRegistered) {
      const runtime = registerAllIpc(main, mascot)
      setDesktopShutdownHook(() => runtime.shutdown())
      registerMascotIpc(getMascotWindow)
      ipcRegistered = true
    }

    startOptionalTts()

    app.on('activate', () => {
      if (!getMascotWindow()) createMascotWindow()
      if (!getMainWindow()) createMainWindow()
      showMainWindow()
    })
  })
}

app.on('window-all-closed', () => {
  // Windows stay resident in the tray until the explicit Exit command.
})

app.on('before-quit', (event) => {
  if (shutdownComplete) return
  event.preventDefault()
  void requestQuit()
})

app.on('will-quit', () => {
  tray?.destroy()
  tray = null
  setMainWindow(null)
  setMascotWindow(null)
})
