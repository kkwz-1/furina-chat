import type {
  AppSettings,
  Plan,
  PlanStep,
  StepResult,
} from '../../shared/types'
import type { RuntimeToolUpdate } from '../../shared/conversation'
import type { MemoryFact } from '../memory'
import { getOrCreateClient } from './client'
import {
  executeFetchWebpage,
  executeOpenWebpage,
  executeWebSearch,
} from './function-handlers'
import { buildSystemPrompt } from './personality'
import { cleanJsonResponse } from '../utils/text'
import { createTokenSink } from './token-sink'
import {
  ConversationCancelledError,
  isConversationCancelled,
} from '../conversation/runtime'
import type { CharacterState } from '../character'

const MAX_AGENT_ROUNDS = 8
const MAX_RETRIES_PER_STEP = 2
const EVALUATION_MAX_TOKENS = 200

export interface AgentExecutionOptions {
  settings: AppSettings
  signal: AbortSignal
  onToken: (token: string) => void
  onSentence?: (sentence: string) => void
  onTool?: (update: RuntimeToolUpdate) => void
  authorizeOpenWebpage?: (url: string) => Promise<void>
  characterState?: Readonly<CharacterState>
}

function throwIfCancelled(signal: AbortSignal): void {
  if (!signal.aborted) return
  throw new ConversationCancelledError()
}

export async function executePlan(
  plan: Plan,
  options: AgentExecutionOptions,
): Promise<StepResult[]> {
  const results: StepResult[] = []
  for (const step of plan.steps) {
    throwIfCancelled(options.signal)
    if (results.length >= MAX_AGENT_ROUNDS) break

    const failedDependencies = (step.dependsOn || []).filter((dependencyId) => {
      const dependency = results.find(
        (result) => result.stepId === dependencyId,
      )
      return !dependency?.success
    })
    if (failedDependencies.length > 0) {
      results.push({
        stepId: step.id,
        success: false,
        result: `前置步骤 ${failedDependencies.join(', ')} 未成功，跳过此步`,
        retries: 0,
      })
      continue
    }
    if (!step.tool) {
      results.push({
        stepId: step.id,
        success: true,
        result: `[内部推理] ${step.description}`,
        retries: 0,
      })
      continue
    }

    let stepResult = await executeStep(step, 0, options)
    results.push(stepResult)
    while (
      stepResult.success
      && stepResult.retries < MAX_RETRIES_PER_STEP
    ) {
      throwIfCancelled(options.signal)
      const evaluation = await evaluateStepResult(step, stepResult.result, options)
      if (evaluation.satisfactory) break
      const retry = stepResult.retries + 1
      stepResult = await executeStep(
        {
          ...step,
          toolQuery: evaluation.suggestedQuery || step.toolQuery,
        },
        retry,
        options,
      )
      const resultIndex = results.findIndex(
        (result) => result.stepId === step.id,
      )
      if (resultIndex >= 0) results[resultIndex] = stepResult
    }
  }
  return results
}

async function executeStep(
  step: PlanStep,
  retry: number,
  options: AgentExecutionOptions,
): Promise<StepResult> {
  const toolName = step.tool!
  const toolArgument = step.toolQuery || ''
  const toolId = `agent_step_${step.id}_${retry}`
  options.onTool?.({
    id: toolId,
    name: toolName,
    arguments: toolName === 'web_search'
      ? { query: toolArgument }
      : { url: toolArgument },
    status: 'running',
  })

  try {
    let result: string | null
    switch (toolName) {
      case 'web_search':
        result = await executeWebSearch(
          toolArgument,
          options.signal,
          options.settings,
        )
        break
      case 'fetch_webpage':
        result = await executeFetchWebpage(toolArgument, options.signal)
        break
      case 'open_webpage': {
        const url = normalizeHttpUrl(toolArgument)
        if (!url || !options.authorizeOpenWebpage) {
          result = '网页访问未获授权'
          break
        }
        await options.authorizeOpenWebpage(url)
        throwIfCancelled(options.signal)
        result = await executeOpenWebpage(url)
        break
      }
      default:
        result = `未知工具: ${String(toolName)}`
    }
    const safeResult = result || '工具未返回有效结果'
    options.onTool?.({
      id: toolId,
      name: toolName,
      result: safeResult,
      status: 'done',
    })
    return {
      stepId: step.id,
      success: Boolean(result && result.length > 20),
      result: safeResult,
      retries: retry,
    }
  } catch (error) {
    if (options.signal.aborted || isConversationCancelled(error)) {
      throw new ConversationCancelledError()
    }
    options.onTool?.({
      id: toolId,
      name: toolName,
      result: '工具执行失败，请稍后重试。',
      status: 'error',
    })
    return {
      stepId: step.id,
      success: false,
      result: '工具执行失败，请稍后重试。',
      retries: retry,
    }
  }
}

