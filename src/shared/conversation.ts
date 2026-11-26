import type { Message, ToolCall } from './types'

export const MAX_MESSAGE_LENGTH = 8_000

export type SessionMode = 'agent' | 'companion'
export interface AgentSessionSummary {
  id: string
  title: string
  messageCount: number
  createdAt: number
  updatedAt: number
  workspacePath?: string | null
  mode?: SessionMode
  legacy?: boolean
}

export type ConversationRunPhase =
  | 'generating'
  | 'tool'
  | 'authorizing'
  | 'tts'
  | 'cancelling'

export type ConversationCommand =
  | { type: 'send'; commandId: string; text: string }
  | { type: 'cancel'; commandId: string }
  | { type: 'switchSession'; commandId: string; sessionId: string }
  | { type: 'newSession'; commandId: string; workspacePath?: string | null; mode?: SessionMode }
  | { type: 'importLegacy'; commandId: string; sessionId: string }
  | { type: 'deleteSession'; commandId: string; sessionId: string }
  | { type: 'deleteMessage'; commandId: string; messageId: string }
  | {
      type: 'authorizeWebpage' | 'authorizeTool'
      commandId: string
      requestId: string
      allowed: boolean
    }

export interface PublicFailure {
  code:
    | 'INVALID_COMMAND'
    | 'MESSAGE_TOO_LONG'
    | 'GENERATION_FAILED'
    | 'SESSION_NOT_FOUND'
    | 'WEBPAGE_DENIED'
    | 'STORAGE_FAILED'
  message: string
}

export interface ActiveConversationRun {
  runId: string
  sessionId: string
  userMessageId?: string
  assistantMessageId: string
  origin?: 'text' | 'voice' | 'proactive'
  phase: ConversationRunPhase
  startedAt: number
}

export interface WebpageAuthorizationPrompt {
  requestId: string
  runId: string
  url: string
  expiresAt: number
}

export interface ConversationSnapshot {
  revision: number
  sessionId: string
  messages: Message[]
  run: ActiveConversationRun | null
  failure: PublicFailure | null
  webpageAuthorization: WebpageAuthorizationPrompt | null
  toolAuthorization?: ToolAuthorizationPrompt | null
  workspacePath?: string | null
  mode?: SessionMode
  legacy?: boolean
  model?: string
}

export interface ToolAuthorizationPrompt {
  requestId: string
  runId: string
  toolCallId: string
  command: string
  cwd: string
  expiresAt: number
}

export interface ConversationUpdate {
  revision: number
  runId: string | null
  sessionId: string
  phase: ConversationRunPhase | 'idle'
  snapshot: ConversationSnapshot
  messageUpserts: Message[]
  terminal: boolean
  audioReset?: boolean
}

export interface ConversationCommandResult {
  ok: boolean
  snapshot: ConversationSnapshot
  failure?: PublicFailure
}

export interface RuntimeToolUpdate {
  id: string
  name: string
  arguments?: Record<string, string>
  result?: string
  status: ToolCall['status']
}
