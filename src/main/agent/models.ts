import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import type { AppSettings } from '../../shared/types'

export function selectedModel(settings: AppSettings) {
  switch (settings.provider) {
    case 'openai': return { provider: 'openai', id: settings.openaiModel, key: settings.openaiApiKey ?? '' }
    case 'anthropic': return { provider: 'anthropic', id: settings.anthropicModel, key: settings.anthropicApiKey ?? '' }
    case 'google': return { provider: 'google', id: settings.geminiModel, key: settings.geminiApiKey ?? '' }
    default: return { provider: 'furina-custom', id: settings.model, key: settings.apiKey }
  }
}

export function createModelCatalog() {
  return ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  })
}

/** Each run owns its credentials and model configuration, including compaction. */
export async function createRunModel(settings: AppSettings, signal?: AbortSignal) {
  const selected = selectedModel(settings)
  if (!selected.key || !selected.id) throw new Error('MODEL_NOT_CONFIGURED')
  const runtime = await createModelCatalog()
  if (settings.provider === 'custom') {
    let endpoint: URL
    try {
      endpoint = new URL(settings.baseURL)
    } catch {
      throw new Error('INVALID_MODEL_ENDPOINT')
    }
    if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
      throw new Error('INVALID_MODEL_ENDPOINT')
    }
    runtime.registerProvider(selected.provider, {
      baseUrl: endpoint.href.replace(/\/$/, ''),
      api: 'openai-completions',
      authHeader: true,
      models: [{
        id: selected.id,
        name: selected.id,
        reasoning: false,
        input: settings.customSupportsVision ? ['text', 'image'] : ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: Math.min(2_000_000, Math.max(4_096, Math.round(settings.customContextWindow || 128_000))),
        maxTokens: 8_192,
      }],
    })
  }
  const model = runtime.getModel(selected.provider, selected.id)
  if (!model) throw new Error('MODEL_NOT_FOUND')
  signal?.throwIfAborted()
  await runtime.setRuntimeApiKey(selected.provider, selected.key, { signal })
  return { runtime, model }
}

export async function completeText(
  settings: AppSettings, systemPrompt: string, text: string, signal?: AbortSignal,
): Promise<string> {
  const { runtime, model } = await createRunModel(settings, signal)
  const response = await runtime.completeSimple(model, {
    systemPrompt,
    messages: [{ role: 'user', content: text, timestamp: Date.now() }],
  }, { signal, maxTokens: 1_024 })
  if (response.stopReason === 'error' || response.stopReason === 'aborted') {
    throw new Error('MODEL_REQUEST_FAILED')
  }
  return response.content.filter(block => block.type === 'text').map(block => block.text).join('')
}
