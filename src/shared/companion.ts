import type { ConversationCommandResult } from './conversation'

export type CompanionPhase =
  | 'off'
  | 'starting'
  | 'listening'
  | 'capturing'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'interrupted'
  | 'error'

export type CompanionCommand =
  | { type: 'enableVoice' }
  | { type: 'disableVoice' }
  | { type: 'submitText'; text: string }
  | { type: 'setPlaybackActive'; active: boolean }

export interface CompanionFailure {
  code:
    | 'VOICE_NOT_CONFIGURED'
    | 'VOICE_START_FAILED'
    | 'VOICE_PIPELINE_FAILED'
  message: string
  recoverable: boolean
}

export interface CompanionSnapshot {
  revision: number
  phase: CompanionPhase
  voiceEnabled: boolean
  activeUtteranceId: string | null
  lastTranscript: string
  failure: CompanionFailure | null
}

export interface CompanionUpdate {
  snapshot: CompanionSnapshot
}

export interface CompanionCommandResult {
  ok: boolean
  snapshot: CompanionSnapshot
  conversationResult?: ConversationCommandResult
}
