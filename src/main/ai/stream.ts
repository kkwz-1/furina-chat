import OpenAI from 'openai'
import { buildSystemPrompt } from './personality'
import { FUNCTION_DEFINITIONS } from './functions'
import { executeWebSearch, executeOpenWebpage, executeFetchWebpage } from './function-handlers'
import { loadSettings } from '../storage/settings'
import { getOrCreateClient } from './client'
import { broadcast } from '../ipc/broadcast'
import { IPC_CHANNELS } from '../../shared/types'
import type { AppSettings } from '../../shared/types'
import type { MemoryFact } from '../memory'

// ===== 类型 =====

interface ParsedToolCall {
  name: string
  args: Record<string, string>
}

// ===== 状态 =====

let abortController: AbortController | null = null

export function cancelStream(): void {
  if (abortController) {
    abortController.abort()
    abortController = null
  }
}

// ===== 主入口 =====

export async function streamResponse(
  userMessage: string,
  history: Array<{ role: string; content: string; tool_calls?: any[]; tool_call_id?: string }>,
  relevantFacts: MemoryFact[],
  onSentence?: (sentence: string) => void,
): Promise<string> {
  abortController = new AbortController()
  const signal = abortController.signal

  const settings = loadSettings()
  if (!settings.apiKey) throw new Error('请先在设置中配置 API Key')

  const client = getOrCreateClient()
  const systemPrompt = buildSystemPrompt(settings, relevantFacts)

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: 'system', content: systemPrompt },
    ...history.map((h) => {
      const msg: OpenAI.Chat.Completions.ChatCompletionMessageParam = {
        role: h.role as any,
        content: h.content,
      }
      if (h.tool_calls) (msg as any).tool_calls = h.tool_calls
      if (h.tool_call_id) (msg as any).tool_call_id = h.tool_call_id
      return msg
    }),
    { role: 'user', content: userMessage },
  ]

  try {
    return await doStreamLoop(client, messages, settings, signal, onSentence)
  } catch (err: any) {
    if (signal.aborted) throw new Error('Cancelled')
    return handleStreamError(err, settings)
  }
}

// ===== 流式循环 =====

async function doStreamLoop(
  client: OpenAI,
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[],
  settings: AppSettings,
  signal: AbortSignal,
  onSentence?: (sentence: string) => void,
): Promise<string> {
  let allText = ''
  const MAX_ROUNDS = 5

  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (signal.aborted) break

    let visibleText: string
    let toolCalls: ParsedToolCall[]

    try {
      const result = await streamOneRound(client, messages, settings, signal, onSentence)
      visibleText = result.visibleText
      toolCalls = result.toolCalls
    } catch (err: any) {
      if (signal.aborted) break
      // 已有文本 → 保留并退出，不在用户面前报错
      if (allText) {
        console.error('[Stream] Round failed after getting text, keeping existing:', err?.message)
        break
      }
      throw err
    }

    allText += visibleText

    // 工具调用后继续下一轮：如果模型没有新文本且也没有新的工具调用，则终止
    if (toolCalls.length === 0 || signal.aborted) break

    // 有工具调用但有可见文本（如 "让我查一下——"），继续执行工具

    // 执行工具
    let toolResults = ''
    for (const tc of toolCalls) {
      broadcast(IPC_CHANNELS.CHAT_TOOL_START, tc.name)
      const result = await executeTool(tc)
      broadcast(IPC_CHANNELS.CHAT_TOOL_DONE, tc.name, result)
      toolResults += `\n[${tc.name} 结果]\n${result}\n`
    }

    // 工具结果截断：防止上下文溢出导致第二轮 max_tokens 不够用
    const MAX_TOOL_RESULT_CHARS = 3000
    if (toolResults.length > MAX_TOOL_RESULT_CHARS) {
      toolResults = toolResults.slice(0, MAX_TOOL_RESULT_CHARS) + '...(结果太长，已截断)'
    }

    // 添加 assistant 消息（含 tool_calls 元数据）
    const tcForHistory = toolCalls.map((tc) => ({
      id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: 'function' as const,
      function: {
        name: tc.name,
        arguments: JSON.stringify(tc.args),
      },
    }))
    messages.push({
      role: 'assistant' as any,
      content: visibleText || null,
      tool_calls: tcForHistory,
    })
    // 工具结果 + 继续指令
    messages.push({
      role: 'user',
      content: `[查到的内容]${toolResults}\n把这些信息整理一下，用你自己的话告诉旅行者。`,
    })
  }

  return allText
}

