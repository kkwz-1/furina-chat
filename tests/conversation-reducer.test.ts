import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createConversationClientState,
  reduceConversationCommandResult,
  reduceConversationUpdate,
} from '../src/renderer/store/conversationReducer'
import type {
  ConversationSnapshot,
  ConversationUpdate,
} from '../src/shared/conversation'

function snapshot(
  revision: number,
  content: string,
  runId: string | null,
): ConversationSnapshot {
  return {
    revision,
    sessionId: 'session_1',
    messages: [
      {
        id: 'assistant_1',
        role: 'assistant',
        content,
        timestamp: 1,
        isStreaming: runId !== null,
        ...(runId === null
          ? { finishReason: 'completed' as const }
          : {}),
      },
    ],
    run: runId
      ? {
          runId,
          sessionId: 'session_1',
          userMessageId: 'user_1',
          assistantMessageId: 'assistant_1',
          phase: 'generating',
          startedAt: 1,
        }
      : null,
    failure: null,
    webpageAuthorization: null,
  }
}

void test('a late invoke response cannot roll renderer state back after done', () => {
  let state = createConversationClientState(snapshot(0, '', null))
  const doneSnapshot = snapshot(3, '完整回复', null)
  const update: ConversationUpdate = {
    revision: 3,
    runId: null,
    sessionId: 'session_1',
    phase: 'idle',
    snapshot: doneSnapshot,
    messageUpserts: doneSnapshot.messages,
    terminal: true,
  }
  state = reduceConversationUpdate(state, update)

  state = reduceConversationCommandResult(state, {
    ok: true,
    snapshot: snapshot(1, '', 'run_1'),
  })

  assert.equal(state.snapshot.revision, 3)
  assert.equal(state.snapshot.messages[0].content, '完整回复')
  assert.equal(state.snapshot.run, null)
})

void test('updates from a retired run remain ignored even with a later revision', () => {
  let state = createConversationClientState(snapshot(1, '旧', 'run_old'))
  const completed = snapshot(2, '完成', null)
  state = reduceConversationUpdate(state, {
    revision: 2,
    runId: null,
    sessionId: 'session_1',
    phase: 'idle',
    snapshot: completed,
    messageUpserts: completed.messages,
    terminal: true,
  })

  const stale = snapshot(4, '迟到内容', 'run_old')
  state = reduceConversationUpdate(state, {
    revision: 4,
    runId: 'run_old',
    sessionId: 'session_1',
    phase: 'generating',
    snapshot: stale,
    messageUpserts: stale.messages,
    terminal: false,
  })

  assert.equal(state.snapshot.revision, 2)
  assert.equal(state.snapshot.messages[0].content, '完成')
})