interface Evaluation {
  satisfactory: boolean
  reason: string
  suggestedQuery?: string
}

async function evaluateStepResult(
  step: PlanStep,
  result: string,
  options: AgentExecutionOptions,
): Promise<Evaluation> {
  const client = getOrCreateClient(options.settings)
  const truncatedResult =
    result.length > 2_000 ? `${result.slice(0, 2_000)}...` : result
  const prompt = `评估这个搜索或抓取步骤的结果是否令人满意。

步骤目标：${step.description}
工具：${step.tool}
查询：${step.toolQuery || '(无)'}

结果：
${truncatedResult}

只返回 JSON：
{"satisfactory": true/false, "reason": "简短评价", "suggestedQuery": "可选的新查询"}`

  try {
    const response = await client.chat.completions.create(
      {
        model: options.settings.model,
        messages: [
          {
            role: 'system',
            content: '你是结果评估器。只返回 JSON，不要其他内容。',
          },
          { role: 'user', content: prompt },
        ],
        temperature: 0.1,
        max_tokens: EVALUATION_MAX_TOKENS,
      },
      { signal: options.signal },
    )
    const text = response.choices[0]?.message?.content?.trim() || '{}'
    const parsed = JSON.parse(cleanJsonResponse(text)) as {
      satisfactory?: unknown
      reason?: unknown
      suggestedQuery?: unknown
    }
    return {
      satisfactory: parsed.satisfactory !== false,
      reason: typeof parsed.reason === 'string' ? parsed.reason : '',
      suggestedQuery:
        typeof parsed.suggestedQuery === 'string'
          ? parsed.suggestedQuery
          : undefined,
    }
  } catch (error) {
    if (options.signal.aborted || isConversationCancelled(error)) {
      throw new ConversationCancelledError()
    }
    return { satisfactory: true, reason: 'evaluation skipped' }
  }
}

export async function synthesizeResponse(
  userMessage: string,
  plan: Plan,
  stepResults: StepResult[],
  relevantFacts: MemoryFact[],
  options: AgentExecutionOptions,
): Promise<string> {
  const client = getOrCreateClient(options.settings)
  const researchContext = stepResults
    .map((result) => {
      const step = plan.steps.find((candidate) => candidate.id === result.stepId)
      return `[步骤${result.stepId}: ${step?.description || '未知'}]\n${result.result}`
    })
    .join('\n\n')
  const systemPrompt = buildSystemPrompt(
    options.settings,
    relevantFacts,
    options.characterState,
  )
  const tokenSink = createTokenSink({
    onToken: options.onToken,
    onSentence: options.onSentence,
  })

  try {
    const stream = await client.chat.completions.create(
      {
        model: options.settings.model,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'system',
            content: `你刚刚完成了一项调查。请用自己的话回答旅行者。

计划目标：${plan.goal}

调查结果：
${researchContext}

自然、诚实地综合信息；你是芙宁娜，不是搜索引擎。`,
          },
          { role: 'user', content: userMessage },
        ],
        stream: true,
        temperature: 0.8,
        max_tokens: 2_048,
      },
      { signal: options.signal },
    )
    for await (const chunk of stream) {
      throwIfCancelled(options.signal)
      const token = chunk.choices?.[0]?.delta?.content
      if (token) tokenSink.push(token)
    }
    return tokenSink.finish()
  } catch (error) {
    if (options.signal.aborted || isConversationCancelled(error)) {
      throw new ConversationCancelledError()
    }
    if (tokenSink.text) return tokenSink.finish()
    throw new Error('Agent synthesis failed')
  }
}

function normalizeHttpUrl(value: string): string | null {
  try {
    const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`
    const url = new URL(candidate)
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:')
      || url.username
      || url.password
    ) {
      return null
    }
    return url.toString()
  } catch {
    return null
  }
}
