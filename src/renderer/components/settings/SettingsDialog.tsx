import React, { useState, useEffect } from 'react'
import ModelSettings from './ModelSettings'
import { useChatStore } from '../../store/chatStore'
import type {
  SettingsSecurityError,
  SettingsView,
  SettingsUpdate,
} from '../../../shared/settings'
import type {
  LocalSkillSummary,
  McpServerConfig,
  McpServerStatus,
} from '../../../shared/types'

interface McpServerDraft {
  key: string
  id: string
  name: string
  command: string
  argsText: string
  enabled: boolean
}

const MCP_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/i

function formatCommandArgs(args: readonly string[]): string {
  return args
    .map((arg) => (/[\s"]/u.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg))
    .join(' ')
}

function parseCommandArgs(raw: string): string[] {
  const args: string[] = []
  let current = ''
  let inToken = false
  let quote: '"' | "'" | null = null

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < raw.length && raw[i + 1] === '"') {
        current += '"'
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      inToken = true
      continue
    }
    if (/\s/u.test(ch)) {
      if (inToken) {
        args.push(current)
        current = ''
        inToken = false
      }
      continue
    }
    current += ch
    inToken = true
  }
  if (inToken) args.push(current)
  return args
}

function toMcpServerConfig(draft: McpServerDraft): McpServerConfig {
  return {
    id: draft.id.trim(),
    name: draft.name.trim() || draft.id.trim(),
    command: draft.command.trim(),
    args: parseCommandArgs(draft.argsText),
    enabled: draft.enabled,
  }
}

interface SettingsDialogProps {
  isOpen: boolean
  onClose: () => void
}

const SettingsDialog: React.FC<SettingsDialogProps> = ({ isOpen, onClose }) => {
  const [settingsView, setSettingsView] = useState<SettingsView>()
  const [modelUpdate, setModelUpdate] = useState<SettingsUpdate>({})
  const [focusMode, setFocusMode] = useState(false)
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
  const [ttsEnabled, setTtsEnabled] = useState(false)
  const [ttsBaseURL, setTtsBaseURL] = useState('')
  const [ttsModel, setTtsModel] = useState('tts-1')
  const [ttsVoice, setTtsVoice] = useState('alloy')
  const [ttsApiKey, setTtsApiKey] = useState('')
  const [hasTtsApiKey, setHasTtsApiKey] = useState(false)
  const [clearTtsApiKey, setClearTtsApiKey] = useState(false)
  const [ttsExpanded, setTtsExpanded] = useState(false)
  const [sttEnabled, setSttEnabled] = useState(false)
  const [sttBaseURL, setSttBaseURL] = useState('')
  const [sttModel, setSttModel] = useState('whisper-1')
  const [sttApiKey, setSttApiKey] = useState('')
  const [hasSttApiKey, setHasSttApiKey] = useState(false)
  const [clearSttApiKey, setClearSttApiKey] = useState(false)
  const [sttExpanded, setSttExpanded] = useState(false)
  const [workspaceContextEnabled, setWorkspaceContextEnabled] = useState(true)
  const [enabledSkillIds, setEnabledSkillIds] = useState<string[]>([])
  const [availableSkills, setAvailableSkills] = useState<LocalSkillSummary[]>([])
  const [skillsLoading, setSkillsLoading] = useState(false)
  const [mcpServers, setMcpServers] = useState<McpServerDraft[]>([])
  const [mcpTesting, setMcpTesting] = useState<Record<string, boolean>>({})
  const [mcpTestResults, setMcpTestResults] = useState<Record<string, McpServerStatus | undefined>>({})
  const [extensionError, setExtensionError] = useState<string | null>(null)
  const [securityError, setSecurityError] =
    useState<SettingsSecurityError>()
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string } | undefined>>({})

  useEffect(() => {
    if (isOpen) {
      void window.api.getSettings().then((s) => {
        setSettingsView(s)
        setFocusMode(Boolean(s.focusMode))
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
        setTtsEnabled(Boolean(s.ttsEnabled))
        setTtsBaseURL(s.ttsBaseURL || '')
        setTtsModel(s.ttsModel || 'tts-1')
        setTtsVoice(s.ttsVoice || 'alloy')
        setTtsApiKey('')
        setHasTtsApiKey(s.hasTtsApiKey)
        setClearTtsApiKey(false)
        setTtsExpanded(Boolean(s.ttsEnabled || s.hasTtsApiKey || s.ttsBaseURL))
        setSttEnabled(Boolean(s.sttEnabled))
        setSttBaseURL(s.sttBaseURL || '')
        setSttModel(s.sttModel || 'whisper-1')
        setSttApiKey('')
        setHasSttApiKey(s.hasSttApiKey)
        setClearSttApiKey(false)
        setSttExpanded(Boolean(s.sttEnabled || s.hasSttApiKey || s.sttBaseURL))
        setWorkspaceContextEnabled(s.workspaceContextEnabled ?? true)
        setEnabledSkillIds(Array.isArray(s.enabledSkillIds) ? [...s.enabledSkillIds] : [])
        setMcpServers(
          Array.isArray(s.mcpServers)
            ? s.mcpServers.map((server, idx) => ({
                key: `mcp_${idx}_${server.id}`,
                id: server.id,
                name: server.name,
                command: server.command,
                argsText: formatCommandArgs(server.args),
                enabled: server.enabled,
              }))
            : [],
        )
        setMcpTesting({})
        setMcpTestResults({})
        setExtensionError(null)
        setTestResults({})
        setSecurityError(s.securityError)
      })

      setSkillsLoading(true)
      void window.api
        .listLocalSkills()
        .then((skills) => setAvailableSkills(skills))
        .catch(() => setAvailableSkills([]))
        .finally(() => setSkillsLoading(false))
    }
  }, [isOpen])

  const handleTest = async (service: string) => {
    setTesting((t) => ({ ...t, [service]: true }))
    setTestResults((r) => ({ ...r, [service]: undefined }))
    try {
      const result = await window.api.testConnection(
        {
          ...modelUpdate,
          tavilyApiKey,
          embeddingEnabled,
          embeddingModel,
          embeddingApiKey,
          embeddingBaseURL,
          ttsEnabled,
          ttsBaseURL: ttsBaseURL.trim(),
          ttsModel: ttsModel.trim() || 'tts-1',
          ttsVoice: ttsVoice.trim() || 'alloy',
          ttsApiKey,
          sttEnabled,
          sttBaseURL: sttBaseURL.trim(),
          sttModel: sttModel.trim() || 'whisper-1',
          sttApiKey,
        },
        service,
      )
      setTestResults((r) => ({ ...r, [service]: result }))
    } catch {
      setTestResults((r) => ({ ...r, [service]: { ok: false, message: '测试失败' } }))
    } finally {
      setTesting((t) => ({ ...t, [service]: false }))
    }
  }

  const handleToggleSkill = (skillId: string) => {
    setEnabledSkillIds((prev) =>
      prev.includes(skillId)
        ? prev.filter((id) => id !== skillId)
        : prev.length < 64
          ? [...prev, skillId]
          : prev,
    )
  }

  const handleAddMcpServer = () => {
    setExtensionError(null)
    setMcpServers((prev) => {
      if (prev.length >= 16) return prev
      const existingIds = new Set(prev.map((item) => item.id.trim().toLowerCase()))
      let index = prev.length + 1
      while (existingIds.has(`mcp-${index}`)) index += 1
      const id = `mcp-${index}`
      return [
        ...prev,
        {
          key: `mcp_${Date.now()}_${index}`,
          id,
          name: id,
          command: '',
          argsText: '',
          enabled: true,
        },
      ]
    })
  }

  const handleUpdateMcpServer = (
    key: string,
    patch: Partial<Omit<McpServerDraft, 'key'>>,
  ) => {
    setExtensionError(null)
    setMcpServers((prev) =>
      prev.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    )
  }

  const handleRemoveMcpServer = (key: string) => {
    setExtensionError(null)
    setMcpServers((prev) => prev.filter((item) => item.key !== key))
    setMcpTestResults((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  const handleTestMcpServer = async (draft: McpServerDraft) => {
    setMcpTesting((prev) => ({ ...prev, [draft.key]: true }))
    setMcpTestResults((prev) => ({ ...prev, [draft.key]: undefined }))
    try {
      const result = await window.api.testMcpServer(toMcpServerConfig(draft))
      setMcpTestResults((prev) => ({ ...prev, [draft.key]: result }))
    } catch {
      setMcpTestResults((prev) => ({
        ...prev,
        [draft.key]: {
          id: draft.id,
          name: draft.name || draft.id,
          ok: false,
          toolCount: 0,
          error: '测试 MCP 连接失败',
        },
      }))
    } finally {
      setMcpTesting((prev) => ({ ...prev, [draft.key]: false }))
    }
  }

  const handleSave = async () => {
    setExtensionError(null)
    const validatedMcpServers: McpServerConfig[] = []
    const seenIds = new Set<string>()
    for (const draft of mcpServers) {
      const config = toMcpServerConfig(draft)
      if (!MCP_ID_PATTERN.test(config.id)) {
        setExtensionError('MCP 服务 ID 仅支持字母、数字、下划线和连字符（1-32 字符）。')
        return
      }
      const lowerId = config.id.toLowerCase()
      if (seenIds.has(lowerId)) {
        setExtensionError(`MCP 服务 ID「${config.id}」重复，请修改后重试。`)
        return
      }
      seenIds.add(lowerId)
      if (!config.command) {
        setExtensionError(`MCP 服务「${config.id}」的启动命令不能为空。`)
        return
      }
      if (config.args.length > 32) {
        setExtensionError(`MCP 服务「${config.id}」参数数量超过 32 个上限。`)
        return
      }
      validatedMcpServers.push(config)
    }

    const update: SettingsUpdate = {
      ...modelUpdate, focusMode, characterName, memoryEnabled,
      embeddingEnabled, embeddingModel, embeddingBaseURL, vectorWeight,
      clearTavilyApiKey, clearEmbeddingApiKey,
      ttsEnabled,
      ttsBaseURL: ttsBaseURL.trim(),
      ttsModel: ttsModel.trim() || 'tts-1',
      ttsVoice: ttsVoice.trim() || 'alloy',
      clearTtsApiKey,
      sttEnabled,
      sttBaseURL: sttBaseURL.trim(),
      sttModel: sttModel.trim() || 'whisper-1',
      clearSttApiKey,
      workspaceContextEnabled,
      enabledSkillIds,
      mcpServers: validatedMcpServers,
    }
    if (tavilyApiKey.trim()) update.tavilyApiKey = tavilyApiKey.trim()
    if (embeddingApiKey.trim()) {
      update.embeddingApiKey = embeddingApiKey.trim()
    }
    if (ttsApiKey.trim()) update.ttsApiKey = ttsApiKey.trim()
    if (sttApiKey.trim()) update.sttApiKey = sttApiKey.trim()

    const result = await window.api.setSettings(update)
    setHasTavilyApiKey(result.hasTavilyApiKey)
    setHasEmbeddingApiKey(result.hasEmbeddingApiKey)
    setHasTtsApiKey(result.hasTtsApiKey)
    setHasSttApiKey(result.hasSttApiKey)
    setSecurityError(result.securityError)
    setSettingsView(result)
    if (result.securityError) return

    setTavilyApiKey('')
    setEmbeddingApiKey('')
    setTtsApiKey('')
    setSttApiKey('')
    setClearTavilyApiKey(false)
    setClearEmbeddingApiKey(false)
    setClearTtsApiKey(false)
    setClearSttApiKey(false)
    // 同步内存中的角色名、专注模式与语音开关，界面立即生效（无需重启）
    useChatStore.setState({ characterName, focusMode, ttsEnabled, sttEnabled })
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

          <ToggleField label="专注模式" checked={focusMode} onChange={setFocusMode} />
          <p className="text-[10px] text-surface-400 -mt-2">
            开启后切换为简洁高效的助手语气，并暂停主动打扰，不离开当前对话。
          </p>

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
            提取的个人记忆与共同经历以明文 JSON 保存在本机，不会自动同步到云端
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

          {/* 语音合成（可选 HTTP TTS） */}
          <div className="border-t border-surface-200 dark:border-surface-700/30 pt-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium text-surface-600 dark:text-surface-300">
                  语音合成（可选 HTTP TTS）
                </span>
                <button
                  type="button"
                  onClick={() => setTtsExpanded((v) => !v)}
                  className="text-[10px] text-amber-600 dark:text-amber-400 hover:underline"
                >
                  {ttsExpanded ? '收起' : '配置'}
                </button>
              </div>
              <ToggleField
                label={ttsEnabled ? '已开启' : '未开启'}
                checked={ttsEnabled}
                onChange={(checked) => {
                  setTtsEnabled(checked)
                  if (checked) setTtsExpanded(true)
                }}
              />
            </div>
            <p className="text-[10px] text-surface-400 dark:text-surface-500">
              仅在开启并主动触发时调用配置的 HTTP 接口。
            </p>
            {ttsExpanded && (
              <div className="space-y-3 pt-1">
                <InputField
                  label="TTS 接口地址"
                  value={ttsBaseURL}
                  onChange={setTtsBaseURL}
                  placeholder="留空则跟随当前 OpenAI/自定义端点"
                  hint="OpenAI 兼容 /audio/speech 接口根地址"
                />
                <div className="grid grid-cols-2 gap-2">
                  <InputField
                    label="TTS 模型"
                    value={ttsModel}
                    onChange={setTtsModel}
                    placeholder="tts-1"
                    hint="默认 tts-1"
                  />
                  <InputField
                    label="TTS 音色"
                    value={ttsVoice}
                    onChange={setTtsVoice}
                    placeholder="alloy"
                    hint="默认 alloy"
                  />
                </div>
                <InputField
                  label="TTS API Key"
                  value={ttsApiKey}
                  onChange={(value) => {
                    setTtsApiKey(value)
                    if (value) setClearTtsApiKey(false)
                  }}
                  placeholder={hasTtsApiKey ? '已安全保存；留空保持不变' : '留空则跟随当前主 API Key'}
                  type="password"
                  hint={
                    clearTtsApiKey
                      ? '保存后将删除独立 TTS API Key'
                      : hasTtsApiKey
                        ? '密钥已由 Windows 安全存储加密；输入新值可替换'
                        : '可选；留空时跟随当前 OpenAI / 自定义主密钥'
                  }
                  configured={hasTtsApiKey}
                  clearPending={clearTtsApiKey}
                  onClear={() => setClearTtsApiKey((value) => !value)}
                  onTest={() => { void handleTest('tts') }}
                  testing={testing['tts']}
                  testResult={testResults['tts']}
                />
              </div>
            )}
          </div>

          {/* 语音输入（可选按住说话 STT） */}
          <div className="border-t border-surface-200 dark:border-surface-700/30 pt-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium text-surface-600 dark:text-surface-300">
                  语音输入（可选按住说话 STT）
                </span>
                <button
                  type="button"
                  onClick={() => setSttExpanded((v) => !v)}
                  className="text-[10px] text-amber-600 dark:text-amber-400 hover:underline"
                >
                  {sttExpanded ? '收起' : '配置'}
                </button>
              </div>
              <ToggleField
                label={sttEnabled ? '已开启' : '未开启'}
                checked={sttEnabled}
                onChange={(checked) => {
                  setSttEnabled(checked)
                  if (checked) setSttExpanded(true)
                }}
              />
            </div>
            <p className="text-[10px] text-surface-400 dark:text-surface-500">
              仅在开启并主动触发时调用配置的 HTTP 接口。
            </p>
            {sttExpanded && (
              <div className="space-y-3 pt-1">
                <InputField
                  label="STT 接口地址"
                  value={sttBaseURL}
                  onChange={setSttBaseURL}
                  placeholder="留空则跟随当前 OpenAI/自定义端点"
                  hint="OpenAI 兼容 /audio/transcriptions 接口根地址"
                />
                <InputField
                  label="STT 模型"
                  value={sttModel}
                  onChange={setSttModel}
                  placeholder="whisper-1"
                  hint="默认 whisper-1"
                />
                <InputField
                  label="STT API Key"
                  value={sttApiKey}
                  onChange={(value) => {
                    setSttApiKey(value)
                    if (value) setClearSttApiKey(false)
                  }}
                  placeholder={hasSttApiKey ? '已安全保存；留空保持不变' : '留空则跟随当前主 API Key'}
                  type="password"
                  hint={
                    clearSttApiKey
                      ? '保存后将删除独立 STT API Key'
                      : hasSttApiKey
                        ? '密钥已由 Windows 安全存储加密；输入新值可替换'
                        : '可选；留空时跟随当前 OpenAI / 自定义主密钥'
                  }
                  configured={hasSttApiKey}
                  clearPending={clearSttApiKey}
                  onClear={() => setClearSttApiKey((value) => !value)}
                  onTest={() => { void handleTest('stt') }}
                  testing={testing['stt']}
                  testResult={testResults['stt']}
                />
              </div>
            )}
          </div>

          {/* 扩展与工作区上下文 */}
          <div className="border-t border-surface-200 dark:border-surface-700/30 pt-3 space-y-3">
            <p className="text-[11px] font-medium text-surface-600 dark:text-surface-300">
              扩展与工作区上下文
            </p>

            <ToggleField
              label="读取工作区上下文（AGENTS.md / .furina.md）"
              checked={workspaceContextEnabled}
              onChange={setWorkspaceContextEnabled}
            />
            <p className="text-[10px] text-surface-400 dark:text-surface-500 -mt-1">
              绑定工作区后，仅以纯文本指令读取根目录说明文件，不自动执行项目脚本或未知扩展。
            </p>

            {/* 本地 Skills */}
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-surface-500 dark:text-surface-400">
                  本地 Skills（仅加载显式勾选的纯文本指令）
                </span>
                {skillsLoading && (
                  <span className="text-[10px] text-surface-400">扫描中...</span>
                )}
              </div>
              {availableSkills.length === 0 ? (
                <p className="rounded-lg border border-dashed border-surface-300 dark:border-surface-700 px-3 py-2 text-[10px] text-surface-400 dark:text-surface-500">
                  未发现本地技能。可将技能说明放入 &lt;userData&gt;/ai-companion/skills/&lt;id&gt;/SKILL.md 后重新打开设置勾选启用。
                </p>
              ) : (
                <div className="space-y-1.5">
                  {availableSkills.map((skill) => {
                    const checked = enabledSkillIds.includes(skill.id)
                    return (
                      <label
                        key={skill.id}
                        className="flex items-start gap-2 rounded-lg border border-surface-200 dark:border-surface-700/60 bg-surface-50 dark:bg-surface-800/40 px-2.5 py-2 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleSkill(skill.id)}
                          className="mt-0.5 accent-amber-500"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium text-surface-800 dark:text-surface-200 truncate">
                              {skill.name}
                            </span>
                            <span className="font-mono text-[10px] text-surface-400">
                              {skill.id}
                            </span>
                          </div>
                          {skill.description && (
                            <p className="text-[10px] text-surface-500 dark:text-surface-400 line-clamp-2">
                              {skill.description}
                            </p>
                          )}
                        </div>
                      </label>
                    )
                  })}
                </div>
              )}
            </div>

            {/* 本地 MCP 工具 */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-surface-500 dark:text-surface-400">
                  本地 MCP 工具（stdio，需显式启用且每次调用确认）
                </span>
                <button
                  type="button"
                  onClick={handleAddMcpServer}
                  disabled={mcpServers.length >= 16}
                  className="px-2 py-1 rounded-md text-[10px] font-medium border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 disabled:opacity-50 transition-colors"
                >
                  + 添加服务
                </button>
              </div>

              {extensionError && (
                <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[10px] text-red-500 dark:text-red-400">
                  {extensionError}
                </p>
              )}

              {mcpServers.length === 0 ? (
                <p className="text-[10px] text-surface-400 dark:text-surface-500">
                  尚未配置本地 stdio MCP 服务。启用后仅在每轮需要时拉起，并在退出本轮时自动清理子进程。
                </p>
              ) : (
                <div className="space-y-2">
                  {mcpServers.map((server) => {
                    const testResult = mcpTestResults[server.key]
                    const isTesting = Boolean(mcpTesting[server.key])
                    return (
                      <div
                        key={server.key}
                        className="rounded-lg border border-surface-200 dark:border-surface-700/60 bg-surface-50 dark:bg-surface-800/40 p-2.5 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <ToggleField
                            label={server.enabled ? '已启用' : '未启用'}
                            checked={server.enabled}
                            onChange={(checked) =>
                              handleUpdateMcpServer(server.key, { enabled: checked })
                            }
                          />
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => { void handleTestMcpServer(server) }}
                              disabled={isTesting}
                              className="px-2 py-1 rounded text-[10px] font-medium border border-surface-300 dark:border-surface-600/40 text-surface-600 dark:text-surface-300 hover:bg-surface-200 dark:hover:bg-surface-700 disabled:opacity-50"
                            >
                              {isTesting ? '测试中...' : '测试'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveMcpServer(server.key)}
                              className="px-2 py-1 rounded text-[10px] font-medium border border-red-500/20 bg-red-500/5 text-red-500 hover:bg-red-500/10"
                            >
                              移除
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={server.id}
                            onChange={(e) =>
                              handleUpdateMcpServer(server.key, { id: e.target.value })
                            }
                            placeholder="服务 ID (如 fs)"
                            spellCheck={false}
                            className="px-2.5 py-1.5 rounded text-xs bg-white dark:bg-surface-900 border border-surface-300 dark:border-surface-600/50 text-surface-900 dark:text-white"
                          />
                          <input
                            type="text"
                            value={server.name}
                            onChange={(e) =>
                              handleUpdateMcpServer(server.key, { name: e.target.value })
                            }
                            placeholder="显示名称"
                            spellCheck={false}
                            className="px-2.5 py-1.5 rounded text-xs bg-white dark:bg-surface-900 border border-surface-300 dark:border-surface-600/50 text-surface-900 dark:text-white"
                          />
                        </div>

                        <input
                          type="text"
                          value={server.command}
                          onChange={(e) =>
                            handleUpdateMcpServer(server.key, { command: e.target.value })
                          }
                          placeholder="启动命令（如 npx 或 node）"
                          spellCheck={false}
                          className="w-full px-2.5 py-1.5 rounded text-xs bg-white dark:bg-surface-900 border border-surface-300 dark:border-surface-600/50 text-surface-900 dark:text-white"
                        />

                        <input
                          type="text"
                          value={server.argsText}
                          onChange={(e) =>
                            handleUpdateMcpServer(server.key, { argsText: e.target.value })
                          }
                          placeholder="命令参数（空格分隔，含空格请加引号）"
                          spellCheck={false}
                          className="w-full px-2.5 py-1.5 rounded text-xs bg-white dark:bg-surface-900 border border-surface-300 dark:border-surface-600/50 text-surface-900 dark:text-white"
                        />

                        {testResult && (
                          <p
                            className={`text-[10px] ${
                              testResult.ok
                                ? 'text-emerald-500 dark:text-emerald-400'
                                : 'text-red-500 dark:text-red-400'
                            }`}
                          >
                            {testResult.ok
                              ? `✓ 连接成功，发现 ${testResult.toolCount} 个工具`
                              : `✗ ${testResult.error || '连接失败'}`}
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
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
