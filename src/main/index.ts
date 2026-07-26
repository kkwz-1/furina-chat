import { app, BrowserWindow, shell, screen } from 'electron'
import { join } from 'path'
import { registerAllIpc } from './ipc'
import { registerMascotIpc } from './ipc/mascot.ipc'
import { startGenieServer, stopGenieServer } from './ai/genie-tts'
import { startGptSovitsServer, stopGptSovitsServer } from './ai/gpt-sovits-tts'
import { loadSettings } from './storage/settings'

// 简易 dev 检测（无需额外依赖）
const isDev = !app.isPackaged

let mainWindow: BrowserWindow | null = null
let mascotWindow: BrowserWindow | null = null
// IPC handler 只注册一次：activate 重建窗口时再次注册会抛
// "Attempted to register a second handler"
let ipcRegistered = false

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 680,
    minWidth: 800,
    minHeight: 560,
    frame: false,
    backgroundColor: '#0f172a',
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    try {
      const url = new URL(details.url)
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        shell.openExternal(details.url)
      }
    } catch { /* ignore */ }
    return { action: 'deny' }
  })

  // 主窗口关闭 → 停 TTS 服务器
  mainWindow.on('closed', () => {
    stopGptSovitsServer()
    stopGenieServer()
    mainWindow = null
  })

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function createMascotWindow(): void {
  const primaryDisplay = screen.getPrimaryDisplay()
  const { width: screenW, height: screenH } = primaryDisplay.workAreaSize
  const mascotW = 800
  const mascotH = 1080

  mascotWindow = new BrowserWindow({
    width: mascotW,
    height: mascotH,
    x: screenW - mascotW - 20,
    y: Math.round((screenH - mascotH) / 2),
    minWidth: 300,
    minHeight: 450,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  })

  // 参考 open-yachiyo：原生锁定宽高比，避免缩放时比例漂移导致画面抖动
  const mascotAspectRatio = mascotW / mascotH
  if (typeof mascotWindow.setAspectRatio === 'function') {
    mascotWindow.setAspectRatio(mascotAspectRatio)
  }

  // 参考 open-yachiyo：默认鼠标穿透 + forward mousemove，保持视线追踪
  if (typeof mascotWindow.setIgnoreMouseEvents === 'function') {
    mascotWindow.setIgnoreMouseEvents(true, { forward: true })
  }

  mascotWindow.on('close', (e) => {
    e.preventDefault()
    mascotWindow?.hide()
  })

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    const baseUrl = process.env['ELECTRON_RENDERER_URL'].replace(/\/?$/, '/')
    mascotWindow.loadURL(baseUrl + 'mascot.html')
  } else {
    mascotWindow.loadFile(join(__dirname, '../renderer/mascot.html'))
  }
}

app.whenReady().then(() => {
  createMascotWindow()
  createWindow()
  registerAllIpc(mainWindow!, mascotWindow)
  registerMascotIpc(mascotWindow!)
  ipcRegistered = true

  // TTS 服务器自动启动
  const settings = loadSettings()
  if (settings.ttsEnabled) {
    if (settings.ttsEngine === 'gpt-sovits') {
      try { startGptSovitsServer(settings) } catch (err: any) { console.warn('[GPT-SoVITS] Auto-start:', err?.message) }
    } else {
      try { startGenieServer(settings) } catch (err: any) { console.warn('[Genie-TTS] Auto-start:', err?.message) }
    }
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMascotWindow()
      createWindow()
      // IPC handler 已注册过，重复注册会抛错；仅重新绑定窗口引用
      if (!ipcRegistered) {
        registerAllIpc(mainWindow!, mascotWindow)
        registerMascotIpc(mascotWindow!)
        ipcRegistered = true
      }
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  // force=true：同步杀进程树，setTimeout 延迟 kill 在退出后不会触发
  stopGptSovitsServer(true)
  stopGenieServer(true)
  if (mascotWindow) {
    mascotWindow.removeAllListeners('close')
    mascotWindow.close()
    mascotWindow = null
  }
  mainWindow = null
})
