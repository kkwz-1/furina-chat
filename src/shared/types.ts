// ===== 消息类型 =====
export interface Message {
  id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  /** How this character turn entered the companion. Missing means legacy text. */
  origin?: 'text' | 'voice' | 'proactive'
  content: string
  timestamp: number
  toolCalls?: ToolCall[]
  isStreaming?: boolean
  finishReason?: 'completed' | 'cancelled' | 'failed'
}

export interface ToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  result?: string
  diff?: string
  exitCode?: number
  durationMs?: number
  status: 'pending' | 'running' | 'done' | 'error'
}

// ===== 表情类型 =====
export type Expression =
  | 'idle'
  | 'talking'
  | 'thinking'
  | 'happy'
  | 'surprised'
  | 'blush'
  | 'confused'

// ===== AI 状态 =====
export type AIStatus = 'idle' | 'sending' | 'streaming' | 'tool_calling' | 'error'

// ===== 设置 =====
export interface AppSettings {
  provider: 'custom' | 'openai' | 'anthropic' | 'google'
  openaiModel: string
  anthropicModel: string
  geminiModel: string
  openaiApiKey?: string
  anthropicApiKey?: string
  geminiApiKey?: string
  companionEnabled: boolean
  apiKey: string
  tavilyApiKey: string
  characterName: string
  model: string
  baseURL: string
  // 向量嵌入（语义记忆）
  embeddingEnabled: boolean
  embeddingModel: string
  embeddingApiKey: string
  embeddingBaseURL: string
  vectorWeight: number
  // 主题
  theme: 'light' | 'dark'
}

export const DEFAULT_SETTINGS: AppSettings = {
  provider: 'custom',
  openaiModel: '',
  anthropicModel: '',
  geminiModel: '',
  openaiApiKey: '',
  anthropicApiKey: '',
  geminiApiKey: '',
  companionEnabled: false,
  apiKey: '',
  tavilyApiKey: '',
  characterName: '芙宁娜',
  model: 'deepseek-v4-pro',
  baseURL: 'https://api.deepseek.com/v1',
  embeddingEnabled: false,
  embeddingModel: 'text-embedding-3-small',
  embeddingApiKey: '',
  embeddingBaseURL: '',
  vectorWeight: 0.7,
  theme: 'dark',
}

// ===== IPC 频道 =====
export const IPC_CHANNELS = {
  WORKSPACE_CHOOSE: 'workspace:choose',
  MODELS_LIST: 'models:list',
  // ConversationRuntime command/snapshot interface
  CONVERSATION_EXECUTE: 'conversation:execute',
  CONVERSATION_SNAPSHOT: 'conversation:snapshot',
  CONVERSATION_UPDATE: 'conversation:update',

  // Renderer -> Main (invoke)
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  SETTINGS_TEST_CONNECTION: 'settings:test-connection',
  HISTORY_LIST: 'history:list',
  MEMORY_LIST: 'memory:list',
  MEMORY_DELETE: 'memory:delete',
  MEMORY_CLEAR: 'memory:clear',

  // Main -> Renderer (send)
  CHAT_TOKEN: 'chat:token',
  CHAT_TOOL_START: 'chat:tool-start',
  CHAT_TOOL_DONE: 'chat:tool-done',
  CHAT_DONE: 'chat:done',
  CHAT_ERROR: 'chat:error',

  // 窗口控制
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_MAXIMIZE: 'window:maximize',
  WINDOW_CLOSE: 'window:close',

  // 桌面精灵
  MASCOT_TOGGLE: 'mascot:show', // 注意：行为是 toggle（显示/隐藏切换）
  MASCOT_DRAG: 'mascot:drag',
  MASCOT_RESIZE: 'mascot:resize',
  MASCOT_INTERACTIVE: 'mascot:interactive',
} as const
