import React, { useState, useEffect, useCallback } from 'react'
import TitleBar from './components/layout/TitleBar'
import Sidebar from './components/layout/Sidebar'
import ChatWindow from './components/chat/ChatWindow'
import SettingsDialog from './components/settings/SettingsDialog'
import MemoryViewerDialog from './components/memory/MemoryViewerDialog'
import { useChat } from './hooks/useChat'
import { useChatStore } from './store/chatStore'

const App: React.FC = () => {
  const { messages, sendMessage, cancelMessage, isStreaming } = useChat()

  // 仅订阅渲染所需的状态值；稳定 actions 通过 getState() 获取
  const settingsOpen = useChatStore((s) => s.settingsOpen)
  const memoryViewerOpen = useChatStore((s) => s.memoryViewerOpen)
  const theme = useChatStore((s) => s.theme)

  // 初始化主题与角色名称
  useEffect(() => {
    const store = useChatStore.getState()
    window.api.getSettings().then((s) => {
      store.setTheme(s.theme || 'dark')
      store.setCharacterName(s.characterName || '芙宁娜')
    }).catch(() => {
      store.setTheme('dark')
    })
  }, [])

  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [activeSessionId, setActiveSessionId] = useState('')

  const handleNewSession = useCallback(async () => {
    await window.api.newSession()
    useChatStore.getState().clearMessages()
    setActiveSessionId('')
  }, [])

  const handleSelectSession = useCallback(async (id: string) => {
    const data = await window.api.loadHistory(id)
    if (data) {
      useChatStore.getState().setMessages(data.messages)
      setActiveSessionId(id)
    }
  }, [])

  const handleDeleteSession = useCallback(async (id: string) => {
    await window.api.deleteHistory(id)
    if (id === activeSessionId) {
      await handleNewSession()
    }
  }, [activeSessionId, handleNewSession])

  const handleToggleSidebar = useCallback(() => setSidebarOpen((v) => !v), [])
  const handleCloseSidebar = useCallback(() => setSidebarOpen(false), [])
  const handleOpenSettings = useCallback(() => useChatStore.getState().setSettingsOpen(true), [])
  const handleCloseSettings = useCallback(() => useChatStore.getState().setSettingsOpen(false), [])
  const handleOpenMemoryViewer = useCallback(() => useChatStore.getState().setMemoryViewerOpen(true), [])
  const handleCloseMemoryViewer = useCallback(() => useChatStore.getState().setMemoryViewerOpen(false), [])

  return (
    <div className="flex flex-col h-screen bg-surface-50 dark:bg-surface-950">
      <TitleBar
        onToggleSidebar={handleToggleSidebar}
        onOpenSettings={handleOpenSettings}
      />

      <div className="flex flex-1 overflow-hidden">
        <Sidebar
          isOpen={sidebarOpen}
          onToggle={handleCloseSidebar}
          onSelectSession={handleSelectSession}
          onNewSession={handleNewSession}
          onDeleteSession={handleDeleteSession}
          activeSessionId={activeSessionId}
          onOpenSettings={handleOpenSettings}
          onOpenMemoryViewer={handleOpenMemoryViewer}
        />

        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <ChatWindow
            messages={messages}
            onSend={sendMessage}
            onCancel={cancelMessage}
            isStreaming={isStreaming}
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
    </div>
  )
}

export default App
