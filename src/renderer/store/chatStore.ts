import { create } from 'zustand'
import type { AIStatus, Expression, Message } from '../../shared/types'
import type {
  ConversationCommandResult,
  ConversationSnapshot,
  ConversationUpdate,
  PublicFailure,
} from '../../shared/conversation'
import {
  createConversationClientState,
  reduceConversationCommandResult,
  reduceConversationUpdate,
  type ConversationClientState,
} from './conversationReducer'

const EMPTY_SNAPSHOT: ConversationSnapshot = {
  revision: -1,
  sessionId: '',
  messages: [],
  run: null,
  failure: null,
  webpageAuthorization: null,
}

interface ChatState {
  conversation: ConversationClientState
  messages: Message[]
  activeSessionId: string
  failure: PublicFailure | null
  status: AIStatus
  expression: Expression
  isStreaming: boolean

  applyConversationUpdate: (update: ConversationUpdate) => void
  applyConversationResult: (result: ConversationCommandResult) => void
  applyConversationSnapshot: (snapshot: ConversationSnapshot) => void
  removeMessage: (id: string) => void
  setExpression: (expression: Expression) => void

  companionEnabled: boolean
  settingsOpen: boolean
  setSettingsOpen: (value: boolean) => void
  memoryViewerOpen: boolean
  setMemoryViewerOpen: (value: boolean) => void
  characterName: string
  setCharacterName: (name: string) => void
  theme: 'light' | 'dark'
  setTheme: (theme: 'light' | 'dark') => void
}

function statusFor(snapshot: ConversationSnapshot): AIStatus {
  if (!snapshot.run) return snapshot.failure ? 'error' : 'idle'
  if (
    snapshot.run.phase === 'tool'
    || snapshot.run.phase === 'authorizing'
  ) {
    return 'tool_calling'
  }
  const assistant = snapshot.messages.find(
    (message) => message.id === snapshot.run?.assistantMessageId,
  )
  return assistant?.content ? 'streaming' : 'sending'
}

function expressionFor(
  previous: ConversationSnapshot,
  next: ConversationSnapshot,
): Expression {
  if (next.run?.phase === 'tool' || next.run?.phase === 'authorizing') {
    return 'thinking'
  }
  if (next.run) {
    const assistant = next.messages.find(
      (message) => message.id === next.run?.assistantMessageId,
    )
    return assistant?.content ? 'talking' : 'thinking'
  }
  if (next.failure) return 'confused'
  if (previous.run && !next.run) {
    const assistant = next.messages.find(
      (message) => message.id === previous.run?.assistantMessageId,
    )
    return assistant?.finishReason === 'completed' ? 'happy' : 'idle'
  }
  return 'idle'
}

function synchronizedState(
  current: ChatState,
  conversation: ConversationClientState,
): Partial<ChatState> {
  const snapshot = conversation.snapshot
  return {
    conversation,
    messages: snapshot.messages,
    activeSessionId: snapshot.sessionId,
    failure: snapshot.failure,
    status: statusFor(snapshot),
    expression: expressionFor(current.conversation.snapshot, snapshot),
    isStreaming: snapshot.run !== null,
  }
}

export const useChatStore = create<ChatState>((set, get) => ({
  conversation: createConversationClientState(EMPTY_SNAPSHOT),
  messages: [],
  activeSessionId: '',
  failure: null,
  status: 'idle',
  expression: 'idle',
  isStreaming: false,

  applyConversationUpdate: (update) => {
    set((state) => {
      const next = reduceConversationUpdate(state.conversation, update)
      if (next === state.conversation) return state
      return synchronizedState(state, next)
    })
  },
  applyConversationResult: (result) => {
    set((state) => {
      const next = reduceConversationCommandResult(
        state.conversation,
        result,
      )
      if (next === state.conversation) return state
      return synchronizedState(state, next)
    })
  },
  applyConversationSnapshot: (snapshot) => {
    get().applyConversationResult({ ok: true, snapshot })
  },
  removeMessage: (id) => {
    void window.api.deleteMessage(id).then((result) => {
      get().applyConversationResult(result)
    })
  },
  setExpression: (expression) => set({ expression }),

  companionEnabled: false,
  settingsOpen: false,
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  memoryViewerOpen: false,
  setMemoryViewerOpen: (memoryViewerOpen) =>
    set({ memoryViewerOpen }),
  characterName: '芙宁娜',
  setCharacterName: (characterName) => {
    set({ characterName })
    void window.api.setSettings({ characterName })
  },
  theme: 'dark',
  setTheme: (theme) => {
    set({ theme })
    document.documentElement.classList.toggle('dark', theme === 'dark')
    void window.api.setSettings({ theme })
  },
}))
