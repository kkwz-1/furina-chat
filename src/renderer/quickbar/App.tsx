import React, { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  MAX_MESSAGE_LENGTH,
  type ConversationCommandResult,
  type ConversationRunPhase,
  type ConversationSnapshot,
  type ConversationUpdate,
  type DesktopSnapshotPreview,
  type PublicFailure,
  type SpeechSttState,
} from '../../shared/conversation'

export interface QuickBarApi {
  send: (
    text: string,
    options?: { origin?: 'text' | 'voice'; snapshotToken?: string },
  ) => Promise<ConversationCommandResult>
  cancel: () => Promise<ConversationCommandResult>
  getConversationSnapshot: () => Promise<ConversationSnapshot>
  onConversationUpdate: (
    cb: (update: ConversationUpdate) => void,
  ) => () => void
  captureDesktopSnapshot: (
    mode?: 'screen' | 'clipboard',
  ) => Promise<DesktopSnapshotPreview | null>
  clearDesktopSnapshot: (token?: string) => Promise<void>
  startStt: () => void
  stopStt: () => void
  onSpeechSttState: (cb: (state: SpeechSttState) => void) => () => void
  hide: () => void
  openMain: () => void
}

declare global {
  interface Window {
    quickbarApi: QuickBarApi
  }
}

const PHASE_LABELS: Record<ConversationRunPhase, string> = {
  generating: '芙宁娜正在思考…',
  tool: '正在使用工具…',
  authorizing: '等待主窗口确认…',
  cancelling: '正在停止…',
}

