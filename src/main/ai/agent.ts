import type { AppSettings } from '../../shared/types'
import type { RuntimeToolUpdate } from '../../shared/conversation'
import type { MemoryFact } from '../memory'
import { getOrCreateClient } from './client'
import { cleanJsonResponse } from '../utils/text'
import {
  ConversationCancelledError,
  isConversationCancelled,
} from '../conversation/runtime'
import type { CharacterState } from '../character'

export interface AgentResult {
  usedAgent: boolean
  finalResponse: string
}

export interface AgentOptions {
  settings: AppSettings
  signal: AbortSignal
  onToken(token: string): void
  onSentence?(sentence: string): void
  onTool?(update: RuntimeToolUpdate): void
  authorizeOpenWebpage?(url: string): Promise<void>
  characterState?: Readonly<CharacterState>
}

export async function runAgent(
  userMessage: string,
  history: Array<{ role: string; content: string }>,
  relevantFacts: MemoryFact[],
  options: AgentOptions,
): Promise<AgentResult | null> {
  const complexity = await assessComplexity(userMessage, history, options)
  if (!complexity.isComplex) return null

  const { generatePlan } = await import('./planner')
  const plan = await generatePlan(
    userMessage,
    relevantFacts,
    history,
    options.signal,
    options.settings,
  )
  if (!plan?.steps.length) return null

  const { executePlan, synthesizeResponse } = await import('./agent-runner')
  const stepResults = await executePlan(plan, options)
  const finalResponse = await synthesizeResponse(
    userMessage,
    plan,
    stepResults,
    relevantFacts,
    options,
  )
  return { usedAgent: true, finalResponse }
}

interface ComplexityResult {
  isComplex: boolean
  reason: string
}

async function assessComplexity(
  userMessage: string,
  history: Array<{ role: string; content: string }>,
  options: AgentOptions,
): Promise<ComplexityResult> {
  const client = getOrCreateClient(options.settings)
  const recentContext = history
    .filter((message) => message.role === 'user')
    .slice(-3)
    .map((message) => message.content)
    .join('\n')
  const prompt = `判断用户消息是否需要分解为多步并搜索多个来源。

用户消息：${userMessage}
最近上下文：
${recentContext || '(无)'}

仅返回 JSON：{"isComplex": true/false, "reason": "简短依据"}`

  try {
    const response = await client.chat.completions.create(
      {
        model: options.settings.model,
        messages: [
          {
            role: 'system',
            content: '你是复杂度判断器。只返回 JSON。',
          },
          { role: 'user', content: prompt },
        ],
        temperature: 0.1,
        max_tokens: 120,
      },
      { signal: options.signal },
    )
    const text = response.choices[0]?.message?.content?.trim() || '{}'
    const parsed = JSON.parse(cleanJsonResponse(text)) as {
      isComplex?: unknown
      reason?: unknown
    }
    return {
      isComplex: parsed.isComplex === true,
      reason: typeof parsed.reason === 'string' ? parsed.reason : '',
    }
  } catch (error) {
    if (options.signal.aborted || isConversationCancelled(error)) {
      throw new ConversationCancelledError()
    }
    return { isComplex: false, reason: 'assessment failed' }
  }
}
