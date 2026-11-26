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
    for (const track of current.stream.getTracks()) track.onended = null
    current.context.onstatechange = null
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
      if (disposed) return
      setSnapshot(next)
      if (!next.voiceEnabled && resources.current) {
        void stopCapture()
      }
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

  const reportCaptureFailure = useCallback(async (
    reason: 'permission_denied' | 'device_lost' | 'audio_context_failed',
  ) => {
    await stopCapture()
    const result = await window.api.reportVoiceCaptureFailure(reason)
    setSnapshot(result.snapshot)
    return result
  }, [stopCapture])

  const enable = useCallback(async () => {
    const result = await window.api.enableVoice()
    setSnapshot(result.snapshot)
    if (!result.ok) return result

    let pendingStream: MediaStream | null = null
    let pendingContext: AudioContext | null = null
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
      pendingStream = stream
      let context: AudioContext
      try {
        context = new AudioContext({
          latencyHint: 'interactive',
          sampleRate: 16_000,
        })
      } catch {
        context = new AudioContext({ latencyHint: 'interactive' })
      }
      pendingContext = context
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
      pendingStream = null
      pendingContext = null
      for (const track of stream.getTracks()) {
        track.onended = () => {
          if (resources.current?.stream !== stream) return
          void reportCaptureFailure('device_lost')
        }
      }
      context.onstatechange = () => {
        if (
          resources.current?.context !== context
          || context.state !== 'suspended'
        ) {
          return
        }
        void context.resume().catch(() => {
          void reportCaptureFailure('audio_context_failed')
        })
      }
      return result
    } catch (error) {
      pendingStream?.getTracks().forEach((track) => track.stop())
      await pendingContext?.close().catch(() => {})
      await stopCapture()
      const failed = await window.api.reportVoiceCaptureFailure(
        classifyCaptureFailure(error),
      )
      setSnapshot(failed.snapshot)
      throw error
    }
  }, [reportCaptureFailure, stopCapture])

  const disable = useCallback(async () => {
    await stopCapture()
    const result = await window.api.disableVoice()
    setSnapshot(result.snapshot)
    return result
  }, [stopCapture])

  return { snapshot, enable, disable }
}

function classifyCaptureFailure(
  error: unknown,
): 'permission_denied' | 'device_lost' | 'audio_context_failed' {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return 'permission_denied'
    }
    if (error.name === 'NotFoundError' || error.name === 'NotReadableError') {
      return 'device_lost'
    }
  }
  return 'audio_context_failed'
}
