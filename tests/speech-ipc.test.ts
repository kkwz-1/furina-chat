import test from 'node:test'
import assert from 'node:assert/strict'
import { IPC_CHANNELS } from '../src/shared/types'
import type { SpeechAudioPacket, SpeechSttState } from '../src/shared/conversation'
import {
  DEFAULT_MAX_SPEECH_BYTES,
  HttpSpeechError,
  type SpeechSettingsInput,
} from '../src/main/ai/http-speech'
import {
  createSpeechCoordinator,
  registerSpeechIpc,
  type SpeechIpcEvent,
  type SpeechIpcMainLike,
  type SpeechIpcSender,
  type SpeechIpcWindow,
} from '../src/main/ipc/speech.ipc'
import {
  createAudioHost,
  type AnalyserNodeLike,
  type AudioBufferLike,
  type AudioBufferSourceNodeLike,
  type AudioContextLike,
  type GainNodeLike,
} from '../src/renderer/audio/audioHost'

interface RecordedIpcMessage {
  channel: string
  args: unknown[]
}

interface FakeWindowHarness {
  window: SpeechIpcWindow
  sender: SpeechIpcSender
  mainFrame: object
  messages: RecordedIpcMessage[]
  setDestroyed: (destroyed: boolean) => void
}

function createFakeWindow(): FakeWindowHarness {
  const mainFrame = {}
  let destroyed = false
  const messages: RecordedIpcMessage[] = []
  const sender: SpeechIpcSender = {
    mainFrame,
    send(channel: string, ...args: unknown[]) {
      messages.push({ channel, args })
    },
  }
  const window: SpeechIpcWindow = {
    webContents: sender,
    isDestroyed: () => destroyed,
  }
  return {
    window,
    sender,
    mainFrame,
    messages,
    setDestroyed: (value: boolean) => {
      destroyed = value
    },
  }
}

function createFakeIpcMain(): {
  ipcMain: SpeechIpcMainLike
  invoke: (channel: string, event: SpeechIpcEvent, ...args: unknown[]) => Promise<unknown>
  emit: (channel: string, event: SpeechIpcEvent, ...args: unknown[]) => void
} {
  const handleListeners = new Map<string, (event: SpeechIpcEvent, ...args: unknown[]) => unknown>()
  const onListeners = new Map<string, (event: SpeechIpcEvent, ...args: unknown[]) => void>()

  return {
    ipcMain: {
      handle(channel, listener) {
        handleListeners.set(channel, listener)
      },
      on(channel, listener) {
        onListeners.set(channel, listener)
      },
    },
    invoke(channel, event, ...args) {
      const listener = handleListeners.get(channel)
      assert.ok(listener, `Missing handle listener for ${channel}`)
      return Promise.resolve(listener(event, ...args))
    },
    emit(channel, event, ...args) {
      const listener = onListeners.get(channel)
      assert.ok(listener, `Missing on listener for ${channel}`)
      listener(event, ...args)
    },
  }
}

interface FakeSourceRecord {
  node: AudioBufferSourceNodeLike
  started: boolean
  stopped: boolean
  connectedTo: unknown[]
  finish: () => void
}

