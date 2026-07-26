import type {
  ConversationCommandResult,
  ConversationSnapshot,
  ConversationUpdate,
} from '../../shared/conversation'

export interface ConversationClientState {
  snapshot: ConversationSnapshot
  retiredRunIds: string[]
}

function retire(
  retiredRunIds: readonly string[],
  runId: string | null | undefined,
): string[] {
  if (!runId || retiredRunIds.includes(runId)) return [...retiredRunIds]
  return [...retiredRunIds.slice(-31), runId]
}

export function createConversationClientState(
  snapshot: ConversationSnapshot,
): ConversationClientState {
  return {
    snapshot,
    retiredRunIds: [],
  }
}

export function reduceConversationUpdate(
  state: ConversationClientState,
  update: ConversationUpdate,
): ConversationClientState {
  if (update.revision <= state.snapshot.revision) return state
  if (
    update.snapshot.revision !== update.revision
    || update.snapshot.sessionId !== update.sessionId
  ) {
    return state
  }
  if (update.runId && state.retiredRunIds.includes(update.runId)) return state

  let retiredRunIds = state.retiredRunIds
  const previousRunId = state.snapshot.run?.runId
  const nextRunId = update.snapshot.run?.runId
  if (
    previousRunId
    && (
      update.snapshot.sessionId !== state.snapshot.sessionId
      || nextRunId !== previousRunId
    )
  ) {
    retiredRunIds = retire(retiredRunIds, previousRunId)
  }

  return {
    snapshot: update.snapshot,
    retiredRunIds,
  }
}

export function reduceConversationCommandResult(
  state: ConversationClientState,
  result: ConversationCommandResult,
): ConversationClientState {
  if (result.snapshot.revision <= state.snapshot.revision) return state

  let retiredRunIds = state.retiredRunIds
  const previousRunId = state.snapshot.run?.runId
  const nextRunId = result.snapshot.run?.runId
  if (
    previousRunId
    && (
      result.snapshot.sessionId !== state.snapshot.sessionId
      || nextRunId !== previousRunId
    )
  ) {
    retiredRunIds = retire(retiredRunIds, previousRunId)
  }

  return {
    snapshot: result.snapshot,
    retiredRunIds,
  }
}
