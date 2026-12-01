import type { AppSettings } from '../../shared/types'
import { completeText } from '../agent/models'
import { cleanJsonResponse } from '../utils/text'
import type {
  CharacterMood,
  CharacterState,
  CharacterStateStore,
} from './state'

const RETURN_GAP_MS = 6 * 60 * 60 * 1_000
const LATE_NIGHT_START_HOUR = 23
const LATE_NIGHT_END_HOUR = 4

export interface LocalCharacterRulesInput {
  userText: string
  assistantText: string
  origin: 'text' | 'voice' | 'proactive'
  hadToolUse?: boolean
  turnFailed?: boolean
  now?: number
  lastInteractionAt?: number
  state: Readonly<CharacterState>
}

export interface CharacterEvolutionDelta {
  mood?: string
  relationshipDelta?: number
}

export interface CharacterEvolutionInput {
  userText: string
  assistantText: string
  origin: 'text' | 'voice' | 'proactive'
  state: Readonly<CharacterState>
  settings: AppSettings
  signal: AbortSignal
}

/**
 * Synchronous, local rule-based character state update executed after each turn
 * with zero LLM calls. Always increments interactionCount by 1 and routes all
 * mutations through store.apply() so identity and stage bounds stay enforced.
 */
export function applyLocalCharacterRules(
  input: LocalCharacterRulesInput,
  store: CharacterStateStore,
): CharacterState {
  const now = input.now ?? Date.now()
  const mood = resolveLocalMood(input, now)
  return store.apply({
    mood,
    relationshipDelta: 0,
    interactionDelta: 1,
  })
}

/**
 * Applies an optional batched LLM character delta without double-counting turns
 * (interactionDelta is forced to 0 because local rules already counted each turn).
 */
export function applyCharacterEvolutionDelta(
  delta: unknown,
  store: CharacterStateStore,
): CharacterState {
  const candidate = isRecord(delta) ? delta : {}
  return store.apply({
    mood: candidate.mood,
    relationshipDelta: candidate.relationshipDelta,
    interactionDelta: 0,
  })
}

/**
 * @deprecated Prefer synchronous `applyLocalCharacterRules` after each turn
 * combined with batched extraction deltas via `applyCharacterEvolutionDelta`.
 * Kept temporarily for compatibility until conversation integration lands.
 */
export async function evolveCharacterState(
  input: CharacterEvolutionInput,
  store: CharacterStateStore,
): Promise<CharacterState> {
  let delta: unknown = { interactionDelta: 1 }
  try {
    const text = await completeText(input.settings,
      '只返回 JSON 对象。字段：mood(composed/playful/warm/concerned/pensive)、relationshipDelta(-1/0/1)。只在明显改变关系的共同经历中调整关系；不要输出身份字段。',
      JSON.stringify({ origin: input.origin, current: input.state, user: input.userText, assistant: input.assistantText }), input.signal)
    if (text) {
      const parsed = JSON.parse(cleanJsonResponse(text)) as unknown
      delta = {
        ...(isRecord(parsed) ? parsed : {}),
        interactionDelta: 1,
      }
    }
  } catch (error) {
    if (input.signal.aborted) throw error
    console.warn('[CharacterState] Evolution skipped')
  }
  return store.apply(delta)
}

function resolveLocalMood(
  input: LocalCharacterRulesInput,
  now: number,
): CharacterMood {
  if (input.turnFailed) return 'concerned'
  if (isLateNightHour(now)) return 'concerned'

  const previousInteractionAt = input.lastInteractionAt ?? input.state.updatedAt
  if (
    previousInteractionAt > 0
    && now - previousInteractionAt >= RETURN_GAP_MS
  ) {
    return 'warm'
  }

  if (input.hadToolUse) {
    return input.state.mood === 'concerned' ? 'warm' : 'playful'
  }

  return input.state.mood === 'concerned' ? 'composed' : input.state.mood
}

function isLateNightHour(timestampMs: number): boolean {
  const hour = new Date(timestampMs).getHours()
  return hour >= LATE_NIGHT_START_HOUR || hour <= LATE_NIGHT_END_HOUR
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
