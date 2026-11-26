import type { AppSettings } from '../../shared/types'
import { completeText } from '../agent/models'
import { cleanJsonResponse } from '../utils/text'
import type {
  CharacterState,
  CharacterStateStore,
} from './state'

export interface CharacterEvolutionInput {
  userText: string
  assistantText: string
  origin: 'text' | 'voice' | 'proactive'
  state: Readonly<CharacterState>
  settings: AppSettings
  signal: AbortSignal
}

/**
 * The model can suggest only a small schema delta. The state store performs a
 * second validation and silently ignores identity-shaped or unknown fields.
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
