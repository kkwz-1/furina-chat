/**
 * OpenAI 兼容客户端缓存
 * 避免每次请求都创建新实例
 */

import OpenAI from 'openai'
import { loadSettings } from '../storage/settings'
import type { AppSettings } from '../../shared/types'

let cachedClient: OpenAI | null = null
let cachedKey = ''
let cachedURL = ''

const DEFAULT_TIMEOUT = 60000

export function getOrCreateClient(
  settings: AppSettings = loadSettings(),
): OpenAI {
  const key = settings.apiKey || ''
  const url = settings.baseURL || 'https://api.deepseek.com/v1'

  if (key !== cachedKey || url !== cachedURL || !cachedClient) {
    cachedClient = new OpenAI({
      apiKey: key,
      baseURL: url,
      timeout: DEFAULT_TIMEOUT,
    })
    cachedKey = key
    cachedURL = url
  }

  return cachedClient
}

/** 强制重建聊天客户端（设置变更后调用） */
export function resetClient(): void {
  cachedClient = null
  cachedKey = ''
  cachedURL = ''
}
