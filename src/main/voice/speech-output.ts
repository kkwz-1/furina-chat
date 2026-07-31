import type {
  AudioPacket,
  SpeechSynthesizer,
  SpeechSynthesisContext,
} from '../../shared/audio'
import type { AppSettings } from '../../shared/types'
import {
  checkGenieServerHealth,
  ensureCharacter,
  GENIE_SAMPLE_RATE,
  isGenieServerRunning,
  startGenieServer,
  synthesizePcmStream,
} from '../ai/genie-tts'
import {
  checkGptSovitsHealth,
  isGptSovitsRunning,
  prewarmGptSovits,
  startGptSovitsServer,
  synthesizeSentence,
} from '../ai/gpt-sovits-tts'

export interface ResettableSpeechSynthesizer extends SpeechSynthesizer {
  reset(runId: string): void
}

export interface SpeechSynthesizerAdapters {
  ensureGenie(
    settings: AppSettings,
    signal: AbortSignal,
  ): Promise<void>
  synthesizeGenie(
    text: string,
    settings: AppSettings,
    signal: AbortSignal,
  ): AsyncIterable<Uint8Array>
  synthesizeGptSovits(
    text: string,
    settings: AppSettings,
    signal: AbortSignal,
  ): Promise<Uint8Array>
}

export function createProductionSpeechSynthesizer():
ResettableSpeechSynthesizer {
  return createSpeechSynthesizer({
    ensureGenie: ensureCharacter,
    synthesizeGenie: synthesizePcmStream,
    synthesizeGptSovits: synthesizeSentence,
  })
}

export function createSpeechSynthesizer(
  adapters: SpeechSynthesizerAdapters,
): ResettableSpeechSynthesizer {
  const sequences = new Map<string, number>()

  const nextSequence = (runId: string): number => {
    const sequence = sequences.get(runId) ?? 0
    sequences.set(runId, sequence + 1)
    return sequence
  }

  return {
    async *synthesize(
      text: string,
      context: SpeechSynthesisContext,
    ): AsyncIterable<AudioPacket> {
      if (context.settings.ttsEngine === 'genie') {
        await adapters.ensureGenie(context.settings, context.signal)
        for await (
          const data of adapters.synthesizeGenie(
            text,
            context.settings,
            context.signal,
          )
        ) {
          if (context.signal.aborted) return
          yield {
            runId: context.runId,
            sequence: nextSequence(context.runId),
            format: 'pcm_s16le',
            sampleRate: GENIE_SAMPLE_RATE,
            channels: 1,
            data,
          }
        }
        return
      }

      const wav = await adapters.synthesizeGptSovits(
        text,
        context.settings,
        context.signal,
      )
      if (context.signal.aborted) return
      yield {
        runId: context.runId,
        sequence: nextSequence(context.runId),
        format: 'wav',
        sampleRate: readWavSampleRate(wav),
        channels: 1,
        data: new Uint8Array(
          wav.buffer,
          wav.byteOffset,
          wav.byteLength,
        ),
      }
    },
    reset(runId) {
      sequences.delete(runId)
    },
  }
}

function readWavSampleRate(wav: Uint8Array): number {
  if (
    wav.byteLength >= 28
    && String.fromCharCode(...wav.subarray(0, 4)) === 'RIFF'
  ) {
    const view = new DataView(
      wav.buffer,
      wav.byteOffset,
      wav.byteLength,
    )
    const sampleRate = view.getUint32(24, true)
    if (sampleRate >= 8_000 && sampleRate <= 192_000) return sampleRate
  }
  return 32_000
}

export async function prewarmConfiguredSpeech(
  settings: AppSettings,
  signal = new AbortController().signal,
): Promise<void> {
  if (!settings.ttsEnabled) return
  if (settings.ttsEngine === 'genie') {
    if (!isGenieServerRunning()) startGenieServer(settings)
    await waitForLocalServer(checkGenieServerHealth, signal)
    await ensureCharacter(settings, signal)
    return
  }
  if (!isGptSovitsRunning()) startGptSovitsServer(settings)
  await waitForLocalServer(checkGptSovitsHealth, signal)
  await prewarmGptSovits(settings, signal)
}

async function waitForLocalServer(
  isReady: () => Promise<boolean>,
  signal: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + 30_000
  while (!(await isReady())) {
    if (signal.aborted) throw signal.reason
    if (Date.now() >= deadline) {
      throw new Error('TTS server did not become ready')
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 250))
  }
}
