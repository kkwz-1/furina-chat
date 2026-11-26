export interface PcmChunk {
  data: ArrayBuffer
  sampleRate: 16_000
  channels: 1
  sequence: number
  capturedAt: number
}

export interface VoicePipelineConfig {
  pythonPath: string
  modelPath: string
  device: 'auto' | 'cpu' | 'cuda'
  computeType: 'auto' | 'int8' | 'int8_float16' | 'float16'
  language: string
  minSilenceMs: number
  minSpeechMs: number
  maxSpeechMs: number
}

interface VoicePipelineEventBase {
  utteranceId: string
  revision: number
  at: number
}

export type VoicePipelineEvent =
  | (VoicePipelineEventBase & { type: 'session.ready' })
  | (VoicePipelineEventBase & { type: 'speech.started' })
  | (VoicePipelineEventBase & {
      type: 'speech.stopped'
      segmentationMs?: number
    })
  | (VoicePipelineEventBase & {
      type: 'transcription.completed'
      text: string
      language?: string
    })
  | (VoicePipelineEventBase & {
      type: 'pipeline.error'
      code: string
      message: string
      recoverable: boolean
    })

export interface VoicePipeline {
  start(
    config: VoicePipelineConfig,
    listener: (event: VoicePipelineEvent) => void,
  ): Promise<void>
  appendAudio(chunk: PcmChunk): void
  cancel(utteranceId: string): void
  stop(): Promise<void>
}

const MAX_PCM_CHUNK_BYTES = 64 * 1024

export function isPcmChunk(value: unknown): value is PcmChunk {
  if (!isRecord(value)) return false
  return (
    value.data instanceof ArrayBuffer
    && value.data.byteLength > 0
    && value.data.byteLength <= MAX_PCM_CHUNK_BYTES
    && value.data.byteLength % 2 === 0
    && value.sampleRate === 16_000
    && value.channels === 1
    && typeof value.sequence === 'number'
    && Number.isSafeInteger(value.sequence)
    && value.sequence >= 0
    && typeof value.capturedAt === 'number'
    && Number.isFinite(value.capturedAt)
  )
}

/**
 * Translates the small Realtime event subset used by VoxEMW-like adapters
 * into the stable interface consumed by CompanionRuntime.
 */
export function mapRealtimeVoiceEvent(
  value: unknown,
  receivedAt: number,
): VoicePipelineEvent | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null
  if (isVoicePipelineEvent(value)) return value

  const utteranceId = readString(
    value.utterance_id,
    value.item_id,
    value.utteranceId,
  )
  const revision = readRevision(
    value.turn_revision,
    value.revision,
  )

  switch (value.type) {
    case 'input_audio_buffer.speech_started':
      return utteranceId
        ? {
            type: 'speech.started',
            utteranceId,
            revision,
            at: receivedAt,
          }
        : null
    case 'input_audio_buffer.speech_stopped':
      return utteranceId
        ? {
            type: 'speech.stopped',
            utteranceId,
            revision,
            at: receivedAt,
          }
        : null
    case 'conversation.item.input_audio_transcription.completed': {
      const text = readString(value.transcript)
      return utteranceId && text !== null
        ? {
            type: 'transcription.completed',
            utteranceId,
            revision,
            at: receivedAt,
            text,
          }
        : null
    }
    case 'error': {
      const error = isRecord(value.error) ? value.error : value
      return {
        type: 'pipeline.error',
        utteranceId: utteranceId ?? '',
        revision,
        at: receivedAt,
        code: readString(error.code) ?? 'VOICE_PIPELINE_ERROR',
        message: readString(error.message) ?? '语音管线发生未知错误。',
        recoverable: error.recoverable !== false,
      }
    }
    default:
      return null
  }
}

export function isVoicePipelineEvent(
  value: unknown,
): value is VoicePipelineEvent {
  if (!isRecord(value)) return false
  if (
    typeof value.type !== 'string'
    || typeof value.utteranceId !== 'string'
    || typeof value.revision !== 'number'
    || !Number.isSafeInteger(value.revision)
    || value.revision < 0
    || typeof value.at !== 'number'
    || !Number.isFinite(value.at)
  ) {
    return false
  }
  switch (value.type) {
    case 'session.ready':
    case 'speech.started':
    case 'speech.stopped':
      return value.segmentationMs === undefined
        || (
          typeof value.segmentationMs === 'number'
          && Number.isFinite(value.segmentationMs)
          && value.segmentationMs >= 0
        )
    case 'transcription.completed':
      return typeof value.text === 'string'
    case 'pipeline.error':
      return (
        typeof value.code === 'string'
        && typeof value.message === 'string'
        && typeof value.recoverable === 'boolean'
      )
    default:
      return false
  }
}

function readString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string') return value
  }
  return null
}

function readRevision(...values: unknown[]): number {
  for (const value of values) {
    if (
      typeof value === 'number'
      && Number.isSafeInteger(value)
      && value >= 0
    ) {
      return value
    }
  }
  return 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
