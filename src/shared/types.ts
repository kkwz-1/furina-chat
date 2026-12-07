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

export interface McpServerConfig {
  id: string
  name: string
  command: string
  args: string[]
  enabled: boolean
}

export interface McpServerStatus {
  id: string
  name: string
  ok: boolean
  toolCount: number
  error?: string
}

export interface LocalSkillSummary {
  id: string
  name: string
  description: string
  path: string
}

// ===== 设置 =====
export interface AppSettings {
  provider: 'custom' | 'openai' | 'anthropic' | 'google'
  openaiModel: string
  anthropicModel: string
  geminiModel: string
  openaiApiKey?: string
  anthropicApiKey?: string
  geminiApiKey?: string
  focusMode: boolean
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
  // 自定义模型能力
  customSupportsVision: boolean
  customContextWindow: number
  // HTTP 语音合成（TTS）
  ttsEnabled: boolean
  ttsBaseURL: string
  ttsModel: string
  ttsVoice: string
  ttsApiKey: string
  // HTTP 语音识别（STT）
  sttEnabled: boolean
  sttBaseURL: string
  sttModel: string
  sttApiKey: string
  // 扩展与工作区上下文
  workspaceContextEnabled: boolean
  enabledSkillIds: string[]
  mcpServers: McpServerConfig[]
}

export const DEFAULT_SETTINGS: AppSettings = {
  provider: 'custom',
  openaiModel: '',
  anthropicModel: '',
  geminiModel: '',
  openaiApiKey: '',
  anthropicApiKey: '',
  geminiApiKey: '',
  focusMode: false,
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
  customSupportsVision: false,
  customContextWindow: 128_000,
  ttsEnabled: false,
  ttsBaseURL: '',
  ttsModel: 'tts-1',
  ttsVoice: 'alloy',
  ttsApiKey: '',
  sttEnabled: false,
  sttBaseURL: '',
  sttModel: 'whisper-1',
  sttApiKey: '',
  workspaceContextEnabled: true,
  enabledSkillIds: [],
  mcpServers: [],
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
  MASCOT_OPEN_QUICKBAR: 'mascot:open-quickbar',
  MASCOT_MOUTH_LEVEL: 'mascot:mouth-level',
  MASCOT_STATUS_BUBBLE: 'mascot:status-bubble',

  // 会话文件改动与桌面快照
  SESSION_CHANGES_LIST: 'session:changes-list',
  SESSION_CHANGE_REVERT: 'session:change-revert',
  SNAPSHOT_CAPTURE: 'snapshot:capture',
  SNAPSHOT_CLEAR: 'snapshot:clear',

  // 快捷浮窗
  QUICKBAR_TOGGLE: 'quickbar:toggle',
  QUICKBAR_HIDE: 'quickbar:hide',
  QUICKBAR_OPEN_MAIN: 'quickbar:open-main',

  // 语音通道
  SPEECH_AUDIO_PLAY: 'speech:audio-play',
  SPEECH_AUDIO_RESET: 'speech:audio-reset',
  SPEECH_PLAYBACK_STATE: 'speech:playback-state',
  SPEECH_MOUTH_LEVEL: 'speech:mouth-level',
  SPEECH_TRANSCRIBE: 'speech:transcribe',
  SPEECH_STT_START: 'speech:stt-start',
  SPEECH_STT_STOP: 'speech:stt-stop',
  SPEECH_STT_STATE: 'speech:stt-state',

  // 扩展与本地技能 / MCP
  SKILLS_LIST: 'skills:list',
  MCP_TEST_SERVER: 'mcp:test-server',
} as const
