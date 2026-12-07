import type { Message } from './types'

export const MAX_MESSAGE_LENGTH = 8_000

export interface AgentSessionSummary {
  id: string
  title: string
  messageCount: number
  createdAt: number
  updatedAt: number
  workspacePath?: string | null
  legacy?: boolean
}

export type ApprovalTier = 'auto' | 'session_trustable' | 'per_call'

export type TrustScope = 'workspace_edit' | 'safe_readonly_command'

export interface SessionFileChange {
  id: string
  sessionId: string
  relativePath: string
  existedBefore: boolean
  diff: string
  timestamp: number
  reverted: boolean
}

export interface DesktopSnapshotPreview {
  token: string
  previewDataUrl: string
  sourceLabel: string
  width: number
  height: number
}

export interface MascotStatusBubble {
  text: string
  tone: 'idle' | 'working' | 'approval' | 'done' | 'error'
  ttlMs?: number
}

export interface SpeechAudioPacket {
  runId: string
  sequence: number
  mimeType: string
  data: Uint8Array
}

export interface SpeechSttState {
  recording: boolean
  transcribing: boolean
  error?: string | null
}

export type ConversationRunPhase =
  | 'generating'
  | 'tool'
  | 'authorizing'
  | 'cancelling'

export type ConversationCommand =
  | {
      type: 'send'
      commandId: string
      text: string
      origin?: 'text' | 'voice'
      snapshotToken?: string
    }
  | { type: 'cancel'; commandId: string }
  | { type: 'switchSession'; commandId: string; sessionId: string }
  | { type: 'newSession'; commandId: string; workspacePath?: string | null }
  | { type: 'importLegacy'; commandId: string; sessionId: string }
  | { type: 'deleteSession'; commandId: string; sessionId: string }
  | {
      type: 'authorizeWebpage'
      commandId: string
      requestId: string
      allowed: boolean
    }
  | {
      type: 'authorizeTool'
      commandId: string
      requestId: string
      allowed: boolean
      trustSession?: boolean
    }

export interface PublicFailure {
  code:
    | 'INVALID_COMMAND'
    | 'MESSAGE_TOO_LONG'
    | 'GENERATION_FAILED'
    | 'SESSION_NOT_FOUND'
    | 'WEBPAGE_DENIED'
    | 'VISION_NOT_SUPPORTED'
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
  legacy?: boolean
  model?: string
  trustedScopes?: TrustScope[]
  sessionChanges?: SessionFileChange[]
}

export interface ToolAuthorizationPrompt {
  requestId: string
  runId: string
  toolCallId: string
  command: string
  cwd: string
  expiresAt: number
  tier?: ApprovalTier
  trustScope?: TrustScope
  origin?: 'text' | 'voice' | 'proactive'
  toolName?: string
  path?: string
  argsSummary?: string
}

export interface ConversationUpdate {
  revision: number
  runId: string | null
  sessionId: string
  phase: ConversationRunPhase | 'idle'
  snapshot: ConversationSnapshot
  messageUpserts: Message[]
  terminal: boolean
}

export interface ConversationCommandResult {
  ok: boolean
  snapshot: ConversationSnapshot
  failure?: PublicFailure
}
