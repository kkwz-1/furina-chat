export {
  createMemoryRetriever,
  retrieveRelevantFacts,
} from './retriever'
export { createMemoryExtractor, extractFacts } from './extractor'
export {
  clearAllFacts,
  createMemoryStore,
  deleteFact,
  getAllFacts,
  getExtractionState,
  getLastExtractedAt,
  recordExtractionAttempt,
} from './store'
export { computeEmbeddings, cosineSimilarity, resetEmbeddingClient } from './embedding'
export type {
  MemoryExtractionState,
  MemoryFact,
  MemoryCategory,
  MemoryKind,
} from './types'
