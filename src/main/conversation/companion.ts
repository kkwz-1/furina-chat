import electron from 'electron'
import { join } from 'node:path'
import type { CompanionTurnContext, CompanionTurnHooks } from './runtime'
import { APP_DATA_DIR } from '../../shared/constants'
import { createCharacterStateStore, evolveCharacterState } from '../character'
import { buildSystemPrompt } from '../ai/personality'
import { createMemoryRetriever } from '../memory/retriever'
import { createMemoryExtractor } from '../memory/extractor'
import { computeEmbeddings } from '../memory/embedding'
import { getAllFacts, markRetrieved, getExtractionState, recordExtractionAttempt, upsertFacts } from '../memory/store'
import { completeText, selectedModel } from '../agent/models'

export async function prepareCompanionTurn(context: CompanionTurnContext): Promise<CompanionTurnHooks> {
  const { settings, signal, runId, workspacePath, focusMode } = context
  const character = createCharacterStateStore({
    filePath: join(electron.app.getPath('userData'), APP_DATA_DIR, 'character-state.json'),
  })
  const embed = (texts: string[], abort?: AbortSignal) => computeEmbeddings(texts, abort, settings)
  const memory = createMemoryRetriever({ getFacts: getAllFacts, markRetrieved, getSettings: () => settings, embed })
  const recent = context.history.filter(
    (message): message is typeof message & { role: 'user' | 'assistant' } =>
      message.role === 'user' || message.role === 'assistant',
  )
  const facts = settings.memoryEnabled
    ? await memory.retrieveRelevantFacts(context.text, recent.slice(-12), 8, signal).catch(() => {
      signal.throwIfAborted()
      console.warn('[Memory] Retrieval skipped')
      return []
    })
    : []

  // Ready for layered prompt options ({ workspacePath, focusMode }) post-merge.
  const promptOptions = { workspacePath, focusMode }
  void promptOptions

  return {
    systemPrompt: buildSystemPrompt(settings, facts, character.snapshot()),
    async finish(response, outcome) {
      const bgSignal = outcome.signal
      bgSignal.throwIfAborted()
      if (settings.memoryEnabled && !outcome.turnFailed && response.trim()) {
        const extractor = createMemoryExtractor({
          getSettings: () => ({ ...settings, apiKey: selectedModel(settings).key }),
          getExtractionState,
          recordExtractionAttempt,
          embed,
          upsertFacts,
          generate: (prompt, _model, abort) =>
            completeText(settings, '你是记忆提取器。只返回 JSON 数组。', prompt, abort),
        })
        await extractor.extractFacts([
          ...recent,
          { id: `${runId}_user`, role: 'user', content: context.text },
          { id: `${runId}_assistant`, role: 'assistant', content: response },
        ], bgSignal)
      }
      bgSignal.throwIfAborted()
      if (!outcome.turnFailed) {
        await evolveCharacterState({
          userText: context.text,
          assistantText: response,
          origin: context.origin,
          state: character.snapshot(),
          settings,
          signal: bgSignal,
        }, character)
      }
    },
  }
}
