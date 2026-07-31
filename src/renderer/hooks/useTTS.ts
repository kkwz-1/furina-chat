import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import type { AudioPacket } from '../../shared/audio'
import {
  createAudioRunQueue,
  type AudioReset,
  type QueuedAudio,
} from './audioRunQueue'

interface UseTTSReturn {
  isPlaying: boolean
  analyserNode: AnalyserNode | null
  stopAudio: () => void
}

function normalizeAudioPacket(payload: unknown): AudioPacket | null {
  if (
    !payload
    || typeof payload !== 'object'
    || typeof (payload as AudioPacket).runId !== 'string'
    || !Number.isSafeInteger((payload as AudioPacket).sequence)
    || (
      (payload as AudioPacket).format !== 'wav'
      && (payload as AudioPacket).format !== 'pcm_s16le'
    )
    || (payload as AudioPacket).channels !== 1
    || !(payload as AudioPacket).data
  ) {
    return null
  }
  const data = (payload as AudioPacket).data
  if (!(data instanceof Uint8Array)) return null
  return payload as AudioPacket
}

function normalizeReset(payload: unknown): AudioReset {
  if (
    payload
    && typeof payload === 'object'
    && typeof (payload as { runId?: unknown }).runId === 'string'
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
  const analyserRef = useRef<AnalyserNode | null>(null)
  const gainRef = useRef<GainNode | null>(null)
  const scheduledSourcesRef =
    useRef(new Set<AudioBufferSourceNode>())
  const queueRef = useRef(createAudioRunQueue())
  const schedulingRef = useRef(false)
  const nextStartTimeRef = useRef(0)
  const scheduleRef = useRef<() => Promise<void>>(async () => {})
  const mutedRef = useRef(muted)
  const playbackReportedRef = useRef(false)
  mutedRef.current = muted

  const reportPlayback = useCallback((active: boolean) => {
    if (playbackReportedRef.current === active) return
    playbackReportedRef.current = active
    if (typeof window.api.setVoicePlaybackActive === 'function') {
      void window.api.setVoicePlaybackActive(active).catch(() => {})
    }
  }, [])

  const updateAnalyser = useCallback((node: AnalyserNode | null) => {
    analyserRef.current = node
    setAnalyserNode(node)
  }, [])

  const getAudioContext = useCallback((): AudioContext | null => {
    if (
      !audioContextRef.current
      || audioContextRef.current.state === 'closed'
    ) {
      try {
        audioContextRef.current = new AudioContext({
          latencyHint: 'interactive',
        })
      } catch {
        return null
      }
    }
    return audioContextRef.current
  }, [])

  const getOutput = useCallback(
    (context: AudioContext): AnalyserNode => {
      if (analyserRef.current && gainRef.current) {
        gainRef.current.gain.value = mutedRef.current ? 0 : 1
        return analyserRef.current
      }
      const analyser = context.createAnalyser()
      analyser.fftSize = 256
      analyser.smoothingTimeConstant = 0.3
      const gain = context.createGain()
      gain.gain.value = mutedRef.current ? 0 : 1
      analyser.connect(gain)
      gain.connect(context.destination)
      gainRef.current = gain
      updateAnalyser(analyser)
      return analyser
    },
    [updateAnalyser],
  )

  const silenceCurrent = useCallback(() => {
    for (const source of scheduledSourcesRef.current) {
      source.onended = null
      try {
        source.stop()
        source.disconnect()
      } catch {
        // A scheduled source may have already ended.
      }
    }
    scheduledSourcesRef.current.clear()
    try {
      analyserRef.current?.disconnect()
      gainRef.current?.disconnect()
    } catch {
      // Audio nodes may already be disconnected.
    }
    analyserRef.current = null
    gainRef.current = null
    nextStartTimeRef.current = 0
    updateAnalyser(null)
    setIsPlaying(false)
    reportPlayback(false)
  }, [reportPlayback, updateAnalyser])

  const finishSource = useCallback(
    (source: AudioBufferSourceNode) => {
      scheduledSourcesRef.current.delete(source)
      try {
        source.disconnect()
      } catch {
        // Already disconnected.
      }
      if (queueRef.current.size() > 0) void scheduleRef.current()
      if (
        scheduledSourcesRef.current.size === 0
        && queueRef.current.size() === 0
        && !schedulingRef.current
      ) {
        try {
          analyserRef.current?.disconnect()
          gainRef.current?.disconnect()
        } catch {
          // Audio output may already be disconnected.
        }
        analyserRef.current = null
        gainRef.current = null
        nextStartTimeRef.current = 0
        updateAnalyser(null)
        setIsPlaying(false)
        reportPlayback(false)
      }
    },
    [reportPlayback, updateAnalyser],
  )

  scheduleRef.current = async () => {
    if (schedulingRef.current) return
    schedulingRef.current = true
    let blockedByLookahead = false
    try {
      while (true) {
        if (queueRef.current.size() === 0) break
        const context = getAudioContext()
        if (!context) break
        if (nextStartTimeRef.current - context.currentTime > 2) {
          blockedByLookahead = true
          break
        }
        const queued = queueRef.current.take()
        if (!queued) break
        if (context.state === 'suspended') {
          try {
            await context.resume()
          } catch {
            continue
          }
        }
        const decoded = await decodeAudioPacket(context, queued)
        if (!decoded || !queueRef.current.isCurrent(queued)) continue

        const source = context.createBufferSource()
        source.buffer = decoded
        source.connect(getOutput(context))
        const startAt = Math.max(
          context.currentTime + 0.02,
          nextStartTimeRef.current,
        )
        nextStartTimeRef.current = startAt + decoded.duration
        scheduledSourcesRef.current.add(source)
        source.onended = () => finishSource(source)
        setIsPlaying(true)
        reportPlayback(true)
        source.start(startAt)
      }
    } finally {
      schedulingRef.current = false
      if (queueRef.current.size() > 0 && !blockedByLookahead) {
        void scheduleRef.current()
      }
      else if (scheduledSourcesRef.current.size === 0) {
        try {
          analyserRef.current?.disconnect()
          gainRef.current?.disconnect()
        } catch {
          // Audio output may already be disconnected.
        }
        analyserRef.current = null
        gainRef.current = null
        updateAnalyser(null)
        setIsPlaying(false)
        reportPlayback(false)
      }
    }
  }

  const enqueueAudio = useCallback(
    (payload: unknown) => {
      const packet = normalizeAudioPacket(payload)
      if (!packet || packet.data.byteLength === 0) return
      const previousRunId = queueRef.current.activeRunId()
      queueRef.current.enqueue(packet)
      if (previousRunId && previousRunId !== packet.runId) {
        silenceCurrent()
      }
      void scheduleRef.current()
    },
    [silenceCurrent],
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
    if (gainRef.current) gainRef.current.gain.value = muted ? 0 : 1
  }, [muted])

  useEffect(() => {
    const unsubscribeAudio = window.api.onAudio(enqueueAudio)
    const unsubscribeDone = window.api.onAudioDone(() => {
      // The scheduled timeline, not producer completion, owns playback end.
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
        audioContextRef.current
        && audioContextRef.current.state !== 'closed'
      ) {
        void audioContextRef.current.close()
      }
    },
    [stopAudio],
  )

  return { isPlaying, analyserNode, stopAudio }
}

async function decodeAudioPacket(
  context: AudioContext,
  packet: QueuedAudio,
): Promise<AudioBuffer | null> {
  if (packet.format === 'pcm_s16le') {
    if (
      packet.sampleRate < 8_000
      || packet.sampleRate > 192_000
      || packet.data.byteLength % 2 !== 0
    ) {
      return null
    }
    const samples = packet.data.byteLength / 2
    const audio = context.createBuffer(1, samples, packet.sampleRate)
    const channel = audio.getChannelData(0)
    const view = new DataView(
      packet.data.buffer,
      packet.data.byteOffset,
      packet.data.byteLength,
    )
    for (let index = 0; index < samples; index += 1) {
      channel[index] = view.getInt16(index * 2, true) / 32768
    }
    return audio
  }

  const bytes = packet.data
  const buffer = new Uint8Array(bytes).buffer
  try {
    return await context.decodeAudioData(buffer)
  } catch {
    return null
  }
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
