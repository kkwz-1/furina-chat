/* global AudioWorkletProcessor, sampleRate, registerProcessor */

const TARGET_SAMPLE_RATE = 16000
const OUTPUT_SAMPLES = 320

class FurinaPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.sequence = 0
    this.pending = []
    this.previousSample = 0
    this.position = 0
    this.enabled = true
    this.port.onmessage = (event) => {
      if (event.data?.type === 'stop') this.enabled = false
    }
  }

  process(inputs) {
    if (!this.enabled) return false
    const input = inputs[0]?.[0]
    if (!input || input.length === 0) return true

    const source = new Float32Array(input.length + 1)
    source[0] = this.previousSample
    source.set(input, 1)
    const ratio = sampleRate / TARGET_SAMPLE_RATE

    while (this.position < source.length - 1) {
      const index = Math.floor(this.position)
      const fraction = this.position - index
      const sample =
        source[index] * (1 - fraction) + source[index + 1] * fraction
      this.pending.push(
        Math.max(-32768, Math.min(32767, Math.round(sample * 32767))),
      )
      this.position += ratio
    }

    this.position -= source.length - 1
    this.previousSample = input[input.length - 1]
    this.flushChunks()
    return true
  }

  flushChunks() {
    while (this.pending.length >= OUTPUT_SAMPLES) {
      const pcm = new Int16Array(OUTPUT_SAMPLES)
      for (let index = 0; index < OUTPUT_SAMPLES; index += 1) {
        pcm[index] = this.pending[index]
      }
      this.pending.splice(0, OUTPUT_SAMPLES)
      this.port.postMessage(
        {
          sequence: this.sequence++,
          capturedAt: Date.now(),
          sampleRate: TARGET_SAMPLE_RATE,
          channels: 1,
          data: pcm.buffer,
        },
        [pcm.buffer],
      )
    }
  }
}

registerProcessor('furina-pcm-capture', FurinaPcmCaptureProcessor)