async function executeTool(tc: ParsedToolCall): Promise<string> {
  try {
    switch (tc.name) {
      case 'web_search': {
        const query = tc.args.query
        if (!query || typeof query !== 'string') return '搜索参数无效'
        return (await executeWebSearch(query)) || '搜索未返回结果'
      }
      case 'open_webpage': {
        const url = tc.args.url
        if (!url || typeof url !== 'string') return 'URL 参数无效'
        return await executeOpenWebpage(url)
      }
      case 'fetch_webpage': {
        const url = tc.args.url
        if (!url || typeof url !== 'string') return 'URL 参数无效'
        return await executeFetchWebpage(url)
      }
      default:
        return `未知工具: ${tc.name}`
    }
  } catch (e: any) {
    return `工具执行失败: ${e?.message || e}`
  }
}

// ===== 单轮流式 =====

async function streamOneRound(
  client: OpenAI,
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[],
  settings: AppSettings,
  signal: AbortSignal,
  onSentence?: (sentence: string) => void,
): Promise<{ visibleText: string; toolCalls: ParsedToolCall[] }> {
  const stream = await client.chat.completions.create(
    {
      model: settings.model,
      messages,
      stream: true,
      tools: FUNCTION_DEFINITIONS as any,
      temperature: 0.8,
      max_tokens: 2048,
    },
    { signal },
  )

  let rawText = ''
  let sentCleanLength = 0
  let sentenceBuffer = '' // 句子缓冲：累积到。！？\n 时触发 onSentence
  // 标准 OpenAI tool_calls 增量累积
  const structuredToolCalls: Array<{
    id: string
    index: number
    function: { name: string; arguments: string }
  }> = []

  for await (const chunk of stream) {
    if (signal.aborted) break
    const delta = chunk.choices?.[0]?.delta
    if (!delta) continue

    // 文本增量：实时清理 DSML 后发送
    if (delta.content) {
      rawText += delta.content
      const cleanSoFar = stripDSML(rawText)
      if (cleanSoFar.length > sentCleanLength) {
        const newText = cleanSoFar.slice(sentCleanLength)
        sentCleanLength = cleanSoFar.length
        broadcast(IPC_CHANNELS.CHAT_TOKEN, newText)

        // 句子检测：累积文本，匹配完整句子触发 TTS 回调
        if (onSentence) {
          sentenceBuffer += newText
          // 匹配以 。！？— 结尾的完整句子（不含 \n，避免列表/代码块中断句）
          const sentenceRegex = /([^。！？—]*[。！？—])/g
          let lastIdx = 0
          let m
          while ((m = sentenceRegex.exec(sentenceBuffer)) !== null) {
            const sentence = sentenceBuffer.slice(lastIdx, m.index + m[0].length).trim()
            if (sentence) onSentence(sentence)
            lastIdx = m.index + m[0].length
          }
          sentenceBuffer = sentenceBuffer.slice(lastIdx)
        }
      }
    }

    // 标准 OpenAI tool_calls（兼容不使用 DSML 的模型）
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? structuredToolCalls.length
        if (!structuredToolCalls[idx]) {
          structuredToolCalls[idx] = {
            id: tc.id || '',
            index: idx,
            function: { name: '', arguments: '' },
          }
        }
        if (tc.id) structuredToolCalls[idx].id = tc.id
        if (tc.function?.name) structuredToolCalls[idx].function.name += tc.function.name
        if (tc.function?.arguments) structuredToolCalls[idx].function.arguments += tc.function.arguments
      }
    }
  }

  // 流结束：flush 剩余 sentence buffer
  if (onSentence && sentenceBuffer.trim()) {
    onSentence(sentenceBuffer.trim())
    sentenceBuffer = ''
  }

  // 最终清理
  const cleanText = stripDSML(rawText).trim()

  // 解析工具调用：DSML + 标准 OpenAI 格式合并
  const toolCalls = parseDSMLToolCalls(rawText)

  if (structuredToolCalls.length > 0) {
    // 去重：deepseek-v4-pro 可能同时吐出 DSML 块和等价的标准 tool_calls，
    // 不去重会导致同一工具被执行两次（翻倍 Tavily 配额）
    const seen = new Set(toolCalls.map((c) => `${c.name}:${JSON.stringify(c.args)}`))
    for (const tc of structuredToolCalls) {
      if (!tc.function.name) continue
      let args: Record<string, string> = {}
      try { args = JSON.parse(tc.function.arguments) } catch { /* args 保持空对象 */ }
      const key = `${tc.function.name}:${JSON.stringify(args)}`
      if (seen.has(key)) continue
      seen.add(key)
      toolCalls.push({ name: tc.function.name, args })
    }
  }

  return { visibleText: cleanText, toolCalls }
}

