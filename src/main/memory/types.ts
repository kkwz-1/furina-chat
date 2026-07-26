/** 一条长期记忆 */
export interface MemoryFact {
  id: string
  content: string          // "用户喜欢吃火锅"
  category: MemoryCategory
  importance: number       // 1-10，越高越重要
  createdAt: number
  lastRetrievedAt: number
  retrieveCount: number    // 被检索到的次数
  source: string           // 来源对话片段（用于追溯）
  embedding?: number[]     // 向量嵌入（升级到 v2 后逐渐填充）
}

export type MemoryCategory =
  | 'identity'     // 身份：名字、年龄、职业、所在地
  | 'preference'   // 喜好：食物、音乐、电影、爱好
  | 'habit'        // 习惯：作息、工作方式
  | 'relationship' // 关系：家人、朋友、感情状态
  | 'event'        // 事件：过去发生的重要事情
  | 'opinion'      // 观点：对某事的看法
  | 'goal'         // 目标：想做的事、人生规划
  | 'other'        // 其他

export interface MemoryStore {
  version: 2
  facts: MemoryFact[]
  lastExtractedAt: number
}