const QuickBarApp: React.FC = () => {
  const [text, setText] = useState('')
  const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null)
  const [phase, setPhase] = useState<ConversationRunPhase | 'idle'>('idle')
  const [attachedSnapshot, setAttachedSnapshot] = useState<DesktopSnapshotPreview | null>(null)
  const [capturingMode, setCapturingMode] = useState<'screen' | 'clipboard' | null>(null)
  const [sttState, setSttState] = useState<SpeechSttState>({
    recording: false,
    transcribing: false,
    error: null,
  })
  const [localError, setLocalError] = useState<string | null>(null)
  const [isSending, setIsSending] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const attachedTokenRef = useRef<string | null>(null)
  attachedTokenRef.current = attachedSnapshot?.token ?? null

  const applySnapshot = useCallback((next: ConversationSnapshot, nextPhase?: ConversationRunPhase | 'idle') => {
    setSnapshot(next)
    setPhase(nextPhase ?? next.run?.phase ?? 'idle')
  }, [])

  useEffect(() => {
    const api = window.quickbarApi
    if (!api) return

    let active = true
    void api.getConversationSnapshot()
      .then((initial) => {
        if (!active) return
        applySnapshot(initial)
      })
      .catch(() => {
        // Ignore initial snapshot error; updates will populate state.
      })

    const unsubUpdate = api.onConversationUpdate((update) => {
      applySnapshot(update.snapshot, update.phase)
    })
    const unsubStt = api.onSpeechSttState((nextStt) => {
      setSttState(nextStt)
    })

    const focusInput = () => {
      textareaRef.current?.focus()
    }
    focusInput()
    window.addEventListener('focus', focusInput)

    const onWindowKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        api.hide()
      }
    }
    window.addEventListener('keydown', onWindowKeyDown)

    return () => {
      active = false
      unsubUpdate()
      unsubStt()
      window.removeEventListener('focus', focusInput)
      window.removeEventListener('keydown', onWindowKeyDown)
      if (attachedTokenRef.current) {
        void api.clearDesktopSnapshot(attachedTokenRef.current).catch(() => {})
      }
    }
  }, [applySnapshot])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`
  }, [text])

  const isRunning = phase !== 'idle'
  const isAuthorizing = phase === 'authorizing'

  const latestReply = useMemo(() => {
    const messages = snapshot?.messages
    if (!messages?.length) return null
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i]
      if (msg.role === 'assistant' && msg.content.trim()) {
        return msg
      }
    }
    return null
  }, [snapshot?.messages])

  const activeFailure: PublicFailure | null = snapshot?.failure ?? null
  const errorText = localError ?? sttState.error ?? activeFailure?.message ?? null

  const handleClearSnapshot = useCallback(async () => {
    const token = attachedSnapshot?.token
    setAttachedSnapshot(null)
    if (!token) return
    try {
      await window.quickbarApi.clearDesktopSnapshot(token)
    } catch {
      // Best-effort cleanup
    }
  }, [attachedSnapshot])

  const handleCaptureSnapshot = useCallback(
    async (mode: 'screen' | 'clipboard') => {
      if (capturingMode || isRunning) return
      setLocalError(null)
      setCapturingMode(mode)
      try {
        const previousToken = attachedSnapshot?.token
        const preview = await window.quickbarApi.captureDesktopSnapshot(mode)
        if (!preview) {
          setLocalError(mode === 'clipboard' ? '剪贴板中没有可用图片' : '未能捕获屏幕画面')
          return
        }
        if (previousToken && previousToken !== preview.token) {
          void window.quickbarApi.clearDesktopSnapshot(previousToken).catch(() => {})
        }
        setAttachedSnapshot(preview)
        textareaRef.current?.focus()
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : '截图失败')
      } finally {
        setCapturingMode(null)
      }
    },
    [attachedSnapshot?.token, capturingMode, isRunning],
  )

  const handleSend = useCallback(async () => {
    const trimmed = text.trim()
    if (!trimmed || isRunning || isSending) return
    setLocalError(null)
    setIsSending(true)
    const token = attachedSnapshot?.token
    try {
      const result = await window.quickbarApi.send(trimmed, {
        origin: 'text',
        ...(token ? { snapshotToken: token } : {}),
      })
      applySnapshot(result.snapshot)
      if (!result.ok) {
        setLocalError(result.failure?.message ?? '发送失败')
        return
      }
      setText('')
      setAttachedSnapshot(null)
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto'
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '发送失败')
    } finally {
      setIsSending(false)
    }
  }, [applySnapshot, attachedSnapshot?.token, isRunning, isSending, text])

  const handleCancel = useCallback(async () => {
    try {
      const result = await window.quickbarApi.cancel()
      applySnapshot(result.snapshot)
    } catch {
      // Ignore cancel errors
    }
  }, [applySnapshot])

  const handleToggleStt = useCallback(() => {
    setLocalError(null)
    if (sttState.recording) {
      window.quickbarApi.stopStt()
      return
    }
    if (!sttState.transcribing && !isRunning) {
      window.quickbarApi.startStt()
    }
  }, [isRunning, sttState.recording, sttState.transcribing])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        window.quickbarApi.hide()
        return
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        void handleSend()
      }
    },
    [handleSend],
  )

  return (
    <div className="w-full h-full p-2 flex items-center justify-center">
      <div className="w-full h-full flex flex-col justify-between rounded-2xl bg-white/95 dark:bg-surface-900/95 border border-surface-200/90 dark:border-surface-700/70 shadow-2xl backdrop-blur-md overflow-hidden">
        {/* Top bar */}
        <div className="drag-region flex items-center justify-between px-3 py-1.5 border-b border-surface-200/70 dark:border-surface-800/80">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-block w-2 h-2 rounded-full bg-sky-400 flex-shrink-0" />
            <span className="text-xs font-medium text-surface-700 dark:text-surface-200 truncate">
              快捷对话
            </span>
            {isRunning && (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-600 dark:text-amber-300">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                {PHASE_LABELS[phase]}
              </span>
            )}
            {sttState.recording && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-rose-500/15 text-rose-600 dark:text-rose-300">
                <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                正在聆听…
              </span>
            )}
            {!sttState.recording && sttState.transcribing && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-sky-500/15 text-sky-600 dark:text-sky-300">
                语音识别中…
              </span>
            )}
          </div>

          <div className="no-drag flex items-center gap-1.5 flex-shrink-0">
            <button
              type="button"
              onClick={() => window.quickbarApi.openMain()}
              className="px-2 py-0.5 rounded-md text-[11px] font-medium text-surface-600 dark:text-surface-300 hover:bg-surface-200/70 dark:hover:bg-surface-800 transition-colors"
              title="打开主窗口"
            >
              主窗口
            </button>
            <button
              type="button"
              onClick={() => window.quickbarApi.hide()}
              className="w-5 h-5 flex items-center justify-center rounded-md text-xs text-surface-500 dark:text-surface-400 hover:bg-surface-200/70 dark:hover:bg-surface-800 transition-colors"
              title="隐藏 (Esc)"
              aria-label="隐藏快捷栏"
            >
              ×
            </button>
          </div>
        </div>

        {/* Authorization / Error / Preview area */}
        <div className="no-drag px-3 pt-2 space-y-1.5 overflow-y-auto">
          {isAuthorizing && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-200">
              <span>需要确认，请在主窗口查看</span>
              <button
                type="button"
                onClick={() => window.quickbarApi.openMain()}
                className="px-2 py-0.5 rounded-lg bg-amber-500 text-white text-[11px] font-medium hover:bg-amber-600 transition-colors flex-shrink-0"
              >
                前往主窗口
              </button>
            </div>
          )}

          {errorText && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[11px] text-rose-600 dark:text-rose-300">
              <span className="truncate">{errorText}</span>
              {localError && (
                <button
                  type="button"
                  onClick={() => setLocalError(null)}
                  className="text-rose-500 hover:text-rose-400 flex-shrink-0"
                  aria-label="关闭提示"
                >
                  ×
                </button>
              )}
            </div>
          )}

          {attachedSnapshot && (
            <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-xl bg-surface-100 dark:bg-surface-800/80 border border-surface-200 dark:border-surface-700/60">
              <div className="flex items-center gap-2 min-w-0">
                <img
                  src={attachedSnapshot.previewDataUrl}
                  alt={attachedSnapshot.sourceLabel}
                  className="w-10 h-7 object-cover rounded border border-surface-300 dark:border-surface-600 flex-shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-surface-700 dark:text-surface-200 truncate">
                    {attachedSnapshot.sourceLabel}
                  </div>
                  <div className="text-[10px] text-surface-400 dark:text-surface-500">
                    {attachedSnapshot.width}×{attachedSnapshot.height}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleClearSnapshot()}
                className="w-5 h-5 flex items-center justify-center rounded-md text-xs text-surface-500 hover:text-rose-500 hover:bg-surface-200 dark:hover:bg-surface-700 transition-colors flex-shrink-0"
                title="移除桌面截图"
                aria-label="移除桌面截图"
              >
                ×
              </button>
            </div>
          )}

          {latestReply && (isRunning || latestReply.isStreaming) && (
            <div className="px-2.5 py-1 rounded-lg bg-surface-100/80 dark:bg-surface-800/50 text-xs text-surface-700 dark:text-surface-200 line-clamp-2">
              {latestReply.content}
            </div>
          )}
        </div>

        {/* Input Row */}
        <div className="no-drag px-3 pb-2.5 pt-1.5">
          <div className="flex items-end gap-1.5 bg-surface-100 dark:bg-surface-800/70 border border-surface-200 dark:border-surface-700/50 rounded-xl px-2 py-1.5 focus-within:border-sky-500/60 transition-colors">
            <button
              type="button"
              onClick={handleToggleStt}
              disabled={sttState.transcribing || (isRunning && !sttState.recording)}
              className={`flex-shrink-0 mb-0.5 w-7 h-7 flex items-center justify-center rounded-lg text-xs transition-colors ${
                sttState.recording
                  ? 'bg-rose-500 text-white animate-pulse'
                  : 'text-surface-600 dark:text-surface-300 hover:bg-surface-200 dark:hover:bg-surface-700 disabled:opacity-40'
              }`}
              title={sttState.recording ? '点击停止语音输入' : '语音输入'}
              aria-label={sttState.recording ? '停止语音输入' : '开始语音输入'}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" x2="12" y1="19" y2="22" />
              </svg>
            </button>

            <button
              type="button"
              onClick={() => void handleCaptureSnapshot('screen')}
              disabled={Boolean(capturingMode) || isRunning}
              className="flex-shrink-0 mb-0.5 w-7 h-7 flex items-center justify-center rounded-lg text-surface-600 dark:text-surface-300 hover:bg-surface-200 dark:hover:bg-surface-700 disabled:opacity-40 transition-colors"
              title="附带屏幕截图"
              aria-label="附带屏幕截图"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect width="18" height="14" x="3" y="3" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="m21 15-5-5L5 21" />
              </svg>
            </button>

            <button
              type="button"
              onClick={() => void handleCaptureSnapshot('clipboard')}
              disabled={Boolean(capturingMode) || isRunning}
              className="flex-shrink-0 mb-0.5 w-7 h-7 flex items-center justify-center rounded-lg text-surface-600 dark:text-surface-300 hover:bg-surface-200 dark:hover:bg-surface-700 disabled:opacity-40 transition-colors"
              title="附带剪贴板图片"
              aria-label="附带剪贴板图片"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
                <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
              </svg>
            </button>

            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="和芙宁娜快速说点什么… (Enter 发送 · Esc 隐藏)"
              maxLength={MAX_MESSAGE_LENGTH}
              rows={1}
              disabled={isRunning}
              className="flex-1 resize-none bg-transparent px-1.5 py-1 text-sm text-surface-900 dark:text-white placeholder-surface-400 dark:placeholder-surface-500 focus:outline-none disabled:opacity-50"
            />

            {isRunning ? (
              <button
                type="button"
                onClick={() => void handleCancel()}
                className="flex-shrink-0 mb-0.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-rose-500/15 text-rose-600 dark:text-rose-300 hover:bg-rose-500/25 transition-colors"
              >
                停止
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={!text.trim() || isSending}
                className="flex-shrink-0 mb-0.5 w-7 h-7 flex items-center justify-center rounded-lg bg-sky-500 text-white hover:bg-sky-600 disabled:opacity-25 disabled:cursor-not-allowed transition-colors"
                title="发送 (Enter)"
                aria-label="发送"
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M1.5 1.5L14.5 8L1.5 14.5L3.5 8Z" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default QuickBarApp
