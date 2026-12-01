import React from 'react'
import { useChatStore } from '../../store/chatStore'

interface TitleBarProps {
  onToggleSidebar: () => void
}

const TitleBar: React.FC<TitleBarProps> = ({ onToggleSidebar }) => {
  const theme = useChatStore((s) => s.theme)
  const setTheme = useChatStore((s) => s.setTheme)
  const focusMode = useChatStore((s) => s.focusMode)
  const setFocusMode = useChatStore((s) => s.setFocusMode)
  const characterName = useChatStore((s) => s.characterName || '芙宁娜')

  return (
    <div className="drag-region flex items-center justify-between h-9 px-3 bg-surface-50 dark:bg-surface-950 border-b border-surface-200 dark:border-surface-800/50 select-none">
      <div className="flex items-center gap-2">
        <button
          onClick={onToggleSidebar}
          className="no-drag w-7 h-7 flex items-center justify-center rounded-md text-surface-400 dark:text-surface-400 hover:text-surface-700 dark:hover:text-white hover:bg-surface-200 dark:hover:bg-surface-800/50 transition-colors"
          title="对话列表"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <rect x="1" y="2" width="14" height="2" rx="0.5" />
            <rect x="1" y="7" width="14" height="2" rx="0.5" />
            <rect x="1" y="12" width="14" height="2" rx="0.5" />
          </svg>
        </button>
        <span className="text-xs font-medium text-surface-600 dark:text-surface-300">{characterName}</span>
        {focusMode && (
          <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-cyan-500/15 text-cyan-600 dark:text-cyan-400">
            专注
          </span>
        )}
      </div>

      <div className="flex items-center no-drag">
        {/* 专注模式切换 */}
        <button
          type="button"
          aria-pressed={focusMode}
          onClick={() => setFocusMode(!focusMode)}
          className={`mr-1.5 px-2 h-6 flex items-center gap-1 rounded-md text-[11px] font-medium border transition-colors ${
            focusMode
              ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 hover:bg-cyan-500/20'
              : 'border-surface-200 dark:border-surface-800 text-surface-500 dark:text-surface-400 hover:text-surface-700 dark:hover:text-white hover:bg-surface-200 dark:hover:bg-surface-800/50'
          }`}
          title={focusMode ? '专注模式已开启：简洁助手语气；点击切回陪伴模式' : '当前为陪伴模式；点击开启专注模式'}
        >
          {focusMode ? '专注模式' : '陪伴模式'}
        </button>

        {/* 主题切换 */}
        <button
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          className="w-7 h-7 flex items-center justify-center rounded-md text-surface-400 hover:text-amber-500 hover:bg-surface-200 dark:hover:bg-surface-800/50 transition-colors mr-0.5"
          title={theme === 'dark' ? '切换明亮模式' : '切换深色模式'}
        >
          {theme === 'dark' ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="12" cy="12" r="5" />
              <line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" />
              <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
              <line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" />
              <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" />
            </svg>
          )}
        </button>

        <button onClick={() => window.api.minimizeWindow()} className="w-9 h-7 flex items-center justify-center text-surface-400 hover:text-surface-700 dark:hover:text-white hover:bg-surface-200 dark:hover:bg-surface-700/50 rounded transition-colors">
          <svg width="11" height="11" viewBox="0 0 12 12"><rect x="1" y="5.5" width="10" height="1" fill="currentColor" /></svg>
        </button>
        <button onClick={() => window.api.maximizeWindow()} className="w-9 h-7 flex items-center justify-center text-surface-400 hover:text-surface-700 dark:hover:text-white hover:bg-surface-200 dark:hover:bg-surface-700/50 rounded transition-colors">
          <svg width="11" height="11" viewBox="0 0 12 12"><rect x="1.5" y="1.5" width="9" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
        </button>
        <button onClick={() => window.api.closeWindow()} className="w-9 h-7 flex items-center justify-center text-surface-400 hover:text-white hover:bg-red-500/50 rounded transition-colors">
          <svg width="11" height="11" viewBox="0 0 12 12"><path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>
        </button>
      </div>
    </div>
  )
}

export default React.memo(TitleBar)
