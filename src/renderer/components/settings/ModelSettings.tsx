import { useEffect, useState } from 'react'
import type { SettingsUpdate, SettingsView } from '../../../shared/settings'

const fields = {
  custom: { model: 'model', key: 'apiKey', has: 'hasApiKey', clear: 'clearApiKey' },
  openai: { model: 'openaiModel', key: 'openaiApiKey', has: 'hasOpenaiApiKey', clear: 'clearOpenaiApiKey' },
  anthropic: { model: 'anthropicModel', key: 'anthropicApiKey', has: 'hasAnthropicApiKey', clear: 'clearAnthropicApiKey' },
  google: { model: 'geminiModel', key: 'geminiApiKey', has: 'hasGeminiApiKey', clear: 'clearGeminiApiKey' },
} as const
const inputClass = 'mt-1 w-full rounded-lg border border-surface-300 dark:border-surface-600 bg-surface-50 dark:bg-surface-800 px-3 py-2 text-sm text-surface-900 dark:text-white'

const MIN_CONTEXT_WINDOW = 4096
const MAX_CONTEXT_WINDOW = 2000000
const DEFAULT_CONTEXT_WINDOW = 128000

function clampContextWindow(value: number): number {
  return Math.min(MAX_CONTEXT_WINDOW, Math.max(MIN_CONTEXT_WINDOW, Math.trunc(value)))
}

export default function ModelSettings({ settings, onChange }: { settings: SettingsView; onChange: (update: SettingsUpdate) => void }) {
  const [draft, setDraft] = useState<SettingsUpdate>({})
  const [models, setModels] = useState<Array<{ provider: string; id: string; name: string }>>([])
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState('')
  const [contextWindowInput, setContextWindowInput] = useState(() =>
    String(settings.customContextWindow || DEFAULT_CONTEXT_WINDOW),
  )
  useEffect(() => {
    setDraft({})
    setResult('')
    setContextWindowInput(String(settings.customContextWindow || DEFAULT_CONTEXT_WINDOW))
    onChange({})
  }, [settings, onChange])
  useEffect(() => { void window.api.getModels().then(setModels).catch(() => setModels([])) }, [])
  const provider = draft.provider ?? settings.provider
  const field = fields[provider]
  const update = (change: SettingsUpdate) => {
    const next = { ...draft, ...change }
    setDraft(next); onChange(next); setResult('')
  }
  const handleContextWindowChange = (rawValue: string) => {
    setContextWindowInput(rawValue)
    if (!rawValue.trim()) return
    const parsed = Number(rawValue)
    if (
      Number.isInteger(parsed) &&
      parsed >= MIN_CONTEXT_WINDOW &&
      parsed <= MAX_CONTEXT_WINDOW
    ) {
      update({ customContextWindow: parsed })
    }
  }
  const handleContextWindowBlur = () => {
    const parsed = Number(contextWindowInput)
    const fallback = draft.customContextWindow ?? settings.customContextWindow ?? DEFAULT_CONTEXT_WINDOW
    const normalized = Number.isFinite(parsed) && contextWindowInput.trim() !== ''
      ? clampContextWindow(parsed)
      : clampContextWindow(fallback)
    setContextWindowInput(String(normalized))
    if (normalized !== (draft.customContextWindow ?? settings.customContextWindow)) {
      update({ customContextWindow: normalized })
    }
  }
  const test = async () => {
    setTesting(true)
    try { setResult((await window.api.testConnection({ ...draft }, 'chat')).message) }
    catch { setResult('连接失败，请检查配置。') }
    finally { setTesting(false) }
  }
  return <div className="space-y-3 text-xs text-surface-600 dark:text-surface-300">
    <label className="block">模型供应商
      <select className={inputClass} value={provider} onChange={event => update({ provider: event.target.value as SettingsView['provider'] })}>
        <option value="custom">自定义 · OpenAI 兼容</option><option value="openai">OpenAI</option>
        <option value="anthropic">Anthropic</option><option value="google">Gemini</option>
      </select>
    </label>
    {provider === 'custom' && <>
      <label className="block">API 地址
        <input className={inputClass} value={draft.baseURL ?? settings.baseURL} onChange={event => update({ baseURL: event.target.value })} placeholder="https://api.example.com/v1" />
      </label>
    </>}
    <label className="block">模型
      <input className={inputClass} list="pi-models" value={draft[field.model] ?? settings[field.model]} onChange={event => update({ [field.model]: event.target.value })} placeholder="选择或输入模型 ID" />
      <datalist id="pi-models">{models.filter(model => model.provider === provider).map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</datalist>
    </label>
    {provider === 'custom' && (
      <div className="space-y-2.5 rounded-lg border border-surface-200 dark:border-surface-700/60 bg-surface-100/50 dark:bg-surface-800/40 p-2.5">
        <label className="flex items-center justify-between gap-2 cursor-pointer">
          <span>支持图片输入 (Vision)</span>
          <input
            type="checkbox"
            checked={draft.customSupportsVision ?? settings.customSupportsVision}
            onChange={event => update({ customSupportsVision: event.target.checked })}
            className="h-4 w-4 rounded accent-amber-500"
          />
        </label>
        <label className="block">上下文窗口 (tokens)
          <input
            type="number"
            min={MIN_CONTEXT_WINDOW}
            max={MAX_CONTEXT_WINDOW}
            step={1024}
            className={inputClass}
            value={contextWindowInput}
            onChange={event => handleContextWindowChange(event.target.value)}
            onBlur={handleContextWindowBlur}
            placeholder="128000"
          />
          <span className="mt-1 block text-[10px] text-surface-400">
            范围 4,096 – 2,000,000 tokens，默认 128,000
          </span>
        </label>
      </div>
    )}
    <label className="block">API Key
      <input className={inputClass} type="password" autoComplete="off" value={draft[field.key] ?? ''} onChange={event => update({ [field.key]: event.target.value, [field.clear]: false })} placeholder={settings[field.has] ? '已安全保存；留空保持不变' : '输入 API Key'} />
    </label>
    <div className="flex items-center justify-between gap-3">
      <label className="flex items-center gap-2"><input type="checkbox" checked={draft[field.clear] ?? false} onChange={event => update({ [field.clear]: event.target.checked, [field.key]: '' })} />清除当前供应商密钥</label>
      <button type="button" className="text-amber-600 dark:text-amber-400" disabled={testing} onClick={() => { void test() }}>{testing ? '连接中…' : '测试连接'}</button>
    </div>
    {result && <p role="status">{result}</p>}
    <p className="text-[10px] text-surface-400">各供应商独立保存。修改在下一次任务运行时生效。</p>
  </div>
}
