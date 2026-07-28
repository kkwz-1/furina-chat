import type { MemoryFact } from '../memory'
import type { AppSettings, Plan, PlanStep } from '../../shared/types'
import { getOrCreateClient } from './client'
import { cleanJsonResponse } from '../utils/text'
import {
  ConversationCancelledError,
  isConversationCancelled,
} from '../conversation/runtime'

/**
 * 规划引擎：将用户问题分解为结构化的可执行子任务
 *
 * LLM 调用返回 JSON Plan，包含：
 * - goal: 最终目标的一句话描述
 * - steps: 子任务序列（每个步骤可指定工具和参数）
 * - expectedOutcome: 预期最终答案的形态
 */
export async function generatePlan(
  userMessage: string,
  relevantFacts: MemoryFact[],
  history: Array<{ role: string; content: string }>,
  signal: AbortSignal,
  settings: AppSettings,
): Promise<Plan | null> {
  const client = getOrCreateClient(settings)

  const recentHistory = history
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-4)
    .map((m) => `${m.role === 'user' ? '旅行者' : '芙宁娜'}: ${m.content}`)
    .join('\n')

  const memoryContext =
    relevantFacts.length > 0
      ? `\n关于旅行者的已知信息：\n${relevantFacts.map((f) => `- ${f.content}`).join('\n')}`
      : ''

  const prompt = `你是芙宁娜的内心规划师。旅行者提出了一个问题，你需要将它拆解为可执行的子任务。

可用工具：
- web_search(query) — 搜索网络信息（Tavily AI 搜索）
- fetch_webpage(url) — 抓取网页原文
- open_webpage(url) — 在浏览器中打开网页

规划原则：
- 每个步骤应该独立、具体、可验证
- 需要搜索时给出精确的搜索词（中文，包含关键术语和时间限定）
- 如果某步骤依赖前面步骤的结果，标明依赖关系
- 不需要工具的步骤（纯推理、总结、对比）tool 设为 null
- 步骤数 2-6 个，不要过度拆分
- 如果问题本身很简单（单一事实查询、纯闲聊），返回空 steps 数组

${memoryContext}

最近对话：
${recentHistory || '(新对话)'}

旅行者的问题：${userMessage}

请只返回一个 JSON 对象（不要 markdown 代码块），格式如下：
{
  "goal": "最终目标的一句话描述",
  "steps": [
    {
      "id": 1,
      "description": "这一步做什么",
      "tool": "web_search",
      "toolQuery": "精确的搜索词",
      "dependsOn": []
    }
  ],
  "expectedOutcome": "预期的最终答案形态"
}

注意：
- tool 必须从可用工具列表中选择，或为 null
- toolQuery 仅在 tool 不为 null 时需要
- dependsOn 是整数数组，如 [1, 2]，表示依赖前面步骤的结果
- 如果问题不需要分解，steps 返回空数组 []`

  try {
    const response = await client.chat.completions.create(
      {
        model: settings.model,
        messages: [
          {
            role: 'system',
            content: '你是芙宁娜的规划师——冷静、理性、有条不紊。只返回 JSON，不要其他内容。',
          },
          { role: 'user', content: prompt },
        ],
        temperature: 0.3,
        max_tokens: 800,
      },
      { signal },
    )

    const text = response.choices[0]?.message?.content?.trim() || '{}'
    const parsed: unknown = JSON.parse(cleanJsonResponse(text))
    const raw = isRecord(parsed) ? parsed : {}
    const rawSteps = Array.isArray(raw.steps) ? raw.steps : []

    // 验证并规范化
    const steps: PlanStep[] = rawSteps
      .filter(isRawPlanStep)
      .map((step, idx) => ({
        id: typeof step.id === 'number' ? step.id : idx + 1,
        description: step.description.slice(0, 120),
        tool: isPlanTool(step.tool) ? step.tool : null,
        toolQuery:
          isPlanTool(step.tool) && typeof step.toolQuery === 'string'
            ? step.toolQuery.slice(0, 200)
            : undefined,
        dependsOn:
          Array.isArray(step.dependsOn)
            ? step.dependsOn.filter(
                (dependency): dependency is number =>
                  typeof dependency === 'number',
              )
            : [],
      }))

    return {
      goal: typeof raw.goal === 'string' ? raw.goal : '回答旅行者的问题',
      steps,
      expectedOutcome:
        typeof raw.expectedOutcome === 'string'
          ? raw.expectedOutcome
          : '一个完整、优雅的回答',
    }
  } catch (err: unknown) {
    if (signal.aborted || isConversationCancelled(err)) {
      throw new ConversationCancelledError()
    }
    // JSON 解析失败或其他错误 → 降级
    if (err instanceof SyntaxError) {
      console.warn('[Planner] JSON parse failed, model may have returned non-JSON')
    } else {
      console.warn(
        '[Planner] Plan generation failed:',
        err instanceof Error ? err.message : 'unknown error',
      )
    }
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isRawPlanStep(
  value: unknown,
): value is Record<string, unknown> & { description: string } {
  return (
    isRecord(value)
    && typeof value.description === 'string'
    && value.description.length > 0
  )
}

function isPlanTool(value: unknown): value is NonNullable<PlanStep['tool']> {
  return (
    value === 'web_search'
    || value === 'fetch_webpage'
    || value === 'open_webpage'
  )
}
