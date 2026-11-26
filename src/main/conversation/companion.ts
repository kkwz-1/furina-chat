import electron from 'electron'
import { join } from 'node:path'
import type { CompanionTurnContext, CompanionTurnHooks } from './runtime'
import type { ConversationRuntimeOutput } from './production'
import { APP_DATA_DIR } from '../../shared/constants'
import { createCharacterStateStore, evolveCharacterState } from '../character'
import { buildSystemPrompt } from '../ai/personality'
import { createTokenSink } from '../ai/token-sink'
import { createProductionSpeechSynthesizer } from '../voice/speech-output'
import { createMemoryRetriever } from '../memory/retriever'
import { createMemoryExtractor } from '../memory/extractor'
import { computeEmbeddings } from '../memory/embedding'
import { getAllFacts, markRetrieved, getExtractionState, recordExtractionAttempt, upsertFacts } from '../memory/store'
import { completeText, selectedModel } from '../agent/models'

export async function prepareCompanionTurn(context: CompanionTurnContext, output: ConversationRuntimeOutput): Promise<CompanionTurnHooks> {
  const { settings, signal, runId } = context
  const character = createCharacterStateStore({ filePath: join(electron.app.getPath('userData'), APP_DATA_DIR, 'character-state.json') })
  const embed = (texts: string[], abort?: AbortSignal) => computeEmbeddings(texts, abort, settings)
  const memory = createMemoryRetriever({ getFacts: getAllFacts, markRetrieved, getSettings: () => settings, embed })
  const recent = context.history.filter((message): message is typeof message & { role: 'user' | 'assistant' } => message.role === 'user' || message.role === 'assistant')
  const facts = settings.memoryEnabled
    ? await memory.retrieveRelevantFacts(context.text, recent.slice(-12), 8, signal).catch(() => {
      signal.throwIfAborted(); console.warn('[Memory] Retrieval skipped'); return []
    }) : []
  const synthesizer = settings.ttsEnabled ? createProductionSpeechSynthesizer() : null
  let speechTail = Promise.resolve()
  let speechFailed = false
  const sink = createTokenSink({
    onToken: () => undefined,
    onSentence: synthesizer ? sentence => {
      speechTail = speechTail.then(async () => {
        signal.throwIfAborted()
        for await (const packet of synthesizer.synthesize(sentence, { runId, signal, settings })) {
          signal.throwIfAborted(); output.audio(packet)
        }
      }).catch(() => { speechFailed = true })
    } : undefined,
  })
  return {
    systemPrompt: buildSystemPrompt(settings, facts, character.snapshot()),
    onText: delta => sink.push(delta),
    reset: () => synthesizer?.reset(runId),
    async finish(response) {
      sink.finish()
      await speechTail
      signal.throwIfAborted()
      if (synthesizer) { output.audioDone({ runId }); synthesizer.reset(runId) }
      if (speechFailed) console.warn('[TTS] Speech unavailable; text reply preserved')
      if (settings.memoryEnabled) {
        const extractor = createMemoryExtractor({
          getSettings: () => ({ ...settings, apiKey: selectedModel(settings).key }),
          getExtractionState, recordExtractionAttempt, embed, upsertFacts,
          generate: (prompt, _model, abort) => completeText(settings, '你是记忆提取器。只返回 JSON 数组。', prompt, abort),
        })
        await extractor.extractFacts([
          ...recent, { id: `${runId}_user`, role: 'user', content: context.text },
          { id: `${runId}_assistant`, role: 'assistant', content: response },
        ], signal)
      }
      await evolveCharacterState({
        userText: context.text, assistantText: response, origin: context.origin,
        state: character.snapshot(), settings, signal,
      }, character)
    },
  }
}
