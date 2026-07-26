import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createConversationRuntime,
  type ConversationRuntimeDependencies,
  type RunContext,
  type SessionDocument,
  type SpeechContext,
} from '../src/main/conversation/runtime'
import type { ConversationUpdate } from '../src/shared/conversation'

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T | PromiseLike<T>): void
}

interface CancellationStage {
  id:
    | 'complexity'
    | 'planning'
    | 'search'
    | 'fetch'
    | 'model-stream'
    | 'genie-tts'
    | 'gpt-sovits-tts'
  label: string
  expectedPhase: 'generating' | 'tool' | 'tts'
  toolName?: 'web_search' | 'fetch_webpage'
  initialToken?: string
  ttsEngine?: 'genie' | 'gpt-sovits'
}

const stages: CancellationStage[] = [
  {
    id: 'complexity',
    label: 'complexity assessment',
    expectedPhase: 'generating',
  },
  {
    id: 'planning',
    label: 'agent planning',
    expectedPhase: 'generating',
  },
  {
    id: 'search',
    label: 'web search',
    expectedPhase: 'tool',
    toolName: 'web_search',
  },
  {
    id: 'fetch',
    label: 'webpage fetch',
    expectedPhase: 'tool',
    toolName: 'fetch_webpage',
  },
  {
    id: 'model-stream',
    label: 'model streaming',
    expectedPhase: 'generating',
    initialToken: 'visible partial reply',
  },
  {
    id: 'genie-tts',
    label: 'Genie TTS',
    expectedPhase: 'tts',
    initialToken: 'spoken partial reply',
    ttsEngine: 'genie',
  },
  {
    id: 'gpt-sovits-tts',
    label: 'GPT-SoVITS TTS',
    expectedPhase: 'tts',
    initialToken: 'spoken partial reply',
    ttsEngine: 'gpt-sovits',
  },
]

