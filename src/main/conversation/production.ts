import { app } from 'electron'
import { join } from 'node:path'
import type { Message } from '../../shared/types'
import type { ConversationUpdate } from '../../shared/conversation'
import type { ResolvedAppSettings } from '../../shared/settings'
import type { AudioPacket } from '../../shared/audio'
import {
  createConversationRuntime,
  isConversationCancelled,
  type ConversationRuntime,
  type RunContext,
  type SpeechContext,
} from './runtime'
import {
  deleteSession,
  listSessions,
  loadSession,
  saveSessionDocument,
} from '../storage/history'
import { loadResolvedSettings } from '../storage/settings'
import { runAgent } from '../ai/agent'
import { streamResponse } from '../ai/stream'
import { getOrCreateClient } from '../ai/client'
import {
  stopTTS as stopGenieTTS,
} from '../ai/genie-tts'
import {
  stopTTS as stopGptSovitsTTS,
} from '../ai/gpt-sovits-tts'
import {
  createProductionSpeechSynthesizer,
  type ResettableSpeechSynthesizer,
} from '../voice/speech-output'
import { createMemoryRetriever } from '../memory/retriever'
import {
  createMemoryExtractor,
  type MemoryExtractor,
} from '../memory/extractor'
import { computeEmbeddings } from '../memory/embedding'
import {
  getAllFacts,
  getExtractionState,
  markRetrieved,
  recordExtractionAttempt,
  upsertFacts,
} from '../memory/store'
import type { MemoryFact } from '../memory/types'
import {
  createCharacterStateStore,
  evolveCharacterState,
  type CharacterStateStore,
} from '../character'
import { APP_DATA_DIR } from '../../shared/constants'

const MAX_MODEL_HISTORY = 24
const REANCHOR_INTERVAL = 7

export interface ConversationRuntimeOutput {
  update(update: ConversationUpdate): void
  audio(payload: AudioPacket): void
  audioDone(payload: { runId: string }): void
  audioReset(payload: { runId: string }): void
}

export function createProductionConversationRuntime(
  output: ConversationRuntimeOutput,
): ConversationRuntime {
  const characterState = createCharacterStateStore({
    filePath: join(
      app.getPath('userData'),
      APP_DATA_DIR,
      'character-state.json',
    ),
  })
  const activeTtsEngines = new Map<
    string,
    ResolvedAppSettings['ttsEngine']
  >()
  const speechSynthesizer = createProductionSpeechSynthesizer()
  const runtime = createConversationRuntime({
    sessions: {
      list: listSessions,
      load: (sessionId) => {
        const session = loadSession(sessionId)
        if (!session) return null
        return {
          title: session.title,
          messages: session.messages,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
        }
      },
      save: (sessionId, document) => {
        saveSessionDocument(sessionId, document)
      },
      delete: deleteSession,
    },
    generate: (context) =>
      generateConversationReply(
        context,
        output,
        characterState,
        speechSynthesizer,
      ),
    speak: async (context) => {
      const settings =
        context.settingsSnapshot as Readonly<ResolvedAppSettings>
      activeTtsEngines.set(context.runId, settings.ttsEngine)
      try {
        await synthesizeConversationSentence(
          context,
          output,
          speechSynthesizer,
        )
      } finally {
        activeTtsEngines.delete(context.runId)
      }
    },
    createId: createRuntimeId,
    now: Date.now,
    settingsSnapshot: () => ({ ...loadResolvedSettings() }),
    onAudioReset: (runId) => {
      output.audioReset({ runId })
      speechSynthesizer.reset(runId)
      const engine = activeTtsEngines.get(runId)
      activeTtsEngines.delete(runId)
      if (engine === 'genie') void stopGenieTTS()
      else if (engine === 'gpt-sovits') void stopGptSovitsTTS()
    },
  })
  runtime.subscribe((update) => output.update(update))
  return runtime
}

async function generateConversationReply(
  context: RunContext,
  output: ConversationRuntimeOutput,
  characterStateStore: CharacterStateStore,
  speechSynthesizer: ResettableSpeechSynthesizer,
): Promise<string> {
  const settings = context.settingsSnapshot as Readonly<ResolvedAppSettings>
  if (!settings.apiKey) throw new Error('API key is not configured')
  const memory = createRunMemory(settings as ResolvedAppSettings)
  const characterState = characterStateStore.snapshot()

  const recentMessages = buildModelHistory(context.history).slice(-12)

  let relevantFacts: MemoryFact[] = []
  if (settings.memoryEnabled) {
    try {
      relevantFacts = await memory.retriever.retrieveRelevantFacts(
        context.text,
        recentMessages,
        8,
        context.rootAbortSignal,
      )
    } catch (error) {
      throwIfCancelled(error, context.rootAbortSignal)
      console.warn('[Memory] retrieval skipped')
    }
  }

  const sentenceCallback = settings.ttsEnabled
    ? (sentence: string) => context.emitSentence(sentence)
    : undefined
  const agentOptions = {
    settings: settings as ResolvedAppSettings,
    signal: context.rootAbortSignal,
    onToken: (token: string) => context.emitToken(token),
    onSentence: sentenceCallback,
    onTool: (update: Parameters<RunContext['emitTool']>[0]) =>
      context.emitTool(update),
    authorizeOpenWebpage: (url: string) =>
      context.requestWebpageAuthorization(url),
    characterState,
  }
  const toolsEnabled = context.origin !== 'proactive'

  let response: string | null = null
  if (toolsEnabled) {
    try {
      const agentResult = await runAgent(
        context.text,
        recentMessages,
        relevantFacts,
        agentOptions,
      )
      if (agentResult?.usedAgent) response = agentResult.finalResponse
    } catch (error) {
      throwIfCancelled(error, context.rootAbortSignal)
      console.warn('[Agent] recoverable failure; using direct generation')
    }
  }

  if (response === null) {
    const history = buildModelHistory(context.history)
    const anchoredMessage = buildAnchoredMessage(context.text)
    response = await streamResponse(
      anchoredMessage,
      maybeReanchor(history, context.history),
      relevantFacts,
      {
        settings: settings as ResolvedAppSettings,
        signal: context.rootAbortSignal,
        onToken: (token) => context.emitToken(token),
        onSentence: sentenceCallback,
        onTool: (update) => context.emitTool(update),
        authorizeOpenWebpage: (url) =>
          context.requestWebpageAuthorization(url),
        toolsEnabled,
        characterState,
      },
    )
  }

  await context.waitForSpeech()
  if (settings.ttsEnabled) {
    output.audioDone({ runId: context.runId })
    speechSynthesizer.reset(context.runId)
  }
  if (settings.memoryEnabled) {
    await extractConversationMemory(context, response, memory.extractor)
  }
  await evolveCharacterState(
    {
      userText: context.text,
      assistantText: response,
      origin: context.origin,
      state: characterState,
      settings,
      signal: context.rootAbortSignal,
    },
    characterStateStore,
  )
  return response
}

