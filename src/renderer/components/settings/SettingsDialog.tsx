import React, { useState, useEffect } from 'react'
import ModelSettings from './ModelSettings'
import { useChatStore } from '../../store/chatStore'
import type {
  SettingsSecurityError,
  SettingsView,
  SettingsUpdate,
} from '../../../shared/settings'
import type {
  VoiceHealthReport,
  VoiceRuntimeSource,
} from '../../../shared/voice-environment'
import type { VoiceDiagnosticsReport } from '../../../shared/voice-diagnostics'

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
  const [ttsEnabled, setTtsEnabled] = useState(false)
  const [ttsEngine, setTtsEngine] = useState<'gpt-sovits' | 'genie'>('gpt-sovits')
  const [gptSovitsWorkPath, setGptSovitsWorkPath] = useState('')
  const [gptModelPath, setGptModelPath] = useState('')
  const [sovitsModelPath, setSovitsModelPath] = useState('')
  const [textLang, setTextLang] = useState('zh')
  const [genieTtsWorkPath, setGenieTtsWorkPath] = useState('')
  const [onnxModelDir, setOnnxModelDir] = useState('')
  const [refAudioPath, setRefAudioPath] = useState('')
  const [promptText, setPromptText] = useState('')
  const [promptLang, setPromptLang] = useState('')
  const [speedFactor, setSpeedFactor] = useState(1.0)
  const [voicePythonPath, setVoicePythonPath] = useState('')
  const [voiceModelPath, setVoiceModelPath] = useState('')
  const [voiceDevice, setVoiceDevice] =
    useState<'auto' | 'cpu' | 'cuda'>('auto')
  const [voiceComputeType, setVoiceComputeType] =
    useState<'auto' | 'int8' | 'int8_float16' | 'float16'>('auto')
  const [voiceLanguage, setVoiceLanguage] = useState('zh')
  const [voiceProactivityEnabled, setVoiceProactivityEnabled] =
    useState(false)
  const [voiceDoNotDisturb, setVoiceDoNotDisturb] = useState(false)
  const [voiceQuietHoursStart, setVoiceQuietHoursStart] = useState(23)
  const [voiceQuietHoursEnd, setVoiceQuietHoursEnd] = useState(8)
  const [voiceSilenceMinutes, setVoiceSilenceMinutes] = useState(10)
  const [hasTavilyApiKey, setHasTavilyApiKey] = useState(false)
  const [hasEmbeddingApiKey, setHasEmbeddingApiKey] = useState(false)
  const [clearTavilyApiKey, setClearTavilyApiKey] = useState(false)
  const [clearEmbeddingApiKey, setClearEmbeddingApiKey] = useState(false)
  const [securityError, setSecurityError] =
    useState<SettingsSecurityError>()
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string } | undefined>>({})
  const [voiceRuntimeSource, setVoiceRuntimeSource] =
    useState<VoiceRuntimeSource>('none')
  const [voiceHealth, setVoiceHealth] =
    useState<VoiceHealthReport>()
  const [voiceDiagnostics, setVoiceDiagnostics] =
    useState<VoiceDiagnosticsReport>({ sessions: [] })
  const [probingVoice, setProbingVoice] = useState(false)
  const [copiedVoiceReport, setCopiedVoiceReport] = useState(false)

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
        setTtsEnabled(s.ttsEnabled ?? false)
        setTtsEngine(s.ttsEngine || 'gpt-sovits')
        setGptSovitsWorkPath(s.gptSovitsWorkPath || '')
        setGptModelPath(s.gptModelPath || '')
        setSovitsModelPath(s.sovitsModelPath || '')
        setTextLang(s.textLang || 'zh')
        setGenieTtsWorkPath(s.genieTtsWorkPath || '')
        setOnnxModelDir(s.onnxModelDir || '')
        setRefAudioPath(s.refAudioPath || '')
        setPromptText(s.promptText || '')
        setPromptLang(s.promptLang || 'zh')
        setSpeedFactor(s.speedFactor ?? 1.0)
        setVoicePythonPath(s.voicePythonPath || '')
        setVoiceModelPath(s.voiceModelPath || '')
        setVoiceDevice(s.voiceDevice || 'auto')
        setVoiceComputeType(s.voiceComputeType || 'auto')
        setVoiceLanguage(s.voiceLanguage || 'zh')
        setVoiceProactivityEnabled(
          s.voiceProactivityEnabled ?? false,
        )
        setVoiceDoNotDisturb(s.voiceDoNotDisturb ?? false)
        setVoiceQuietHoursStart(s.voiceQuietHoursStart ?? 23)
        setVoiceQuietHoursEnd(s.voiceQuietHoursEnd ?? 8)
        setVoiceSilenceMinutes(s.voiceSilenceMinutes ?? 10)
        setVoiceRuntimeSource(s.voiceRuntimeSource ?? 'none')
        setVoiceHealth(undefined)
        setVoiceDiagnostics({ sessions: [] })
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
      ttsEnabled, ttsEngine, gptSovitsWorkPath, gptModelPath, sovitsModelPath, textLang,
      genieTtsWorkPath, onnxModelDir,
      refAudioPath, promptText, promptLang, speedFactor,
      voicePythonPath, voiceModelPath, voiceDevice,
      voiceComputeType, voiceLanguage,
      voiceProactivityEnabled, voiceDoNotDisturb,
      voiceQuietHoursStart, voiceQuietHoursEnd, voiceSilenceMinutes,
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

  const handleVoiceProbe = async () => {
    if (probingVoice) return
    setProbingVoice(true)
    setVoiceHealth(undefined)
    try {
      const report = await window.api.probeVoiceEnvironment()
      setVoiceHealth(report)
      setVoiceRuntimeSource(report.source)
      setVoiceDiagnostics(await window.api.getVoiceDiagnostics())
    } catch {
      setVoiceHealth({
        status: 'blocked',
        source: voiceRuntimeSource,
        checkedAt: Date.now(),
        runtime: {
          source: voiceRuntimeSource,
          pythonPath: voicePythonPath,
          modelPath: voiceModelPath,
          device: voiceDevice,
          computeType: voiceComputeType,
          language: voiceLanguage,
        },
        checks: [{
          id: 'configuration',
          status: 'fail',
          message: '语音环境检测未能完成。',
        }],
      })
    } finally {
      setProbingVoice(false)
    }
  }

  const copyVoiceReport = async () => {
    if (!voiceHealth) return
    await navigator.clipboard.writeText(
      JSON.stringify({
        environment: voiceHealth,
        diagnostics: voiceDiagnostics,
      }, null, 2),
    )
    setCopiedVoiceReport(true)
    setTimeout(() => setCopiedVoiceReport(false), 1500)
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
          <p className="text-[10px] text-surface-400">开启后可新建独立的陪伴会话，使用角色、记忆、语音和桌宠。</p>
          {companionEnabled && <div className="space-y-4">
          <div>
            <p className="text-[11px] font-medium text-surface-500 dark:text-surface-400">
              角色
            </p>
            <div className="mt-1 rounded-lg border border-surface-300 bg-surface-100 px-3 py-2 text-sm text-surface-700 dark:border-surface-600/50 dark:bg-surface-800 dark:text-surface-200">
              芙宁娜
              <span className="ml-2 text-[10px] text-surface-400">
                首版固定绑定人设、音色与 Live2D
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

          <div className="border-t border-surface-200 dark:border-surface-700/30 pt-2" />

          {/* === TTS 语音合成 === */}
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-medium text-surface-500 dark:text-surface-400">
              启用 TTS 语音合成
            </label>
            <button
              type="button"
              onClick={() => setTtsEnabled(!ttsEnabled)}
              className={`relative w-9 h-5 rounded-full transition-colors ${
                ttsEnabled ? 'bg-cyan-500/70' : 'bg-surface-300 dark:bg-surface-700'
              }`}
            >
              <span
                className={`absolute left-0.5 top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                  ttsEnabled ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          <p className="text-[10px] text-surface-400 dark:text-surface-600 -mt-1">
            GPT-SoVITS（音质最佳）或 Genie-TTS（轻量 ONNX，模型需外置）
          </p>

          {ttsEnabled && (
            <>
              <div className="flex gap-1 p-0.5 rounded-lg bg-surface-100 dark:bg-surface-800 border border-surface-300 dark:border-surface-600/30">
                <button type="button" onClick={() => setTtsEngine('gpt-sovits')}
                  className={`flex-1 py-1.5 rounded-md text-[11px] font-medium transition-all ${ttsEngine === 'gpt-sovits' ? 'bg-white dark:bg-surface-700 text-surface-900 dark:text-white shadow-sm' : 'text-surface-500 dark:text-surface-400'}`}>
                  GPT-SoVITS
                </button>
                <button type="button" onClick={() => setTtsEngine('genie')}
                  className={`flex-1 py-1.5 rounded-md text-[11px] font-medium transition-all ${ttsEngine === 'genie' ? 'bg-white dark:bg-surface-700 text-surface-900 dark:text-white shadow-sm' : 'text-surface-500 dark:text-surface-400'}`}>
                  Genie-TTS
                </button>
              </div>

              {ttsEngine === 'gpt-sovits' ? (
                <>
                  <InputField label="整合包路径" value={gptSovitsWorkPath} onChange={setGptSovitsWorkPath}
                    placeholder="D:\gpt-sovits\src" hint="含 runtime/python.exe + api_v2.py，需自行部署" />
                  <InputField label="GPT 模型" value={gptModelPath} onChange={setGptModelPath}
                    placeholder="GPT_SoVITS/pretrained_models/xxx.ckpt" hint="T2S 权重 .ckpt" />
                  <InputField label="SoVITS 模型" value={sovitsModelPath} onChange={setSovitsModelPath}
                    placeholder="GPT_SoVITS/pretrained_models/xxx.pth" hint="VITS 权重 .pth" />
                  <InputField label="合成语言" value={textLang} onChange={setTextLang}
                    placeholder="zh" hint="zh | en | ja" />
                  <InputField label="参考音频" value={refAudioPath} onChange={setRefAudioPath}
                    placeholder="留空使用内置参考音频" hint="留空则自动使用应用自带的参考音频" />
                  <InputField label="参考文本" value={promptText} onChange={setPromptText}
                    placeholder="参考音频对应文字" hint="与参考音频内容一致" />
                  <InputField label="参考语言" value={promptLang} onChange={setPromptLang}
                    placeholder="zh" hint="zh | en | ja" />
                </>
              ) : (
                <>
                  <InputField label="整合包路径" value={genieTtsWorkPath} onChange={setGenieTtsWorkPath}
                    placeholder="留空使用系统 Python" hint="含 runtime/python.exe，留空则用系统 python" />
                  <InputField label="ONNX 模型目录" value={onnxModelDir} onChange={setOnnxModelDir}
                    placeholder="请选择外置 ONNX 模型目录" hint="模型不随安装包分发，需自行准备并填写目录" />
                  <InputField label="参考音频" value={refAudioPath} onChange={setRefAudioPath}
                    placeholder="留空使用内置参考音频" hint="留空则自动使用应用自带的芙宁娜参考音频" />
                  <InputField label="参考文本" value={promptText} onChange={setPromptText}
                    placeholder="参考音频对应文字" hint="与参考音频内容一致" />
                  <InputField label="参考语言" value={promptLang} onChange={setPromptLang}
                    placeholder="zh" hint="zh | en | ja" />
                </>
              )}
              <div>
                <label className="block text-[11px] font-medium text-surface-500 dark:text-surface-400 mb-1">
                  语速 <span className="text-cyan-500 ml-1">{speedFactor.toFixed(2)}</span>
                </label>
                <input
                  type="range" min="0.5" max="2.0" step="0.05" value={speedFactor}
                  onChange={(e) => setSpeedFactor(parseFloat(e.target.value))}
                  className="w-full h-1.5 rounded-full appearance-none bg-surface-200 dark:bg-surface-700 accent-cyan-500 cursor-pointer"
                />
                <div className="flex justify-between mt-0.5">
                  <span className="text-[9px] text-surface-400 dark:text-surface-600">慢 0.5</span>
                  <span className="text-[9px] text-surface-400 dark:text-surface-600">快 2.0</span>
                </div>
              </div>
            </>
          )}

          <div className="border-t border-surface-200 pt-3 dark:border-surface-700/30">
            <p className="mb-3 text-[11px] font-medium text-surface-600 dark:text-surface-300">
              本地实时语音
            </p>
            <div className="space-y-3">
              <div className="rounded-lg border border-surface-200 bg-surface-50 p-3 dark:border-surface-700/50 dark:bg-surface-800/40">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-medium text-surface-700 dark:text-surface-200">
                      本地语音检测
                    </p>
                    <p className="mt-0.5 text-[10px] text-surface-400 dark:text-surface-500">
                      配置来源：{{
                        settings: '手工设置',
                        manifest: '自动发现的 runtime.json',
                        none: '未配置',
                      }[voiceRuntimeSource]}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { void handleVoiceProbe() }}
                    disabled={probingVoice}
                    className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-[10px] font-medium text-cyan-600 transition-colors hover:bg-cyan-500/20 disabled:cursor-wait disabled:opacity-60 dark:text-cyan-400"
                  >
                    {probingVoice ? '正在加载模型…' : '保存后完整检测'}
                  </button>
                </div>
                {voiceHealth && (
                  <div className="mt-3 space-y-1.5">
                    <p className={`text-[10px] font-medium ${
                      voiceHealth.status === 'ready'
                        ? 'text-emerald-500'
                        : voiceHealth.status === 'degraded'
                          ? 'text-amber-500'
                          : 'text-red-500'
                    }`}>
                      {{
                        ready: '环境可用',
                        degraded: '环境可用，但存在降级项',
                        blocked: '环境不可用',
                      }[voiceHealth.status]}
                    </p>
                    {voiceHealth.checks.map((check) => (
                      <p
                        key={check.id}
                        className="text-[10px] text-surface-500 dark:text-surface-400"
                      >
                        <span className={
                          check.status === 'pass'
                            ? 'text-emerald-500'
                            : check.status === 'warn'
                              ? 'text-amber-500'
                              : 'text-red-500'
                        }>
                          {check.status === 'pass' ? '✓' : check.status === 'warn' ? '!' : '×'}
                        </span>{' '}
                        {check.message}
                      </p>
                    ))}
                    {voiceDiagnostics.sessions.length > 0 && (
                      <div className="mt-2 border-t border-surface-200 pt-2 dark:border-surface-700/50">
                        <p className="mb-1 text-[10px] font-medium text-surface-600 dark:text-surface-300">
                          最近话语延迟
                        </p>
                        {voiceDiagnostics.sessions.slice(-3).reverse().map((session) => (
                          <div
                            key={session.utteranceId}
                            className="grid grid-cols-3 gap-1 text-[9px] text-surface-500 dark:text-surface-400"
                          >
                            <span className={session.targets.interruptStop === 'fail' ? 'text-red-500' : ''}>
                              打断 {session.interruptStopLatencyMs === undefined ? '—' : `${session.interruptStopLatencyMs}ms`}
                            </span>
                            <span className={session.targets.segmentation === 'fail' ? 'text-red-500' : ''}>
                              分段 {session.segmentationMs === undefined ? '—' : `${session.segmentationMs}ms`}
                            </span>
                            <span className={session.targets.firstAudio === 'fail' ? 'text-red-500' : ''}>
                              首音 {session.firstAudioLatencyMs === undefined ? '—' : `${session.firstAudioLatencyMs}ms`}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => { void copyVoiceReport() }}
                      className="pt-1 text-[10px] text-cyan-600 hover:underline dark:text-cyan-400"
                    >
                      {copiedVoiceReport ? '已复制' : '复制诊断报告'}
                    </button>
                  </div>
                )}
              </div>
              <InputField
                label="Python 路径"
                value={voicePythonPath}
                onChange={setVoicePythonPath}
                placeholder="C:\Python311\python.exe"
                hint="显式选择安装了 voice_requirements.txt 依赖的 Python；不会使用 shell。"
              />
              <InputField
                label="faster-whisper 模型目录"
                value={voiceModelPath}
                onChange={setVoiceModelPath}
                placeholder="D:\models\whisper-large-v3-turbo"
                hint="模型保持外置，不会进入 Furina 安装包。"
              />
              <InputField
                label="转写语言"
                value={voiceLanguage}
                onChange={setVoiceLanguage}
                placeholder="zh"
                hint="首版默认中文；可填写 faster-whisper 支持的语言代码。"
              />
              <div className="grid grid-cols-2 gap-2">
                <SelectField
                  label="设备"
                  value={voiceDevice}
                  onChange={(value) =>
                    setVoiceDevice(value as typeof voiceDevice)}
                  options={[
                    ['auto', '自动'],
                    ['cpu', 'CPU'],
                    ['cuda', 'CUDA'],
                  ]}
                />
                <SelectField
                  label="计算精度"
                  value={voiceComputeType}
                  onChange={(value) =>
                    setVoiceComputeType(
                      value as typeof voiceComputeType,
                    )}
                  options={[
                    ['auto', '自动'],
                    ['int8', 'int8'],
                    ['int8_float16', 'int8_float16'],
                    ['float16', 'float16'],
                  ]}
                />
              </div>
            </div>
          </div>

          <div className="border-t border-surface-200 pt-3 dark:border-surface-700/30">
            <p className="mb-3 text-[11px] font-medium text-surface-600 dark:text-surface-300">
              有限主动性
            </p>
            <ToggleField
              label="允许主动问候与找话题"
              checked={voiceProactivityEnabled}
              onChange={setVoiceProactivityEnabled}
            />
            <div className="mt-3">
              <ToggleField
                label="立即勿扰"
                checked={voiceDoNotDisturb}
                onChange={setVoiceDoNotDisturb}
              />
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2">
              <NumberField
                label="勿扰开始"
                value={voiceQuietHoursStart}
                min={0}
                max={23}
                onChange={setVoiceQuietHoursStart}
              />
              <NumberField
                label="勿扰结束"
                value={voiceQuietHoursEnd}
                min={0}
                max={23}
                onChange={setVoiceQuietHoursEnd}
              />
              <NumberField
                label="安静分钟"
                value={voiceSilenceMinutes}
                min={1}
                max={120}
                onChange={setVoiceSilenceMinutes}
              />
            </div>
            <p className="mt-2 text-[10px] text-surface-400 dark:text-surface-600">
              默认 20 分钟冷却、每小时最多两次；转写、生成、播放或授权期间不会主动开口。
            </p>
          </div>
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

const SelectField: React.FC<{
  label: string
  value: string
  onChange: (value: string) => void
  options: Array<[string, string]>
}> = ({ label, value, onChange, options }) => (
  <div>
    <label className="mb-1 block text-[11px] font-medium text-surface-500 dark:text-surface-400">
      {label}
    </label>
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="w-full rounded-lg border border-surface-300 bg-surface-100 px-2 py-2 text-xs text-surface-900 focus:outline-none dark:border-surface-600/50 dark:bg-surface-800 dark:text-white"
    >
      {options.map(([option, text]) => (
        <option key={option} value={option}>{text}</option>
      ))}
    </select>
  </div>
)

const NumberField: React.FC<{
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
}> = ({ label, value, min, max, onChange }) => (
  <div>
    <label className="mb-1 block text-[10px] text-surface-500 dark:text-surface-400">
      {label}
    </label>
    <input
      type="number"
      value={value}
      min={min}
      max={max}
      onChange={(event) => {
        const next = Number(event.target.value)
        if (Number.isFinite(next)) {
          onChange(Math.max(min, Math.min(max, Math.floor(next))))
        }
      }}
      className="w-full rounded-lg border border-surface-300 bg-surface-100 px-2 py-2 text-xs text-surface-900 focus:outline-none dark:border-surface-600/50 dark:bg-surface-800 dark:text-white"
    />
  </div>
)

export default React.memo(SettingsDialog)
