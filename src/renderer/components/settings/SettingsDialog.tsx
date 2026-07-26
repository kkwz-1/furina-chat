import React, { useState, useEffect } from 'react'
import { useChatStore } from '../../store/chatStore'

interface SettingsDialogProps {
  isOpen: boolean
  onClose: () => void
}

const SettingsDialog: React.FC<SettingsDialogProps> = ({ isOpen, onClose }) => {
  const [baseURL, setBaseURL] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [tavilyApiKey, setTavilyApiKey] = useState('')
  const [model, setModel] = useState('')
  const [characterName, setCharacterName] = useState('')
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
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string } | undefined>>({})

  useEffect(() => {
    if (isOpen) {
      window.api.getSettings().then((s) => {
        setBaseURL(s.baseURL || '')
        setApiKey(s.apiKey || '')
        setTavilyApiKey(s.tavilyApiKey || '')
        setModel(s.model || '')
        setCharacterName(s.characterName || '')
        setEmbeddingEnabled(s.embeddingEnabled ?? false)
        setEmbeddingModel(s.embeddingModel || '')
        setEmbeddingApiKey(s.embeddingApiKey || '')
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
      })
    }
  }, [isOpen])

  const handleTest = async (service: string) => {
    setTesting((t) => ({ ...t, [service]: true }))
    setTestResults((r) => ({ ...r, [service]: undefined }))
    try {
      const result = await window.api.testConnection(
        { apiKey, baseURL, model, tavilyApiKey, embeddingEnabled, embeddingModel, embeddingApiKey, embeddingBaseURL },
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
    await window.api.setSettings({
      baseURL, apiKey, tavilyApiKey, model, characterName,
      embeddingEnabled, embeddingModel, embeddingApiKey, embeddingBaseURL, vectorWeight,
      ttsEnabled, ttsEngine, gptSovitsWorkPath, gptModelPath, sovitsModelPath, textLang,
      genieTtsWorkPath, onnxModelDir,
      refAudioPath, promptText, promptLang, speedFactor,
    })
    // 同步内存中的角色名，标题栏/铭牌立即生效（无需重启）
    useChatStore.setState({ characterName })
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
          <InputField
            label="API 地址" value={baseURL} onChange={setBaseURL}
            placeholder="https://api.deepseek.com/v1" hint="API 服务端点，兼容 OpenAI 格式即可"
          />
          <InputField
            label="API Key" value={apiKey} onChange={setApiKey}
            placeholder="sk-..." type="password" hint="你的 API 密钥，不会上传到任何第三方"
            onTest={() => handleTest('chat')} testing={testing['chat']} testResult={testResults['chat']}
          />
          <InputField
            label="Tavily API Key" value={tavilyApiKey} onChange={setTavilyApiKey}
            placeholder="tvly-..." type="password" hint="AI 搜索专用 Key，去 tavily.com 免费注册。每月 1000 次免费搜索"
            onTest={() => handleTest('tavily')} testing={testing['tavily']} testResult={testResults['tavily']}
          />
          <InputField
            label="模型名称" value={model} onChange={setModel}
            placeholder="deepseek-v4-pro" hint="完整的模型 ID，如 deepseek-v4-pro、deepseek-v4-flash"
          />
          <InputField
            label="角色名称" value={characterName} onChange={setCharacterName}
            placeholder="芙宁娜" hint="AI 伙伴的名字，会出现在对话和 System Prompt 中"
          />

          <div className="border-t border-surface-200 dark:border-surface-700/30 pt-1" />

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
                label="嵌入 Key" value={embeddingApiKey} onChange={setEmbeddingApiKey}
                placeholder="留空则使用主 API Key" type="password" hint="独立的嵌入 API 密钥。支持 OpenAI 或任何兼容服务"
                onTest={() => handleTest('embedding')} testing={testing['embedding']} testResult={testResults['embedding']}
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
            GPT-SoVITS（音质最佳）或 Genie-TTS（轻量 ONNX，模型已内置）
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
                    placeholder="留空使用内置模型" hint="留空则自动使用应用自带的芙宁娜 ONNX 模型" />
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
            onClick={handleSave}
            className="px-5 py-1.5 rounded-lg text-xs font-medium bg-amber-500/10 dark:bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 dark:hover:bg-amber-500/25 active:scale-95 transition-all"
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
}> = ({ label, value, onChange, placeholder, hint, type, onTest, testing, testResult }) => (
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
    </div>
    {testResult && (
      <p className={`mt-1 text-[10px] ${testResult.ok ? 'text-emerald-500 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}`}>
        {testResult.ok ? '✓' : '✗'} {testResult.message}
      </p>
    )}
    {!testResult && <p className="mt-1 text-[10px] text-surface-400 dark:text-surface-600">{hint}</p>}
  </div>
)

export default React.memo(SettingsDialog)
