import { getAllFacts, markRetrieved } from './store'
import { loadSettings } from '../storage/settings'
import { computeEmbeddings, cosineSimilarity } from './embedding'
import type { MemoryFact } from './types'

/**
 * 检索与当前对话相关的记忆（混合评分：向量 + 关键词）
 *
 * - 嵌入未启用或无任何 fact 有 embedding → 降级到纯关键词模式
 * - 查询向量计算失败 → 降级到纯关键词
 * - 维度不匹配的 fact → 向量分计 0，关键词分仍生效
 */
export async function retrieveRelevantFacts(
  currentMessage: string,
  recentMessages: Array<{ role: string; content: string }>,
  limit: number = 8,
): Promise<MemoryFact[]> {
  const allFacts = getAllFacts()
  if (allFacts.length === 0) return []

  const settings = loadSettings()
  const hasEmbeddings = allFacts.some(
    (f) => f.embedding && f.embedding.length > 0,
  )
  const useVectors = settings.embeddingEnabled && hasEmbeddings

  // 构建查询上下文
  const context = [
    currentMessage,
    ...recentMessages.slice(-5).map((m) => m.content),
  ].join(' ')

  // 提取关键词（始终执行，用于混合评分或降级）
  const keywords = extractKeywords(context)

  // 尝试获取查询向量
  let queryEmbedding: number[] = []
  if (useVectors) {
    const vecs = await computeEmbeddings([context])
    queryEmbedding = vecs[0] || []
  }

  // 裁剪到 [0, 1]，防止手误配置导致评分公式异常（如 5.0 使关键词贡献为负）
  const vectorWeight = Math.max(0, Math.min(1, settings.vectorWeight ?? 0.7))
  const effectiveVectors = useVectors && queryEmbedding.length > 0

  // 评分每条 fact
  const now = Date.now()
  const scored = allFacts.map((fact) => {
    // 原始关键词分
    let rawKeywordScore = 0
    for (const kw of keywords) {
      if (fact.content.includes(kw)) {
        rawKeywordScore += 6
        if (kw.length >= 2 && fact.content.length - kw.length <= 3) {
          rawKeywordScore += 4
        }
      }
      if (
        categoryKeywords[fact.category]?.some(
          (ck) => kw.includes(ck) || ck.includes(kw),
        )
      ) {
        rawKeywordScore += 2
      }
    }

    // 向量分
    let vectorScore = 0
    if (
      effectiveVectors &&
      fact.embedding &&
      fact.embedding.length > 0
    ) {
      vectorScore = cosineSimilarity(queryEmbedding, fact.embedding)
    }

    return { fact, rawKeywordScore, vectorScore }
  })

  // 归一化关键词分到 0-1（跨所有 fact）
  const maxRaw = Math.max(
    ...scored.map((s) => s.rawKeywordScore),
    1,
  )

  const results = scored.map(({ fact, rawKeywordScore, vectorScore }) => {
    const normalizedKeyword = rawKeywordScore / maxRaw

    // 语义分：向量 + 关键词混合（或纯关键词降级）
    const semanticScore = effectiveVectors
      ? vectorWeight * vectorScore +
        (1 - vectorWeight) * normalizedKeyword
      : normalizedKeyword

    // 加分项
    const importanceBonus = fact.importance / 30 // 0.033 ~ 0.33
    const ageDays = (now - fact.createdAt) / (1000 * 60 * 60 * 24)
    const freshnessBonus =
      ageDays < 1 ? 0.15 : ageDays < 7 ? 0.10 : ageDays < 30 ? 0.05 : 0
    const retrieveBonus = Math.min(fact.retrieveCount, 10) / 100 // 0 ~ 0.10

    const finalScore =
      semanticScore + importanceBonus + freshnessBonus + retrieveBonus

    return { fact, score: finalScore }
  })

  // 排序取 top N
  const top = results
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((r) => r.fact)

  if (top.length > 0) {
    markRetrieved(top.map((f) => f.id))
  }

  return top
}

// ===== 关键词提取（与旧版一致） =====

/**
 * 从文本中提取有意义的关键词
 * 采用模式匹配 + 分词片段双重策略
 */
function extractKeywords(text: string): string[] {
  const keywords = new Set<string>()

  // 1. 模式匹配：捕获常见话题领域
  for (const pattern of TOPIC_PATTERNS) {
    const matches = text.match(pattern)
    if (matches) {
      for (const m of matches) keywords.add(m)
    }
  }

  // 2. 从文本片段中提取可能的关键词（2-4字片段）
  const cleaned = text.replace(
    /[，。！？、；：""''（）【】《》\s,.!?;:'"()\[\]{}<>]/g,
    ' ',
  )
  const segments = cleaned.split(/\s+/).filter((s) => s.length >= 2)
  for (const seg of segments) {
    if (STOP_WORDS.has(seg)) continue
    keywords.add(seg)
    if (seg.length >= 3) {
      for (let i = 0; i <= seg.length - 2; i++) {
        const sub = seg.slice(i, i + 2)
        if (!STOP_WORDS.has(sub)) keywords.add(sub)
      }
    }
  }

  return [...keywords]
}

// ===== 常量 =====

const TOPIC_PATTERNS: RegExp[] = [
  /火锅|烧烤|咖啡|奶茶|甜点|蛋糕|巧克力|川菜|粤菜|日料|西餐|啤酒|红酒|白酒|喝茶|做饭|外卖|食堂/g,
  /游戏|电影|音乐|动漫|小说|漫画|综艺|健身|跑步|游泳|篮球|足球|骑行|爬山|旅游/g,
  /程序员|设计师|学生|老师|医生|护士|上班|加班|工作|辞职|面试|跳槽|转行|实习/g,
  /北京|上海|广州|深圳|成都|杭州|武汉|南京|西安|重庆|苏州|东莞|合肥|长沙/g,
  /女朋友|男朋友|老婆|老公|父母|妈妈|爸爸|朋友|同事|兄弟|姐妹|对象|室友/g,
  /开心|难过|焦虑|压力|疲惫|无聊|兴奋|生气|紧张|迷茫|充实|烦躁/g,
]

const categoryKeywords: Record<string, string[]> = {
  identity: ['工作', '职业', '年龄', '名字', '住在', '家乡', '公司', '专业', '学校'],
  preference: ['喜欢', '爱', '讨厌', '最喜欢', '爱好', '兴趣', '吃', '看', '听'],
  habit: ['习惯', '每天', '经常', '一直', '总是', '作息', '规律'],
  relationship: ['朋友', '家人', '女朋友', '男朋友', '对象', '同事', '妈妈', '爸爸'],
  event: ['发生', '经历', '去过', '见过', '那时候', '以前', '上次', '昨天'],
  opinion: ['认为', '看法', '观点', '想法', '感觉', '应该'],
  goal: ['想', '计划', '目标', '梦想', '打算', '准备', '希望', '以后'],
  other: [],
}

const STOP_WORDS = new Set([
  '这个', '那个', '什么', '怎么', '为什么', '可以', '已经', '还是', '或者',
  '因为', '所以', '但是', '不过', '然后', '如果', '虽然', '而且', '就是',
  '的话', '没有', '不是', '知道', '觉得', '可能', '应该', '真的', '一点',
  '有点', '比较', '特别', '非常', '不太', '现在', '之前', '之后', '今天',
  '昨天', '明天', '最近', '一下', '一个', '一种', '这些', '那些', '它们',
  '我们', '你们', '他们', '自己',
])
