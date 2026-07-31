import React, { useState } from 'react'
import { useVoiceCapture } from '../../hooks/useVoiceCapture'

const PHASE_LABELS = {
  off: '语音已关闭',
  starting: '正在加载本地语音模型',
  listening: '正在聆听',
  capturing: '听到你说话了',
  transcribing: '正在转写',
  thinking: '正在思考',
  speaking: '正在说话',
  interrupted: '已打断',
  error: '语音不可用',
} as const

const VoiceControls: React.FC = () => {
  const { snapshot, enable, disable } = useVoiceCapture()
  const [pending, setPending] = useState(false)
  const active = snapshot.voiceEnabled || snapshot.phase === 'starting'

  const toggle = async () => {
    if (pending) return
    setPending(true)
    try {
      if (active) await disable()
      else await enable()
    } catch {
      // The companion snapshot carries the recoverable failure state.
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="mx-4 mb-2 flex items-center gap-3 rounded-xl border border-surface-200 bg-white/70 px-3 py-2 dark:border-surface-700/50 dark:bg-surface-900/60">
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={pending}
        aria-pressed={active}
        className={`relative h-6 w-11 rounded-full transition-colors ${
          active ? 'bg-cyan-500' : 'bg-surface-300 dark:bg-surface-700'
        } ${pending ? 'cursor-wait opacity-60' : ''}`}
      >
        <span
          className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-transform ${
            active ? 'translate-x-5' : 'translate-x-1'
          }`}
        />
      </button>
      <span
        className={`h-2 w-2 rounded-full ${
          active ? 'animate-pulse bg-red-500' : 'bg-surface-400'
        }`}
        title={active ? '麦克风常驻开启' : '麦克风未使用'}
      />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-surface-700 dark:text-surface-200">
          {PHASE_LABELS[snapshot.phase]}
        </p>
        {(snapshot.lastTranscript || snapshot.failure) && (
          <p className={`truncate text-[11px] ${
            snapshot.failure
              ? 'text-red-500'
              : 'text-surface-400 dark:text-surface-500'
          }`}>
            {snapshot.failure?.message
              ?? `最近转写：${snapshot.lastTranscript}`}
          </p>
        )}
      </div>
    </div>
  )
}

export default React.memo(VoiceControls)
