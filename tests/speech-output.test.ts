import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { createSpeechSynthesizer } from '../src/main/voice/speech-output'

void test('Genie PCM chunks become immediate ordered audio packets', async () => {
  const synthesizer = createSpeechSynthesizer({
    ensureGenie: () => Promise.resolve(),
    synthesizeGenie: async function* () {
      await Promise.resolve()
      yield new Uint8Array([1, 0, 2, 0])
      yield new Uint8Array([3, 0])
    },
    synthesizeGptSovits: () => Promise.resolve(new Uint8Array()),
  })
  const controller = new AbortController()
  const packets = []
  for await (
    const packet of synthesizer.synthesize('你好', {
      runId: 'run-genie',
      signal: controller.signal,
      settings: { ...DEFAULT_SETTINGS, ttsEngine: 'genie' },
    })
  ) {
    packets.push(packet)
  }

  assert.deepEqual(
    packets.map(({ sequence, format, sampleRate, data }) => ({
      sequence,
      format,
      sampleRate,
      bytes: [...data],
    })),
    [
      {
        sequence: 0,
        format: 'pcm_s16le',
        sampleRate: 32_000,
        bytes: [1, 0, 2, 0],
      },
      {
        sequence: 1,
        format: 'pcm_s16le',
        sampleRate: 32_000,
        bytes: [3, 0],
      },
    ],
  )
})

void test('GPT-SoVITS remains a single complete WAV packet', async () => {
  const wav = new Uint8Array([82, 73, 70, 70])
  const synthesizer = createSpeechSynthesizer({
    ensureGenie: () => Promise.resolve(),
    synthesizeGenie: async function* () {},
    synthesizeGptSovits: () => Promise.resolve(wav),
  })
  const packets = []
  for await (
    const packet of synthesizer.synthesize('你好', {
      runId: 'run-gpt',
      signal: new AbortController().signal,
      settings: {
        ...DEFAULT_SETTINGS,
        ttsEngine: 'gpt-sovits',
      },
    })
  ) {
    packets.push(packet)
  }

  assert.equal(packets.length, 1)
  assert.equal(packets[0]?.format, 'wav')
  assert.equal(packets[0]?.sequence, 0)
  assert.deepEqual(packets[0]?.data, wav)
})