// ===== DSML 处理 =====

/**
 * 从文本中剥离 DSML 标签，保留纯文本。
 * 只匹配已知的 DSML 结构，避免误删。
 */
function stripDSML(text: string): string {
  return (
    text
      // 自闭合标签: <|DSML|.../>
      .replace(/<\|DSML\|[^>]*\/>/g, '')
      // 开标签: <|DSML|invoke ...> <|DSML|parameter ...>
      .replace(/<\|DSML\|(invoke|parameter|tool_calls)[^>]*>/g, '')
      // 闭标签: </|DSML|invoke> </|DSML|parameter> </|DSML|tool_calls>
      .replace(/<\/\|DSML\|(invoke|parameter|tool_calls)>/g, '')
      // 末尾未闭合的 DSML 片段：流式过程中标签尚未完整到达，切除避免闪烁
      .replace(/<\|DSML\|[^>]*$/, '')
      // string="true" 属性残留
      .replace(/string="true"/g, '')
      // 多余空行
      .replace(/\n{3,}/g, '\n\n')
  )
}

/**
 * DSML 格式解析：
 * <|DSML|tool_calls>
 *   <|DSML|invoke name="web_search">
 *     <|DSML|parameter name="query">搜索词</|DSML|parameter>
 *   </|DSML|invoke>
 * </|DSML|tool_calls>
 */
function parseDSMLToolCalls(text: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = []

  const invokeRegex =
    /<\|DSML\|invoke\s+name="([^"]*)"[^>]*>([\s\S]*?)<\/\|DSML\|invoke>/g
  let match

  while ((match = invokeRegex.exec(text)) !== null) {
    const name = match[1]
    const body = match[2]
    const args: Record<string, string> = {}

    const paramRegex =
      /<\|DSML\|parameter\s+name="([^"]*)"[^>]*>([^<]*)<\/\|DSML\|parameter>/g
    let pm
    while ((pm = paramRegex.exec(body)) !== null) {
      args[pm[1]] = pm[2]
    }

    if (name) calls.push({ name, args })
  }

  return calls
}

// ===== 错误处理 =====

function handleStreamError(err: any, settings: AppSettings): never {
  const msg = err?.message || String(err)
  const status = err?.status || err?.response?.status

  if (status === 401 || msg.includes('401') || msg.includes('Authentication')) {
    throw new Error('API Key 无效，请在设置中检查')
  }
  if (status === 402 || msg.includes('402') || msg.includes('balance')) {
    throw new Error('API 余额不足')
  }
  if (status === 429 || msg.includes('429')) {
    throw new Error('请求太频繁，请稍后再试')
  }
  if (status === 400 || msg.includes('400') || msg.includes('model')) {
    throw new Error(`模型名称无效："${settings.model}"。请在设置中填写正确的模型 ID`)
  }
  if (
    msg.includes('timeout') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNREFUSED')
  ) {
    throw new Error('连接超时，请检查 API 地址和网络')
  }

  console.error('AI Stream Error:', err)
  throw new Error(`出错了：${msg.slice(0, 120)}`)
}
