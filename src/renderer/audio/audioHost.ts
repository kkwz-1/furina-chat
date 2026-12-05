import type { SpeechAudioPacket } from '../../shared/conversation'

const DEFAULT_MOUTH_POLL_INTERVAL_MS = 33
const MAX_RETIRED_RUN_IDS = 64

export interface AudioBufferLike {
  readonly duration?: number
}

export interface AudioBufferSourceNodeLike {
  buffer: AudioBufferLike | null
  onended: (() => void) | null
  connect(destination: unknown): unknown
  start(when?: number): void
  stop(when?: number): void
  disconnect?(): void
}

export interface AnalyserNodeLike {
  fftSize: number
  readonly frequencyBinCount: number
  getByteTimeDomainData(array: Uint8Array<ArrayBuffer>): void
  connect(destination: unknown): unknown
  disconnect?(): void
}

export interface GainNodeLike {
  gain: { value: number }
  connect(destination: unknown): unknown
  disconnect?(): void
}

export interface AudioContextLike {
  readonly state?: string
  readonly destination: unknown
  resume?(): Promise<void>
  close?(): Promise<void>
  decodeAudioData(audioData: ArrayBuffer): Promise<AudioBufferLike>
  createBufferSource(): AudioBufferSourceNodeLike
  createAnalyser(): AnalyserNodeLike
  createGain(): GainNodeLike
}

export interface AudioHostOptions {
  muted?: boolean
  onMouthLevel?: (level: number) => void
  onPlaybackChange?: (playing: boolean, runId: string | null) => void
  createAudioContext?: () => AudioContextLike
  pollIntervalMs?: number
}

export interface AudioHost {
  enqueue(packet: SpeechAudioPacket): void
  reset(payload?: { runId?: string | null }): boolean
  setMuted(muted: boolean): void
  isPlaying(): boolean
  getCurrentRunId(): string | null
  whenIdle(): Promise<void>
  dispose(): void
}

