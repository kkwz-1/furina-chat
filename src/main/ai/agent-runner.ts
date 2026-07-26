import type { Plan, PlanStep, StepResult } from '../../shared/types'
import type { MemoryFact } from '../memory'
import { loadSettings } from '../storage/settings'
import { getOrCreateClient } from './client'
import { executeWebSearch, executeFetchWebpage } from './function-handlers'
import { broadcast } from '../ipc/broadcast'
import { IPC_CHANNELS } from '../../shared/types'
import { buildSystemPrompt } from './personality'
import { cleanJsonResponse } from '../utils/text'

const MAX_AGENT_ROUNDS = 8
const MAX_RETRIES_PER_STEP = 2
const EVALUATION_MAX_TOKENS = 200

// ===== 执行循环 =====

/**
 * 逐步执行 Plan，每步执行后评估，必要时重试或调整
 */
export async function executePlan(
  plan: Plan,
  signal: AbortSignal,
): Promise<StepResult[]> {
  const results: StepResult[] = []

  for (const step of plan.steps) {
    if (signal.aborted) break
    if (results.length >= MAX_AGENT_ROUNDS) break

    // 检查依赖步骤是否都成功（失败的依赖 → 当前步标记为跳过）
    const failedDeps = (step.dependsOn || []).filter((depId) => {
      const dep = results.find((r) => r.stepId === depId)
      return !dep || !dep.success
    })
    if (failedDeps.length > 0) {
      results.push({
        stepId: step.id,
        success: false,
        result: `前置步骤 ${failedDeps.join(', ')} 未成功，跳过此步`,
        retries: 0,
      })
      continue
    }

    // 无工具的步骤（纯推理/综合）→ 跳过执行
    if (!step.tool) {
      results.push({
        stepId: step.id,
        success: true,
        result: `[内部推理] ${step.description}`,
        retries: 0,
      })
      continue
    }

    // 执行工具（含自纠重试）
    let stepResult = await executeStepWithRetry(step, signal)
    results.push(stepResult)

    // 自纠循环：评估结果质量，不满意则调整查询重试，直到满意或达重试上限
    while (
      stepResult.success &&
      !signal.aborted &&
      stepResult.retries < MAX_RETRIES_PER_STEP
    ) {
      const evaluation = await evaluateStepResult(step, stepResult.result, signal)
      if (evaluation.satisfactory) break
      console.log(
        `[Agent] Step ${step.id} unsatisfactory (${stepResult.retries + 1}/${MAX_RETRIES_PER_STEP}): ${evaluation.reason}. Retrying...`,
      )
      const retryResult = await executeStepWithRetry(
        { ...step, toolQuery: evaluation.suggestedQuery || step.toolQuery },
        signal,
      )
      retryResult.retries = stepResult.retries + 1
      // 替换原结果
      const idx = results.findIndex((r) => r.stepId === step.id)
      if (idx >= 0) results[idx] = retryResult
      stepResult = retryResult
    }
  }

  return results
}

// ===== 单步执行（含广播） =====

async function executeStepWithRetry(
  step: PlanStep,
  signal: AbortSignal,
): Promise<StepResult> {
  const toolName = step.tool!
  const toolParam = step.toolQuery || ''

  broadcast(IPC_CHANNELS.CHAT_TOOL_START, toolName)

  try {
    let result: string | null = null

    switch (toolName) {
      case 'web_search':
        result = await executeWebSearch(toolParam)
        break
      case 'fetch_webpage':
        result = await executeFetchWebpage(toolParam)
        break
      default:
        result = `未知工具: ${toolName}`
    }

    broadcast(IPC_CHANNELS.CHAT_TOOL_DONE, toolName, result || '')

    return {
      stepId: step.id,
      success: result !== null && result.length > 20,
      result: result || '工具未返回有效结果',
      retries: 0,
    }
  } catch (err: any) {
    broadcast(IPC_CHANNELS.CHAT_TOOL_DONE, toolName, `执行失败: ${err?.message || err}`)
    return {
      stepId: step.id,
      success: false,
      result: `工具执行失败: ${err?.message || String(err)}`,
      retries: 0,
    }
  }
}

// ===== 结果评估 =====

interface Evaluation {
  satisfactory: boolean
  reason: string
  suggestedQuery?: string
}

