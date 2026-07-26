export interface AudioChunk {
  runId: string
  audioData: Uint8Array
}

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

export function createAudioRunQueue(maxSize = 50): AudioRunQueue {
  let runId: string | null = null
  let generation = 0
  let chunks: QueuedAudio[] = []

  const invalidate = () => {
    generation += 1
    chunks = []
  }

  return {
    enqueue(chunk) {
      if (runId !== chunk.runId) {
        invalidate()
        runId = chunk.runId
      }
      chunks.push({ ...chunk, generation })
      if (chunks.length > maxSize) chunks.shift()
    },
    take() {
      return chunks.shift() ?? null
    },
    reset(reset = {}) {
      if (reset.runId && reset.runId !== runId) return false
      if (runId === null && chunks.length === 0) return false
      invalidate()
      runId = null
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
