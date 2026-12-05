import React, { useEffect, useRef, useCallback } from 'react'
import Live2DAvatar from '../components/avatar/Live2DAvatar'
import { useMascotState } from './hooks/useMascotState'
import type { MascotStatusBubble } from '../../shared/conversation'

const BUBBLE_TONE_STYLES: Record<
  MascotStatusBubble['tone'],
  { background: string; border: string; color: string; dot: string }
> = {
  idle: {
    background: 'rgba(15, 23, 42, 0.82)',
    border: '1px solid rgba(148, 163, 184, 0.35)',
    color: '#f1f5f9',
    dot: '#94a3b8',
  },
  working: {
    background: 'rgba(15, 23, 42, 0.86)',
    border: '1px solid rgba(56, 189, 248, 0.5)',
    color: '#e0f2fe',
    dot: '#38bdf8',
  },
  approval: {
    background: 'rgba(15, 23, 42, 0.9)',
    border: '1px solid rgba(245, 158, 11, 0.7)',
    color: '#fef3c7',
    dot: '#f59e0b',
  },
  done: {
    background: 'rgba(15, 23, 42, 0.84)',
    border: '1px solid rgba(52, 211, 153, 0.5)',
    color: '#d1fae5',
    dot: '#34d399',
  },
  error: {
    background: 'rgba(15, 23, 42, 0.9)',
    border: '1px solid rgba(244, 63, 94, 0.65)',
    color: '#ffe4e6',
    dot: '#f43f5e',
  },
}

const DRAG_THRESHOLD = 6
const RESIZE_THROTTLE_MS = 50
const MIN_WIDTH = 300
const MIN_HEIGHT = 450
const LEAVE_RESTORE_DELAY_MS = 180

