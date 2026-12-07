import { create } from 'zustand'
import type { AIStatus, Message } from '../../shared/types'
import type {
  ConversationCommandResult,
  ConversationSnapshot,
  ConversationUpdate,
  PublicFailure,
  SessionFileChange,
  SpeechSttState,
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
  isStreaming: boolean

  applyConversationUpdate: (update: ConversationUpdate) => void
  applyConversationResult: (result: ConversationCommandResult) => void
  applyConversationSnapshot: (snapshot: ConversationSnapshot) => void

  focusMode: boolean
  setFocusMode: (value: boolean) => void
  settingsOpen: boolean
  setSettingsOpen: (value: boolean) => void
  memoryViewerOpen: boolean
  setMemoryViewerOpen: (value: boolean) => void
  characterName: string
  setCharacterName: (name: string) => void
  theme: 'light' | 'dark'
  setTheme: (theme: 'light' | 'dark') => void
  ttsEnabled: boolean
  sttEnabled: boolean
  speechSttState: SpeechSttState
  setSpeechSttState: (sttState: SpeechSttState) => void
  sttController: { start: () => void; stop: () => void } | null
  registerSttController: (
    controller: { start: () => void; stop: () => void } | null,
  ) => void
  startStt: () => void
  stopStt: () => void
  toggleStt: () => void
  applySessionChangeRevert: (updatedChange: SessionFileChange) => void
  replaceSessionChanges: (sessionId: string, changes: SessionFileChange[]) => void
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

function synchronizedState(
  conversation: ConversationClientState,
): Partial<ChatState> {
  const snapshot = conversation.snapshot
  return {
    conversation,
    messages: snapshot.messages,
    activeSessionId: snapshot.sessionId,
    failure: snapshot.failure,
    status: statusFor(snapshot),
    isStreaming: snapshot.run !== null,
  }
}

export const useChatStore = create<ChatState>((set, get) => ({
  conversation: createConversationClientState(EMPTY_SNAPSHOT),
  messages: [],
  activeSessionId: '',
  failure: null,
  status: 'idle',
  isStreaming: false,

  applyConversationUpdate: (update) => {
    set((state) => {
      const next = reduceConversationUpdate(state.conversation, update)
      if (next === state.conversation) return state
      return synchronizedState(next)
    })
  },
  applyConversationResult: (result) => {
    set((state) => {
      const next = reduceConversationCommandResult(
        state.conversation,
        result,
      )
      if (next === state.conversation) return state
      return synchronizedState(next)
    })
  },
  applyConversationSnapshot: (snapshot) => {
    get().applyConversationResult({ ok: true, snapshot })
  },

  focusMode: false,
  setFocusMode: (focusMode) => {
    set({ focusMode })
    void window.api.setSettings({ focusMode })
  },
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
  ttsEnabled: false,
  sttEnabled: false,
  speechSttState: { recording: false, transcribing: false, error: null },
  setSpeechSttState: (speechSttState) => set({ speechSttState }),
  sttController: null,
  registerSttController: (sttController) => set({ sttController }),
  startStt: () => {
    const controller = get().sttController
    if (controller) {
      controller.start()
      return
    }
    const apiWithStt = window.api as { startStt?: () => void }
    if (typeof apiWithStt.startStt === 'function') {
      apiWithStt.startStt()
      return
    }
    set({
      speechSttState: {
        recording: false,
        transcribing: false,
        error: '语音输入尚未初始化，请确认已开启 STT 设置。',
      },
    })
  },
  stopStt: () => {
    const controller = get().sttController
    if (controller) {
      controller.stop()
      return
    }
    const apiWithStt = window.api as { stopStt?: () => void }
    if (typeof apiWithStt.stopStt === 'function') {
      apiWithStt.stopStt()
    }
  },
  toggleStt: () => {
    if (get().speechSttState.recording) {
      get().stopStt()
    } else {
      get().startStt()
    }
  },
  applySessionChangeRevert: (updatedChange) => {
    set((state) => {
      const currentSnapshot = state.conversation.snapshot
      if (currentSnapshot.sessionId !== updatedChange.sessionId) return state
      const existing = currentSnapshot.sessionChanges ?? []
      const hasMatch = existing.some((item) => item.id === updatedChange.id)
      const nextChanges = hasMatch
        ? existing.map((item) => (item.id === updatedChange.id ? updatedChange : item))
        : [updatedChange, ...existing]
      return {
        conversation: {
          ...state.conversation,
          snapshot: {
            ...currentSnapshot,
            sessionChanges: nextChanges,
          },
        },
      }
    })
  },
  replaceSessionChanges: (sessionId, changes) => {
    set((state) => {
      const currentSnapshot = state.conversation.snapshot
      if (currentSnapshot.sessionId !== sessionId) return state
      return {
        conversation: {
          ...state.conversation,
          snapshot: {
            ...currentSnapshot,
            sessionChanges: changes,
          },
        },
      }
    })
  },
}))