function createFakeAudioContextFactory(options?: {
  decodeGate?: (byteLength: number) => Promise<AudioBufferLike>
  timeDomainValue?: () => number
}): {
  createAudioContext: () => AudioContextLike
  sources: FakeSourceRecord[]
  gains: GainNodeLike[]
  analysers: AnalyserNodeLike[]
  destination: object
} {
  const sources: FakeSourceRecord[] = []
  const gains: GainNodeLike[] = []
  const analysers: AnalyserNodeLike[] = []
  const destination = { kind: 'destination' }

  const createAudioContext = (): AudioContextLike => ({
    state: 'running',
    destination,
    async decodeAudioData(audioData: ArrayBuffer): Promise<AudioBufferLike> {
      if (options?.decodeGate) {
        return options.decodeGate(audioData.byteLength)
      }
      return { duration: 0.25 }
    },
    createBufferSource(): AudioBufferSourceNodeLike {
      const record: FakeSourceRecord = {
        started: false,
        stopped: false,
        connectedTo: [],
        node: {
          buffer: null,
          onended: null,
          connect(dest: unknown) {
            record.connectedTo.push(dest)
            return dest
          },
          start() {
            record.started = true
          },
          stop() {
            record.stopped = true
          },
          disconnect() {},
        },
        finish() {
          record.node.onended?.()
        },
      }
      sources.push(record)
      return record.node
    },
    createAnalyser(): AnalyserNodeLike {
      const analyser: AnalyserNodeLike & { connectedTo?: unknown[] } = {
        fftSize: 256,
        frequencyBinCount: 16,
        connectedTo: [],
        getByteTimeDomainData(array: Uint8Array<ArrayBuffer>) {
          const val = options?.timeDomainValue ? options.timeDomainValue() : 192
          array.fill(val)
        },
        connect(dest: unknown) {
          analyser.connectedTo?.push(dest)
          return dest
        },
        disconnect() {},
      }
      analysers.push(analyser)
      return analyser
    },
    createGain(): GainNodeLike {
      const gain: GainNodeLike & { connectedTo?: unknown[] } = {
        gain: { value: 1 },
        connectedTo: [],
        connect(dest: unknown) {
          gain.connectedTo?.push(dest)
          return dest
        },
        disconnect() {},
      }
      gains.push(gain)
      return gain
    },
  })

  return { createAudioContext, sources, gains, analysers, destination }
}

function packet(runId: string, sequence: number, size = 4): SpeechAudioPacket {
  return {
    runId,
    sequence,
    mimeType: 'audio/mpeg',
    data: new Uint8Array(size).fill(sequence + 1),
  }
}

void test('audioHost enforces monotonic runId/sequence ordering, wires audio graph, and resets mouth level on stop', async (t) => {
  const ctxMock = createFakeAudioContextFactory({ timeDomainValue: () => 192 })
  const mouthLevels: number[] = []
  const playbackEvents: Array<{ playing: boolean; runId: string | null }> = []

  const host = createAudioHost({
    createAudioContext: ctxMock.createAudioContext,
    pollIntervalMs: 10,
    onMouthLevel: (level) => mouthLevels.push(level),
    onPlaybackChange: (playing, runId) => playbackEvents.push({ playing, runId }),
  })
  t.after(() => host.dispose())

  // Enqueue sequence 0, duplicate 0 (dropped), 2, out-of-order 1 (dropped)
  host.enqueue(packet('run-1', 0, 10))
  host.enqueue(packet('run-1', 0, 10))
  host.enqueue(packet('run-1', 2, 12))
  host.enqueue(packet('run-1', 1, 11))

  // Wait for first decode + source start
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(ctxMock.sources.length, 1)
  assert.equal(ctxMock.sources[0].started, true)
  assert.equal(host.isPlaying(), true)
  assert.equal(host.getCurrentRunId(), 'run-1')

  // Verify graph: source -> analyser -> gain -> destination
  assert.equal(ctxMock.analysers.length, 1)
  assert.equal(ctxMock.gains.length, 1)
  assert.equal(ctxMock.sources[0].connectedTo[0], ctxMock.analysers[0])
  assert.equal(
    (ctxMock.analysers[0] as AnalyserNodeLike & { connectedTo: unknown[] }).connectedTo[0],
    ctxMock.gains[0],
  )
  assert.equal(
    (ctxMock.gains[0] as GainNodeLike & { connectedTo: unknown[] }).connectedTo[0],
    ctxMock.destination,
  )

  // Verify mouth level emitted (> 0 while playing)
  assert.ok(mouthLevels.some((level) => level > 0 && level <= 1))

  // Muting immediately zeroes gain and mouth level
  host.setMuted(true)
  assert.equal(ctxMock.gains[0].gain.value, 0)
  assert.equal(mouthLevels[mouthLevels.length - 1], 0)
  host.setMuted(false)
  assert.equal(ctxMock.gains[0].gain.value, 1)

  // Finish packet 0 -> should advance to packet 2 (packet 1 and duplicate 0 were dropped)
  ctxMock.sources[0].finish()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(ctxMock.sources.length, 2)
  assert.equal(ctxMock.sources[1].started, true)

  // Finish packet 2 -> queue drains cleanly
  ctxMock.sources[1].finish()
  await host.whenIdle()

  assert.equal(host.isPlaying(), false)
  assert.equal(host.getCurrentRunId(), null)
  assert.equal(mouthLevels[mouthLevels.length - 1], 0)
  assert.deepEqual(playbackEvents, [
    { playing: true, runId: 'run-1' },
    { playing: false, runId: null },
  ])
})

