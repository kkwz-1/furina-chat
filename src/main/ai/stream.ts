import OpenAI from 'openai'
import { buildSystemPrompt } from './personality'
import { FUNCTION_DEFINITIONS } from './functions'
import {
  executeFetchWebpage,
  executeOpenWebpage,
  executeWebSearch,
} from './function-handlers'
import { getOrCreateClient } from './client'
import { createTokenSink } from './token-sink'
import {
  ConversationCancelledError,
  isConversationCancelled,
} from '../conversation/runtime'
import type { AppSettings } from '../../shared/types'
import type { MemoryFact } from '../memory'
import type { RuntimeToolUpdate } from '../../shared/conversation'
import type { CharacterState } from '../character'

export interface ToolInvocation {
  id: string
  source: 'structured' | 'dsml'
  name: string
  args: Record<string, string>
}

export interface StreamModelToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export type StreamModelMessage =
  | {
      role: 'system' | 'user'
      content: string
    }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: StreamModelToolCall[]
    }
  | {
      role: 'tool'
      content: string
      tool_call_id: string
    }

export interface StreamModelRequest {
  model: string
  messages: StreamModelMessage[]
  toolsEnabled?: boolean
}

export interface StreamModelChunk {
  choices?: Array<{
    delta?: {
      content?: string | null
      tool_calls?: Array<{
        index?: number
        id?: string
        function?: {
          name?: string
          arguments?: string
        }
      }>
    }
  }>
}

export interface StreamResponseAdapters {
  createStream(
    request: StreamModelRequest,
    settings: AppSettings,
    signal: AbortSignal,
  ): Promise<AsyncIterable<StreamModelChunk>>
  executeTool(
    toolCall: Readonly<ToolInvocation>,
    options: StreamResponseOptions,
  ): Promise<string>
  createId(prefix: string): string
}

export interface StreamResponseOptions {
  signal: AbortSignal
  settings: AppSettings
  onToken(token: string): void
  onSentence?(sentence: string): void
  onTool?(update: RuntimeToolUpdate): void
  authorizeOpenWebpage?(url: string): Promise<void>
  toolsEnabled?: boolean
  characterState?: Readonly<CharacterState>
}

type HistoryMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string
}

function throwIfCancelled(signal: AbortSignal): void {
  if (!signal.aborted) return
  const reason: unknown = signal.reason
  if (reason instanceof Error) throw reason
  throw new ConversationCancelledError()
}

export function createStreamResponder(
  adapters: StreamResponseAdapters,
): (
  userMessage: string,
  history: HistoryMessage[],
  relevantFacts: MemoryFact[],
  options: StreamResponseOptions,
) => Promise<string> {
  return async (
    userMessage,
    history,
    relevantFacts,
    options,
  ): Promise<string> => {
    const { signal, settings } = options
    throwIfCancelled(signal)
    if (!settings.apiKey) throw new Error('API key is not configured')

    const systemPrompt = buildSystemPrompt(
      settings,
      relevantFacts,
      options.characterState,
    )
    const messages: StreamModelMessage[] = [
      { role: 'system', content: systemPrompt },
      ...history.map(toModelHistoryMessage),
      { role: 'user', content: userMessage },
    ]

    try {
      return await doStreamLoop(adapters, messages, options)
    } catch (error) {
      if (signal.aborted || isConversationCancelled(error)) {
        throw new ConversationCancelledError()
      }
      return handleStreamError(error, settings)
    }
  }
}

const productionAdapters: StreamResponseAdapters = {
  createStream: async (request, settings, signal) => {
    const client = getOrCreateClient(settings)
    return await client.chat.completions.create(
      {
        model: request.model,
        messages:
          request.messages as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
        stream: true,
        ...(request.toolsEnabled === false
          ? {}
          : { tools: FUNCTION_DEFINITIONS as never }),
        temperature: 0.8,
        max_tokens: 2_048,
      },
      { signal },
    )
  },
  executeTool: executeProductionTool,
  createId: createLocalId,
}

