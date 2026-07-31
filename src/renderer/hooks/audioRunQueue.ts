import type { AudioPacket } from '../../shared/audio'

export type AudioChunk = AudioPacket

export interface AudioReset {
  runId?: string
}

export interface QueuedAudio extends AudioChunk {
  generation: number
}

export interface AudioRunQueue {
  enqueue(chunk: AudioChunk): void
  take(): QueuedAudio | null
  reset(reset?: AudioReset): boolean
  isCurrent(chunk: QueuedAudio): boolean
  activeRunId(): string | null
  size(): number
}

export function createAudioRunQueue(
  maxSize = 2_000,
  maxBytes = 2 * 1024 * 1024,
): AudioRunQueue {
  let runId: string | null = null
  let generation = 0
  let lastSequence = -1
  let chunks: QueuedAudio[] = []
  let queuedBytes = 0

  const invalidate = () => {
    generation += 1
    chunks = []
    queuedBytes = 0
  }

  return {
    enqueue(chunk) {
      if (runId !== chunk.runId) {
        invalidate()
        runId = chunk.runId
        lastSequence = -1
      }
      if (chunk.sequence <= lastSequence) return
      lastSequence = chunk.sequence
      chunks.push({ ...chunk, generation })
      queuedBytes += chunk.data.byteLength
      while (chunks.length > maxSize || queuedBytes > maxBytes) {
        const removed = chunks.shift()
        if (!removed) break
        queuedBytes -= removed.data.byteLength
      }
    },
    take() {
      const chunk = chunks.shift() ?? null
      if (chunk) queuedBytes -= chunk.data.byteLength
      return chunk
    },
    reset(reset = {}) {
      if (reset.runId && reset.runId !== runId) return false
      if (runId === null && chunks.length === 0) return false
      invalidate()
      runId = null
      lastSequence = -1
      return true
    },
    isCurrent(chunk) {
      return chunk.runId === runId && chunk.generation === generation
    },
    activeRunId() {
      return runId
    },
    size() {
      return chunks.length
    },
  }
}
