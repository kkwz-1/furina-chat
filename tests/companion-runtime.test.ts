import test from 'node:test'
import assert from 'node:assert/strict'
import type {
  ConversationCommand,
  ConversationCommandResult,
  ConversationSnapshot,
  ConversationUpdate,
} from '../src/shared/conversation'
import {
  createCompanionRuntime,
  type CompanionRuntimeDependencies,
} from '../src/main/companion/runtime'
import type {
  VoicePipeline,
  VoicePipelineEvent,
} from '../src/main/voice/pipeline'
import type {
  ConversationTurnRequest,
} from '../src/main/conversation/runtime'

void test('speech start interrupts the old turn and only the latest transcript revision starts a voice turn', async () => {
  const voice = fakeVoicePipeline()
  const startedTurns: ConversationTurnRequest[] = []
  const commands: ConversationCommand[] = []
  const conversation = fakeConversation({
    execute: (command) => {
      commands.push(command)
      return Promise.resolve(conversationResult())
    },
    startTurn: (request) => {
      startedTurns.push(request)
      return Promise.resolve(conversationResult())
    },
  })
  let sequence = 0
  const runtime = createCompanionRuntime({
    conversation,
    voice,
    settingsSnapshot: () => ({
      voicePythonPath: 'python.exe',
      voiceModelPath: 'model',
      voiceDevice: 'auto',
      voiceComputeType: 'auto',
      voiceLanguage: 'zh',
    }),
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
  })

  await runtime.execute({ type: 'enableVoice' })
  voice.emit({
    type: 'session.ready',
    utteranceId: '',
    revision: 0,
    at: 1,
  })
  voice.emit({
    type: 'speech.started',
    utteranceId: 'utterance-1',
    revision: 2,
    at: 2,
  })
  await tick()

  assert.equal(commands.at(-1)?.type, 'cancel')
  assert.equal(runtime.snapshot().phase, 'capturing')

  voice.emit({
    type: 'transcription.completed',
    utteranceId: 'utterance-1',
    revision: 2,
    at: 3,
    text: '你好，芙宁娜',
  })
  voice.emit({
    type: 'transcription.completed',
    utteranceId: 'utterance-1',
    revision: 1,
    at: 4,
    text: '过期结果',
  })
  await tick()

  assert.deepEqual(startedTurns, [{
    origin: 'voice',
    prompt: '你好，芙宁娜',
    visibleUserText: '你好，芙宁娜',
  }])
  assert.equal(runtime.snapshot().lastTranscript, '你好，芙宁娜')
})

void test('voice mode schedules one proactive greeting without a user message', async () => {
  const voice = fakeVoicePipeline()
  const startedTurns: ConversationTurnRequest[] = []
  let now = 10_000
  let scheduled:
    | { callback: () => void; at: number }
    | null = null
  const runtime = createCompanionRuntime({
    conversation: fakeConversation({
      startTurn: (request) => {
        startedTurns.push(request)
        return Promise.resolve(conversationResult())
      },
    }),
    voice,
    settingsSnapshot: () => ({
      voicePythonPath: 'python.exe',
      voiceModelPath: 'model',
      voiceDevice: 'auto',
      voiceComputeType: 'auto',
      voiceLanguage: 'zh',
      voiceProactivityEnabled: true,
      voiceDoNotDisturb: false,
      voiceQuietHoursStart: 23,
      voiceQuietHoursEnd: 8,
      voiceSilenceMinutes: 10,
    }),
    createId: (prefix) => `${prefix}_1`,
    now: () => now,
    localHour: () => 12,
    schedule: (callback, delayMs) => {
      scheduled = { callback, at: now + delayMs }
      return scheduled
    },
    cancelSchedule: (handle) => {
      if (scheduled === handle) scheduled = null
    },
  })

  await runtime.execute({ type: 'enableVoice' })
  voice.emit({
    type: 'session.ready',
    utteranceId: '',
    revision: 0,
    at: now,
  })
  now += 3_000
  assert.ok(scheduled)
  const callback = (
    scheduled as { callback: () => void; at: number }
  ).callback
  scheduled = null
  callback()
  await tick()

  assert.deepEqual(startedTurns, [{
    origin: 'proactive',
    prompt: '语音模式刚刚开启。自然地向旅行者问候一次，简短一些。',
  }])
})