void test('audioHost rejects stale resets and invalidates in-flight decodeAudioData on reset or new runId', async (t) => {
  let resolveSlowDecode!: (buf: AudioBufferLike) => void
  let decodeCalls = 0
  const ctxMock = createFakeAudioContextFactory({
    decodeGate: () => {
      decodeCalls += 1
      if (decodeCalls === 1) {
        return new Promise<AudioBufferLike>((resolve) => {
          resolveSlowDecode = resolve
        })
      }
      return Promise.resolve({ duration: 0.2 })
    },
  })

  const mouthLevels: number[] = []
  const playbackEvents: Array<{ playing: boolean; runId: string | null }> = []

  const host = createAudioHost({
    createAudioContext: ctxMock.createAudioContext,
    pollIntervalMs: 10,
    onMouthLevel: (level) => mouthLevels.push(level),
    onPlaybackChange: (playing, runId) => playbackEvents.push({ playing, runId }),
  })
  t.after(() => host.dispose())

  // Start run-1 whose decodeAudioData hangs in-flight
  host.enqueue(packet('run-1', 0, 8))
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(decodeCalls, 1)
  assert.equal(ctxMock.sources.length, 0)

  // Superseded by run-2 before run-1 finishes decoding
  host.enqueue(packet('run-2', 0, 8))
  await new Promise((resolve) => setTimeout(resolve, 15))
  assert.equal(host.getCurrentRunId(), 'run-2')
  assert.equal(ctxMock.sources.length, 1)

  // Now resolve run-1's slow decode -> must NOT start a second source!
  resolveSlowDecode({ duration: 0.5 })
  await new Promise((resolve) => setTimeout(resolve, 15))
  assert.equal(ctxMock.sources.length, 1)

  // Late packet for retired run-1 must be dropped
  host.enqueue(packet('run-1', 1, 8))
  assert.equal(host.getCurrentRunId(), 'run-2')

  // Stale reset for run-1 must be rejected and leave run-2 playing
  assert.equal(host.reset({ runId: 'run-1' }), false)
  assert.equal(host.isPlaying(), true)
  assert.equal(host.getCurrentRunId(), 'run-2')

  // Active reset for run-2 stops source and resets mouth level + playback
  assert.equal(host.reset({ runId: 'run-2' }), true)
  assert.equal(ctxMock.sources[0].stopped, true)
  assert.equal(host.isPlaying(), false)
  assert.equal(host.getCurrentRunId(), null)
  assert.equal(mouthLevels[mouthLevels.length - 1], 0)
  assert.deepEqual(playbackEvents[playbackEvents.length - 1], {
    playing: false,
    runId: null,
  })
})