/**
 * 轻量 LLM 调用：评估某步结果是否满足需求
 */
async function evaluateStepResult(
  step: PlanStep,
  result: string,
  signal: AbortSignal,
): Promise<Evaluation> {
  const settings = loadSettings()
  const client = getOrCreateClient()

  // 截断过长的结果
  const truncatedResult = result.length > 2000 ? result.slice(0, 2000) + '...' : result

  const prompt = `评估这个搜索/抓取步骤的结果是否令人满意。

步骤目标：${step.description}
工具：${step.tool}
查询：${step.toolQuery || '(无)'}

结果：
${truncatedResult}

判断标准：
- 结果是否与步骤目标相关？
- 信息是否足够回答该步骤的问题？
- 如果不满意，建议换个什么查询？

只返回 JSON：
{"satisfactory": true/false, "reason": "简短评价", "suggestedQuery": "如果不满意，建议的新查询（否则省略此字段）"}`

  try {
    const response = await client.chat.completions.create(
      {
        model: settings.model,
        messages: [
          { role: 'system', content: '你是结果评估器。只返回 JSON，不要其他内容。' },
          { role: 'user', content: prompt },
        ],
        temperature: 0.1,
        max_tokens: EVALUATION_MAX_TOKENS,
      },
      { signal },
    )

    const text = response.choices[0]?.message?.content?.trim() || '{}'
    const json = JSON.parse(cleanJsonResponse(text))

    return {
      satisfactory: json.satisfactory !== false, // 默认满意（保守）
      reason: typeof json.reason === 'string' ? json.reason : '',
      suggestedQuery:
        typeof json.suggestedQuery === 'string' ? json.suggestedQuery : undefined,
    }
  } catch (err: any) {
    // 评估失败 → 默认满意，不阻塞流程。记录错误以便排查
    console.warn('[Agent] Step evaluation failed, defaulting to satisfactory:', err?.message)
    return { satisfactory: true, reason: 'evaluation skipped (error)' }
  }
}

// ===== 综合回复 =====

/**
 * 最后一步：将所有执行结果综合为芙宁娜风格的最终回复
 * 使用流式输出，让用户看到自然的文字生成过程
 */
export async function synthesizeResponse(
  userMessage: string,
  plan: Plan,
  stepResults: StepResult[],
  relevantFacts: MemoryFact[],
  signal: AbortSignal,
): Promise<string> {
  const settings = loadSettings()
  const client = getOrCreateClient()

  // 构建研究结果上下文
  const researchContext = stepResults
    .map((r) => {
      const step = plan.steps.find((s) => s.id === r.stepId)
      const label = step ? `[步骤${r.stepId}: ${step.description}]` : `[步骤${r.stepId}]`
      return `${label}\n${r.result}`
    })
    .join('\n\n')

  const systemPrompt = buildSystemPrompt(settings, relevantFacts)

  const messages = [
    { role: 'system' as const, content: systemPrompt },
    {
      role: 'system' as const,
      content: `你刚刚完成了一项调查。以下是调查的计划和结果。现在请用你的话把这些信息告诉旅行者。

计划目标：${plan.goal}

调查结果：
${researchContext}

回复要求：
- 用你自己的话综合这些信息——不要念搜索结果
- 自然优雅，像坐在咖啡馆里聊天
- 如果某些步骤没找到预期信息，诚实地说"这部分我没找到特别好的资料"
- 保持你的性格——你是芙宁娜，不是搜索引擎`,
    },
    { role: 'user' as const, content: userMessage },
  ]

  try {
    const stream = await client.chat.completions.create(
      {
        model: settings.model,
        messages,
        stream: true,
        temperature: 0.8,
        max_tokens: 2048,
      },
      { signal },
    )

    let fullText = ''
    for await (const chunk of stream) {
      if (signal.aborted) break
      const delta = chunk.choices?.[0]?.delta?.content
      if (delta) {
        fullText += delta
        broadcast(IPC_CHANNELS.CHAT_TOKEN, delta)
      }
    }

    return fullText
  } catch (err: any) {
    if (err?.message?.includes('abort') || signal.aborted) {
      throw new Error('Cancelled')
    }
    console.error('[Agent] Synthesis failed:', err)
    return '抱歉，整理信息的时候出了点问题……能再试一次吗？'
  }
}
