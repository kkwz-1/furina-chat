export type MemoryCategory =
  | 'identity'
  | 'preference'
  | 'habit'
  | 'relationship'
  | 'event'
  | 'opinion'
  | 'goal'
  | 'other'

export interface MemoryFact {
  id: string
  content: string
  category: MemoryCategory
  /** Long-term importance from 1 to 10. */
  importance: number
  createdAt: number
  lastRetrievedAt: number
  retrieveCount: number
  /** Short source excerpt retained for local traceability. */
  source: string
  embedding?: number[]
}

/** On-disk memory.json schema. */
export interface MemoryStore {
  version: 3
  facts: MemoryFact[]
  /** Last attempt that actually produced at least one stored fact. */
  lastExtractedAt: number
  /** Last model extraction attempt, including empty or failed results. */
  lastExtractionAttemptAt: number
  /** Compatibility fallback when messages do not carry IDs. */
  lastExtractionMessageCount: number
  /** Last processed user message ID, when available. */
  lastExtractionMessageMarker: string | null
}

export interface MemoryExtractionState {
  lastAttemptAt: number
  lastMessageCount: number
  lastMessageMarker: string | null
}
