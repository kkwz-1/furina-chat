export type ProactiveTurnKind = 'none' | 'greeting' | 'topic'

export interface ProactivePolicyInput {
  now: number
  localHour: number
  enabled: boolean
  voiceEnabled: boolean
  doNotDisturb: boolean
  quietHoursStart: number
  quietHoursEnd: number
  busy: boolean
  greeted: boolean
  voiceEnabledAt: number
  lastActivityAt: number
  lastProactiveAt: number
  recentProactiveAt: readonly number[]
  silenceMinutes: number
}

export interface ProactivePolicyDecision {
  kind: ProactiveTurnKind
  retryAfterMs: number
}

const GREETING_DELAY_MS = 3_000
const COOLDOWN_MS = 20 * 60_000
const HOUR_MS = 60 * 60_000
const MAX_PER_HOUR = 2

export function decideProactiveTurn(
  input: ProactivePolicyInput,
): ProactivePolicyDecision {
  if (
    !input.enabled
    || !input.voiceEnabled
    || input.doNotDisturb
    || input.busy
    || isQuietHour(
      input.localHour,
      input.quietHoursStart,
      input.quietHoursEnd,
    )
  ) {
    return { kind: 'none', retryAfterMs: 60_000 }
  }

  const sinceLastProactive = input.now - input.lastProactiveAt
  if (
    input.lastProactiveAt > 0
    && sinceLastProactive < COOLDOWN_MS
  ) {
    return {
      kind: 'none',
      retryAfterMs: COOLDOWN_MS - sinceLastProactive,
    }
  }

  const recentCount = input.recentProactiveAt.filter(
    (timestamp) => timestamp > input.now - HOUR_MS,
  ).length
  if (recentCount >= MAX_PER_HOUR) {
    return { kind: 'none', retryAfterMs: 60_000 }
  }

  if (!input.greeted) {
    const remaining =
      GREETING_DELAY_MS - (input.now - input.voiceEnabledAt)
    return remaining <= 0
      ? { kind: 'greeting', retryAfterMs: 0 }
      : { kind: 'none', retryAfterMs: remaining }
  }

  const silenceMs = Math.max(1, input.silenceMinutes) * 60_000
  const remaining = silenceMs - (input.now - input.lastActivityAt)
  return remaining <= 0
    ? { kind: 'topic', retryAfterMs: 0 }
    : { kind: 'none', retryAfterMs: remaining }
}

function isQuietHour(
  hour: number,
  start: number,
  end: number,
): boolean {
  const current = normalizeHour(hour)
  const quietStart = normalizeHour(start)
  const quietEnd = normalizeHour(end)
  if (quietStart === quietEnd) return false
  if (quietStart < quietEnd) {
    return current >= quietStart && current < quietEnd
  }
  return current >= quietStart || current < quietEnd
}

function normalizeHour(hour: number): number {
  const integer = Number.isFinite(hour) ? Math.floor(hour) : 0
  return ((integer % 24) + 24) % 24
}
