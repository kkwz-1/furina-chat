import { useCallback, useEffect, useRef, useState } from 'react'
import type { SpeechSttState } from '../../shared/conversation'
import { createAudioHost, type AudioHost } from '../audio/audioHost'
import { useChatStore } from '../store/chatStore'

const DEFAULT_MAX_STT_DURATION_MS = 60_000
const DEFAULT_MAX_STT_BYTES = 10 * 1024 * 1024
const MEDIA_TIMESLICE_MS = 250

const PREFERRED_STT_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
]

export interface UseSpeechHostOptions {
  focusMode?: boolean
  maxDurationMs?: number
  maxBytes?: number
  onSttStateChange?: (state: SpeechSttState) => void
  onSubmitTranscript?: (text: string) => Promise<void> | void
}

export interface SpeechHostControls {
  sttState: SpeechSttState
  isPlaying: boolean
  startStt: () => Promise<void>
  stopStt: () => void
  toggleStt: () => void
}

const INITIAL_STT_STATE: SpeechSttState = {
  recording: false,
  transcribing: false,
  error: null,
}

export function useSpeechHost(
  options: UseSpeechHostOptions = {},
): SpeechHostControls {
  const storeFocusMode = useChatStore((state) => state.focusMode)
  const effectiveFocusMode = options.focusMode ?? storeFocusMode
  const maxDurationMs = options.maxDurationMs ?? DEFAULT_MAX_STT_DURATION_MS
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_STT_BYTES

  const [sttState, setSttState] = useState<SpeechSttState>(INITIAL_STT_STATE)
  const [isPlaying, setIsPlaying] = useState(false)

  const audioHostRef = useRef<AudioHost | null>(null)
  const disposedRef = useRef(false)
  const sttStateRef = useRef<SpeechSttState>(INITIAL_STT_STATE)
  const recordingSessionRef = useRef(0)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const recordedBytesRef = useRef(0)
  const durationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const onSttStateChangeRef = useRef(options.onSttStateChange)
  const onSubmitTranscriptRef = useRef(options.onSubmitTranscript)

  useEffect(() => {
    onSttStateChangeRef.current = options.onSttStateChange
  }, [options.onSttStateChange])

  useEffect(() => {
    onSubmitTranscriptRef.current = options.onSubmitTranscript
  }, [options.onSubmitTranscript])

  const publishSttState = useCallback((next: SpeechSttState) => {
    sttStateRef.current = next
    setSttState(next)
    onSttStateChangeRef.current?.(next)
    window.api.reportSpeechSttState(next)
  }, [])

  const clearRecordingResources = useCallback(() => {
    if (durationTimerRef.current !== null) {
      clearTimeout(durationTimerRef.current)
      durationTimerRef.current = null
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop()
      }
      mediaStreamRef.current = null
    }
    mediaRecorderRef.current = null
  }, [])

  const stopStt = useCallback(() => {
    recordingSessionRef.current += 1
    if (durationTimerRef.current !== null) {
      clearTimeout(durationTimerRef.current)
      durationTimerRef.current = null
    }

    const recorder = mediaRecorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        clearRecordingResources()
        publishSttState({
          recording: false,
          transcribing: false,
          error: '停止录音失败',
        })
      }
      return
    }

    if (sttStateRef.current.recording) {
      clearRecordingResources()
      publishSttState({
        recording: false,
        transcribing: false,
        error: null,
      })
    }
  }, [clearRecordingResources, publishSttState])

  const handleRecordingStop = useCallback(
    async (
      mimeType: string,
      byteLimitExceeded: boolean,
    ): Promise<void> => {
      clearRecordingResources()
      const chunks = chunksRef.current
      chunksRef.current = []
      recordedBytesRef.current = 0

      if (disposedRef.current) {
        return
      }

      if (byteLimitExceeded) {
        publishSttState({
          recording: false,
          transcribing: false,
          error: '录音体积超过 10 MB 限制',
        })
        return
      }

      const blob = new Blob(chunks, { type: mimeType })
      if (blob.size === 0) {
        publishSttState({
          recording: false,
          transcribing: false,
          error: null,
        })
        return
      }

      if (blob.size > maxBytes) {
        publishSttState({
          recording: false,
          transcribing: false,
          error: '录音体积超过 10 MB 限制',
        })
        return
      }

      publishSttState({
        recording: false,
        transcribing: true,
        error: null,
      })

      try {
        const buffer = await blob.arrayBuffer()
        if (disposedRef.current) return

        const audio = new Uint8Array(buffer)
        const result = await window.api.transcribeSpeech(audio, mimeType)
        if (disposedRef.current) return

        if (!result.ok) {
          const fallbackMessage = (result as { message?: string }).message
          publishSttState({
            recording: false,
            transcribing: false,
            error: result.error || fallbackMessage || '语音识别失败',
          })
          return
        }

        const transcript = (result.text ?? '').trim()
        publishSttState({
          recording: false,
          transcribing: false,
          error: null,
        })

        if (transcript) {
          if (onSubmitTranscriptRef.current) {
            await onSubmitTranscriptRef.current(transcript)
          } else {
            const commandResult = await window.api.send(transcript, {
              origin: 'voice',
            })
            useChatStore.getState().applyConversationResult(commandResult)
          }
        }
      } catch {
        if (disposedRef.current) return
        publishSttState({
          recording: false,
          transcribing: false,
          error: '语音识别失败，请检查配置与服务状态',
        })
      }
    },
    [clearRecordingResources, maxBytes, publishSttState],
  )

  const startStt = useCallback(async (): Promise<void> => {
    if (
      disposedRef.current ||
      sttStateRef.current.recording ||
      sttStateRef.current.transcribing
    ) {
      return
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      publishSttState({
        recording: false,
        transcribing: false,
        error: '当前环境不支持麦克风录音',
      })
      return
    }

    const sessionId = ++recordingSessionRef.current
    publishSttState({
      recording: true,
      transcribing: false,
      error: null,
    })

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (error: unknown) {
      if (disposedRef.current || recordingSessionRef.current !== sessionId) {
        return
      }
      publishSttState({
        recording: false,
        transcribing: false,
        error: mapMediaError(error),
      })
      return
    }

    if (disposedRef.current || recordingSessionRef.current !== sessionId) {
      for (const track of stream.getTracks()) {
        track.stop()
      }
      return
    }

    try {
      const selectedMime = selectSupportedAudioMimeType()
      const recorder = selectedMime
        ? new MediaRecorder(stream, { mimeType: selectedMime })
        : new MediaRecorder(stream)

      mediaStreamRef.current = stream
      mediaRecorderRef.current = recorder
      chunksRef.current = []
      recordedBytesRef.current = 0
      let byteLimitExceeded = false

      recorder.ondataavailable = (event: BlobEvent) => {
        if (!event.data || event.data.size === 0) return
        const nextTotal = recordedBytesRef.current + event.data.size
        if (nextTotal > maxBytes) {
          byteLimitExceeded = true
          stopStt()
          return
        }
        recordedBytesRef.current = nextTotal
        chunksRef.current.push(event.data)
        if (nextTotal === maxBytes) {
          stopStt()
        }
      }

      recorder.onerror = () => {
        clearRecordingResources()
        chunksRef.current = []
        recordedBytesRef.current = 0
        if (!disposedRef.current) {
          publishSttState({
            recording: false,
            transcribing: false,
            error: '麦克风录音失败',
          })
        }
      }

      recorder.onstop = () => {
        const mime = recorder.mimeType || selectedMime || 'audio/webm'
        void handleRecordingStop(mime, byteLimitExceeded)
      }

      durationTimerRef.current = setTimeout(() => {
        stopStt()
      }, maxDurationMs)

      recorder.start(MEDIA_TIMESLICE_MS)
    } catch {
      for (const track of stream.getTracks()) {
        track.stop()
      }
      clearRecordingResources()
      publishSttState({
        recording: false,
        transcribing: false,
        error: '无法启动麦克风录音',
      })
    }
  }, [
    clearRecordingResources,
    handleRecordingStop,
    maxBytes,
    maxDurationMs,
    publishSttState,
    stopStt,
  ])

  const toggleStt = useCallback(() => {
    if (sttStateRef.current.recording) {
      stopStt()
    } else if (!sttStateRef.current.transcribing) {
      void startStt()
    }
  }, [startStt, stopStt])

  // Audio playback host lifecycle
  useEffect(() => {
    disposedRef.current = false
    const host = createAudioHost({
      muted: effectiveFocusMode,
      onMouthLevel: (level) => {
        window.api.reportMouthLevel(level)
      },
      onPlaybackChange: (playing, runId) => {
        if (!disposedRef.current) {
          setIsPlaying(playing)
        }
        window.api.reportSpeechPlayback({ playing, runId })
      },
    })
    audioHostRef.current = host

    const unsubPlay = window.api.onSpeechAudioPlay((packet) => {
      host.enqueue(packet)
    })
    const unsubReset = window.api.onSpeechAudioReset((payload) => {
      host.reset(payload)
    })

    return () => {
      disposedRef.current = true
      unsubPlay()
      unsubReset()
      host.dispose()
      audioHostRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Host is created once per mount; focusMode updates via setMuted below.
  }, [])

  // Immediately mute/unmute when Focus Mode changes
  useEffect(() => {
    audioHostRef.current?.setMuted(effectiveFocusMode)
  }, [effectiveFocusMode])

  // Listen to Quick Bar / Main Window STT start & stop triggers
  useEffect(() => {
    const unsubStart = window.api.onSpeechSttStart(() => {
      void startStt()
    })
    const unsubStop = window.api.onSpeechSttStop(() => {
      stopStt()
    })

    return () => {
      unsubStart()
      unsubStop()
    }
  }, [startStt, stopStt])

  // Cleanup any active recording on unmount
  useEffect(() => {
    return () => {
      disposedRef.current = true
      recordingSessionRef.current += 1
      const recorder = mediaRecorderRef.current
      if (recorder) {
        recorder.ondataavailable = null
        recorder.onerror = null
        recorder.onstop = null
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop()
          } catch {
            // Ignore errors during unmount cleanup.
          }
        }
      }
      clearRecordingResources()
    }
  }, [clearRecordingResources])

  return {
    sttState,
    isPlaying,
    startStt,
    stopStt,
    toggleStt,
  }
}

function selectSupportedAudioMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined
  }
  return PREFERRED_STT_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type))
}

function mapMediaError(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return '麦克风权限被拒绝'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未检测到可用麦克风'
  }
  return '无法启动麦克风录音'
}
