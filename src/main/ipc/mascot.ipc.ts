import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import { isTrustedMainFrameSender } from './trust'

interface DragState {
  cursorX: number
  cursorY: number
  windowX: number
  windowY: number
}

const dragStates = new Map<number, DragState>()

export interface MascotIpcOptions {
  onOpenQuickBar?: () => void
}

export function registerMascotIpc(
  getMascotWindow: () => BrowserWindow | null,
  optionsOrCallback?: (() => void) | MascotIpcOptions,
): void {
  const onOpenQuickBar =
    typeof optionsOrCallback === 'function'
      ? optionsOrCallback
      : optionsOrCallback?.onOpenQuickBar

  const trustedWindow = (event: IpcMainEvent): BrowserWindow | null => {
    const mascot = getMascotWindow()
    if (
      !mascot ||
      mascot.isDestroyed() ||
      !isTrustedMainFrameSender(event, mascot.webContents)
    ) {
      return null
    }
    return mascot
  }

  ipcMain.on(IPC_CHANNELS.MASCOT_OPEN_QUICKBAR, (event) => {
    if (!trustedWindow(event)) return
    onOpenQuickBar?.()
  })

  ipcMain.on(
    IPC_CHANNELS.MASCOT_DRAG,
    (
      event,
      payload: { action?: unknown; screenX?: unknown; screenY?: unknown },
    ) => {
      const mascot = trustedWindow(event)
      if (!mascot) return

      const action = payload?.action
      const screenX = Number(payload?.screenX)
      const screenY = Number(payload?.screenY)
      if (
        (action !== 'start' && action !== 'move' && action !== 'end') ||
        !Number.isFinite(screenX) ||
        !Number.isFinite(screenY)
      ) {
        return
      }

      const senderId = event.sender.id
      if (action === 'start') {
        const [windowX, windowY] = mascot.getPosition()
        dragStates.set(senderId, {
          cursorX: screenX,
          cursorY: screenY,
          windowX,
          windowY,
        })
        return
      }

      if (action === 'end') {
        dragStates.delete(senderId)
        return
      }

      const state = dragStates.get(senderId)
      if (!state) return
      mascot.setPosition(
        Math.round(state.windowX + screenX - state.cursorX),
        Math.round(state.windowY + screenY - state.cursorY),
      )
    },
  )

  ipcMain.on(
    IPC_CHANNELS.MASCOT_INTERACTIVE,
    (event, interactive: unknown) => {
      const mascot = trustedWindow(event)
      if (
        !mascot ||
        typeof interactive !== 'boolean' ||
        typeof mascot.setIgnoreMouseEvents !== 'function'
      ) {
        return
      }
      mascot.setIgnoreMouseEvents(
        !interactive,
        interactive ? undefined : { forward: true },
      )
    },
  )

  ipcMain.on(
    IPC_CHANNELS.MASCOT_RESIZE,
    (
      event,
      size: {
        width?: unknown
        height?: unknown
        corner?: unknown
      },
    ) => {
      const mascot = trustedWindow(event)
      if (!mascot) return

      const requestedWidth = Number(size?.width)
      const requestedHeight = Number(size?.height)
      if (
        !Number.isFinite(requestedWidth) ||
        !Number.isFinite(requestedHeight)
      ) {
        return
      }

      const width = Math.round(
        Math.min(2400, Math.max(300, requestedWidth)),
      )
      const height = Math.round(
        Math.min(3240, Math.max(450, requestedHeight)),
      )
      const bounds = mascot.getBounds()
      const corner =
        size?.corner === 'nw' ||
        size?.corner === 'ne' ||
        size?.corner === 'sw' ||
        size?.corner === 'se'
          ? size.corner
          : undefined
      const x =
        corner === 'nw' || corner === 'sw'
          ? bounds.x + bounds.width - width
          : bounds.x
      const y =
        corner === 'nw' || corner === 'ne'
          ? bounds.y + bounds.height - height
          : bounds.y

      if (
        bounds.x === x &&
        bounds.y === y &&
        bounds.width === width &&
        bounds.height === height
      ) {
        return
      }
      mascot.setBounds({ x, y, width, height }, false)
    },
  )
}
