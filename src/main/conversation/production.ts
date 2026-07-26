import type { Message } from '../../shared/types'
import type { ConversationUpdate } from '../../shared/conversation'
import type { ResolvedAppSettings } from '../../shared/settings'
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
  ensureCharacter,
  stopTTS as stopGenieTTS,
  synthesizeSpeech,
} from '../ai/genie-tts'
import {
  stopTTS as stopGptSovitsTTS,
  synthesizeSentence,
} from '../ai/gpt-sovits-tts'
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

const MAX_MODEL_HISTORY = 24
const REANCHOR_INTERVAL = 7

export interface ConversationRuntimeOutput {
  update(update: ConversationUpdate): void
  audio(payload: { runId: string; audioData: Uint8Array }): void
  audioDone(payload: { runId: string }): void
  audioReset(payload: { runId: string }): void
}

export function createProductionConversationRuntime(
  output: ConversationRuntimeOutput,
): ConversationRuntime {
  const activeTtsEngines = new Map<
    string,
    ResolvedAppSettings['ttsEngine']
  >()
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
    generate: (context) => generateConversationReply(context, output),
    speak: async (context) => {
      const settings =
        context.settingsSnapshot as Readonly<ResolvedAppSettings>
      activeTtsEngines.set(context.runId, settings.ttsEngine)
      try {
        await synthesizeConversationSentence(context, output)
      } finally {
        activeTtsEngines.delete(context.runId)
      }
    },
    createId: createRuntimeId,
    now: Date.now,
    settingsSnapshot: () => ({ ...loadResolvedSettings() }),
    onAudioReset: (runId) => {
      output.audioReset({ runId })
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
): Promise<string> {
  const settings = context.settingsSnapshot as Readonly<ResolvedAppSettings>
  if (!settings.apiKey) throw new Error('API key is not configured')
  const memory = createRunMemory(settings as ResolvedAppSettings)

  const recentMessages = context.history
    .filter(
      (message) =>
        message.role !== 'system'
        && !message.isStreaming,
    )
    .slice(-12)
    .map((message) => ({
      role: message.role,
      content: message.content,
    }))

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
    onToken: context.emitToken,
    onSentence: sentenceCallback,
    onTool: context.emitTool,
    authorizeOpenWebpage: context.requestWebpageAuthorization,
  }

  let response: string | null = null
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
        onToken: context.emitToken,
        onSentence: sentenceCallback,
        onTool: context.emitTool,
        authorizeOpenWebpage: context.requestWebpageAuthorization,
      },
    )
  }

  await context.waitForSpeech()
  if (settings.ttsEnabled) {
    output.audioDone({ runId: context.runId })
  }
  if (settings.memoryEnabled) {
    await extractConversationMemory(context, response, memory.extractor)
  }
  return response
}

async function synthesizeConversationSentence(
  context: SpeechContext,
  output: ConversationRuntimeOutput,
): Promise<void> {
  const settings =
    context.settingsSnapshot as Readonly<ResolvedAppSettings>
  if (!settings.ttsEnabled) return
  let wav: Buffer
  if (settings.ttsEngine === 'genie') {
    await ensureCharacter(
      settings as ResolvedAppSettings,
      context.signal,
    )
    wav = await synthesizeSpeech(
      context.text,
      settings as ResolvedAppSettings,
      context.signal,
    )
  } else {
    wav = await synthesizeSentence(
      context.text,
      settings as ResolvedAppSettings,
      context.signal,
    )
  }
  if (context.signal.aborted) return
  output.audio({
    runId: context.runId,
    audioData: new Uint8Array(
      wav.buffer,
      wav.byteOffset,
      wav.byteLength,
    ),
  })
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
    {
      id: context.userMessageId,
      role: 'user',
      content: context.text,
    },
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

function buildModelHistory(
  history: ReadonlyArray<Readonly<Message>>,
): Array<{
  role: string
  content: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }>
}> {
  return history
    .filter(
      (message) =>
        message.role !== 'system'
        && !message.isStreaming,
    )
    .slice(-MAX_MODEL_HISTORY)
    .map((message) => ({
      role: message.role,
      content: message.content,
      tool_calls: message.toolCalls?.map((tool) => ({
        id: tool.id,
        type: 'function' as const,
        function: {
          name: tool.name,
          arguments: JSON.stringify(tool.arguments),
        },
      })),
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