void test('createSpeechCoordinator no-ops when ttsEnabled is false or unconfigured', async () => {
  const main = createFakeWindow()
  const mascot = createFakeWindow()
  let synthesizeCalls = 0
  let settings: SpeechSettingsInput = {
    provider: 'openai',
    openaiApiKey: 'sk-test',
    ttsEnabled: false,
  }

  const coordinator = createSpeechCoordinator({
    getMainWindow: () => main.window,
    getMascotWindow: () => mascot.window,
    loadSettings: () => settings,
    synthesize: () => {
      synthesizeCalls += 1
      return Promise.resolve({ audio: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg' })
    },
  })

  await coordinator.speak('run-off', '你好！这是测试。')
  assert.equal(synthesizeCalls, 0)
  assert.equal(main.messages.length, 0)

  settings = {
    provider: 'anthropic',
    ttsEnabled: true,
    ttsBaseURL: '',
    ttsApiKey: '',
  }
  await coordinator.speak('run-unconfigured', '你好！这是测试。')
  assert.equal(synthesizeCalls, 0)
  assert.equal(main.messages.length, 0)
})

void test('createSpeechCoordinator sequences sentences and sends reset + 0 mouth level on cancellation', async () => {
  const main = createFakeWindow()
  const mascot = createFakeWindow()
  const synthesizedSentences: string[] = []
  let abortSecond!: () => void

  const coordinator = createSpeechCoordinator({
    getMainWindow: () => main.window,
    getMascotWindow: () => mascot.window,
    loadSettings: () => ({
      provider: 'openai',
      openaiApiKey: 'sk-tts',
      ttsEnabled: true,
    }),
    synthesize: async (input) => {
      synthesizedSentences.push(input.text)
      if (synthesizedSentences.length === 1) {
        return {
          audio: new Uint8Array([10, 20]),
          mimeType: 'audio/mpeg',
        }
      }
      return await new Promise((_resolve, reject) => {
        abortSecond = () => {
          reject(new HttpSpeechError('ABORTED', 'Speech request was aborted'))
        }
        input.signal?.addEventListener('abort', abortSecond, { once: true })
      })
    },
  })

  // First verify sequential multi-sentence ordering on a non-aborted run
  const completedMain = createFakeWindow()
  const completedSentences: string[] = []
  const seqCoordinator = createSpeechCoordinator({
    getMainWindow: () => completedMain.window,
    getMascotWindow: () => mascot.window,
    loadSettings: () => ({
      provider: 'openai',
      openaiApiKey: 'sk-tts',
      ttsEnabled: true,
    }),
    synthesize: (input) => {
      completedSentences.push(input.text)
      return Promise.resolve({
        audio: new Uint8Array([completedSentences.length]),
        mimeType: 'audio/mpeg',
      })
    },
  })

  await seqCoordinator.speak('run-seq', '第一句！```ts\nignore()\n```\n第二句。')
  assert.deepEqual(completedSentences, ['第一句！', '第二句。'])
  assert.equal(completedMain.messages.length, 2)
  assert.equal(completedMain.messages[0].channel, IPC_CHANNELS.SPEECH_AUDIO_PLAY)
  assert.deepEqual(completedMain.messages[0].args[0], {
    runId: 'run-seq',
    sequence: 0,
    mimeType: 'audio/mpeg',
    data: new Uint8Array([1]),
  })
  assert.deepEqual(completedMain.messages[1].args[0], {
    runId: 'run-seq',
    sequence: 1,
    mimeType: 'audio/mpeg',
    data: new Uint8Array([2]),
  })

  // Now verify mid-run abort sends SPEECH_AUDIO_RESET to main and mouth 0 to mascot
  const controller = new AbortController()
  const pending = coordinator.speak('run-cancel', '第一句！第二句。', controller.signal)
  while (synthesizedSentences.length < 2) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  controller.abort()
  await pending

  assert.equal(main.messages[0].channel, IPC_CHANNELS.SPEECH_AUDIO_PLAY)
  assert.deepEqual(main.messages[1], {
    channel: IPC_CHANNELS.SPEECH_AUDIO_RESET,
    args: [{ runId: 'run-cancel' }],
  })
  assert.deepEqual(mascot.messages, [
    { channel: IPC_CHANNELS.MASCOT_MOUTH_LEVEL, args: [0] },
  ])
})

void test('registerSpeechIpc enforces sender trust, validates transcription inputs, and sanitizes errors', async () => {
  const main = createFakeWindow()
  const mascot = createFakeWindow()
  const quickbar = createFakeWindow()
  const ipc = createFakeIpcMain()

  let sttSettings: SpeechSettingsInput = {
    provider: 'openai',
    openaiApiKey: 'sk-stt',
    sttEnabled: true,
  }
  let transcribeCalls = 0
  let transcribeMode: 'ok' | 'invalid-key' | 'raw-leak' = 'ok'

  const controller = registerSpeechIpc({
    getMainWindow: () => main.window,
    getMascotWindow: () => mascot.window,
    getQuickBarWindow: () => quickbar.window,
    loadSettings: () => sttSettings,
    ipcMain: ipc.ipcMain,
    transcribe: () => {
      transcribeCalls += 1
      if (transcribeMode === 'invalid-key') {
        return Promise.reject(
          new HttpSpeechError('INVALID_KEY', 'Speech API authentication failed', { status: 401 }),
        )
      }
      if (transcribeMode === 'raw-leak') {
        return Promise.reject(new Error('RAW_INTERNAL_PROVIDER_SECRET_STACK'))
      }
      return Promise.resolve('你好，芙宁娜')
    },
  })

  const mainEvent: SpeechIpcEvent = { sender: main.sender, senderFrame: main.mainFrame }
  const childFrameEvent: SpeechIpcEvent = { sender: main.sender, senderFrame: {} }
  const mascotEvent: SpeechIpcEvent = { sender: mascot.sender, senderFrame: mascot.mainFrame }
  const quickbarEvent: SpeechIpcEvent = { sender: quickbar.sender, senderFrame: quickbar.mainFrame }

  // Untrusted senders rejected for SPEECH_TRANSCRIBE
  for (const untrusted of [childFrameEvent, mascotEvent, quickbarEvent]) {
    await assert.rejects(
      ipc.invoke(IPC_CHANNELS.SPEECH_TRANSCRIBE, untrusted, {
        audio: new Uint8Array([1, 2, 3]),
        mimeType: 'audio/webm',
      }),
      (error: unknown) => error instanceof Error && error.message === 'FORBIDDEN_IPC_SENDER',
    )
  }

  // Input validation rejections never invoke transcribe
  const invalidPayloads: unknown[] = [
    null,
    { audio: 'not-bytes', mimeType: 'audio/webm' },
    { audio: new Uint8Array(0), mimeType: 'audio/webm' },
    { audio: new Uint8Array(DEFAULT_MAX_SPEECH_BYTES + 1), mimeType: 'audio/webm' },
    { audio: new Uint8Array([1, 2]), mimeType: '' },
    { audio: new Uint8Array([1, 2]), mimeType: 'audio/webm', language: 123 },
  ]
  for (const payload of invalidPayloads) {
    const res = (await ipc.invoke(IPC_CHANNELS.SPEECH_TRANSCRIBE, mainEvent, payload)) as {
      ok: boolean
      message?: string
    }
    assert.equal(res.ok, false)
    assert.ok(typeof res.message === 'string' && res.message.length > 0)
  }
  assert.equal(transcribeCalls, 0)

  // Disabled STT returns sanitized failure without calling transcribe
  sttSettings = { provider: 'openai', openaiApiKey: 'sk-stt', sttEnabled: false }
  const disabledRes = (await ipc.invoke(IPC_CHANNELS.SPEECH_TRANSCRIBE, mainEvent, {
    audio: new Uint8Array([1, 2]),
    mimeType: 'audio/webm',
  })) as { ok: boolean; message?: string }
  assert.equal(disabledRes.ok, false)
  assert.equal(transcribeCalls, 0)

  // Valid transcription returns { ok: true, text }
  sttSettings = { provider: 'openai', openaiApiKey: 'sk-stt', sttEnabled: true }
  const okRes = (await ipc.invoke(IPC_CHANNELS.SPEECH_TRANSCRIBE, mainEvent, {
    audio: new Uint8Array([1, 2, 3, 4]),
    mimeType: 'audio/webm',
    language: 'zh',
  })) as { ok: boolean; text?: string }
  assert.deepEqual(okRes, { ok: true, text: '你好，芙宁娜' })
  assert.equal(transcribeCalls, 1)

  // Sanitized errors never leak raw provider messages
  transcribeMode = 'invalid-key'
  const keyErrRes = (await ipc.invoke(IPC_CHANNELS.SPEECH_TRANSCRIBE, mainEvent, {
    audio: new Uint8Array([1, 2]),
    mimeType: 'audio/webm',
  })) as { ok: boolean; message?: string; error?: string }
  assert.equal(keyErrRes.ok, false)
  assert.equal(keyErrRes.message, '语音识别 API Key 无效')
  assert.equal(keyErrRes.error, '语音识别 API Key 无效')

  transcribeMode = 'raw-leak'
  const leakErrRes = (await ipc.invoke(IPC_CHANNELS.SPEECH_TRANSCRIBE, mainEvent, {
    audio: new Uint8Array([1, 2]),
    mimeType: 'audio/webm',
  })) as { ok: boolean; message?: string; error?: string }
  assert.equal(leakErrRes.ok, false)
  assert.equal(leakErrRes.message?.includes('RAW_INTERNAL_PROVIDER_SECRET_STACK'), false)

  // SPEECH_PLAYBACK_STATE: main only
  assert.equal(controller.isPlaybackActive(), false)
  ipc.emit(IPC_CHANNELS.SPEECH_PLAYBACK_STATE, quickbarEvent, { playing: true })
  assert.equal(controller.isPlaybackActive(), false)
  ipc.emit(IPC_CHANNELS.SPEECH_PLAYBACK_STATE, mainEvent, { playing: true })
  assert.equal(controller.isPlaybackActive(), true)
  ipc.emit(IPC_CHANNELS.SPEECH_PLAYBACK_STATE, mainEvent, { playing: false })
  assert.equal(controller.isPlaybackActive(), false)

  // SPEECH_MOUTH_LEVEL: main only, finite clamp 0..1 -> mascot MASCOT_MOUTH_LEVEL
  ipc.emit(IPC_CHANNELS.SPEECH_MOUTH_LEVEL, mascotEvent, 0.9)
  ipc.emit(IPC_CHANNELS.SPEECH_MOUTH_LEVEL, mainEvent, Number.NaN)
  ipc.emit(IPC_CHANNELS.SPEECH_MOUTH_LEVEL, mainEvent, -0.5)
  ipc.emit(IPC_CHANNELS.SPEECH_MOUTH_LEVEL, mainEvent, 1.8)
  ipc.emit(IPC_CHANNELS.SPEECH_MOUTH_LEVEL, mainEvent, 0.42)
  assert.deepEqual(mascot.messages, [
    { channel: IPC_CHANNELS.MASCOT_MOUTH_LEVEL, args: [0] },
    { channel: IPC_CHANNELS.MASCOT_MOUTH_LEVEL, args: [1] },
    { channel: IPC_CHANNELS.MASCOT_MOUTH_LEVEL, args: [0.42] },
  ])

  // SPEECH_STT_START / STOP: main OR quickbar -> forwarded to main
  ipc.emit(IPC_CHANNELS.SPEECH_STT_START, mascotEvent)
  ipc.emit(IPC_CHANNELS.SPEECH_STT_START, childFrameEvent)
  ipc.emit(IPC_CHANNELS.SPEECH_STT_START, quickbarEvent)
  ipc.emit(IPC_CHANNELS.SPEECH_STT_STOP, mainEvent)

  // SPEECH_STT_STATE: main ONLY -> broadcast to main AND quickbar
  const sttState: SpeechSttState = { recording: true, transcribing: false, error: null }
  ipc.emit(IPC_CHANNELS.SPEECH_STT_STATE, quickbarEvent, { recording: false, transcribing: true })
  ipc.emit(IPC_CHANNELS.SPEECH_STT_STATE, mainEvent, sttState)

  assert.deepEqual(main.messages, [
    { channel: IPC_CHANNELS.SPEECH_STT_START, args: [] },
    { channel: IPC_CHANNELS.SPEECH_STT_STOP, args: [] },
    { channel: IPC_CHANNELS.SPEECH_STT_STATE, args: [sttState] },
  ])
  assert.deepEqual(quickbar.messages, [
    { channel: IPC_CHANNELS.SPEECH_STT_STATE, args: [sttState] },
  ])
})
