import { useCallback, useEffect, useRef, useState } from 'react'
import type { CompanionSnapshot } from '../../shared/companion'

const OFF_SNAPSHOT: CompanionSnapshot = {
  revision: 0,
  phase: 'off',
  voiceEnabled: false,
  activeUtteranceId: null,
  lastTranscript: '',
  failure: null,
}

interface CaptureResources {
  stream: MediaStream
  context: AudioContext
  source: MediaStreamAudioSourceNode
  worklet: AudioWorkletNode
  sink: GainNode
  transport: MessagePort
}

export function useVoiceCapture() {
  const [snapshot, setSnapshot] =
    useState<CompanionSnapshot>(OFF_SNAPSHOT)
  const resources = useRef<CaptureResources | null>(null)

  const stopCapture = useCallback(async () => {
    const current = resources.current
    resources.current = null
    if (!current) return
    current.worklet.port.postMessage({ type: 'stop' })
    current.worklet.disconnect()
    current.source.disconnect()
    current.sink.disconnect()
    current.transport.close()
    for (const track of current.stream.getTracks()) track.stop()
    await current.context.close().catch(() => {})
  }, [])

  useEffect(() => {
    let disposed = false
    const unsubscribe = window.api.onCompanionUpdate(({ snapshot: next }) => {
      if (!disposed) setSnapshot(next)
    })
    void window.api.getCompanionSnapshot().then((next) => {
      if (!disposed) setSnapshot(next)
    })
    return () => {
      disposed = true
      unsubscribe()
      void stopCapture()
    }
  }, [stopCapture])

  const enable = useCallback(async () => {
    const result = await window.api.enableVoice()
    setSnapshot(result.snapshot)
    if (!result.ok) return result

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      })
      let context: AudioContext
      try {
        context = new AudioContext({
          latencyHint: 'interactive',
          sampleRate: 16_000,
        })
      } catch {
        context = new AudioContext({ latencyHint: 'interactive' })
      }
      await context.audioWorklet.addModule(
        './voice/pcm-capture.worklet.js',
      )
      const source = context.createMediaStreamSource(stream)
      const worklet = new AudioWorkletNode(
        context,
        'furina-pcm-capture',
      )
      const sink = context.createGain()
      sink.gain.value = 0
      source.connect(worklet)
      worklet.connect(sink)
      sink.connect(context.destination)

      const transport = new MessageChannel()
      window.postMessage(
        { type: 'furina:voice-audio-port' },
        '*',
        [transport.port2],
      )
      transport.port1.start()
      worklet.port.onmessage = (
        event: MessageEvent<{
          sequence: number
          capturedAt: number
          sampleRate: number
          channels: number
          data: ArrayBuffer
        }>,
      ) => {
        const chunk = event.data
        if (!(chunk?.data instanceof ArrayBuffer)) return
        transport.port1.postMessage(chunk, [chunk.data])
      }
      resources.current = {
        stream,
        context,
        source,
        worklet,
        sink,
        transport: transport.port1,
      }
      return result
    } catch (error) {
      await stopCapture()
      const disabled = await window.api.disableVoice()
      setSnapshot(disabled.snapshot)
      throw error
    }
  }, [stopCapture])

  const disable = useCallback(async () => {
    await stopCapture()
    const result = await window.api.disableVoice()
    setSnapshot(result.snapshot)
    return result
  }, [stopCapture])

  return { snapshot, enable, disable }
}