export const streamResponse = createStreamResponder(productionAdapters)

async function doStreamLoop(
  adapters: StreamResponseAdapters,
  messages: StreamModelMessage[],
  options: StreamResponseOptions,
): Promise<string> {
  let allText = ''
  const maxRounds = 5

  for (let round = 0; round < maxRounds; round += 1) {
    throwIfCancelled(options.signal)
    let visibleText: string
    let toolCalls: ToolInvocation[]
    try {
      const result = await streamOneRound(adapters, messages, options)
      visibleText = result.visibleText
      toolCalls = result.toolCalls
    } catch (error) {
      if (isConversationCancelled(error)) throw error
      throwIfCancelled(options.signal)
      if (allText) break
      throw error
    }

    allText += visibleText
    if (toolCalls.length === 0 || options.toolsEnabled === false) break

    let toolResults = ''
    const completedTools: Array<{
      call: ToolInvocation
      result: string
    }> = []
    for (const toolCall of toolCalls) {
      throwIfCancelled(options.signal)
      options.onTool?.({
        id: toolCall.id,
        name: toolCall.name,
        arguments: toolCall.args,
        status: 'running',
      })
      const result = await executeTool(adapters, toolCall, options)
      throwIfCancelled(options.signal)
      options.onTool?.({
        id: toolCall.id,
        name: toolCall.name,
        arguments: toolCall.args,
        result,
        status: 'done',
      })
      completedTools.push({ call: toolCall, result })
      toolResults += `\n[${toolCall.name} 结果]\n${result}\n`
    }

    const maxToolResultChars = 3_000
    const transcriptTools = limitToolResults(
      completedTools,
      maxToolResultChars,
    )
    if (toolResults.length > maxToolResultChars) {
      toolResults =
        `${toolResults.slice(0, maxToolResultChars)}...(结果太长，已截断)`
    }
    if (!toolCalls.some((toolCall) => toolCall.source === 'structured')) {
      if (visibleText) {
        messages.push({
          role: 'assistant',
          content: visibleText,
        })
      }
      messages.push({
        role: 'user',
        content:
          `[查到的内容]${toolResults}`
          + '\n把这些信息整理一下，用你自己的话告诉旅行者。',
      })
      continue
    }

    const toolCallsForHistory = toolCalls.map((toolCall) => ({
      id: toolCall.id,
      type: 'function' as const,
      function: {
        name: toolCall.name,
        arguments: JSON.stringify(toolCall.args),
      },
    }))
    messages.push({
      role: 'assistant',
      content: visibleText || null,
      tool_calls: toolCallsForHistory,
    })
    for (const completed of transcriptTools) {
      messages.push({
        role: 'tool',
        content: completed.result,
        tool_call_id: completed.call.id,
      })
    }
  }

  return allText
}

function limitToolResults(
  tools: ReadonlyArray<{
    call: ToolInvocation
    result: string
  }>,
  maxChars: number,
): Array<{
  call: ToolInvocation
  result: string
}> {
  const truncationSuffix = '...(结果太长，已截断)'
  const minimumUsefulChars = 64
  let remaining = maxChars

  return tools.map((tool, index) => {
    const reservedForLater = tools
      .slice(index + 1)
      .reduce(
        (total, later) =>
          total + Math.min(later.result.length, minimumUsefulChars),
        0,
      )
    const available = Math.max(0, remaining - reservedForLater)
    let result = tool.result
    if (result.length > available) {
      result =
        available > truncationSuffix.length
          ? `${result.slice(0, available - truncationSuffix.length)}${truncationSuffix}`
          : result.slice(0, available)
    }
    remaining -= result.length
    return { call: tool.call, result }
  })
}

