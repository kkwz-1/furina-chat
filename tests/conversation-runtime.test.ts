import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createConversationRuntime,
  type ConversationRuntimeDependencies,
  type SessionDocument,
} from '../src/main/conversation/runtime'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

void test('accepted reply is owned by the main process and committed before completion', async () => {
  const sessions = new Map<string, SessionDocument>()
  const releaseGeneration = deferred()
  const terminalUpdate = deferred()
  let sequence = 0

  const dependencies: ConversationRuntimeDependencies = {
    sessions: {
      list: () => [],
      load: (sessionId) => sessions.get(sessionId) ?? null,
      save: (sessionId, document) => {
        sessions.set(sessionId, structuredClone(document))
      },
      delete: (sessionId) => sessions.delete(sessionId),
    },
    generate: async (context) => {
      await releaseGeneration.promise
      context.emitToken('你好，旅行者。')
      return '你好，旅行者。'
    },
    speak: async () => {},
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => 1_700_000_000_000 + sequence,
  }

  const runtime = createConversationRuntime(dependencies)
  runtime.subscribe((update) => {
    if (!update.snapshot.run) terminalUpdate.resolve()
  })

  const accepted = await runtime.execute({
    type: 'send',
    commandId: 'command_1',
    text: '在吗？',
  })

  assert.equal(accepted.ok, true)
  assert.equal(accepted.snapshot.messages.length, 2)
  assert.equal(accepted.snapshot.messages[0].role, 'user')
  assert.equal(accepted.snapshot.messages[1].role, 'assistant')
  assert.equal(accepted.snapshot.messages[1].isStreaming, true)
  assert.ok(accepted.snapshot.run)

  releaseGeneration.resolve()
  await terminalUpdate.promise

  const completed = runtime.snapshot()
  assert.equal(completed.run, null)
  assert.equal(completed.messages[1].content, '你好，旅行者。')
  assert.equal(completed.messages[1].finishReason, 'completed')
  assert.equal(completed.messages[1].isStreaming, false)

  const saved = sessions.get(completed.sessionId)
  assert.ok(saved)
  assert.equal(saved.messages[1].content, '你好，旅行者。')
  assert.equal(saved.messages[1].finishReason, 'completed')
})

void test('switching sessions cancels the origin run and ignores late adapter callbacks', async () => {
  const sessions = new Map<string, SessionDocument>([
    [
      'target',
      {
        title: '目标会话',
        messages: [],
        createdAt: 10,
        updatedAt: 10,
      },
    ],
  ])
  const releaseGeneration = deferred<string>()
  let capturedContext:
    | Parameters<ConversationRuntimeDependencies['generate']>[0]
    | undefined
  let sequence = 0

  const runtime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: (sessionId) => sessions.get(sessionId) ?? null,
      save: (sessionId, document) => {
        sessions.set(sessionId, structuredClone(document))
      },
      delete: (sessionId) => sessions.delete(sessionId),
    },
    generate: async (context) => {
      capturedContext = context
      context.emitToken('部分回复')
      return releaseGeneration.promise
    },
    speak: async () => {},
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => 1_700_000_000_000 + sequence,
    cancellationTimeoutMs: 5,
  })

  const accepted = await runtime.execute({
    type: 'send',
    commandId: 'command_send',
    text: '请继续',
  })
  const originSessionId = accepted.snapshot.sessionId

  const switched = await runtime.execute({
    type: 'switchSession',
    commandId: 'command_switch',
    sessionId: 'target',
  })

  assert.equal(switched.ok, true)
  assert.equal(switched.snapshot.sessionId, 'target')
  assert.deepEqual(switched.snapshot.messages, [])
  const origin = sessions.get(originSessionId)
  assert.ok(origin)
  assert.equal(origin.messages[1].content, '部分回复')
  assert.equal(origin.messages[1].finishReason, 'cancelled')
  assert.equal(origin.messages[1].isStreaming, false)

  capturedContext?.emitToken('不应出现')
  releaseGeneration.resolve('迟到的完整回复')
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(runtime.snapshot().sessionId, 'target')
  assert.deepEqual(runtime.snapshot().messages, [])
  assert.equal(sessions.get(originSessionId)?.messages[1].content, '部分回复')
})