async function synthesizeConversationSentence(
  context: SpeechContext,
  output: ConversationRuntimeOutput,
  synthesizer: ResettableSpeechSynthesizer,
): Promise<void> {
  const settings =
    context.settingsSnapshot as Readonly<ResolvedAppSettings>
  if (!settings.ttsEnabled) return
  for await (
    const packet of synthesizer.synthesize(context.text, {
      runId: context.runId,
      signal: context.signal,
      settings,
    })
  ) {
    if (context.signal.aborted) return
    output.audio(packet)
  }
}

async function extractConversationMemory(
  context: RunContext,
  response: string,
  extractor: MemoryExtractor,
): Promise<void> {
  const messages = [
    ...context.history
      .filter(
        (message) =>
          message.role === 'user' || message.role === 'assistant',
      )
      .map((message) => ({
        id: message.id,
        role: message.role,
        content: message.content,
      })),
    ...(context.userMessageId
      ? [{
          id: context.userMessageId,
          role: 'user',
          content: context.text,
        }]
      : []),
    {
      id: context.assistantMessageId,
      role: 'assistant',
      content: response,
    },
  ]
  try {
    await extractor.extractFacts(messages, context.rootAbortSignal)
  } catch (error) {
    throwIfCancelled(error, context.rootAbortSignal)
    console.warn('[Memory] extraction skipped')
  }
}

function createRunMemory(settings: ResolvedAppSettings) {
  const embed = (texts: string[], signal?: AbortSignal) =>
    computeEmbeddings(texts, signal, settings)
  return {
    retriever: createMemoryRetriever({
      getFacts: getAllFacts,
      markRetrieved,
      getSettings: () => settings,
      embed,
    }),
    extractor: createMemoryExtractor({
      getSettings: () => settings,
      getExtractionState,
      recordExtractionAttempt,
      generate: async (prompt, model, signal) => {
        const client = getOrCreateClient(settings)
        const response = await client.chat.completions.create(
          {
            model,
            messages: [
              {
                role: 'system',
                content:
                  '你是记忆提取器。只返回 JSON 数组，不要输出其他内容。',
              },
              { role: 'user', content: prompt },
            ],
            temperature: 0.3,
            max_tokens: 1_024,
          },
          { signal },
        )
        return response.choices[0]?.message?.content?.trim() || '[]'
      },
      embed,
      upsertFacts,
    }),
  }
}

export function buildModelHistory(
  history: ReadonlyArray<Readonly<Message>>,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  return history
    .filter(
      (
        message,
      ): message is Readonly<Message> & {
        role: 'user' | 'assistant'
      } =>
        (message.role === 'user' || message.role === 'assistant')
        && !message.isStreaming
        && (
          message.role === 'user'
          || message.finishReason === undefined
          || message.finishReason === 'completed'
        ),
    )
    .slice(-MAX_MODEL_HISTORY)
    .map((message) => ({
      role: message.role,
      content: message.content,
    }))
}

function maybeReanchor<T extends { role: string; content: string }>(
  history: T[],
  allHistory: ReadonlyArray<Readonly<Message>>,
): Array<T | { role: 'system'; content: string }> {
  const userTurnCount =
    allHistory.filter((message) => message.role === 'user').length + 1
  if (userTurnCount % REANCHOR_INTERVAL !== 0) return history
  return [
    {
      role: 'system',
      content:
        '你是芙宁娜，枫丹的前任水神。你和旅行者平等相待；'
        + '说话优雅、真诚、略带舞台感，但不写旁白或动作描写。',
    },
    ...history,
  ]
}

function buildAnchoredMessage(text: string): string {
  return `${text}

[用芙宁娜的方式回复：你是枫丹的前任水神，一位优雅、戏剧化而真诚的女士。
旅行者与你平等相待。你可以骄傲或稍微傲娇，但不是客服、下属或仆从。
只输出说出口的话，不要用括号写动作、旁白或心理活动。]`
}

function createRuntimeId(prefix: string): string {
  const timestamp = Date.now()
  const random = Math.random().toString(36).slice(2, 10)
  if (prefix === 'session') return `chat_${timestamp}_${random}`
  return `${prefix}_${timestamp}_${random}`
}

function throwIfCancelled(error: unknown, signal: AbortSignal): void {
  if (signal.aborted || isConversationCancelled(error)) throw error
}