const App: React.FC = () => {
  const { expression, isStreaming, mouthLevel, statusBubble } = useMascotState()

  const resizeModeRef = useRef(false)
  const isInteractiveRef = useRef(false)
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const interactionRef = useRef<{
    pointerId: number
    mode: 'move' | 'resize'
    startScreenX: number
    startScreenY: number
    startWidth: number
    startHeight: number
    aspectRatio: number
    moved: boolean
    lastResizeMs: number
  } | null>(null)

  const setInteractive = useCallback((interactive: boolean) => {
    if (isInteractiveRef.current === interactive) return
    isInteractiveRef.current = interactive
    window.api.mascotInteractive(interactive)
  }, [])

  const scheduleLeaveRestore = useCallback(() => {
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current)
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null
      if (!interactionRef.current) {
        setInteractive(false)
      }
    }, LEAVE_RESTORE_DELAY_MS)
  }, [setInteractive])

  const cancelLeaveRestore = useCallback(() => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    const setResizeMode = (enabled: boolean) => {
      resizeModeRef.current = enabled
      document.body.classList.toggle('resize-mode-active', enabled)
    }

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault()
      finishInteraction(e)
      setResizeMode(!resizeModeRef.current)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && resizeModeRef.current) {
        finishInteraction(e)
        setResizeMode(false)
      }
    }

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return

      const mode = resizeModeRef.current ? 'resize' : 'move'
      const startWidth = Math.max(1, window.innerWidth)
      const startHeight = Math.max(1, window.innerHeight)

      interactionRef.current = {
        pointerId: e.pointerId,
        mode,
        startScreenX: e.screenX,
        startScreenY: e.screenY,
        startWidth,
        startHeight,
        aspectRatio: startWidth / startHeight,
        moved: false,
        lastResizeMs: 0,
      }

      cancelLeaveRestore()
      setInteractive(true)

      if (mode === 'move') {
        window.api.mascotDrag({ action: 'start', screenX: e.screenX, screenY: e.screenY })
      } else {
        ;window.__mascotResizing = true
      }

      const canvas = document.querySelector('canvas')
      if (canvas) {
        try { canvas.setPointerCapture(e.pointerId) } catch { /* noop */ }
      }
      e.stopPropagation()
    }

    // 参考 open-yachiyo：每个 pointermove 都发 IPC，主进程 setPosition
    const onPointerMove = (e: PointerEvent) => {
      const state = interactionRef.current
      if (!state || e.pointerId !== state.pointerId) return

      if (
        !state.moved &&
        Math.abs(e.screenX - state.startScreenX) + Math.abs(e.screenY - state.startScreenY) >= DRAG_THRESHOLD
      ) {
        state.moved = true
      }
      if (!state.moved) return

      if (state.mode === 'resize') {
        const now = Date.now()
        if (now - state.lastResizeMs < RESIZE_THROTTLE_MS) return
        state.lastResizeMs = now

        const widthDeltaFromX = state.startScreenX - e.screenX
        const widthDeltaFromY = (state.startScreenY - e.screenY) * state.aspectRatio
        const dominantWidthDelta = Math.abs(widthDeltaFromX) >= Math.abs(widthDeltaFromY)
          ? widthDeltaFromX
          : widthDeltaFromY
        const minAllowedWidth = Math.max(MIN_WIDTH, Math.ceil(MIN_HEIGHT * state.aspectRatio))
        const nextWidth = Math.max(minAllowedWidth, Math.round(state.startWidth + dominantWidthDelta))
        const nextHeight = Math.max(MIN_HEIGHT, Math.round(nextWidth / state.aspectRatio))

        window.api.mascotResize({
          width: nextWidth,
          height: nextHeight,
          corner: 'nw',
        })
      } else {
        window.api.mascotDrag({
          action: 'move',
          screenX: e.screenX,
          screenY: e.screenY,
        })
      }
    }

    const finishInteraction = (e?: Event) => {
      const state = interactionRef.current
      if (!state) return

      const isPointerRelease =
        e?.type === 'pointerup' || e?.type === 'mouseup'
      const isCleanLeftClick =
        isPointerRelease && !state.moved && state.mode === 'move'

      if (state.mode === 'move') {
        window.api.mascotDrag({
          action: 'end',
          screenX: 'screenX' in (e || {}) ? Number((e as MouseEvent).screenX) || state.startScreenX : state.startScreenX,
          screenY: 'screenY' in (e || {}) ? Number((e as MouseEvent).screenY) || state.startScreenY : state.startScreenY,
        })
      }

      ;window.__mascotResizing = false

      if (e && 'target' in e) {
        try { (e.target as HTMLElement).releasePointerCapture?.(state.pointerId) } catch { /* noop */ }
      }
      interactionRef.current = null

      if (isCleanLeftClick) {
        window.api.openQuickBar()
      }

      scheduleLeaveRestore()
    }

    const onBodyMouseMove = () => {
      cancelLeaveRestore()
      setInteractive(true)
    }

    const onBodyMouseLeave = () => {
      if (!interactionRef.current) {
        scheduleLeaveRestore()
      }
    }

    window.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', finishInteraction)
    window.addEventListener('pointercancel', finishInteraction)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mouseup', finishInteraction)
    window.addEventListener('blur', finishInteraction)
    document.body.addEventListener('mousemove', onBodyMouseMove)
    document.body.addEventListener('mouseleave', onBodyMouseLeave)

    return () => {
      window.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', finishInteraction)
      window.removeEventListener('pointercancel', finishInteraction)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mouseup', finishInteraction)
      window.removeEventListener('blur', finishInteraction)
      document.body.removeEventListener('mousemove', onBodyMouseMove)
      document.body.removeEventListener('mouseleave', onBodyMouseLeave)
      document.body.classList.remove('resize-mode-active')
      ;window.__mascotResizing = false
      cancelLeaveRestore()
      setInteractive(false)
    }
  }, [setInteractive, cancelLeaveRestore, scheduleLeaveRestore])

  const bubbleTone = statusBubble ? BUBBLE_TONE_STYLES[statusBubble.tone] : null

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: 'transparent' }}>
      {statusBubble && bubbleTone && (
        <div
          style={{
            position: 'absolute',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 20,
            pointerEvents: 'none',
            maxWidth: '82%',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 12px',
            borderRadius: 14,
            background: bubbleTone.background,
            border: bubbleTone.border,
            color: bubbleTone.color,
            fontSize: 12,
            lineHeight: 1.35,
            fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
            backdropFilter: 'blur(8px)',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.28)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: bubbleTone.dot,
              flexShrink: 0,
            }}
          />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {statusBubble.text}
          </span>
        </div>
      )}
      <Live2DAvatar
        expression={expression}
        isStreaming={isStreaming}
        mouthLevel={mouthLevel}
        trackMouse
      />
    </div>
  )
}

export default App
