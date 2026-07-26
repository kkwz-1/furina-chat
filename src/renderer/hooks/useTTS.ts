import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import {
  createAudioRunQueue,
  type AudioChunk,
  type AudioReset,
} from './audioRunQueue'

interface RunAudioPayload {
  runId: string
  audioData: Uint8Array
}

interface UseTTSReturn {
  isPlaying: boolean
  analyserNode: AnalyserNode | null
  stopAudio: () => void
}

const LEGACY_RUN_ID = 'legacy'

function normalizeAudioPayload(payload: unknown): AudioChunk | null {
  if (payload instanceof Uint8Array) {
    return { runId: LEGACY_RUN_ID, audioData: payload }
  }
  if (
    payload &&
    typeof payload === 'object' &&
    typeof (payload as RunAudioPayload).runId === 'string' &&
    (payload as RunAudioPayload).audioData instanceof Uint8Array
  ) {
    return payload as RunAudioPayload
  }
  return null
}

function normalizeReset(payload: unknown): AudioReset {
  if (
    payload &&
    typeof payload === 'object' &&
    typeof (payload as { runId?: unknown }).runId === 'string'
  ) {
    return { runId: (payload as { runId: string }).runId }
  }
  return {}
}

export function useTTS(muted = false): UseTTSReturn {
  const [isPlaying, setIsPlaying] = useState(false)
  const [analyserNode, setAnalyserNode] =
    useState<AnalyserNode | null>(null)

  const audioContextRef = useRef<AudioContext | null>(null)
  const sourceRef = useRef<AudioBufferSourceNode | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const isPlayingRef = useRef(false)
  const queueRef = useRef(createAudioRunQueue())
  const playNextRef = useRef<() => Promise<void>>(async () => {})
  const mutedRef = useRef(muted)
  mutedRef.current = muted

  const updateAnalyser = useCallback(
    (node: AnalyserNode | null) => {
      analyserRef.current = node
      setAnalyserNode(node)
    },
    [],
  )

  const getAudioContext = useCallback((): AudioContext | null => {
    if (
      !audioContextRef.current ||
      audioContextRef.current.state === 'closed'
    ) {
      try {
        audioContextRef.current = new AudioContext()
      } catch {
        return null
      }
    }
    return audioContextRef.current
  }, [])

  const silenceCurrent = useCallback(() => {
    const source = sourceRef.current
    sourceRef.current = null
    if (source) {
      source.onended = null
      try {
        source.stop()
        source.disconnect()
      } catch {
        // The source may already have ended.
      }
    }
    try {
      analyserRef.current?.disconnect()
    } catch {
      // The analyser may not be connected.
    }
    isPlayingRef.current = false
    updateAnalyser(null)
    setIsPlaying(false)
  }, [updateAnalyser])

  const requestPlayback = useCallback(() => {
    void playNextRef.current()
  }, [])

  playNextRef.current = async () => {
    if (isPlayingRef.current) return

    const queued = queueRef.current.take()
    if (!queued) {
      updateAnalyser(null)
      setIsPlaying(false)
      return
    }

    isPlayingRef.current = true
    const context = getAudioContext()
    if (!context) {
      isPlayingRef.current = false
      requestPlayback()
      return
    }

    if (context.state === 'suspended') {
      try {
        await context.resume()
      } catch {
        isPlayingRef.current = false
        requestPlayback()
        return
      }
    }
    if (!queueRef.current.isCurrent(queued)) return

    const bytes = queued.audioData
    const buffer = (bytes.buffer as ArrayBuffer).slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    )

    let decoded: AudioBuffer
    try {
      decoded = await context.decodeAudioData(buffer)
    } catch {
      if (queueRef.current.isCurrent(queued)) {
        isPlayingRef.current = false
        requestPlayback()
      }
      return
    }
    if (!queueRef.current.isCurrent(queued)) return

    const source = context.createBufferSource()
    source.buffer = decoded
    const analyser = context.createAnalyser()
    analyser.fftSize = 256
    analyser.smoothingTimeConstant = 0.3
    source.connect(analyser)
    if (!mutedRef.current) analyser.connect(context.destination)

    sourceRef.current = source
    updateAnalyser(analyser)
    setIsPlaying(true)

    source.onended = () => {
      if (sourceRef.current !== source) return
      sourceRef.current = null
      isPlayingRef.current = false
      requestPlayback()
    }
    source.start(0)
  }

  const enqueueAudio = useCallback(
    (payload: unknown) => {
      const chunk = normalizeAudioPayload(payload)
      if (!chunk || chunk.audioData.byteLength === 0) return

      const previousRunId = queueRef.current.activeRunId()
      queueRef.current.enqueue(chunk)
      if (previousRunId && previousRunId !== chunk.runId) {
        silenceCurrent()
      }
      requestPlayback()
    },
    [requestPlayback, silenceCurrent],
  )

  const resetAudio = useCallback(
    (payload?: unknown) => {
      if (!queueRef.current.reset(normalizeReset(payload))) return
      silenceCurrent()
    },
    [silenceCurrent],
  )

  const stopAudio = useCallback(() => {
    queueRef.current.reset()
    silenceCurrent()
  }, [silenceCurrent])

  useEffect(() => {
    const unsubscribeAudio = window.api.onAudio(enqueueAudio)
    const unsubscribeDone = window.api.onAudioDone(() => {
      // Queue draining, rather than the producer's done event, ends playback.
    })
    const unsubscribeReset = window.api.onAudioReset(resetAudio)

    return () => {
      unsubscribeAudio()
      unsubscribeDone()
      unsubscribeReset()
      stopAudio()
    }
  }, [enqueueAudio, resetAudio, stopAudio])

  useEffect(
    () => () => {
      stopAudio()
      if (
        audioContextRef.current &&
        audioContextRef.current.state !== 'closed'
      ) {
        void audioContextRef.current.close()
      }
    },
    [stopAudio],
  )

  return { isPlaying, analyserNode, stopAudio }
}

export function getAudioLevel(analyser: AnalyserNode): number {
  const data = new Uint8Array(analyser.frequencyBinCount)
  analyser.getByteTimeDomainData(data)

  let sum = 0
  for (const value of data) {
    const normalized = (value - 128) / 128
    sum += normalized * normalized
  }
  return Math.min(1, Math.sqrt(sum / data.length) * 3.5)
}
