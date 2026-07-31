export type AudioPacketFormat = 'pcm_s16le' | 'wav'

export interface AudioPacket {
  runId: string
  sequence: number
  format: AudioPacketFormat
  sampleRate: number
  channels: 1
  data: Uint8Array
}

export interface SpeechSynthesisContext {
  runId: string
  signal: AbortSignal
  settings: Readonly<AppSettings>
}

export interface SpeechSynthesizer {
  synthesize(
    text: string,
    context: SpeechSynthesisContext,
  ): AsyncIterable<AudioPacket>
}
import type { AppSettings } from './types'
