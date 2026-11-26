import { useEffect, useState } from 'react'
import type { SettingsUpdate, SettingsView } from '../../../shared/settings'

const fields = {
  custom: { model: 'model', key: 'apiKey', has: 'hasApiKey', clear: 'clearApiKey' },
  openai: { model: 'openaiModel', key: 'openaiApiKey', has: 'hasOpenaiApiKey', clear: 'clearOpenaiApiKey' },
  anthropic: { model: 'anthropicModel', key: 'anthropicApiKey', has: 'hasAnthropicApiKey', clear: 'clearAnthropicApiKey' },
  google: { model: 'geminiModel', key: 'geminiApiKey', has: 'hasGeminiApiKey', clear: 'clearGeminiApiKey' },
} as const
const inputClass = 'mt-1 w-full rounded-lg border border-surface-300 dark:border-surface-600 bg-surface-50 dark:bg-surface-800 px-3 py-2 text-sm text-surface-900 dark:text-white'

export default function ModelSettings({ settings, onChange }: { settings: SettingsView; onChange: (update: SettingsUpdate) => void }) {
  const [draft, setDraft] = useState<SettingsUpdate>({})
  const [models, setModels] = useState<Array<{ provider: string; id: string; name: string }>>([])
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState('')
  useEffect(() => { setDraft({}); setResult(''); onChange({}) }, [settings, onChange])
  useEffect(() => { void window.api.getModels().then(setModels).catch(() => setModels([])) }, [])
  const provider = draft.provider ?? settings.provider
  const field = fields[provider]
  const update = (change: SettingsUpdate) => {
    const next = { ...draft, ...change }
    setDraft(next); onChange(next); setResult('')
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
    {provider === 'custom' && <label className="block">API 地址
      <input className={inputClass} value={draft.baseURL ?? settings.baseURL} onChange={event => update({ baseURL: event.target.value })} placeholder="https://api.example.com/v1" />
    </label>}
    <label className="block">模型
      <input className={inputClass} list="pi-models" value={draft[field.model] ?? settings[field.model]} onChange={event => update({ [field.model]: event.target.value })} placeholder="选择或输入模型 ID" />
      <datalist id="pi-models">{models.filter(model => model.provider === provider).map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</datalist>
    </label>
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