void test('the current user message is represented exactly once at the generation seam', async () => {
  const releaseGeneration = deferred<string>()
  let capturedContext:
    | Parameters<ConversationRuntimeDependencies['generate']>[0]
    | undefined
  let sequence = 0

  const runtime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: () => null,
      save: () => {},
      delete: () => true,
    },
    generate: async (context) => {
      capturedContext = context
      return releaseGeneration.promise
    },
    speak: async () => {},
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
  })

  await runtime.execute({
    type: 'send',
    commandId: 'command_1',
    text: '唯一的当前问题',
  })

  assert.equal(capturedContext?.text, '唯一的当前问题')
  assert.equal(
    capturedContext?.history.filter(
      (message) => message.content === '唯一的当前问题',
    ).length,
    0,
  )
  releaseGeneration.resolve('完成')
})

void test('a proactive character turn stores only the assistant reply', async () => {
  let capturedContext:
    | Parameters<ConversationRuntimeDependencies['generate']>[0]
    | undefined
  let sequence = 0
  const runtime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: () => null,
      save: () => {},
      delete: () => true,
    },
    generate: (context) => {
      capturedContext = context
      return Promise.resolve('早上好，旅行者。')
    },
    speak: async () => {},
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
  })

  await runtime.startTurn({
    origin: 'proactive',
    prompt: '在语音模式启动后自然地问候旅行者。',
  })
  await waitUntil(() => runtime.snapshot().run === null)

  assert.deepEqual(
    runtime.snapshot().messages.map(({ role, origin }) => ({
      role,
      origin,
    })),
    [{ role: 'assistant', origin: 'proactive' }],
  )
  assert.equal(capturedContext?.origin, 'proactive')
  assert.equal(capturedContext?.userMessageId, undefined)
})

void test('a voice turn stores user and assistant messages with voice origin', async () => {
  let sequence = 0
  const runtime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: () => null,
      save: () => {},
      delete: () => true,
    },
    generate: () => Promise.resolve('听见了。'),
    speak: () => Promise.resolve(),
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
  })

  await runtime.startTurn({
    origin: 'voice',
    prompt: '你听得见吗？',
    visibleUserText: '你听得见吗？',
  })
  await waitUntil(() => runtime.snapshot().run === null)

  assert.deepEqual(
    runtime.snapshot().messages.map(({ role, origin }) => ({
      role,
      origin,
    })),
    [
      { role: 'user', origin: 'voice' },
      { role: 'assistant', origin: 'voice' },
    ],
  )
})

void test('TTS uses the same serial sentence seam and is aborted with the run', async () => {
  const speechStarted = deferred()
  const audioResets: string[] = []
  let sequence = 0

  const runtime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: () => null,
      save: () => {},
      delete: () => true,
    },
    generate: async (context) => {
      context.emitToken('已经生成的部分。')
      context.emitSentence('已经生成的部分。')
      await context.waitForSpeech()
      return '已经生成的部分。'
    },
    speak: async ({ signal }) => {
      speechStarted.resolve()
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true },
        )
      })
    },
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
    onAudioReset: (runId) => audioResets.push(runId),
    cancellationTimeoutMs: 50,
  })

  const accepted = await runtime.execute({
    type: 'send',
    commandId: 'send',
    text: '朗读',
  })
  const runId = accepted.snapshot.run?.runId
  assert.ok(runId)
  await speechStarted.promise

  await runtime.execute({ type: 'cancel', commandId: 'cancel' })

  assert.deepEqual(audioResets, [runId])
  assert.equal(runtime.snapshot().run, null)
  assert.equal(runtime.snapshot().messages[1].content, '已经生成的部分。')
  assert.equal(runtime.snapshot().messages[1].finishReason, 'cancelled')
})

