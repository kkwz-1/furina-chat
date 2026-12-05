import React, { useState, useCallback, useRef, useEffect, type KeyboardEvent, type PointerEvent } from 'react'
import type { DesktopSnapshotPreview } from '../../../shared/conversation'
import { useChatStore } from '../../store/chatStore'

const HOLD_TO_TALK_THRESHOLD_MS = 280

interface ChatInputProps {
  onSend: (
    text: string,
    options?: { origin?: 'text' | 'voice'; snapshotToken?: string },
  ) => void
  onCancel: () => void
  isStreaming: boolean
}

const ChatInput: React.FC<ChatInputProps> = ({
  onSend,
  onCancel,
  isStreaming,
}) => {
  const [text, setText] = useState('')
  const [snapshot, setSnapshot] = useState<DesktopSnapshotPreview | null>(null)
  const [capturingMode, setCapturingMode] = useState<'screen' | 'clipboard' | null>(null)
  const [snapshotError, setSnapshotError] = useState<string | null>(null)
  const [sttHint, setSttHint] = useState<string | null>(null)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const snapshotRef = useRef<DesktopSnapshotPreview | null>(null)
  snapshotRef.current = snapshot

  const pressStartRef = useRef<number>(0)
  const wasRecordingOnDownRef = useRef<boolean>(false)
  const pointerActiveRef = useRef<boolean>(false)

  const focusMode = useChatStore((s) => s.focusMode)
  const sessionId = useChatStore((s) => s.activeSessionId)
  const sttEnabled = useChatStore((s) => s.sttEnabled)
  const speechSttState = useChatStore((s) => s.speechSttState)

  useEffect(() => {
    setText('')
    setSnapshotError(null)
    setSttHint(null)
    const pending = snapshotRef.current
    if (pending) {
      setSnapshot(null)
      snapshotRef.current = null
      void window.api.clearDesktopSnapshot(pending.token).catch(() => {})
    }
  }, [sessionId])

  useEffect(() => {
    return () => {
      const pending = snapshotRef.current
      if (pending) {
        void window.api.clearDesktopSnapshot(pending.token).catch(() => {})
      }
    }
  }, [])

  useEffect(() => {
    if (sttEnabled) setSttHint(null)
  }, [sttEnabled])

  useEffect(() => {
    const el = textareaRef.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = Math.min(el.scrollHeight, 120) + 'px'
    }
  }, [text])

  useEffect(() => {
    if (!isStreaming) textareaRef.current?.focus()
  }, [isStreaming])

  const handleCaptureSnapshot = useCallback(
    async (mode: 'screen' | 'clipboard') => {
      if (isStreaming || capturingMode) return
      setCapturingMode(mode)
      setSnapshotError(null)
      try {
        const previous = snapshotRef.current
        if (previous) {
          await window.api.clearDesktopSnapshot(previous.token).catch(() => {})
        }
        const captured = await window.api.captureDesktopSnapshot(mode)
        if (!captured) {
          setSnapshot(null)
          setSnapshotError(
            mode === 'clipboard' ? '剪贴板中没有可用的图片。' : '未获取到屏幕截图。',
          )
          return
        }
        setSnapshot(captured)
      } catch {
        setSnapshotError(
          mode === 'clipboard' ? '读取剪贴板图片失败。' : '截取屏幕失败。',
        )
      } finally {
        setCapturingMode(null)
      }
    },
    [isStreaming, capturingMode],
  )

  const handleClearSnapshot = useCallback(async () => {
    const current = snapshotRef.current
    setSnapshot(null)
    snapshotRef.current = null
    setSnapshotError(null)
    if (current) {
      await window.api.clearDesktopSnapshot(current.token).catch(() => {})
    }
  }, [])

  const handleSend = useCallback(() => {
    if (isStreaming) return
    const trimmed = text.trim()
    const attached = snapshotRef.current
    if (!trimmed && !attached) return

    const payloadText = trimmed || '请查看我附带的桌面截图。'
    if (attached) {
      setSnapshot(null)
      snapshotRef.current = null
      onSend(payloadText, { origin: 'text', snapshotToken: attached.token })
    } else {
      onSend(payloadText, { origin: 'text' })
    }
    setText('')
    setSnapshotError(null)
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
  }, [text, isStreaming, onSend])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        handleSend()
      }
    },
    [handleSend],
  )

  const handleMicPointerDown = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0 || isStreaming || speechSttState.transcribing) return
      if (!sttEnabled) {
        setSttHint('请先在设置中开启「语音输入（可选按住说话 STT）」')
        return
      }
      setSttHint(null)
      pointerActiveRef.current = true
      pressStartRef.current = Date.now()
      wasRecordingOnDownRef.current = speechSttState.recording
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // Ignore if pointer capture is unsupported.
      }
      if (!speechSttState.recording) {
        useChatStore.getState().startStt()
      }
    },
    [isStreaming, speechSttState.recording, speechSttState.transcribing, sttEnabled],
  )

  const handleMicPointerUp = useCallback((e: PointerEvent<HTMLButtonElement>) => {
    if (!pointerActiveRef.current) return
    pointerActiveRef.current = false
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // Ignore release errors.
    }
    const elapsed = Date.now() - pressStartRef.current
    if (wasRecordingOnDownRef.current || elapsed >= HOLD_TO_TALK_THRESHOLD_MS) {
      useChatStore.getState().stopStt()
    }
  }, [])

  const handleMicKeyDown = useCallback(
    (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== ' ' && e.key !== 'Enter') return
      e.preventDefault()
      if (isStreaming || speechSttState.transcribing) return
      if (!sttEnabled) {
        setSttHint('请先在设置中开启「语音输入（可选按住说话 STT）」')
        return
      }
      setSttHint(null)
      useChatStore.getState().toggleStt()
    },
    [isStreaming, speechSttState.transcribing, sttEnabled],
  )

  const sttError = speechSttState.error || sttHint
  const canSend = Boolean(text.trim() || snapshot)

  return (
    <div className="px-4 pb-4 pt-2">
      {snapshot && (
        <div className="mb-2 flex items-center justify-between gap-3 rounded-xl border border-surface-200 dark:border-surface-700/60 bg-surface-100/80 dark:bg-surface-800/60 px-3 py-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={snapshot.previewDataUrl}
              alt={snapshot.sourceLabel}
              className="h-10 w-14 shrink-0 rounded-lg border border-surface-200 dark:border-surface-700 object-cover"
            />
            <div className="min-w-0 text-xs">
              <p className="truncate font-medium text-surface-800 dark:text-surface-200">
                {snapshot.sourceLabel}
              </p>
              <p className="text-[10px] text-surface-500 dark:text-surface-400">
                {snapshot.width} × {snapshot.height} · 仅本次临时附带，不写入本地历史
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              void handleClearSnapshot()
            }}
            aria-label="移除附带截图"
            className="h-6 w-6 shrink-0 flex items-center justify-center rounded-md text-surface-400 hover:text-surface-700 dark:hover:text-white hover:bg-surface-200 dark:hover:bg-surface-700 transition-colors"
          >
            ×
          </button>
        </div>
      )}

      {(snapshotError || sttError || speechSttState.recording || speechSttState.transcribing) && (
        <div className="mb-1.5 flex items-center justify-between gap-2 px-1 text-[11px]">
          {speechSttState.recording ? (
            <span className="text-red-500 dark:text-red-400 font-medium">
              ● 正在录音…（松开或再次点击结束并发送）
            </span>
          ) : speechSttState.transcribing ? (
            <span className="text-amber-600 dark:text-amber-400 font-medium">
              正在识别语音…
            </span>
          ) : (
            <span className="text-red-500 dark:text-red-400">
              {snapshotError || sttError}
            </span>
          )}
        </div>
      )}

      <div className="flex items-end gap-1.5 bg-surface-100 dark:bg-surface-800/60 border border-surface-200 dark:border-surface-700/40 rounded-2xl px-2 py-1.5 focus-within:border-amber-500/40 focus-within:bg-surface-50 dark:focus-within:bg-surface-800/80 transition-all duration-200">
        <div className="mb-1 ml-1 flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={isStreaming || capturingMode !== null}
            onClick={() => {
              void handleCaptureSnapshot('screen')
            }}
            title="截取当前屏幕作为临时图片附件"
            className="rounded-lg border border-surface-200 dark:border-surface-700 bg-white/70 dark:bg-surface-800 px-2 py-1 text-[11px] text-surface-600 dark:text-surface-300 hover:border-amber-500/40 hover:text-amber-600 dark:hover:text-amber-400 disabled:opacity-40 transition-colors"
          >
            {capturingMode === 'screen' ? '截屏中…' : '截屏'}
          </button>
          <button
            type="button"
            disabled={isStreaming || capturingMode !== null}
            onClick={() => {
              void handleCaptureSnapshot('clipboard')
            }}
            title="从剪贴板读取临时图片附件"
            className="rounded-lg border border-surface-200 dark:border-surface-700 bg-white/70 dark:bg-surface-800 px-2 py-1 text-[11px] text-surface-600 dark:text-surface-300 hover:border-amber-500/40 hover:text-amber-600 dark:hover:text-amber-400 disabled:opacity-40 transition-colors"
          >
            {capturingMode === 'clipboard' ? '读取中…' : '剪贴板'}
          </button>
        </div>

        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={focusMode ? '专注模式：直接输入问题或任务…' : '和芙宁娜聊聊，或交给她一项任务…'}
          maxLength={8000}
          rows={1}
          disabled={isStreaming}
          className="flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-surface-900 dark:text-white placeholder-surface-400 dark:placeholder-surface-500 focus:outline-none disabled:opacity-50"
        />

        {!isStreaming && (
          <button
            type="button"
            disabled={speechSttState.transcribing}
            onPointerDown={handleMicPointerDown}
            onPointerUp={handleMicPointerUp}
            onPointerCancel={handleMicPointerUp}
            onKeyDown={handleMicKeyDown}
            aria-label="按住说话或点击切换语音输入"
            aria-pressed={speechSttState.recording}
            title={
              sttEnabled
                ? '按住说话，或点击开始/结束语音输入'
                : '语音输入未开启（可在设置中开启 STT）'
            }
            className={`flex-shrink-0 mb-1 w-8 h-8 flex items-center justify-center rounded-lg border transition-all ${
              speechSttState.recording
                ? 'border-red-500/50 bg-red-500 text-white animate-pulse'
                : speechSttState.transcribing
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400 cursor-wait'
                  : sttEnabled
                    ? 'border-surface-200 dark:border-surface-700 bg-white/70 dark:bg-surface-800 text-surface-600 dark:text-surface-300 hover:border-amber-500/40 hover:text-amber-600 dark:hover:text-amber-400'
                    : 'border-transparent text-surface-400 dark:text-surface-500 hover:bg-surface-200/60 dark:hover:bg-surface-700/50'
            }`}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
              <path d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1z" />
              <path d="M3.5 7.5a.5.5 0 0 1 .5.5 4 4 0 0 0 8 0 .5.5 0 0 1 1 0 5 5 0 0 1-4.5 4.975V14.5h2a.5.5 0 0 1 0 1h-5a.5.5 0 0 1 0-1h2v-1.525A5 5 0 0 1 3 8a.5.5 0 0 1 .5-.5z" />
            </svg>
          </button>
        )}

        {isStreaming ? (
          <button
            onClick={onCancel}
            className="flex-shrink-0 mb-1 mr-1 px-3 py-1 rounded-lg text-xs font-medium bg-red-500/10 text-red-500 dark:text-red-400 hover:bg-red-500/20 dark:hover:bg-red-500/25 transition-colors"
          >
            停止
          </button>
        ) : (
          <button
            onClick={handleSend}
            disabled={!canSend}
            className="flex-shrink-0 mb-1 mr-1 w-8 h-8 flex items-center justify-center rounded-lg bg-amber-500/80 text-white hover:bg-amber-500 disabled:opacity-20 disabled:cursor-not-allowed transition-all"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
              <path d="M1.5 1.5L14.5 8L1.5 14.5L3.5 8Z" />
            </svg>
          </button>
        )}
      </div>
      <p className="text-[10px] text-surface-400 dark:text-surface-600 mt-1.5 text-center">
        {focusMode ? '专注模式已开启 · Enter 发送 · Shift + Enter 换行' : 'Enter 发送 · Shift + Enter 换行'}
      </p>
    </div>
  )
}

export default React.memo(ChatInput)
