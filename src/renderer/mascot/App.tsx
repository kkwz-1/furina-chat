import React, { useEffect, useRef, useCallback } from 'react'
import Live2DAvatar from '../components/avatar/Live2DAvatar'
import { useMascotState } from './hooks/useMascotState'
import { useTTS } from '../hooks/useTTS'
import type { Expression } from '../../shared/types'

const DRAG_THRESHOLD = 6
const RESIZE_THROTTLE_MS = 50
const MIN_WIDTH = 300
const MIN_HEIGHT = 450
const LEAVE_RESTORE_DELAY_MS = 180

const App: React.FC = () => {
  const { expression, isStreaming } = useMascotState()
  const { isPlaying, analyserNode } = useTTS()

  // TTS 播放时覆写表情为 talking
  const effectiveExpression: Expression = isPlaying ? 'talking' : expression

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

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: 'transparent' }}>
      <Live2DAvatar
        expression={effectiveExpression}
        isStreaming={isStreaming}
        audioAnalyser={analyserNode}
        trackMouse
      />
    </div>
  )
}

export default App
