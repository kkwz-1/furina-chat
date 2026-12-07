import * as fs from 'node:fs'
import * as path from 'node:path'

export type CharacterMood =
  | 'composed'
  | 'playful'
  | 'warm'
  | 'concerned'
  | 'pensive'

export type RelationshipStage =
  | 'acquaintance'
  | 'friend'
  | 'trusted_companion'

export interface CharacterState {
  version: 1
  mood: CharacterMood
  relationshipStage: RelationshipStage
  interactionCount: number
  updatedAt: number
}

export interface CharacterStateDelta {
  mood?: CharacterMood
  relationshipDelta?: number
  interactionDelta?: number
}

export interface CharacterStateStore {
  snapshot(): CharacterState
  apply(delta: unknown): CharacterState
  reset(): CharacterState
}

export interface CharacterStateStoreOptions {
  filePath: string
  now?: () => number
}

const MOODS = new Set<CharacterMood>([
  'composed',
  'playful',
  'warm',
  'concerned',
  'pensive',
])
const RELATIONSHIP_STAGES: RelationshipStage[] = [
  'acquaintance',
  'friend',
  'trusted_companion',
]

export function createDefaultCharacterState(now = Date.now()): CharacterState {
  return {
    version: 1,
    mood: 'composed',
    relationshipStage: 'acquaintance',
    interactionCount: 0,
    updatedAt: now,
  }
}

/**
 * Accepts an untrusted model result and copies only the bounded delta fields.
 * A single result can move at most one relationship stage and one interaction.
 */
export function applyCharacterStateDelta(
  state: Readonly<CharacterState>,
  delta: unknown,
  now = Date.now(),
): CharacterState {
  const candidate = isRecord(delta) ? delta : {}
  const currentStage = RELATIONSHIP_STAGES.indexOf(
    state.relationshipStage,
  )
  const relationshipDelta = clampInteger(
    candidate.relationshipDelta,
    -1,
    1,
    0,
  )
  const nextStage = clampInteger(
    currentStage + relationshipDelta,
    0,
    RELATIONSHIP_STAGES.length - 1,
    currentStage,
  )
  const interactionDelta = clampInteger(
    candidate.interactionDelta,
    0,
    1,
    0,
  )

  return {
    version: 1,
    mood: isMood(candidate.mood) ? candidate.mood : state.mood,
    relationshipStage:
      RELATIONSHIP_STAGES[nextStage] ?? state.relationshipStage,
    interactionCount: Math.max(
      0,
      state.interactionCount + interactionDelta,
    ),
    updatedAt: Math.max(0, Math.floor(now)),
  }
}

export function createCharacterStateStore(
  options: CharacterStateStoreOptions,
): CharacterStateStore {
  const now = options.now ?? Date.now

  function load(): CharacterState {
    if (!fs.existsSync(options.filePath)) {
      return createDefaultCharacterState(now())
    }
    try {
      const raw = JSON.parse(
        fs.readFileSync(options.filePath, 'utf8'),
      ) as unknown
      const normalized = normalizeState(raw)
      if (!normalized) throw new Error('Invalid character state')
      return normalized
    } catch {
      preserveCorruptedFile(options.filePath, now())
      return createDefaultCharacterState(now())
    }
  }

  function save(state: CharacterState): void {
    fs.mkdirSync(path.dirname(options.filePath), { recursive: true })
    const temporaryPath = `${options.filePath}.tmp`
    fs.writeFileSync(
      temporaryPath,
      JSON.stringify(state, null, 2),
      'utf8',
    )
    fs.renameSync(temporaryPath, options.filePath)
  }

  return {
    snapshot: load,
    apply(delta) {
      const next = applyCharacterStateDelta(load(), delta, now())
      save(next)
      return next
    },
    reset() {
      const next = createDefaultCharacterState(now())
      save(next)
      return next
    },
  }
}

function normalizeState(value: unknown): CharacterState | null {
  if (
    !isRecord(value)
    || value.version !== 1
    || !isMood(value.mood)
    || !isRelationshipStage(value.relationshipStage)
    || typeof value.interactionCount !== 'number'
    || !Number.isFinite(value.interactionCount)
    || typeof value.updatedAt !== 'number'
    || !Number.isFinite(value.updatedAt)
  ) {
    return null
  }
  return {
    version: 1,
    mood: value.mood,
    relationshipStage: value.relationshipStage,
    interactionCount: Math.max(0, Math.floor(value.interactionCount)),
    updatedAt: Math.max(0, Math.floor(value.updatedAt)),
  }
}

function preserveCorruptedFile(filePath: string, timestamp: number): void {
  if (!fs.existsSync(filePath)) return
  const extension = path.extname(filePath)
  const base = filePath.slice(0, filePath.length - extension.length)
  let backupPath = `${base}.corrupt-${Math.floor(timestamp)}${extension}`
  let suffix = 1
  while (fs.existsSync(backupPath)) {
    backupPath =
      `${base}.corrupt-${Math.floor(timestamp)}-${suffix++}${extension}`
  }
  fs.renameSync(filePath, backupPath)
}

function clampInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(minimum, Math.min(maximum, Math.trunc(value)))
}

function isMood(value: unknown): value is CharacterMood {
  return (
    typeof value === 'string'
    && MOODS.has(value as CharacterMood)
  )
}

function isRelationshipStage(
  value: unknown,
): value is RelationshipStage {
  return (
    typeof value === 'string'
    && RELATIONSHIP_STAGES.includes(value as RelationshipStage)
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
