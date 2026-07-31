import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isPcmChunk,
  mapRealtimeVoiceEvent,
} from '../src/main/voice/pipeline'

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
