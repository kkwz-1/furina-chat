import React, { useState, useEffect, useCallback } from 'react'
import TitleBar from './components/layout/TitleBar'
import Sidebar from './components/layout/Sidebar'
import ChatWindow from './components/chat/ChatWindow'
import SettingsDialog from './components/settings/SettingsDialog'
import MemoryViewerDialog from './components/memory/MemoryViewerDialog'
import ToolAuthorizationDialog from './components/chat/ToolAuthorizationDialog'
import WebpageAuthorizationDialog from './components/chat/WebpageAuthorizationDialog'
import { useChat } from './hooks/useChat'
import { useSpeechHost } from './hooks/useSpeechHost'
import { useChatStore } from './store/chatStore'
import {
  selectActiveWebpageAuthorization,
} from './store/webpageAuthorization'

const App: React.FC = () => {
  const {
    messages,
    sendMessage,
    cancelMessage,
    isStreaming,
    failure,
  } = useChat()

  const { startStt, stopStt } = useSpeechHost({
    onSttStateChange: (nextState) => {
      useChatStore.getState().setSpeechSttState(nextState)
    },
    onSubmitTranscript: (text) => sendMessage(text, { origin: 'voice' }),
  })

  useEffect(() => {
    useChatStore.getState().registerSttController({
      start: () => {
        void startStt()
      },
      stop: stopStt,
    })
    return () => {
      useChatStore.getState().registerSttController(null)
    }
  }, [startStt, stopStt])

  // 仅订阅渲染所需的状态值；稳定 actions 通过 getState() 获取
  const settingsOpen = useChatStore((s) => s.settingsOpen)
  const memoryViewerOpen = useChatStore((s) => s.memoryViewerOpen)
  const activeSessionId = useChatStore((s) => s.activeSessionId)
  const conversationSnapshot = useChatStore(
    (s) => s.conversation.snapshot,
  )
  const webpageAuthorization = selectActiveWebpageAuthorization(
    conversationSnapshot,
    Date.now(),
  )

  // 初始化主题、专注模式与语音开关
  useEffect(() => {
    const store = useChatStore.getState()
    window.api.getSettings().then((s) => {
      store.setTheme(s.theme || 'dark')
      useChatStore.setState({
        characterName: '芙宁娜',
        focusMode: Boolean(s.focusMode),
        ttsEnabled: Boolean(s.ttsEnabled),
        sttEnabled: Boolean(s.sttEnabled),
      })
    }).catch(() => {
      store.setTheme('dark')
    })
  }, [])

  const [sidebarOpen, setSidebarOpen] = useState(true)
  const handleNewSession = useCallback(async () => {
    const result = await window.api.newSession()
    useChatStore.getState().applyConversationResult(result)
  }, [])

  const handleSelectSession = useCallback(async (id: string) => {
    const result = await window.api.switchSession(id)
    useChatStore.getState().applyConversationResult(result)
  }, [])

  const handleDeleteSession = useCallback(async (id: string) => {
    const result = await window.api.deleteSession(id)
    useChatStore.getState().applyConversationResult(result)
  }, [])

  const handleWebpageAuthorization = useCallback(
    async (requestId: string, allowed: boolean) => {
      const current = useChatStore.getState().conversation.snapshot
      const prompt = selectActiveWebpageAuthorization(current, Date.now())
      if (!prompt || prompt.requestId !== requestId) return
      const result = await window.api.authorizeWebpage(requestId, allowed)
      useChatStore.getState().applyConversationResult(result)
    },
    [],
  )

  const handleToggleSidebar = useCallback(() => setSidebarOpen((v) => !v), [])
  const handleOpenSettings = useCallback(() => useChatStore.getState().setSettingsOpen(true), [])
  const handleCloseSettings = useCallback(() => useChatStore.getState().setSettingsOpen(false), [])
  const handleOpenMemoryViewer = useCallback(() => useChatStore.getState().setMemoryViewerOpen(true), [])
  const handleCloseMemoryViewer = useCallback(() => useChatStore.getState().setMemoryViewerOpen(false), [])

  return (
    <div className="flex flex-col h-screen bg-surface-50 dark:bg-surface-950">
      <TitleBar
        onToggleSidebar={handleToggleSidebar}
      />

      <div className="flex flex-1 overflow-hidden">
        <Sidebar
          isOpen={sidebarOpen}
          onSelectSession={(id) => {
            void handleSelectSession(id)
          }}
          onNewSession={() => {
            void handleNewSession()
          }}
          onDeleteSession={(id) => {
            void handleDeleteSession(id)
          }}
          activeSessionId={activeSessionId}
          onOpenSettings={handleOpenSettings}
          onOpenMemoryViewer={handleOpenMemoryViewer}
        />

        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <ChatWindow
            messages={messages}
            onSend={(text, options) => {
              void sendMessage(text, options)
            }}
            onCancel={() => {
              void cancelMessage()
            }}
            isStreaming={isStreaming}
            failure={failure}
          />
        </div>
      </div>

      <SettingsDialog
        isOpen={settingsOpen}
        onClose={handleCloseSettings}
      />

      <MemoryViewerDialog
        isOpen={memoryViewerOpen}
        onClose={handleCloseMemoryViewer}
      />

      <ToolAuthorizationDialog />
      <WebpageAuthorizationDialog
        prompt={webpageAuthorization}
        onRespond={handleWebpageAuthorization}
      />
    </div>
  )
}

export default App
