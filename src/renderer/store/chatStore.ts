import { create } from 'zustand'
import type { Message, AIStatus, Expression } from '../../shared/types'

interface ChatState {
  // 消息
  messages: Message[]
  addMessage: (msg: Message) => void
  setMessages: (msgs: Message[]) => void // 批量设置（切换会话时使用）
  appendToLastMessage: (token: string) => void
  finishLastMessage: () => void

  // 状态
  status: AIStatus
  setStatus: (status: AIStatus) => void

  // 表情
  expression: Expression
  setExpression: (expr: Expression) => void

  // UI
  isStreaming: boolean
  setIsStreaming: (v: boolean) => void

  // 设置对话框
  settingsOpen: boolean
  setSettingsOpen: (v: boolean) => void

  // 记忆查看器
  memoryViewerOpen: boolean
  setMemoryViewerOpen: (v: boolean) => void

  // 角色名称
  characterName: string
  setCharacterName: (name: string) => void

  // 主题
  theme: 'light' | 'dark'
  setTheme: (t: 'light' | 'dark') => void

  // 删除 & 清空
  removeMessage: (id: string) => void
  clearMessages: () => void
}

export const useChatStore = create<ChatState>((set) => ({
  messages: [],
  status: 'idle',
  expression: 'idle',
  isStreaming: false,
  settingsOpen: false,
  memoryViewerOpen: false,
  characterName: '芙宁娜',

  // === 消息操作 ===

  addMessage: (msg) =>
    set((state) => ({
      messages: [...state.messages, msg],
    })),

  setMessages: (msgs) => set({ messages: msgs }),

  appendToLastMessage: (token) =>
    set((state) => {
      const msgs = state.messages
      const last = msgs[msgs.length - 1]
      if (!last || last.role !== 'assistant') return state
      return {
        messages: [
          ...msgs.slice(0, -1),
          { ...last, content: last.content + token },
        ],
      }
    }),

  finishLastMessage: () =>
    set((state) => {
      const msgs = state.messages
      const last = msgs[msgs.length - 1]
      if (!last || last.role !== 'assistant') return state
      return {
        messages: [
          ...msgs.slice(0, -1),
          { ...last, isStreaming: false },
        ],
      }
    }),

  // === 状态 ===

  setStatus: (status) => set({ status }),
  setExpression: (expression) => set({ expression }),
  setIsStreaming: (v) => set({ isStreaming: v }),
  setSettingsOpen: (v) => set({ settingsOpen: v }),
  setMemoryViewerOpen: (v) => set({ memoryViewerOpen: v }),
  setCharacterName: (name) => {
    set({ characterName: name })
    window.api.setSettings({ characterName: name }).catch(() => {})
  },

  theme: 'dark',
  setTheme: (theme) => {
    set({ theme })
    document.documentElement.classList.toggle('dark', theme === 'dark')
    // 持久化
    window.api.setSettings({ theme }).catch(() => {})
  },

  // === 删除 & 清空 ===

  removeMessage: (id) =>
    set((state) => ({
      messages: state.messages.filter((m) => m.id !== id),
    })),

  clearMessages: () =>
    set({ messages: [], status: 'idle', expression: 'idle' }),
}))
