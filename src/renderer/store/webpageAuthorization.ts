import type {
  ConversationSnapshot,
  ConversationUpdate,
  WebpageAuthorizationPrompt,
} from '../../shared/conversation'
import type {
  ConversationClientState,
} from './conversationReducer'

export function isAcceptedConversationUpdate(
  previous: ConversationClientState,
  next: ConversationClientState,
  update: ConversationUpdate,
): boolean {
  return (
    update.revision > previous.snapshot.revision
    && next.snapshot.revision === update.revision
  )
}

export function selectActiveWebpageAuthorization(
  snapshot: ConversationSnapshot,
  now: number,
): WebpageAuthorizationPrompt | null {
  const prompt = snapshot.webpageAuthorization
  if (
    !prompt
    || prompt.expiresAt <= now
    || snapshot.run?.runId !== prompt.runId
  ) {
    return null
  }
  return prompt
}
