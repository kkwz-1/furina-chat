import React, { useState, useEffect } from 'react'
import { useChatStore } from '../../store/chatStore'

interface MemoryItem {
  id: string; kind: 'user_fact' | 'shared_episode'; content: string; category: string; importance: number
  createdAt: number; lastRetrievedAt: number; retrieveCount: number
  source: string; embedding?: number[]
}

interface Props { isOpen: boolean; onClose: () => void }

const CATEGORY_LABELS: Record<string, string> = {
  identity: '身份', preference: '喜好', habit: '习惯', relationship: '关系',
  event: '事件', opinion: '观点', goal: '目标', other: '其他',
}

const CATEGORY_COLORS: Record<string, string> = {
  identity: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20',
  preference: 'bg-pink-500/10 text-pink-600 dark:text-pink-400 border-pink-500/20',
  habit: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
  relationship: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20',
  event: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
  opinion: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20',
  goal: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20',
  other: 'bg-surface-500/10 text-surface-500 dark:text-surface-400 border-surface-500/20',
}

const MemoryViewerDialog: React.FC<Props> = ({ isOpen, onClose }) => {
  const [facts, setFacts] = useState<MemoryItem[]>([])
  const [deleting, setDeleting] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState<string | null>(null)
  const characterName = useChatStore((s) => s.characterName)

  useEffect(() => {
    if (isOpen) {
      void window.api.getAllFacts().then((list) => {
        setFacts(list.sort((a, b) => b.createdAt - a.createdAt))
      })
    }
  }, [isOpen])

  const handleDelete = async (id: string) => {
    setDeleting((d) => new Set(d).add(id))
    try {
      await window.api.deleteFact(id)
      setFacts((f) => f.filter((x) => x.id !== id))
    } catch { /* ignore */ }
    finally {
      setDeleting((d) => { const next = new Set(d); next.delete(id); return next })
    }
  }

  const handleClearAll = async () => {
    if (!window.confirm('确定清空全部长期记忆？此操作无法撤销。')) return
    await window.api.clearAllFacts()
    setFacts([])
  }

  if (!isOpen) return null

  const hasEmbeddings = facts.some((f) => f.embedding && f.embedding.length > 0)

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/30 dark:bg-black/60 backdrop-blur-sm">
      <div className="no-drag relative w-[480px] max-h-[85vh] bg-white dark:bg-surface-900 border border-surface-200 dark:border-surface-700/50 rounded-2xl shadow-xl dark:shadow-2xl animate-slide-up flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-surface-200 dark:border-surface-700/50">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-medium text-surface-900 dark:text-white">记忆管理</h3>
            <span className="text-[11px] text-surface-400 dark:text-surface-500">{facts.length} 条</span>
          </div>
          <button
            onClick={onClose}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-surface-400 dark:text-surface-400 hover:text-surface-700 dark:hover:text-white hover:bg-surface-100 dark:hover:bg-surface-700/50 transition-colors"
          >✕</button>
        </div>

        {/* Body */}
        <div className="px-5 py-3 space-y-2 overflow-y-auto flex-1">
          {facts.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 select-none">
              <span className="text-3xl mb-3">🧠</span>
              <p className="text-sm text-surface-400 dark:text-surface-400 mb-1">还没有记忆</p>
              <p className="text-xs text-surface-400 dark:text-surface-600">跟{characterName}多聊聊天，她会记住关于你的事</p>
            </div>
          ) : (
            facts.map((fact) => (
              <div
                key={fact.id}
                className="group flex items-start gap-3 px-3 py-2.5 rounded-xl bg-surface-50 dark:bg-surface-800/40 border border-surface-200 dark:border-surface-700/30 hover:border-surface-300 dark:hover:border-surface-600/40 transition-colors"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-[13px] text-surface-800 dark:text-surface-200 font-medium truncate">{fact.content}</span>
                    {fact.embedding && fact.embedding.length > 0 && (
                      <span className="flex-shrink-0 text-[10px] text-amber-500/70" title="已向量化">🔗</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${
                      fact.kind === 'shared_episode'
                        ? 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20'
                        : 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20'
                    }`}>
                      {fact.kind === 'shared_episode' ? '共同经历' : '用户事实'}
                    </span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${CATEGORY_COLORS[fact.category] || CATEGORY_COLORS.other}`}>
                      {CATEGORY_LABELS[fact.category] || fact.category}
                    </span>
                    <span className="text-[10px] text-surface-400 dark:text-surface-500">
                      {'★'.repeat(Math.min(fact.importance, 10))}{'☆'.repeat(Math.max(0, 10 - fact.importance))}
                    </span>
                    <span className="text-[10px] text-surface-400 dark:text-surface-600">{formatDate(fact.createdAt)}</span>
                    {fact.retrieveCount > 0 && (
                      <span className="text-[10px] text-surface-400 dark:text-surface-600">检索 {fact.retrieveCount} 次</span>
                    )}
                  </div>
                </div>
                <button
                  onClick={() => setConfirming(fact.id)}
                  disabled={deleting.has(fact.id)}
                  className={`flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-lg transition-all ${
                    deleting.has(fact.id)
                      ? 'bg-surface-200 dark:bg-surface-700/30 text-surface-400 dark:text-surface-600 cursor-not-allowed'
                      : 'text-surface-400 dark:text-surface-600 hover:text-red-500 hover:bg-red-500/10 opacity-0 group-hover:opacity-100'
                  }`} title="删除此记忆"
                >
                  {deleting.has(fact.id) ? <span className="text-[10px]">⋯</span> :
                    <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><path d="M5 2h6l1 1h3v1H1V3h3l1-1zM3 6h10l-.7 8.4a1 1 0 01-1 .6H4.7a1 1 0 01-1-.6L3 6z" /></svg>
                  }
                </button>
              </div>
            ))
          )}
        </div>

        {/* 删除确认弹窗 */}
        {confirming && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-surface-950/20 dark:bg-black/50 rounded-2xl">
            <div className="w-72 bg-white dark:bg-surface-800 border border-surface-200 dark:border-surface-600/50 rounded-xl shadow-2xl p-4 animate-slide-up">
              <p className="text-sm text-surface-800 dark:text-surface-200 text-center mb-1">确定删除这条记忆？</p>
              <p className="text-xs text-surface-500 dark:text-surface-400 text-center mb-4 truncate px-2">
                「{facts.find((f) => f.id === confirming)?.content}」
              </p>
              <div className="flex gap-2 justify-center">
                <button onClick={() => setConfirming(null)}
                  className="px-4 py-1.5 rounded-lg text-xs bg-surface-100 dark:bg-surface-700/50 border border-surface-200 dark:border-surface-600/30 text-surface-700 dark:text-surface-300 hover:bg-surface-200 dark:hover:bg-surface-600/50 transition-colors">
                  取消
                </button>
                <button onClick={() => { const id = confirming; setConfirming(null); void handleDelete(id) }}
                  className="px-4 py-1.5 rounded-lg text-xs font-medium bg-red-500/10 dark:bg-red-500/15 border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/20 dark:hover:bg-red-500/25 active:scale-95 transition-all">
                  确定删除
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="px-5 py-2.5 border-t border-surface-200 dark:border-surface-700/50 bg-surface-50 dark:bg-surface-800/30 flex items-center justify-between">
          <div>
            <p className="text-[10px] text-surface-400 dark:text-surface-600">
              {facts.length > 0
                ? hasEmbeddings ? `${facts.filter((f) => f.embedding?.length).length} 条已向量化` : '启用语义记忆后可向量化'
                : '暂无记忆'}
            </p>
            <p className="text-[10px] text-surface-400 dark:text-surface-600">
              历史与长期记忆以本地明文 JSON 保存
            </p>
          </div>
          <div className="flex items-center gap-2">
            {facts.length > 0 && (
              <button
                onClick={() => void handleClearAll()}
                className="px-3 py-1.5 rounded-lg text-xs text-red-500 border border-red-500/25 hover:bg-red-500/10 transition-colors"
              >
                清空全部
              </button>
            )}
            <button onClick={onClose}
              className="px-4 py-1.5 rounded-lg text-xs font-medium bg-surface-100 dark:bg-surface-700/50 border border-surface-200 dark:border-surface-600/30 text-surface-700 dark:text-surface-300 hover:bg-surface-200 dark:hover:bg-surface-600/50 transition-colors">
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function formatDate(ts: number): string {
  const d = new Date(ts); const now = new Date()
  const diffDays = Math.floor((now.getTime() - ts) / (1000 * 60 * 60 * 24))
  if (diffDays === 0) return `今天 ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
  if (diffDays === 1) return '昨天'
  if (diffDays < 7) return `${diffDays} 天前`
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

export default React.memo(MemoryViewerDialog)
