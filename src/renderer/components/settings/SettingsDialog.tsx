import React, { useState, useEffect } from 'react'
import ModelSettings from './ModelSettings'
import { useChatStore } from '../../store/chatStore'
import type {
  SettingsSecurityError,
  SettingsView,
  SettingsUpdate,
} from '../../../shared/settings'

interface SettingsDialogProps {
  isOpen: boolean
  onClose: () => void
}

const SettingsDialog: React.FC<SettingsDialogProps> = ({ isOpen, onClose }) => {
  const [settingsView, setSettingsView] = useState<SettingsView>()
  const [modelUpdate, setModelUpdate] = useState<SettingsUpdate>({})
  const [companionEnabled, setCompanionEnabled] = useState(false)
  const [tavilyApiKey, setTavilyApiKey] = useState('')
  const [characterName, setCharacterName] = useState('')
  const [memoryEnabled, setMemoryEnabled] = useState(false)
  const [embeddingEnabled, setEmbeddingEnabled] = useState(false)
  const [embeddingModel, setEmbeddingModel] = useState('')
  const [embeddingApiKey, setEmbeddingApiKey] = useState('')
  const [embeddingBaseURL, setEmbeddingBaseURL] = useState('')
  const [vectorWeight, setVectorWeight] = useState(0.7)
  const [hasTavilyApiKey, setHasTavilyApiKey] = useState(false)
  const [hasEmbeddingApiKey, setHasEmbeddingApiKey] = useState(false)
  const [clearTavilyApiKey, setClearTavilyApiKey] = useState(false)
  const [clearEmbeddingApiKey, setClearEmbeddingApiKey] = useState(false)
  const [securityError, setSecurityError] =
    useState<SettingsSecurityError>()
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string } | undefined>>({})

  useEffect(() => {
    if (isOpen) {
      void window.api.getSettings().then((s) => {
        setSettingsView(s)
        setCompanionEnabled(s.companionEnabled)
        setTavilyApiKey('')
        setCharacterName('芙宁娜')
        setMemoryEnabled(s.memoryEnabled ?? false)
        setEmbeddingEnabled(s.embeddingEnabled ?? false)
        setEmbeddingModel(s.embeddingModel || '')
        setEmbeddingApiKey('')
        setEmbeddingBaseURL(s.embeddingBaseURL || '')
        setVectorWeight(s.vectorWeight ?? 0.7)
        setHasTavilyApiKey(s.hasTavilyApiKey)
        setHasEmbeddingApiKey(s.hasEmbeddingApiKey)
        setClearTavilyApiKey(false)
        setClearEmbeddingApiKey(false)
        setSecurityError(s.securityError)
      })
    }
  }, [isOpen])

  const handleTest = async (service: string) => {
    setTesting((t) => ({ ...t, [service]: true }))
    setTestResults((r) => ({ ...r, [service]: undefined }))
    try {
      const result = await window.api.testConnection(
        { ...modelUpdate, tavilyApiKey, embeddingEnabled, embeddingModel, embeddingApiKey, embeddingBaseURL },
        service,
      )
      setTestResults((r) => ({ ...r, [service]: result }))
    } catch {
      setTestResults((r) => ({ ...r, [service]: { ok: false, message: '测试失败' } }))
    } finally {
      setTesting((t) => ({ ...t, [service]: false }))
    }
  }

  const handleSave = async () => {
    const update: SettingsUpdate = {
      ...modelUpdate, companionEnabled, characterName, memoryEnabled,
      embeddingEnabled, embeddingModel, embeddingBaseURL, vectorWeight,
      clearTavilyApiKey, clearEmbeddingApiKey,
    }
    if (tavilyApiKey.trim()) update.tavilyApiKey = tavilyApiKey.trim()
    if (embeddingApiKey.trim()) {
      update.embeddingApiKey = embeddingApiKey.trim()
    }

    const result = await window.api.setSettings(update)
    setHasTavilyApiKey(result.hasTavilyApiKey)
    setHasEmbeddingApiKey(result.hasEmbeddingApiKey)
    setSecurityError(result.securityError)
    setSettingsView(result)
    if (result.securityError) return

    setTavilyApiKey('')
    setEmbeddingApiKey('')
    setClearTavilyApiKey(false)
    setClearEmbeddingApiKey(false)
    // 同步内存中的角色名，标题栏/铭牌立即生效（无需重启）
    useChatStore.setState({ characterName, companionEnabled })
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  if (!isOpen) return null

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/30 dark:bg-black/60 backdrop-blur-sm">
      <div className="no-drag w-[420px] max-h-[90vh] bg-white dark:bg-surface-900 border border-surface-200 dark:border-surface-700/50 rounded-2xl shadow-xl dark:shadow-2xl animate-slide-up flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-surface-200 dark:border-surface-700/50">
          <h3 className="text-sm font-medium text-surface-900 dark:text-white">设置</h3>
          <button
            onClick={onClose}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-surface-400 dark:text-surface-400 hover:text-surface-700 dark:hover:text-white hover:bg-surface-100 dark:hover:bg-surface-700/50 transition-colors"
          >✕</button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-4 overflow-y-auto flex-1">
          {securityError && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2"
            >
              <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
                安全存储不可用
              </p>
              <p className="mt-1 text-[10px] text-red-500 dark:text-red-300">
                {securityError.message}
              </p>
            </div>
          )}
          {settingsView && <ModelSettings settings={settingsView} onChange={setModelUpdate} />}
          <InputField
            label="Tavily API Key" value={tavilyApiKey}
            onChange={(value) => {
              setTavilyApiKey(value)
              if (value) setClearTavilyApiKey(false)
            }}
            placeholder={hasTavilyApiKey ? '已安全保存；留空保持不变' : 'tvly-...'}
            type="password"
            hint={clearTavilyApiKey
              ? '保存后将删除已保存的 Tavily API Key'
              : hasTavilyApiKey
                ? '密钥由 Windows 安全存储加密；输入新值可替换'
                : '用于联网搜索，密钥只会加密保存在本机'}
            configured={hasTavilyApiKey}
            clearPending={clearTavilyApiKey}
            onClear={() => setClearTavilyApiKey((value) => !value)}
            onTest={() => { void handleTest('tavily') }} testing={testing['tavily']} testResult={testResults['tavily']}
          />
          <ToggleField label="启用陪伴模式" checked={companionEnabled} onChange={setCompanionEnabled} />
          <p className="text-[10px] text-surface-400">开启后可新建独立的陪伴会话，使用角色、记忆和桌宠。</p>
          {companionEnabled && <div className="space-y-4">
          <div>
            <p className="text-[11px] font-medium text-surface-500 dark:text-surface-400">
              角色
            </p>
            <div className="mt-1 rounded-lg border border-surface-300 bg-surface-100 px-3 py-2 text-sm text-surface-700 dark:border-surface-600/50 dark:bg-surface-800 dark:text-surface-200">
              芙宁娜
              <span className="ml-2 text-[10px] text-surface-400">
                固定绑定人设与 Live2D
              </span>
            </div>
          </div>

          <div className="border-t border-surface-200 dark:border-surface-700/30 pt-1" />

          <div className="flex items-center justify-between">
            <label className="text-[11px] font-medium text-surface-500 dark:text-surface-400">
              启用长期记忆
            </label>
            <button
              type="button"
              onClick={() => setMemoryEnabled(!memoryEnabled)}
              className={`relative w-9 h-5 rounded-full transition-colors ${
                memoryEnabled
                  ? 'bg-amber-500/70'
                  : 'bg-surface-300 dark:bg-surface-700'
              }`}
            >
              <span
                className={`absolute left-0.5 top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                  memoryEnabled ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          <p className="text-[10px] text-surface-400 dark:text-surface-600 -mt-1">
            提取的长期记忆以明文 JSON 保存在本机，不会自动同步到云端
          </p>

          {/* 语义记忆 */}
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-medium text-surface-500 dark:text-surface-400">启用语义记忆</label>
            <button
              type="button"
              onClick={() => setEmbeddingEnabled(!embeddingEnabled)}
              className={`relative w-9 h-5 rounded-full transition-colors ${
                embeddingEnabled ? 'bg-amber-500/70' : 'bg-surface-300 dark:bg-surface-700'
              }`}
            >
              <span
                className={`absolute left-0.5 top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                  embeddingEnabled ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          <p className="text-[10px] text-surface-400 dark:text-surface-600 -mt-1">
            用向量检索找相关记忆——即使措辞不同也能匹配
          </p>

          {embeddingEnabled && (
            <>
              <InputField
                label="嵌入模型" value={embeddingModel} onChange={setEmbeddingModel}
                placeholder="text-embedding-3-small" hint="硅基流动: BAAI/bge-m3 | OpenAI: text-embedding-3-small | Ollama: bge-m3"
              />
              <InputField
                label="嵌入 Key" value={embeddingApiKey}
                onChange={(value) => {
                  setEmbeddingApiKey(value)
                  if (value) setClearEmbeddingApiKey(false)
                }}
                placeholder={hasEmbeddingApiKey
                  ? '已安全保存；留空保持不变'
                  : '留空则使用主 API Key'}
                type="password"
                hint={clearEmbeddingApiKey
                  ? '保存后将删除独立嵌入 Key，并回退到主 API Key'
                  : hasEmbeddingApiKey
                    ? '独立嵌入密钥已由 Windows 安全存储加密'
                    : '可选；留空时使用主 API Key'}
                configured={hasEmbeddingApiKey}
                clearPending={clearEmbeddingApiKey}
                onClear={() => setClearEmbeddingApiKey((value) => !value)}
                onTest={() => { void handleTest('embedding') }} testing={testing['embedding']} testResult={testResults['embedding']}
              />
              <InputField
                label="嵌入地址" value={embeddingBaseURL} onChange={setEmbeddingBaseURL}
                placeholder="留空则使用主 API 地址" hint="硅基流动: https://api.siliconflow.cn/v1"
              />
              <div>
                <label className="block text-[11px] font-medium text-surface-500 dark:text-surface-400 mb-1">
                  语义权重 <span className="text-amber-500 ml-1">{vectorWeight.toFixed(2)}</span>
                </label>
                <input
                  type="range" min="0" max="1" step="0.05" value={vectorWeight}
                  onChange={(e) => setVectorWeight(parseFloat(e.target.value))}
                  className="w-full h-1.5 rounded-full appearance-none bg-surface-200 dark:bg-surface-700 accent-amber-500 cursor-pointer"
                />
                <div className="flex justify-between mt-0.5">
                  <span className="text-[9px] text-surface-400 dark:text-surface-600">纯关键词</span>
                  <span className="text-[9px] text-surface-400 dark:text-surface-600">纯向量</span>
                </div>
              </div>
            </>
          )}
          </div>}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-surface-200 dark:border-surface-700/50 bg-surface-50 dark:bg-surface-800/30">
          <div className="text-xs">
            {saved ? (
              <span className="text-emerald-500 dark:text-emerald-400">已保存</span>
            ) : (
              <span className="text-surface-400 dark:text-surface-500">修改后记得保存</span>
            )}
          </div>
          <button
            onClick={() => { void handleSave() }}
            disabled={Boolean(securityError)}
            title={securityError ? '请先重启应用并恢复 Windows 安全存储' : undefined}
            className={`px-5 py-1.5 rounded-lg text-xs font-medium border transition-all ${
              securityError
                ? 'cursor-not-allowed border-surface-300 dark:border-surface-700 text-surface-400 opacity-60'
                : 'bg-amber-500/10 dark:bg-amber-500/15 border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 dark:hover:bg-amber-500/25 active:scale-95'
            }`}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  )
}