void test('deleting an older message during generation cannot resurrect it in saved history', async () => {
  const releaseGeneration = deferred<string>()
  const sessions = new Map<string, SessionDocument>()
  let sequence = 0
  const runtime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: (sessionId) => sessions.get(sessionId) ?? null,
      save: (sessionId, document) => {
        sessions.set(sessionId, structuredClone(document))
      },
      delete: (sessionId) => sessions.delete(sessionId),
    },
    generate: async () => releaseGeneration.promise,
    speak: async () => {},
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
  })

  const first = await runtime.execute({
    type: 'send',
    commandId: 'first',
    text: '第一条消息',
  })
  releaseGeneration.resolve('第一条回复')
  await waitUntil(() => runtime.snapshot().run === null)

  const secondGeneration = deferred<string>()
  const secondRuntime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: (sessionId) => sessions.get(sessionId) ?? null,
      save: (sessionId, document) => {
        sessions.set(sessionId, structuredClone(document))
      },
      delete: (sessionId) => sessions.delete(sessionId),
    },
    generate: async () => secondGeneration.promise,
    speak: async () => {},
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
    initialSessionId: first.snapshot.sessionId,
  })

  await secondRuntime.execute({
    type: 'send',
    commandId: 'second',
    text: '第二条消息',
  })
  await secondRuntime.execute({
    type: 'deleteMessage',
    commandId: 'delete-old',
    messageId: first.snapshot.messages[0].id,
  })
  secondGeneration.resolve('第二条回复')
  await waitUntil(() => secondRuntime.snapshot().run === null)

  const saved = sessions.get(first.snapshot.sessionId)
  assert.ok(saved)
  assert.equal(
    saved.messages.some(({ id }) => id === first.snapshot.messages[0].id),
    false,
  )
})

void test('a failed cancellation save blocks session switching and keeps the storage failure visible', async () => {
  const generation = deferred<string>()
  const target: SessionDocument = {
    title: '目标会话',
    messages: [],
    createdAt: 10,
    updatedAt: 10,
  }
  let saveCount = 0
  let sequence = 0
  const runtime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: (sessionId) => (sessionId === 'target' ? target : null),
      save: () => {
        saveCount += 1
        if (saveCount > 1) throw new Error('disk full')
      },
      delete: () => true,
    },
    generate: async (context) => {
      context.emitToken('尚未保存的部分')
      return generation.promise
    },
    speak: async () => {},
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
    cancellationTimeoutMs: 1,
  })

  const accepted = await runtime.execute({
    type: 'send',
    commandId: 'send',
    text: '开始',
  })
  const originSessionId = accepted.snapshot.sessionId
  const switched = await runtime.execute({
    type: 'switchSession',
    commandId: 'switch',
    sessionId: 'target',
  })

  assert.equal(switched.ok, false)
  assert.equal(switched.snapshot.sessionId, originSessionId)
  assert.equal(switched.snapshot.failure?.code, 'STORAGE_FAILED')
  assert.equal(runtime.snapshot().failure?.code, 'STORAGE_FAILED')

  const retried = await runtime.execute({
    type: 'switchSession',
    commandId: 'switch-again',
    sessionId: 'target',
  })
  assert.equal(retried.ok, false)
  assert.equal(retried.snapshot.sessionId, originSessionId)
  assert.equal(retried.snapshot.failure?.code, 'STORAGE_FAILED')
})

void test('late TTS completion after cancellation cannot produce audio completion side effects', async () => {
  const speechStarted = deferred()
  const speechFinished = deferred()
  let audioDoneCount = 0
  let sequence = 0
  const runtime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: () => null,
      save: () => {},
      delete: () => true,
    },
    generate: async (context) => {
      context.emitSentence('迟到语音')
      await context.waitForSpeech()
      audioDoneCount += 1
      return '文字回复'
    },
    speak: async () => {
      speechStarted.resolve()
      await speechFinished.promise
    },
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
    cancellationTimeoutMs: 1,
  })

  await runtime.execute({
    type: 'send',
    commandId: 'send',
    text: '开始朗读',
  })
  await speechStarted.promise
  await runtime.execute({ type: 'cancel', commandId: 'cancel' })
  speechFinished.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(audioDoneCount, 0)
})

void test('session storage exceptions are returned as a fixed public failure', async () => {
  let sequence = 0
  const runtime = createConversationRuntime({
    sessions: {
      list: () => [],
      load: () => {
        throw new Error('sensitive filesystem detail')
      },
      save: () => {},
      delete: () => true,
    },
    generate: () => Promise.resolve(''),
    speak: async () => {},
    createId: (prefix) => `${prefix}_${++sequence}`,
    now: () => sequence,
  })

  const result = await runtime.execute({
    type: 'switchSession',
    commandId: 'switch',
    sessionId: 'chat_1700000000000_target',
  })

  assert.equal(result.ok, false)
  assert.equal(result.failure?.code, 'STORAGE_FAILED')
  assert.equal(result.failure?.message.includes('sensitive'), false)
})

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for condition')
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}
