import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getMascotTerminalOutcome,
} from '../src/main/windows/mascot-terminal'
import type { ConversationUpdate } from '../src/shared/conversation'

function terminalUpdate(
  finishReason: 'completed' | 'cancelled' | 'failed',
): ConversationUpdate {
  return {
    revision: 2,
    runId: null,
    sessionId: 'session_1',
    phase: 'idle',
    snapshot: {
      revision: 2,
      sessionId: 'session_1',
      messages: [
        {
          id: 'assistant_1',
          role: 'assistant',
          content: 'partial',
          timestamp: 1,
          isStreaming: false,
          finishReason,
        },
      ],
      run: null,
      failure:
        finishReason === 'failed'
          ? {
              code: 'GENERATION_FAILED',
              message: 'failed',
            }
          : null,
      webpageAuthorization: null,
    },
    messageUpserts: [],
    terminal: true,
  }
}

void test('a cancelled conversation tells the mascot to return to idle', () => {
  assert.equal(
    getMascotTerminalOutcome(
      terminalUpdate('cancelled'),
      'assistant_1',
    ),
    'cancelled',
  )
})

void test('completed and failed terminal updates preserve their expressions', () => {
  assert.equal(
    getMascotTerminalOutcome(
      terminalUpdate('completed'),
      'assistant_1',
    ),
    'completed',
  )
  assert.equal(
    getMascotTerminalOutcome(
      terminalUpdate('failed'),
      'assistant_1',
    ),
    'failed',
  )
})
