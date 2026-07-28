import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isAcceptedConversationUpdate,
  selectActiveWebpageAuthorization,
} from '../src/renderer/store/webpageAuthorization'
import {
  createConversationClientState,
  reduceConversationUpdate,
} from '../src/renderer/store/conversationReducer'
import type {
  ConversationSnapshot,
  ConversationUpdate,
} from '../src/shared/conversation'

function snapshot(
  revision: number,
  runId: string | null,
  requestId?: string,
): ConversationSnapshot {
  return {
    revision,
    sessionId: 'session_1',
    messages: [],
    run: runId
      ? {
          runId,
          sessionId: 'session_1',
          userMessageId: 'user_1',
          assistantMessageId: 'assistant_1',
          phase: requestId ? 'authorizing' : 'generating',
          startedAt: 1,
        }
      : null,
    failure: null,
    webpageAuthorization:
      runId && requestId
        ? {
            requestId,
            runId,
            url: 'https://example.com/path?full=url',
            expiresAt: 60_000,
          }
        : null,
  }
}

void test('a rejected stale snapshot cannot reopen webpage authorization', () => {
  let state = createConversationClientState(snapshot(2, null))
  const staleSnapshot = snapshot(1, 'run_old', 'authorization_old')
  const staleUpdate: ConversationUpdate = {
    revision: 1,
    runId: 'run_old',
    sessionId: 'session_1',
    phase: 'authorizing',
    snapshot: staleSnapshot,
    messageUpserts: [],
    terminal: false,
  }

  state = reduceConversationUpdate(state, staleUpdate)

  assert.equal(
    isAcceptedConversationUpdate(
      createConversationClientState(snapshot(2, null)),
      state,
      staleUpdate,
    ),
    false,
  )
  assert.equal(
    selectActiveWebpageAuthorization(state.snapshot, 1_000),
    null,
  )
})

void test('authorization is hidden when its run changes or it expires', () => {
  const active = snapshot(2, 'run_1', 'authorization_1')
  assert.equal(
    selectActiveWebpageAuthorization(active, 1_000)?.requestId,
    'authorization_1',
  )
  assert.equal(
    selectActiveWebpageAuthorization(active, 60_000),
    null,
  )

  active.run = {
    ...active.run!,
    runId: 'run_2',
  }
  assert.equal(
    selectActiveWebpageAuthorization(active, 1_000),
    null,
  )
})