for (const stage of stages) {
  test(
    `cancelling during ${stage.label} tombstones all late adapter output`,
    async () => {
      const stageEntered = deferred<void>()
      const releaseStage = deferred<void>()
      const generationSettled = deferred<void>()
      const sessions = new Map<string, SessionDocument>([
        [
          'target-session',
          {
            title: 'Target session',
            messages: [
              {
                id: 'target-message',
                role: 'assistant',
                content: 'Target content must remain unchanged.',
                timestamp: 10,
                isStreaming: false,
                finishReason: 'completed',
              },
            ],
            createdAt: 10,
            updatedAt: 10,
          },
        ],
      ])
      const saveCounts = new Map<string, number>()
      const updates: ConversationUpdate[] = []
      const audioResets: string[] = []
      let idSequence = 0
      let clock = 100
      let capturedRunContext: RunContext | undefined
      let capturedSpeechContext: SpeechContext | undefined
      let rootAbortEvents = 0
      let speechCalls = 0
      let lateSpeechReturns = 0

      const dependencies: ConversationRuntimeDependencies = {
        sessions: {
          list: () => [],
          load: (sessionId) => {
            const document = sessions.get(sessionId)
            return document ? structuredClone(document) : null
          },
          save: (sessionId, document) => {
            saveCounts.set(sessionId, (saveCounts.get(sessionId) ?? 0) + 1)
            sessions.set(sessionId, structuredClone(document))
          },
          delete: (sessionId) => sessions.delete(sessionId),
        },
        generate: async (context) => {
          capturedRunContext = context
          context.rootAbortSignal.addEventListener(
            'abort',
            () => {
              rootAbortEvents += 1
            },
            { once: true },
          )

          try {
            if (stage.initialToken) context.emitToken(stage.initialToken)

            if (stage.toolName) {
              context.emitTool({
                id: `${stage.id}-tool`,
                name: stage.toolName,
                arguments:
                  stage.toolName === 'web_search'
                    ? { query: 'deterministic query' }
                    : { url: 'https://example.com/article' },
                status: 'running',
              })
            }

            if (stage.ttsEngine) {
              context.emitSentence('sentence waiting for synthesis')
              try {
                await context.waitForSpeech()
              } catch {
                // This fake deliberately ignores cancellation and continues late.
              }
            } else {
              stageEntered.resolve()
              await releaseStage.promise
            }

            context.emitToken(`late-token:${stage.id}`)
            context.emitTool({
              id: stage.toolName
                ? `${stage.id}-tool`
                : `${stage.id}-late-tool`,
              name: stage.toolName ?? 'late_tool',
              result: `late-tool-result:${stage.id}`,
              status: 'done',
            })
            return `late-return:${stage.id}`
          } finally {
            generationSettled.resolve()
          }
        },
        speak: async (context) => {
          speechCalls += 1
          capturedSpeechContext = context
          stageEntered.resolve()
          await releaseStage.promise
          lateSpeechReturns += 1
        },
        createId: (prefix) => `${prefix}_${++idSequence}`,
        now: () => ++clock,
        settingsSnapshot: () => ({
          ttsEngine: stage.ttsEngine ?? 'disabled',
        }),
        cancellationTimeoutMs: 1,
        updateIntervalMs: 1,
        onAudioReset: (runId) => audioResets.push(runId),
      }

      const runtime = createConversationRuntime(dependencies)
      const unsubscribe = runtime.subscribe((update) => {
        updates.push(structuredClone(update))
      })

      const accepted = await runtime.execute({
        type: 'send',
        commandId: `send-${stage.id}`,
        text: `start ${stage.label}`,
      })
      const runId = accepted.snapshot.run?.runId
      const originSessionId = accepted.snapshot.sessionId
      assert.ok(runId)

      await stageEntered.promise
      assert.ok(capturedRunContext)
      assert.equal(capturedRunContext.rootAbortSignal.aborted, false)
      assert.equal(runtime.snapshot().run?.phase, stage.expectedPhase)
      assert.equal(speechCalls, stage.ttsEngine ? 1 : 0)
      if (stage.ttsEngine) {
        assert.ok(capturedSpeechContext)
        assert.equal(
          capturedSpeechContext.signal,
          capturedRunContext.rootAbortSignal,
        )
        assert.equal(
          capturedSpeechContext.settingsSnapshot.ttsEngine,
          stage.ttsEngine,
        )
      }

      const cancelled = await runtime.execute({
        type: 'cancel',
        commandId: `cancel-${stage.id}`,
      })

      assert.equal(cancelled.ok, true)
      assert.equal(capturedRunContext.rootAbortSignal.aborted, true)
      assert.equal(rootAbortEvents, 1)
      assert.equal(capturedSpeechContext?.signal.aborted, stage.ttsEngine
        ? true
        : undefined)
      assert.deepEqual(audioResets, [runId])

      const cancelledSnapshot = runtime.snapshot()
      const cancelledAssistant = cancelledSnapshot.messages[1]
      assert.equal(cancelledSnapshot.run, null)
      assert.equal(cancelledAssistant.role, 'assistant')
      assert.equal(cancelledAssistant.finishReason, 'cancelled')
      assert.equal(cancelledAssistant.isStreaming, false)
      assert.equal(
        cancelledAssistant.content,
        stage.initialToken ?? '',
      )
      if (stage.toolName) {
        assert.equal(cancelledAssistant.toolCalls?.[0]?.status, 'running')
      }

      const cancellationUpdate = updates.at(-1)
      assert.ok(cancellationUpdate)
      assert.equal(cancellationUpdate.terminal, true)
      assert.equal(cancellationUpdate.audioReset, true)
      assert.equal(cancellationUpdate.sessionId, originSessionId)
      assert.equal(
        cancellationUpdate.snapshot.messages[1].finishReason,
        'cancelled',
      )

      const originAfterCancellation = structuredClone(
        sessions.get(originSessionId),
      )
      const originSaveCount = saveCounts.get(originSessionId)
      assert.ok(originAfterCancellation)
      assert.equal(
        originAfterCancellation.messages[1].finishReason,
        'cancelled',
      )

      const targetBeforeLateOutput = structuredClone(
        sessions.get('target-session'),
      )
      const switched = await runtime.execute({
        type: 'switchSession',
        commandId: `switch-${stage.id}`,
        sessionId: 'target-session',
      })
      assert.equal(switched.ok, true)
      assert.equal(switched.snapshot.sessionId, 'target-session')

      const updateCountBeforeLateOutput = updates.length
      const revisionBeforeLateOutput = runtime.snapshot().revision

      capturedRunContext.emitToken(`manual-late-token:${stage.id}`)
      capturedRunContext.emitTool({
        id: `${stage.id}-manual-late-tool`,
        name: 'manual_late_tool',
        result: 'must be ignored',
        status: 'done',
      })
      capturedRunContext.setPhase('tool')
      capturedRunContext.emitSentence('late sentence must not be synthesized')
      releaseStage.resolve()
      await generationSettled.promise
      await settleRuntimeCallbacks()

      assert.equal(runtime.snapshot().revision, revisionBeforeLateOutput)
      assert.equal(updates.length, updateCountBeforeLateOutput)
      assert.equal(runtime.snapshot().sessionId, 'target-session')
      assert.equal(
        JSON.stringify(runtime.snapshot().messages),
        JSON.stringify(targetBeforeLateOutput?.messages),
      )
      assert.deepEqual(
        sessions.get('target-session'),
        targetBeforeLateOutput,
      )
      assert.deepEqual(
        sessions.get(originSessionId),
        originAfterCancellation,
      )
      assert.equal(saveCounts.get(originSessionId), originSaveCount)
      assert.deepEqual(audioResets, [runId])
      assert.equal(speechCalls, stage.ttsEngine ? 1 : 0)
      assert.equal(lateSpeechReturns, stage.ttsEngine ? 1 : 0)

      const persistedText = JSON.stringify([...sessions.values()])
      assert.equal(persistedText.includes(`late-token:${stage.id}`), false)
      assert.equal(persistedText.includes(`late-return:${stage.id}`), false)
      assert.equal(persistedText.includes('must be ignored'), false)

      unsubscribe()
    },
  )
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((next) => {
    resolve = next
  })
  return { promise, resolve }
}

async function settleRuntimeCallbacks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
}
