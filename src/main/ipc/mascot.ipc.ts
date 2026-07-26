import { BrowserWindow, ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'

// ===== 拖动状态 =====
// renderer 发原始 screenX/Y，主进程计算 delta
const dragStates = new Map<number, { cursorX: number; cursorY: number; windowX: number; windowY: number }>()

// ===== 桌面精灵 IPC =====

export function registerMascotIpc(mascotWindow: BrowserWindow): void {
  // 窗口失焦时清理拖动状态：renderer 的 blur 只发自己的 end，
  // 若 end 丢失（崩溃/hot-reload），dragStates 会残留 → 用 blur 兜底
  mascotWindow.on('blur', () => dragStates.clear())

  // 拖动（参考 open-yachiyo：renderer 发原始 screenX/Y，主进程计算 delta + setPosition）
  ipcMain.on(IPC_CHANNELS.MASCOT_DRAG, (event, payload: { action: string; screenX: number; screenY: number }) => {
    if (!mascotWindow || mascotWindow.isDestroyed()) return
    const sid = event.sender.id
    const sx = Number(payload?.screenX)
    const sy = Number(payload?.screenY)
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return

    if (payload?.action === 'start') {
      const [wx, wy] = mascotWindow.getPosition()
      dragStates.set(sid, { cursorX: sx, cursorY: sy, windowX: wx, windowY: wy })
    } else if (payload?.action === 'move') {
      const s = dragStates.get(sid)
      if (!s) return
      mascotWindow.setPosition(
        Math.round(s.windowX + sx - s.cursorX),
        Math.round(s.windowY + sy - s.cursorY),
      )
    } else if (payload?.action === 'end') {
      dragStates.delete(sid)
    }
  })

  // 动态交互穿透（参考 open-yachiyo setIgnoreMouseEvents toggle）
  ipcMain.on(IPC_CHANNELS.MASCOT_INTERACTIVE, (_event, interactive: boolean) => {
    if (!mascotWindow || mascotWindow.isDestroyed()) return
    if (typeof mascotWindow.setIgnoreMouseEvents !== 'function') return
    mascotWindow.setIgnoreMouseEvents(!interactive, interactive ? undefined : { forward: true })
  })

  // 缩放
  ipcMain.on(IPC_CHANNELS.MASCOT_RESIZE, (_event, size: { width: number; height: number; corner?: 'nw' | 'ne' | 'sw' | 'se' }) => {
    if (!mascotWindow || mascotWindow.isDestroyed()) return
    const nw = Math.round(Math.max(300, Number(size?.width) || 800))
    const nh = Math.round(Math.max(450, Number(size?.height) || 1080))
    const bounds = mascotWindow.getBounds()
    const corner = size?.corner
    const x = corner === 'nw' || corner === 'sw'
      ? bounds.x + bounds.width - nw
      : bounds.x
    const y = corner === 'nw' || corner === 'ne'
      ? bounds.y + bounds.height - nh
      : bounds.y
    if (bounds.x === x && bounds.y === y && bounds.width === nw && bounds.height === nh) return
    mascotWindow.setBounds({ x, y, width: nw, height: nh }, false)
  })
}