void test('capture failure stops voice and cancels the active character turn with a bounded error', async () => {
  const voice = fakeVoicePipeline()
  const commands: ConversationCommand[] = []
  const runtime = createCompanionRuntime({
    conversation: fakeConversation({
      execute: (command) => {
        commands.push(command)
        return Promise.resolve(conversationResult())
      },
    }),
    voice,
    settingsSnapshot: () => ({
      voicePythonPath: 'python.exe',
      voiceModelPath: 'model',
      voiceDevice: 'cpu',
      voiceComputeType: 'int8',
      voiceLanguage: 'zh',
    }),
    createId: (prefix) => `${prefix}_1`,
    now: () => 100,
  })

  await runtime.execute({ type: 'enableVoice' })
  voice.emit({
    type: 'speech.started',
    utteranceId: 'utterance-device-lost',
    revision: 0,
    at: 100,
  })
  await tick()
  const result = await runtime.execute({
    type: 'captureFailed',
    reason: 'device_lost',
  })

  assert.equal(result.ok, false)
  assert.equal(result.snapshot.voiceEnabled, false)
  assert.equal(result.snapshot.phase, 'error')
  assert.equal(result.snapshot.activeUtteranceId, null)
  assert.deepEqual(result.snapshot.failure, {
    code: 'MIC_DEVICE_LOST',
    message: '麦克风设备已断开，请重新连接后手动开启语音。',
    recoverable: true,
  })
  assert.equal(voice.stopCount, 1)
  assert.equal(commands.at(-1)?.type, 'cancel')
})

void test('recoverable pipeline failure keeps capture active but terminal failure turns voice off', async () => {
  const voice = fakeVoicePipeline()
  const runtime = createCompanionRuntime({
    conversation: fakeConversation({}),
    voice,
    settingsSnapshot: () => ({
      voicePythonPath: 'python.exe',
      voiceModelPath: 'model',
      voiceDevice: 'cpu',
      voiceComputeType: 'int8',
      voiceLanguage: 'zh',
    }),
    createId: (prefix) => `${prefix}_1`,
    now: () => 100,
  })
  await runtime.execute({ type: 'enableVoice' })

  voice.emit({
    type: 'pipeline.error',
    utteranceId: '',
    revision: 0,
    at: 100,
    code: 'VOICE_SIDECAR_EXITED',
    message: '正在恢复',
    recoverable: true,
  })
  await tick()
  assert.equal(runtime.snapshot().voiceEnabled, true)
  assert.equal(runtime.snapshot().phase, 'error')

  voice.emit({
    type: 'pipeline.error',
    utteranceId: '',
    revision: 0,
    at: 101,
    code: 'VOICE_SIDECAR_RESTART_FAILED',
    message: '恢复失败',
    recoverable: false,
  })
  await tick()
  assert.equal(runtime.snapshot().voiceEnabled, false)
  assert.equal(runtime.snapshot().failure?.recoverable, false)
  assert.equal(voice.stopCount, 1)
})

void test('system resume restarts an enabled voice pipeline once through the companion interface', async () => {
  const voice = fakeVoicePipeline()
  const runtime = createCompanionRuntime({
    conversation: fakeConversation({}),
    voice,
    settingsSnapshot: () => ({
      voicePythonPath: 'python.exe',
      voiceModelPath: 'model',
      voiceDevice: 'cpu',
      voiceComputeType: 'int8',
      voiceLanguage: 'zh',
    }),
    createId: (prefix) => `${prefix}_1`,
    now: () => 100,
  })

  await runtime.execute({ type: 'enableVoice' })
  const result = await runtime.execute({ type: 'recoverVoice' })

  assert.equal(result.ok, true)
  assert.equal(result.snapshot.voiceEnabled, true)
  assert.equal(voice.startCount, 2)
  assert.equal(voice.stopCount, 1)
})

interface FakeVoicePipeline extends VoicePipeline {
  emit(event: VoicePipelineEvent): void
  readonly startCount: number
  readonly stopCount: number
}

function fakeVoicePipeline(): FakeVoicePipeline {
  let listener: ((event: VoicePipelineEvent) => void) | null = null
  let startCount = 0
  let stopCount = 0
  return {
    get startCount() {
      return startCount
    },
    get stopCount() {
      return stopCount
    },
    start: (_config, nextListener) => {
      startCount += 1
      listener = nextListener
      return Promise.resolve()
    },
    appendAudio: () => {},
    cancel: () => {},
    stop: () => {
      stopCount += 1
      listener = null
      return Promise.resolve()
    },
    emit: (event) => listener?.(event),
  }
}

function fakeConversation(
  overrides: Partial<CompanionRuntimeDependencies['conversation']>,
): CompanionRuntimeDependencies['conversation'] {
  return {
    execute: () => Promise.resolve(conversationResult()),
    startTurn: () => Promise.resolve(conversationResult()),
    snapshot: () => conversationResult().snapshot,
    subscribe: () => () => {},
    shutdown: async () => {},
    ...overrides,
  }
}

function conversationResult(): ConversationCommandResult {
  return {
    ok: true,
    snapshot: emptyConversationSnapshot(),
  }
}

function emptyConversationSnapshot(): ConversationSnapshot {
  return {
    revision: 0,
    sessionId: 'chat_1_test',
    messages: [],
    run: null,
    failure: null,
    webpageAuthorization: null,
  }
}

async function tick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

// Keep structural changes to the existing conversation seam visible to tsc.
void (null as ConversationUpdate | null)
