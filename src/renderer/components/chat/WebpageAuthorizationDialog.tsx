import { useEffect, useState } from 'react'
import type {
  WebpageAuthorizationPrompt,
} from '../../../shared/conversation'

interface WebpageAuthorizationDialogProps {
  prompt: WebpageAuthorizationPrompt | null
  onRespond: (requestId: string, allowed: boolean) => Promise<void>
}

export default function WebpageAuthorizationDialog({
  prompt,
  onRespond,
}: WebpageAuthorizationDialogProps) {
  const [expired, setExpired] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    setExpired(false)
    setSubmitting(false)
    if (!prompt) return
    const remaining = prompt.expiresAt - Date.now()
    if (remaining <= 0) {
      setExpired(true)
      return
    }
    const timer = setTimeout(() => setExpired(true), remaining)
    return () => clearTimeout(timer)
  }, [prompt])

  if (!prompt || expired) return null

  const respond = async (allowed: boolean) => {
    if (submitting) return
    setSubmitting(true)
    try {
      await onRespond(prompt.requestId, allowed)
    } catch {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="pointer-events-none fixed bottom-5 right-5 z-50 w-[min(32rem,calc(100vw-2.5rem))]"
      role="dialog"
      aria-modal="false"
      aria-labelledby="webpage-authorization-title"
    >
      <div className="pointer-events-auto rounded-2xl border border-surface-200 bg-white p-5 shadow-2xl dark:border-surface-700 dark:bg-surface-900">
        <h2
          id="webpage-authorization-title"
          className="text-base font-semibold text-surface-900 dark:text-white"
        >
          芙宁娜请求打开网页
        </h2>
        <p className="mt-2 text-sm text-surface-600 dark:text-surface-300">
          请确认是否仅允许本次访问：
        </p>
        <div className="mt-3 max-h-40 overflow-auto break-all rounded-lg bg-surface-100 px-3 py-2 font-mono text-xs text-surface-800 dark:bg-surface-950 dark:text-surface-200">
          {prompt.url}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            className="rounded-lg px-4 py-2 text-sm text-surface-700 hover:bg-surface-100 dark:text-surface-200 dark:hover:bg-surface-800"
            onClick={() => {
              void respond(false)
            }}
          >
            拒绝
          </button>
          <button
            type="button"
            disabled={submitting}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
            onClick={() => {
              void respond(true)
            }}
          >
            仅允许一次
          </button>
        </div>
      </div>
    </div>
  )
}
