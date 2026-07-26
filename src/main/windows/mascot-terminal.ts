import type { ConversationUpdate } from '../../shared/conversation'

export type MascotTerminalOutcome =
  | 'completed'
  | 'cancelled'
  | 'failed'

export function getMascotTerminalOutcome(
  update: ConversationUpdate,
  assistantMessageId: string | null,
): MascotTerminalOutcome {
  if (update.snapshot.failure) return 'failed'
  const assistant = assistantMessageId
    ? update.snapshot.messages.find(
        (message) => message.id === assistantMessageId,
      )
    : undefined
  return assistant?.finishReason === 'cancelled'
    ? 'cancelled'
    : assistant?.finishReason === 'failed'
      ? 'failed'
      : 'completed'
}