async function executeTool(
  adapters: StreamResponseAdapters,
  toolCall: ToolInvocation,
  options: StreamResponseOptions,
): Promise<string> {
  try {
    return await adapters.executeTool(toolCall, options)
  } catch (error) {
    if (options.signal.aborted || isConversationCancelled(error)) throw error
    return '工具执行失败，请稍后重试。'
  }
}

async function executeProductionTool(
  toolCall: Readonly<ToolInvocation>,
  options: StreamResponseOptions,
): Promise<string> {
  switch (toolCall.name) {
    case 'web_search': {
      const query = toolCall.args.query
      if (!query) return '搜索参数无效'
      return (
        (await executeWebSearch(
          query,
          options.signal,
          options.settings,
        ))
        || '搜索未返回结果'
      )
    }
    case 'fetch_webpage': {
      const url = toolCall.args.url
      if (!url) return 'URL 参数无效'
      return await executeFetchWebpage(url, options.signal)
    }
    case 'open_webpage': {
      const url = normalizeWebpageUrl(toolCall.args.url)
      if (!url) return 'URL 参数无效'
      if (!options.authorizeOpenWebpage) return '网页访问未获授权'
      await options.authorizeOpenWebpage(url)
      throwIfCancelled(options.signal)
      return await executeOpenWebpage(url)
    }
    default:
      return `未知工具: ${toolCall.name}`
  }
}

