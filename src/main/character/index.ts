export { FURINA_MANIFEST } from './manifest'
export type { CharacterManifest } from './manifest'
export {
  applyCharacterStateDelta,
  createCharacterStateStore,
  createDefaultCharacterState,
} from './state'
export type {
  CharacterMood,
  CharacterState,
  CharacterStateDelta,
  CharacterStateStore,
  RelationshipStage,
} from './state'
export {
  applyCharacterEvolutionDelta,
  applyLocalCharacterRules,
} from './evolution'
export type {
  CharacterEvolutionDelta,
  LocalCharacterRulesInput,
} from './evolution'
