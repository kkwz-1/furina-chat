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
  // TTS 语音合成
  ttsEnabled: boolean
  ttsEngine: 'gpt-sovits' | 'genie'  // TTS 引擎
  // GPT-SoVITS
  gptSovitsWorkPath: string  // GPT-SoVITS 整合包根目录
  gptModelPath: string       // GPT 权重 .ckpt
  sovitsModelPath: string    // SoVITS 权重 .pth
  textLang: string           // 合成文本语言
  // Genie-TTS ONNX
  genieTtsWorkPath: string
  onnxModelDir: string
  // 通用
  refAudioPath: string
  promptText: string
  promptLang: string
  speedFactor: number
  // Realtime local voice pipeline
  voicePythonPath: string
  voiceModelPath: string
  voiceDevice: 'auto' | 'cpu' | 'cuda'
  voiceComputeType: 'auto' | 'int8' | 'int8_float16' | 'float16'
  voiceLanguage: string
  voiceProactivityEnabled: boolean
  voiceDoNotDisturb: boolean
  voiceQuietHoursStart: number
  voiceQuietHoursEnd: number
  voiceSilenceMinutes: number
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
  ttsEnabled: false,            // 默认关闭，用户按需开启
  ttsEngine: 'gpt-sovits',
  gptSovitsWorkPath: '',        // 由用户自行配置
  gptModelPath: '',             // 由用户自行配置
  sovitsModelPath: '',          // 由用户自行配置
  textLang: 'zh',
  genieTtsWorkPath: '',         // 留空则使用系统 Python
  onnxModelDir: '',             // 由用户自行配置外置 ONNX 模型目录
  refAudioPath: '',             // 留空则自动使用内置参考音频
  promptText: '',               // 由用户自行填写
  promptLang: 'zh',
  speedFactor: 1.0,
  voicePythonPath: '',
  voiceModelPath: '',
  voiceDevice: 'auto',
  voiceComputeType: 'auto',
  voiceLanguage: 'zh',
  voiceProactivityEnabled: false,
  voiceDoNotDisturb: false,
  voiceQuietHoursStart: 23,
  voiceQuietHoursEnd: 8,
  voiceSilenceMinutes: 10,
}

// ===== Agent 规划 =====

export interface PlanStep {
  id: number
  description: string
  tool?: 'web_search' | 'fetch_webpage' | 'open_webpage' | null
  toolQuery?: string
  dependsOn?: number[]
}

export interface Plan {
  goal: string
  steps: PlanStep[]
  expectedOutcome: string
}

export interface StepResult {
  stepId: number
  success: boolean
  result: string
  retries: number
}

// ===== IPC 频道 =====
export const IPC_CHANNELS = {
  WORKSPACE_CHOOSE: 'workspace:choose',
  MODELS_LIST: 'models:list',
  // ConversationRuntime command/snapshot interface
  CONVERSATION_EXECUTE: 'conversation:execute',
  CONVERSATION_SNAPSHOT: 'conversation:snapshot',
  CONVERSATION_UPDATE: 'conversation:update',
  COMPANION_EXECUTE: 'companion:execute',
  COMPANION_SNAPSHOT: 'companion:snapshot',
  COMPANION_UPDATE: 'companion:update',
  VOICE_AUDIO_PORT: 'voice:audio-port',

  // Renderer -> Main (invoke)
  CHAT_SEND: 'chat:send',
  CHAT_CANCEL: 'chat:cancel',
  CHAT_DELETE_MESSAGE: 'chat:delete-message',
  CHAT_NEW_SESSION: 'chat:new-session',
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  SETTINGS_TEST_CONNECTION: 'settings:test-connection',
  VOICE_ENVIRONMENT_PROBE: 'voice:environment-probe',
  VOICE_DIAGNOSTICS_GET: 'voice:diagnostics-get',
  HISTORY_LIST: 'history:list',
  HISTORY_LOAD: 'history:load',
  HISTORY_DELETE: 'history:delete',
  MEMORY_LIST: 'memory:list',
  MEMORY_DELETE: 'memory:delete',
  MEMORY_CLEAR: 'memory:clear',

  // Main -> Renderer (send)
  CHAT_TOKEN: 'chat:token',
  CHAT_TOOL_START: 'chat:tool-start',
  CHAT_TOOL_DONE: 'chat:tool-done',
  CHAT_DONE: 'chat:done',
  CHAT_ERROR: 'chat:error',

  // TTS 音频
  CHAT_AUDIO: 'chat:audio',
  CHAT_AUDIO_DONE: 'chat:audio-done',
  CHAT_AUDIO_RESET: 'chat:audio-reset',

  // 窗口控制
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_MAXIMIZE: 'window:maximize',
  WINDOW_CLOSE: 'window:close',

  // 桌面精灵
  MASCOT_CLOSE: 'mascot:close',
  MASCOT_HIDE: 'mascot:hide',
  MASCOT_TOGGLE: 'mascot:show', // 注意：行为是 toggle（显示/隐藏切换）
  MASCOT_DRAG: 'mascot:drag',
  MASCOT_RESIZE: 'mascot:resize',
  MASCOT_INTERACTIVE: 'mascot:interactive',
} as const
