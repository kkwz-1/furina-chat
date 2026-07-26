import { ipcMain, BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import { broadcast } from './broadcast'
import { streamResponse, cancelStream } from '../ai/stream'
import { runAgent } from '../ai/agent'
import { synthesizeSpeech, ensureCharacter } from '../ai/genie-tts'
import { synthesizeSentence, synthesizeStream, stopTTS } from '../ai/gpt-sovits-tts'
import { saveSession } from '../storage/history'
import { loadSettings } from '../storage/settings'
import { retrieveRelevantFacts, extractFacts, getLastExtractedAt } from '../memory'
import type { Message } from '../../shared/types'

// ===== 对话状态 =====

let conversationHistory: Message[] = []
let sessionId: string = generateSessionId()
let messageSeq = 0 // 单调递增，防止同毫秒碰撞
let isSending = false
let agentAbortController: AbortController | null = null
let ttsAbortController: AbortController | null = null

// 逐句 TTS 队列
let sentenceQueue: string[] = []
let ttsProcessing = false
let ttsDoneBroadcasted = false

const MAX_HISTORY_LENGTH = 24
const REANCHOR_INTERVAL = 7

function generateSessionId(): string {
  return `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function generateMessageId(): string {
  messageSeq++
  return `msg_${Date.now()}_${messageSeq}_${Math.random().toString(36).slice(2, 6)}`
}

// ===== 逐句 TTS 队列 Worker =====

async function processTtsQueue(signal: AbortSignal): Promise<void> {
  ttsProcessing = true
  const settings = loadSettings()
  const engine = settings.ttsEngine || 'gpt-sovits'

  // Genie-TTS: 确保角色已加载（ensureCharacter 内部有缓存，重复调用是安全的）
  if (engine === 'genie') {
    try {
      await ensureCharacter(settings)
    } catch (err: any) {
      console.warn('[TTS] ensureCharacter failed:', err?.message)
      ttsProcessing = false
      return
    }
  }

  try {
    while (sentenceQueue.length > 0) {
      if (signal.aborted) break

      const sentence = sentenceQueue.shift()!
      if (!sentence.trim()) continue

      try {
        const wav = engine === 'genie'
          ? await synthesizeSpeech(sentence, settings, signal)
          : await synthesizeSentence(sentence, settings, signal)
        if (signal.aborted) break
        broadcast(
          IPC_CHANNELS.CHAT_AUDIO,
          new Uint8Array(wav.buffer, wav.byteOffset, wav.byteLength),
        )
      } catch (err: any) {
        if (signal.aborted) break
        console.warn('[TTS] Sentence synthesis failed:', err?.message)
      }
    }
  } finally {
    ttsProcessing = false
    if (!signal.aborted && !ttsDoneBroadcasted) {
      ttsDoneBroadcasted = true
      broadcast(IPC_CHANNELS.CHAT_AUDIO_DONE)
    }
  }
}

// ===== IPC 注册 =====

export function registerChatIpc(mainWindow: BrowserWindow): void {
  ipcMain.handle(IPC_CHANNELS.CHAT_SEND, async (_event, text: string) => {
    if (!text || typeof text !== 'string') return
    if (isSending) {
      throw new Error('A response is already streaming')
    }

    const settings = loadSettings()
    if (!settings.apiKey) {
      throw new Error('请先在设置中配置 DeepSeek API Key（点击左下角齿轮图标）')
    }

    isSending = true

    // === 用户消息 ===
    const userMessage: Message = {
      id: generateMessageId(),
      role: 'user',
      content: text.trim(),
      timestamp: Date.now(),
    }
    conversationHistory.push(userMessage)

    // === AI 占位消息 ===
    const assistantMessage: Message = {
      id: generateMessageId(),
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      isStreaming: true,
    }
    conversationHistory.push(assistantMessage)

    // === 记忆检索 ===
    const recentForRetrieval = conversationHistory
      .filter((m) => m.role !== 'system' && !m.isStreaming)
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content }))
    const relevantFacts = await retrieveRelevantFacts(
      text.trim(),
      recentForRetrieval,
      8,
    ).catch((err) => {
      // 清理已推入的用户消息和 AI 占位，避免污染下次对话
      conversationHistory = conversationHistory.filter(
        (m) => m.id !== userMessage.id && m.id !== assistantMessage.id,
      )
      isSending = false
      throw err
    })

    // === Agent 决策与规划（智能判断复杂度） ===
    agentAbortController = new AbortController()
    const agentResult = await runAgent(
      text.trim(),
      recentForRetrieval,
      relevantFacts,
      agentAbortController.signal,
    ).catch((err) => {
      // Agent 失败 → 回退到现有流式流程
      console.warn('[Agent] Agent mode failed, falling back to normal flow:', err?.message)
      return null
    })
    agentAbortController = null

    // === 人设锚点 + 流式对话（try 需覆盖锚点构建，防止同步异常导致 isSending 永久卡住） ===
    try {
    const anchoredText =
      text.trim() +
      '\n\n[用芙宁娜的方式回复——你是枫丹的前水神，一位优雅、戏剧化、真诚的女士。对方是来到枫丹的旅行者，你们是平等的朋友。说话可以带着几分舞台式的优雅，但核心要真诚自然。可以傲娇但不必卑微，可以骄傲但不要傲慢。不要叫任何人"主人"，不要说"无条件服从"。你不是客服，不是助手，你是芙宁娜——枫丹最璀璨的星辰，如今在这座城市里自由地生活着。\n\n重要：你只输出自己说出口的话。不要用括号写旁白、动作描写或心理活动——比如 (轻笑) (摇头) (端起茶杯) 这些都不要。你的情绪通过文字本身传达，不需要括号标注。]'

    // === 周期性重锚 ===
    const userTurnCount = conversationHistory.filter(
      (m) => m.role === 'user',
    ).length
    let reanchorMessage: string | null = null
    if (userTurnCount > 0 && userTurnCount % REANCHOR_INTERVAL === 0) {
      reanchorMessage = `[你是芙宁娜——枫丹的前任水神，在欧庇克莱歌剧院的高座上坐了五百年。你曾在预言与真相之间走钢丝，用无人知晓的牺牲拯救了你的国家和人民。如今你卸下神职，自由地生活在枫丹。对方是一位旅行者，与你萍水相逢却成为了你的朋友。你们平等相待，无主无从。说话优雅但不做作，带一点舞台的戏剧感但发自内心——像坐在咖啡馆靠窗的位置给别人讲一个只有五百年寿命的人才讲得出的故事。你不是客服，不是助手，不是任何人的下属。你是芙宁娜——爱茶、爱甜点、爱歌剧、爱一切美好事物的人。\n\n只输出你说出口的话，不要用括号写旁白或动作描写。]`
    }

    // === 构建历史（限制长度） ===
    const rawHistory = conversationHistory
      .filter((m) => m.role !== 'system' && m.id !== assistantMessage.id)
      .slice(-MAX_HISTORY_LENGTH)
      .map((m) => ({
        role: m.role as 'user' | 'assistant' | 'tool',
        content: m.content,
        tool_calls: m.toolCalls?.map((tc) => ({
          id: tc.id,
          type: 'function' as const,
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        })),
        tool_call_id: undefined as string | undefined,
      }))

    const historyForAI = reanchorMessage
      ? [{ role: 'system' as const, content: reanchorMessage }, ...rawHistory]
      : rawHistory

    let fullResponse: string
      const currentSettings = loadSettings()
      const engine = currentSettings.ttsEngine || 'gpt-sovits'
      const ttsOn = currentSettings.ttsEnabled
      const isGptSovits = ttsOn && engine === 'gpt-sovits'
      const isGenie = ttsOn && engine === 'genie'

      if (isGenie) {
        ttsAbortController = new AbortController()
        ttsDoneBroadcasted = false
        sentenceQueue = []
        ttsProcessing = false
      }

      if (agentResult?.usedAgent) {
        fullResponse = agentResult.finalResponse
      } else if (isGenie) {
        // Genie-TTS: 客户端分句 + 逐句合成
        fullResponse = await streamResponse(
          anchoredText, historyForAI, relevantFacts,
          (sentence) => {
            if (ttsAbortController?.signal.aborted) return
            sentenceQueue.push(sentence)
            if (!ttsProcessing) processTtsQueue(ttsAbortController!.signal)
          },
        )
      } else {
        // GPT-SoVITS / 无 TTS: 正常流式，不检测句子
        fullResponse = await streamResponse(anchoredText, historyForAI, relevantFacts)
      }

      assistantMessage.content = fullResponse

      saveSession(
        sessionId,
        getConversationTitle(conversationHistory),
        conversationHistory.filter((m) => !m.isStreaming),
      )

      const finishChat = () => {
        assistantMessage.isStreaming = false
        broadcast(IPC_CHANNELS.CHAT_DONE)
      }

      // === TTS 语音合成 ===
      const doStreamingTTS = (engineLabel: string, streamFn: typeof synthesizeStream) => {
        finishChat()
        ttsAbortController = new AbortController()
        const ttsSignal = ttsAbortController.signal
        ;(async () => {
          try {
            for await (const wav of streamFn(fullResponse, currentSettings, ttsSignal)) {
              if (ttsSignal.aborted) break
              broadcast(IPC_CHANNELS.CHAT_AUDIO, new Uint8Array(wav.buffer, wav.byteOffset, wav.byteLength))
            }
          } catch (err: any) {
            if (!ttsSignal.aborted) console.warn(`[TTS] ${engineLabel} failed:`, err?.message)
          } finally {
            if (!ttsSignal.aborted) broadcast(IPC_CHANNELS.CHAT_AUDIO_DONE)
            ttsAbortController = null
          }
        })()
      }

      if (isGptSovits && fullResponse.trim()) {
        doStreamingTTS('GPT-SoVITS', synthesizeStream)
      } else if (isGenie) {
        // Genie-TTS: LLM 结束立即 CHAT_DONE，队列已在 onSentence 中启动
        finishChat()
      } else if (ttsOn && fullResponse.trim()) {
        // 降级：一次性 Genie-TTS
        ttsAbortController = new AbortController()
        const ttsSignal = ttsAbortController.signal
        ensureCharacter(currentSettings)
          .then(() => synthesizeSpeech(fullResponse, currentSettings, ttsSignal))
          .then((wav) => {
            if (ttsSignal.aborted) return
            broadcast(IPC_CHANNELS.CHAT_AUDIO, new Uint8Array(wav.buffer, wav.byteOffset, wav.byteLength))
            broadcast(IPC_CHANNELS.CHAT_AUDIO_DONE)
            finishChat()
          })
          .catch((err) => {
            if (ttsSignal.aborted) return
            console.warn('[TTS] Failed:', err?.message)
            finishChat()
          })
          .finally(() => { ttsAbortController = null })
      } else {
        finishChat()
      }

      // 异步提取记忆
      triggerMemoryExtraction()
    } catch (err: any) {
      if (err?.message === 'Cancelled') {
        // 用户取消：保留已有内容
        assistantMessage.content =
          assistantMessage.content || '(已取消)'
        assistantMessage.isStreaming = false
        broadcast(IPC_CHANNELS.CHAT_DONE)
      } else {
        // 错误：清除不完整的 AI 消息，避免污染下次对话
        conversationHistory = conversationHistory.filter(
          (m) => m.id !== assistantMessage.id,
        )
        console.error('Chat error:', err)
        const errorMsg = err?.message || String(err)
        broadcast(IPC_CHANNELS.CHAT_ERROR, errorMsg)
      }
    }
    isSending = false
  })

  ipcMain.on(IPC_CHANNELS.CHAT_CANCEL, () => {
    cancelStream()
    sentenceQueue = []
    if (ttsAbortController) {
      ttsAbortController.abort()
      ttsAbortController = null
    }
    stopTTS().catch(() => {})
    if (agentAbortController) {
      agentAbortController.abort()
      agentAbortController = null
    }
  })

  ipcMain.handle(IPC_CHANNELS.CHAT_NEW_SESSION, () => {
    newSession()
  })

  ipcMain.handle(
    IPC_CHANNELS.CHAT_DELETE_MESSAGE,
    (_event, messageId: string, role?: string, content?: string) => {
      // 找到第一条匹配的消息删除（避免相同文本被批量误删）
      const idx = conversationHistory.findIndex((m) => {
        // 主进程 ID 精确匹配
        if (m.id === messageId) return true
        // 降级：渲染进程的乐观 ID 与主进程 ID 不同，用 content + role 匹配
        if (role && content && m.role === role && m.content === content) return true
        return false
      })
      if (idx >= 0) {
        conversationHistory.splice(idx, 1)
        saveSession(
          sessionId,
          getConversationTitle(conversationHistory),
          conversationHistory,
        )
      }
    },
  )
}

// ===== 记忆提取触发 =====

function triggerMemoryExtraction(): void {
  const now = Date.now()
  const lastExtracted = getLastExtractedAt()

  // 取最近已完成的消息（排除流式占位）
  const completedMessages = conversationHistory
    .filter((m) => !m.isStreaming)
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content }))

  const userTurnCount = completedMessages.filter(
    (m) => m.role === 'user',
  ).length
  const timeSinceLastExtract = now - lastExtracted

  if (userTurnCount >= 5 && timeSinceLastExtract > 2 * 60 * 1000) {
    extractFacts(completedMessages)
      .then((facts) => {
        if (facts.length > 0) {
          console.log(`[Memory] Extracted ${facts.length} new facts`)
        }
      })
      .catch((err) =>
        console.error('[Memory] Extraction error:', err),
      )
  }
}

// ===== 公共 API =====

export function getConversationHistory(): Message[] {
  return conversationHistory
}

export function setConversationHistory(messages: Message[]): void {
  conversationHistory = messages
  messageSeq = messages.length
}

export function setConversationSession(nextSessionId: string, messages: Message[]): void {
  sessionId = nextSessionId
  setConversationHistory(messages)
}

export function getSessionId(): string {
  return sessionId
}

export function newSession(): void {
  sessionId = generateSessionId()
  conversationHistory = []
  messageSeq = 0
}

// ===== 工具函数 =====

function getConversationTitle(messages: Message[]): string {
  const firstUserMsg = messages.find((m) => m.role === 'user')
  if (firstUserMsg) {
    const text = firstUserMsg.content
    return text.length > 30 ? text.slice(0, 30) + '...' : text
  }
  return '新对话'
}