function normalizeWebpageUrl(value: string | undefined): string | null {
  if (!value) return null
  try {
    const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`
    const url = new URL(candidate)
    if (url.username || url.password) return null
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

async function streamOneRound(
  adapters: StreamResponseAdapters,
  messages: StreamModelMessage[],
  options: StreamResponseOptions,
): Promise<{ visibleText: string; toolCalls: ToolInvocation[] }> {
  const stream = await adapters.createStream(
    {
      model: options.settings.model,
      messages,
      toolsEnabled: options.toolsEnabled,
    },
    options.settings,
    options.signal,
  )
  throwIfCancelled(options.signal)

  let rawText = ''
  let sentCleanLength = 0
  const tokenSink = createTokenSink({
    onToken: (token) => options.onToken(token),
    onSentence: options.onSentence
      ? (sentence) => options.onSentence?.(sentence)
      : undefined,
  })
  const structuredToolCalls: Array<{
    id: string
    index: number
    function: { name: string; arguments: string }
  }> = []

  for await (const chunk of stream) {
    throwIfCancelled(options.signal)
    const delta = chunk.choices?.[0]?.delta
    if (!delta) continue

    if (delta.content) {
      rawText += delta.content
      const cleanSoFar = stripDSML(rawText)
      if (cleanSoFar.length > sentCleanLength) {
        const nextText = cleanSoFar.slice(sentCleanLength)
        sentCleanLength = cleanSoFar.length
        tokenSink.push(nextText)
      }
    }

    if (delta.tool_calls) {
      for (const toolCall of delta.tool_calls) {
        const index = toolCall.index ?? structuredToolCalls.length
        if (!structuredToolCalls[index]) {
          structuredToolCalls[index] = {
            id: toolCall.id || '',
            index,
            function: { name: '', arguments: '' },
          }
        }
        if (toolCall.id) structuredToolCalls[index].id = toolCall.id
        if (toolCall.function?.name) {
          structuredToolCalls[index].function.name += toolCall.function.name
        }
        if (toolCall.function?.arguments) {
          structuredToolCalls[index].function.arguments +=
            toolCall.function.arguments
        }
      }
    }
  }

  throwIfCancelled(options.signal)
  tokenSink.finish()
  const cleanText = stripDSML(rawText).trim()
  const toolCalls: ToolInvocation[] = []
  const seen = new Set<string>()
  for (const toolCall of structuredToolCalls) {
    if (!toolCall.function.name) continue
    let args: Record<string, string> = {}
    try {
      args = JSON.parse(toolCall.function.arguments) as Record<string, string>
    } catch {
      // Invalid tool arguments are represented as an empty object.
    }
    const key = toolCallKey(toolCall.function.name, args)
    seen.add(key)
    toolCalls.push({
      id: toolCall.id || adapters.createId('call'),
      source: 'structured',
      name: toolCall.function.name,
      args,
    })
  }
  for (const toolCall of parseDSMLToolCalls(rawText)) {
    const key = toolCallKey(toolCall.name, toolCall.args)
    if (seen.has(key)) continue
    seen.add(key)
    toolCalls.push({
      id: adapters.createId('call'),
      source: 'dsml',
      ...toolCall,
    })
  }
  return { visibleText: cleanText, toolCalls }
}

export function stripDSML(text: string): string {
  const toolBlockStart = text.indexOf('<|DSML|tool_calls')
  const withoutToolBlocks = text
    .replace(
      /<\|DSML\|tool_calls[^>]*>[\s\S]*?<\/\|DSML\|tool_calls>/g,
      '',
    )
    .replace(
      /<\|DSML\|invoke[^>]*>[\s\S]*?<\/\|DSML\|invoke>/g,
      '',
    )
  const stableText =
    toolBlockStart >= 0
      ? withoutToolBlocks.slice(0, toolBlockStart)
      : withoutToolBlocks
  return stableText
    .replace(/<\|DSML\|[^>]*\/>/g, '')
    .replace(/<\|DSML\|[^>]*$/, '')
    .replace(/\n{3,}/g, '\n\n')
}

export function parseDSMLToolCalls(
  text: string,
): Array<{ name: string; args: Record<string, string> }> {
  const calls: Array<{ name: string; args: Record<string, string> }> = []
  const invokePattern =
    /<\|DSML\|invoke\s+name="([^"]*)"[^>]*>([\s\S]*?)<\/\|DSML\|invoke>/g
  let invokeMatch: RegExpExecArray | null
  while ((invokeMatch = invokePattern.exec(text)) !== null) {
    const args: Record<string, string> = {}
    const parameterPattern =
      /<\|DSML\|parameter\s+name="([^"]*)"[^>]*>([\s\S]*?)<\/\|DSML\|parameter>/g
    let parameterMatch: RegExpExecArray | null
    while ((parameterMatch = parameterPattern.exec(invokeMatch[2])) !== null) {
      args[parameterMatch[1]] = parameterMatch[2].trim()
    }
    if (invokeMatch[1]) calls.push({ name: invokeMatch[1], args })
  }
  return calls
}

function toModelHistoryMessage(item: HistoryMessage): StreamModelMessage {
  if (item.role === 'system') {
    return { role: 'system', content: item.content }
  }
  if (item.role === 'assistant') {
    return { role: 'assistant', content: item.content }
  }
  return { role: 'user', content: item.content }
}

function createLocalId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function toolCallKey(
  name: string,
  args: Record<string, string>,
): string {
  const sortedArgs = Object.fromEntries(
    Object.entries(args).sort(([left], [right]) =>
      left.localeCompare(right)),
  )
  return `${name}:${JSON.stringify(sortedArgs)}`
}

function handleStreamError(error: unknown, settings: AppSettings): never {
  const details =
    typeof error === 'object' && error !== null
      ? (error as { message?: string; status?: number })
      : {}
  const message = details.message || String(error)
  const status = details.status
  if (status === 401 || /401|Authentication/i.test(message)) {
    throw new Error('API key rejected')
  }
  if (status === 402 || /402|balance/i.test(message)) {
    throw new Error('API balance exhausted')
  }
  if (status === 429 || message.includes('429')) {
    throw new Error('API rate limited')
  }
  if (status === 400 || /400|model/i.test(message)) {
    throw new Error(`Invalid model: ${settings.model}`)
  }
  if (/timeout|ETIMEDOUT|ECONNREFUSED/i.test(message)) {
    throw new Error('API connection failed')
  }
  console.error('[AI] stream failed', error)
  throw new Error('AI generation failed')
}