export function createAudioHost(options: AudioHostOptions = {}): AudioHost {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_MOUTH_POLL_INTERVAL_MS
  const createContext = options.createAudioContext ?? createDefaultAudioContext

  let muted = Boolean(options.muted)
  let disposed = false
  let playing = false
  let generation = 0
  let currentRunId: string | null = null
  let lastSequence = -1
  let currentQueue: SpeechAudioPacket[] = []
  let pumping = false

  const retiredRunIds = new Set<string>()
  let audioContext: AudioContextLike | null = null
  let analyserNode: AnalyserNodeLike | null = null
  let gainNode: GainNodeLike | null = null
  let activeSource: AudioBufferSourceNodeLike | null = null
  let activeStopResolver: (() => void) | null = null
  let mouthTimer: ReturnType<typeof setInterval> | null = null
  let timeDomainBuffer: Uint8Array<ArrayBuffer> | null = null
  const idleWaiters: Array<() => void> = []

  const resolveIdleWaiters = (): void => {
    if (pumping || activeSource || currentQueue.length > 0) return
    while (idleWaiters.length > 0) {
      const waiter = idleWaiters.shift()
      waiter?.()
    }
  }

  const retireRunId = (runId: string): void => {
    if (retiredRunIds.has(runId)) {
      retiredRunIds.delete(runId)
    }
    retiredRunIds.add(runId)
    if (retiredRunIds.size > MAX_RETIRED_RUN_IDS) {
      const oldest = retiredRunIds.values().next().value
      if (oldest !== undefined) {
        retiredRunIds.delete(oldest)
      }
    }
  }

  const setPlaying = (nextPlaying: boolean, runId: string | null): void => {
    if (playing === nextPlaying) return
    playing = nextPlaying
    options.onPlaybackChange?.(nextPlaying, nextPlaying ? runId : null)
  }

  const stopMouthTimer = (): void => {
    if (mouthTimer !== null) {
      clearInterval(mouthTimer)
      mouthTimer = null
    }
  }

  const startMouthTimer = (): void => {
    if (mouthTimer !== null) return
    mouthTimer = setInterval(() => {
      if (disposed || !playing || !analyserNode) return
      if (muted) {
        options.onMouthLevel?.(0)
        return
      }
      const binCount = analyserNode.frequencyBinCount
      if (!Number.isFinite(binCount) || binCount <= 0) {
        options.onMouthLevel?.(0)
        return
      }
      if (!timeDomainBuffer || timeDomainBuffer.length !== binCount) {
        timeDomainBuffer = new Uint8Array(binCount)
      }
      analyserNode.getByteTimeDomainData(timeDomainBuffer)
      let sum = 0
      for (let i = 0; i < binCount; i += 1) {
        const normalized = (timeDomainBuffer[i] - 128) / 128
        sum += normalized * normalized
      }
      const rms = Math.sqrt(sum / binCount)
      const level = Math.min(1, Math.max(0, rms * 3.5))
      options.onMouthLevel?.(level)
    }, pollIntervalMs)
  }

  const ensureAudioGraph = (): {
    ctx: AudioContextLike
    analyser: AnalyserNodeLike
    gain: GainNodeLike
  } | null => {
    if (disposed) return null
    if (!audioContext) {
      audioContext = createContext()
    }
    if (!analyserNode || !gainNode) {
      analyserNode = audioContext.createAnalyser()
      analyserNode.fftSize = 256
      gainNode = audioContext.createGain()
      gainNode.gain.value = muted ? 0 : 1
      analyserNode.connect(gainNode)
      gainNode.connect(audioContext.destination)
    } else {
      gainNode.gain.value = muted ? 0 : 1
    }
    return {
      ctx: audioContext,
      analyser: analyserNode,
      gain: gainNode,
    }
  }

  const resetActiveState = (): void => {
    generation += 1
    currentRunId = null
    lastSequence = -1
    currentQueue = []
    pumping = false
    stopMouthTimer()

    const source = activeSource
    activeSource = null
    if (source) {
      source.onended = null
      try {
        source.stop()
      } catch {
        // Source may already be stopped.
      }
      try {
        source.disconnect?.()
      } catch {
        // Ignore disconnect errors.
      }
    }

    const stopResolver = activeStopResolver
    activeStopResolver = null
    stopResolver?.()

    options.onMouthLevel?.(0)
    setPlaying(false, null)
    resolveIdleWaiters()
  }

  const pumpQueue = async (
    myGeneration: number,
    queue: SpeechAudioPacket[],
    runId: string,
  ): Promise<void> => {
    while (queue.length > 0 && myGeneration === generation && !disposed) {
      const packet = queue.shift()!
      const graph = ensureAudioGraph()
      if (!graph) break

      const copy = new Uint8Array(packet.data.byteLength)
      copy.set(packet.data)

      let decoded: AudioBufferLike
      try {
        decoded = await graph.ctx.decodeAudioData(copy.buffer)
      } catch {
        continue
      }

      if (myGeneration !== generation || disposed) {
        return
      }

      if (graph.ctx.state === 'suspended' && typeof graph.ctx.resume === 'function') {
        await graph.ctx.resume().catch(() => undefined)
        if (myGeneration !== generation || disposed) {
          return
        }
      }

      const source = graph.ctx.createBufferSource()
      source.buffer = decoded
      source.connect(graph.analyser)

      activeSource = source
      setPlaying(true, runId)
      startMouthTimer()

      await new Promise<void>((resolve) => {
        let settled = false
        const settle = (): void => {
          if (settled) return
          settled = true
          if (activeStopResolver === settle) {
            activeStopResolver = null
          }
          source.onended = null
          try {
            source.disconnect?.()
          } catch {
            // Ignore disconnect errors.
          }
          if (activeSource === source) {
            activeSource = null
          }
          resolve()
        }

        activeStopResolver = settle
        source.onended = settle
        try {
          source.start(0)
        } catch {
          settle()
        }
      })
    }

    if (myGeneration === generation && !disposed) {
      pumping = false
      currentRunId = null
      lastSequence = -1
      stopMouthTimer()
      options.onMouthLevel?.(0)
      setPlaying(false, null)
      resolveIdleWaiters()
    }
  }

  const enqueue = (packet: SpeechAudioPacket): void => {
    if (disposed) return
    if (
      !packet ||
      typeof packet.runId !== 'string' ||
      !packet.runId ||
      typeof packet.sequence !== 'number' ||
      !Number.isInteger(packet.sequence) ||
      packet.sequence < 0 ||
      !(packet.data instanceof Uint8Array) ||
      packet.data.byteLength === 0
    ) {
      return
    }

    if (retiredRunIds.has(packet.runId)) {
      return
    }

    if (currentRunId !== null && currentRunId !== packet.runId) {
      retireRunId(currentRunId)
      resetActiveState()
    }

    if (currentRunId === null) {
      currentRunId = packet.runId
      lastSequence = -1
    }

    if (packet.sequence <= lastSequence) {
      return
    }

    lastSequence = packet.sequence
    currentQueue.push(packet)

    if (!pumping) {
      pumping = true
      const queueRef = currentQueue
      const runGeneration = generation
      const runId = packet.runId
      void pumpQueue(runGeneration, queueRef, runId)
    }
  }

  const reset = (payload?: { runId?: string | null }): boolean => {
    if (disposed) return false
    const targetRunId = payload?.runId

    if (typeof targetRunId === 'string' && targetRunId.length > 0) {
      if (currentRunId !== null && currentRunId !== targetRunId) {
        retireRunId(targetRunId)
        return false
      }
      if (currentRunId === null) {
        retireRunId(targetRunId)
        return false
      }
      retireRunId(targetRunId)
      resetActiveState()
      return true
    }

    const hadActive = currentRunId !== null || playing || pumping
    if (currentRunId !== null) {
      retireRunId(currentRunId)
    }
    resetActiveState()
    return hadActive
  }

  const setMuted = (nextMuted: boolean): void => {
    muted = Boolean(nextMuted)
    if (gainNode) {
      gainNode.gain.value = muted ? 0 : 1
    }
    if (muted && playing) {
      options.onMouthLevel?.(0)
    }
  }

  const whenIdle = (): Promise<void> => {
    if (!pumping && !activeSource && currentQueue.length === 0) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      idleWaiters.push(resolve)
    })
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    if (currentRunId !== null) {
      retireRunId(currentRunId)
    }
    resetActiveState()
    try {
      analyserNode?.disconnect?.()
    } catch {
      // Ignore disconnect errors.
    }
    try {
      gainNode?.disconnect?.()
    } catch {
      // Ignore disconnect errors.
    }
    analyserNode = null
    gainNode = null
    const ctx = audioContext
    audioContext = null
    if (ctx && typeof ctx.close === 'function') {
      void ctx.close().catch(() => undefined)
    }
  }

  return {
    enqueue,
    reset,
    setMuted,
    isPlaying: () => playing,
    getCurrentRunId: () => currentRunId,
    whenIdle,
    dispose,
  }
}

function createDefaultAudioContext(): AudioContextLike {
  const globalAudio = globalThis as unknown as {
    AudioContext?: new () => AudioContextLike
    webkitAudioContext?: new () => AudioContextLike
  }
  const AudioContextCtor = globalAudio.AudioContext ?? globalAudio.webkitAudioContext
  if (!AudioContextCtor) {
    throw new Error('Web Audio API is unavailable')
  }
  return new AudioContextCtor()
}
