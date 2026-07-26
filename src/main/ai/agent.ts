import type { MemoryFact } from '../memory'
import { loadSettings } from '../storage/settings'
import { getOrCreateClient } from './client'
import { cleanJsonResponse } from '../utils/text'

// ===== Agent 入口 =====

export interface AgentResult {
  usedAgent: boolean
  finalResponse: string
}

/**
 * Agent 主入口：复杂度感知 → 规划 → 执行 → 综合
 * 如果是简单对话则直接返回 null，由调用方走现有流式流程
 */
export async function runAgent(
  userMessage: string,
  history: Array<{ role: string; content: string }>,
  relevantFacts: MemoryFact[],
  signal: AbortSignal,
): Promise<AgentResult | null> {
  // [1] 复杂度感知
  const complexity = await assessComplexity(userMessage, history, signal)
  if (!complexity.isComplex) {
    return null // 简单对话，走现有流程
  }

  console.log('[Agent] Complex task detected:', complexity.reason)

  // [2] 规划（lazy import 避免循环依赖，planner 稍后实现）
  const { generatePlan } = await import('./planner')
  const plan = await generatePlan(userMessage, relevantFacts, history, signal)

  if (!plan || plan.steps.length === 0) {
    console.warn('[Agent] Planning failed or returned empty steps, falling back')
    return null
  }

  console.log(`[Agent] Plan: ${plan.steps.length} steps → "${plan.goal}"`)

  // [3] 执行（lazy import）
  const { executePlan, synthesizeResponse } = await import('./agent-runner')
  const stepResults = await executePlan(plan, signal)

  // [4] 综合回复
  const finalResponse = await synthesizeResponse(
    userMessage,
    plan,
    stepResults,
    relevantFacts,
    signal,
  )

  return { usedAgent: true, finalResponse }
}

// ===== 复杂度感知 =====

interface ComplexityResult {
  isComplex: boolean
  reason: string
}

/**
 * 轻量 LLM 调用：判断用户问题是否需要多步推理
 * 使用小 max_tokens + 低 temperature，快速决策
 */
async function assessComplexity(
  userMessage: string,
  history: Array<{ role: string; content: string }>,
  signal: AbortSignal,
): Promise<ComplexityResult> {
  const settings = loadSettings()
  const client = getOrCreateClient()

  const recentContext = history
    .filter((m) => m.role === 'user')
    .slice(-3)
    .map((m) => m.content)
    .join('\n')

  const prompt = `你是一个复杂度判断器。分析以下用户消息，判断是否需要"分解为多步子任务并调用搜索工具"来处理。

需要 agent 模式的场景：
- 需要搜索多个不同方面的信息
- 需要对比、分析、综合多个来源
- 需要先查 A，再根据 A 的结果查 B
- 涉及时间跨度大、需要多方验证的问题

不需要 agent 模式的场景：
- 简单的闲聊、问候、情感交流
- 单一事实查询（"今天天气怎么样"）
- 可以用已有知识直接回答的问题
- 不需要搜索的问题

用户消息：${userMessage}

最近对话上下文：
${recentContext || '(无)'}

请只返回一个 JSON 对象，不要其他内容：
{"isComplex": true/false, "reason": "一句话简短判断依据"}`

  try {
    const response = await client.chat.completions.create(
      {
        model: settings.model,
        messages: [
          { role: 'system', content: '你是复杂度判断器。只返回 JSON，不要其他内容。' },
          { role: 'user', content: prompt },
        ],
        temperature: 0.1,
        max_tokens: 120,
      },
      { signal },
    )

    const text = response.choices[0]?.message?.content?.trim() || '{}'
    const json = JSON.parse(cleanJsonResponse(text))

    return {
      isComplex: json.isComplex === true,
      reason: typeof json.reason === 'string' ? json.reason : '',
    }
  } catch (err: any) {
    // 复杂度感知失败 → 保守降级到现有流程
    if (err?.message?.includes('abort') || signal.aborted) {
      throw err
    }
    console.warn('[Agent] Complexity assessment failed, falling back:', err?.message)
    return { isComplex: false, reason: 'assessment failed' }
  }
}
