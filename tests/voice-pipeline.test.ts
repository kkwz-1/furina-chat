import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isPcmChunk,
  mapRealtimeVoiceEvent,
  type VoicePipelineConfig,
} from '../src/main/voice/pipeline'
import {
  createLocalVoicePipeline,
  type LocalVoicePipelineAdapter,
  type LocalVoiceSession,
  type LocalVoiceSessionEvent,
} from '../src/main/voice/local-pipeline'

void test('Realtime speech and transcription events map to the stable voice pipeline interface', () => {
  assert.deepEqual(
    mapRealtimeVoiceEvent(
      {
        type: 'input_audio_buffer.speech_started',
        item_id: 'utterance-7',
        turn_revision: 3,
      },
      1_000,
    ),
    {
      type: 'speech.started',
      utteranceId: 'utterance-7',
      revision: 3,
      at: 1_000,
    },
  )
  assert.deepEqual(
    mapRealtimeVoiceEvent(
      {
        type:
          'conversation.item.input_audio_transcription.completed',
        item_id: 'utterance-7',
        turn_revision: 3,
        transcript: '旅行者，你来啦。',
      },
      1_100,
    ),
    {
      type: 'transcription.completed',
      utteranceId: 'utterance-7',
      revision: 3,
      at: 1_100,
      text: '旅行者，你来啦。',
    },
  )
})

void test('PCM chunks are bounded 16 kHz mono transferable buffers', () => {
  assert.equal(
    isPcmChunk({
      data: new ArrayBuffer(640),
      sampleRate: 16_000,
      channels: 1,
      sequence: 1,
      capturedAt: 100,
    }),
    true,
  )
  assert.equal(
    isPcmChunk({
      data: new ArrayBuffer(65_538),
      sampleRate: 16_000,
      channels: 1,
      sequence: 2,
      capturedAt: 101,
    }),
    false,
  )
})

void test('local voice pipeline restarts a crashed sidecar once and rejects a second crash', async () => {
  const launches: Array<{
    listener: (event: LocalVoiceSessionEvent) => void
    session: LocalVoiceSession
  }> = []
  const adapter: LocalVoicePipelineAdapter = {
    launch: (_config, listener) => {
      const session: LocalVoiceSession = {
        appendAudio: () => {},
        cancel: () => {},
        close: async () => {},
      }
      launches.push({ listener, session })
      return Promise.resolve(session)
    },
  }
  const scheduled: Array<() => void> = []
  const events: string[] = []
  const pipeline = createLocalVoicePipeline(
    () => 100,
    adapter,
    (callback) => {
      scheduled.push(callback)
      return callback
    },
    () => {},
  )
  const config: VoicePipelineConfig = {
    pythonPath: 'python.exe',
    modelPath: 'model',
    device: 'cpu',
    computeType: 'int8',
    language: 'zh',
    minSilenceMs: 600,
    minSpeechMs: 384,
    maxSpeechMs: 30_000,
  }

  await pipeline.start(config, (event) => {
    if (event.type === 'pipeline.error') events.push(event.code)
  })
  launches[0].listener({
    type: 'session.disconnected',
    code: 'VOICE_SIDECAR_EXITED',
  })
  assert.deepEqual(events, ['VOICE_SIDECAR_EXITED'])
  assert.equal(scheduled.length, 1)

  scheduled.shift()?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(launches.length, 2)

  launches[1].listener({
    type: 'session.disconnected',
    code: 'VOICE_SIDECAR_EXITED',
  })
  assert.deepEqual(events, [
    'VOICE_SIDECAR_EXITED',
    'VOICE_SIDECAR_RESTART_FAILED',
  ])
  assert.equal(scheduled.length, 0)
})