/** 单个输入字段（可选附带测试按钮） */
const InputField: React.FC<{
  label: string; value: string; onChange: (v: string) => void
  placeholder: string; hint: string; type?: string
  onTest?: () => void; testing?: boolean
  testResult?: { ok: boolean; message: string }
  configured?: boolean; clearPending?: boolean
  onClear?: () => void
}> = ({
  label,
  value,
  onChange,
  placeholder,
  hint,
  type,
  onTest,
  testing,
  testResult,
  configured,
  clearPending,
  onClear,
}) => (
  <div>
    <label className="block text-[11px] font-medium text-surface-500 dark:text-surface-400 mb-1">{label}</label>
    <div className="flex gap-2">
      <input
        type={type || 'text'} value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder} spellCheck={false}
        className="flex-1 px-3 py-2 rounded-lg text-sm bg-surface-100 dark:bg-surface-800 border border-surface-300 dark:border-surface-600/50 text-surface-900 dark:text-white placeholder:text-surface-400 dark:placeholder:text-surface-600 focus:outline-none focus:border-amber-500/40 focus:ring-1 focus:ring-amber-500/20 transition-all"
      />
      {onTest && (
        <button
          type="button" onClick={onTest} disabled={testing}
          className={`flex-shrink-0 px-2.5 py-2 rounded-lg text-[10px] font-medium transition-all active:scale-95 ${
            testing
              ? 'bg-surface-100 dark:bg-surface-700/50 text-surface-400 dark:text-surface-500 cursor-not-allowed'
              : 'bg-surface-100 dark:bg-surface-700/50 border border-surface-300 dark:border-surface-600/30 text-surface-500 dark:text-surface-400 hover:bg-surface-200 dark:hover:bg-surface-600/50 hover:text-surface-700 dark:hover:text-white'
          }`}
        >
          {testing ? '...' : '测试'}
        </button>
      )}
      {onClear && configured && (
        <button
          type="button"
          onClick={onClear}
          className={`flex-shrink-0 px-2.5 py-2 rounded-lg text-[10px] font-medium border transition-all active:scale-95 ${
            clearPending
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
              : 'border-red-500/20 bg-red-500/5 text-red-500 hover:bg-red-500/10'
          }`}
        >
          {clearPending ? '撤销' : '清除'}
        </button>
      )}
    </div>
    {testResult && (
      <p className={`mt-1 text-[10px] ${testResult.ok ? 'text-emerald-500 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}`}>
        {testResult.ok ? '✓' : '✗'} {testResult.message}
      </p>
    )}
    {!testResult && <p className="mt-1 text-[10px] text-surface-400 dark:text-surface-600">{hint}</p>}
  </div>
)

const ToggleField: React.FC<{
  label: string
  checked: boolean
  onChange: (value: boolean) => void
}> = ({ label, checked, onChange }) => (
  <div className="flex items-center justify-between gap-3">
    <label className="text-[11px] text-surface-500 dark:text-surface-400">
      {label}
    </label>
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 rounded-full transition-colors ${
        checked
          ? 'bg-cyan-500/70'
          : 'bg-surface-300 dark:bg-surface-700'
      }`}
    >
      <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
        checked ? 'translate-x-4' : 'translate-x-0'
      }`} />
    </button>
  </div>
)

export default React.memo(SettingsDialog)
