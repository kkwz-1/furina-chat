import electron from 'electron'
const { shell } = electron
import { loadSettings } from '../storage/settings'
import { stripHtml, extractMainContent } from '../utils/html'
import { SafeHttpError, safeFetchText } from '../security/safe-http'
import type { AppSettings } from '../../shared/types'

const TAVILY_URL = 'https://api.tavily.com/search'
const MAX_PAGE_CHARS = 8_000
const TOOL_TIMEOUT_MS = 8_000

export async function executeWebSearch(
  query: string,
  signal?: AbortSignal,
  settings: AppSettings = loadSettings(),
): Promise<string | null> {
  throwIfAborted(signal)
  if (!settings.tavilyApiKey) {
    return '搜索功能还没有配置好——请先在设置里填写 Tavily API Key。'
  }

  const operation = createTimedSignal(signal, TOOL_TIMEOUT_MS)
  try {
    const response = await fetch(TAVILY_URL, {
      method: 'POST',
      signal: operation.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.tavilyApiKey}`,
      },
      body: JSON.stringify({
        query,
        search_depth: 'basic',
        max_results: 8,
        include_answer: true,
        include_raw_content: false,
      }),
    })

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        return '搜索 API Key 无效，请检查设置里的 Tavily Key。'
      }
      if (response.status === 429) {
        return '搜索请求太频繁了，请稍后再试。'
      }
      console.error(`[Tavily] HTTP ${response.status}`)
      return null
    }

    const data = (await response.json()) as {
      answer?: unknown
      results?: unknown
    }
    throwIfAborted(signal)

    const parts: string[] = []
    if (typeof data.answer === 'string' && data.answer.trim()) {
      parts.push(data.answer.trim())
    }

    if (Array.isArray(data.results) && data.results.length > 0) {
      const lines = data.results.map((item) => {
        const result = item as {
          title?: string
          url?: string
          content?: string
        }
        return `• ${result.title || '（无标题）'}${result.url ? `\n  🔗 ${result.url}` : ''}${result.content ? `\n  ${result.content}` : ''}`
      })
      parts.push(`找到 ${data.results.length} 条结果：\n${lines.join('\n')}`)
    }

    return parts.length > 0 ? parts.join('\n\n') : null
  } catch (_error) {
    if (signal?.aborted) throw asAbortError(signal.reason)
    if (operation.timedOut()) {
      return '搜索超时了，可能是网络不稳定，请稍后再试。'
    }
    console.error('[Tavily] Search failed')
    return null
  } finally {
    operation.cleanup()
  }
}

export async function executeFetchWebpage(
  input: string,
  signal?: AbortSignal,
): Promise<string> {
  throwIfAborted(signal)
  const url = /^https?:\/\//i.test(input) ? input : `https://${input}`

  try {
    const response = await safeFetchText(url, {
      signal,
      timeoutMs: TOOL_TIMEOUT_MS,
      maxRedirects: 3,
      maxBytes: 2 * 1024 * 1024,
    })

    if (response.status === 404) {
      return `这个网页（${url}）不存在（404）。`
    }
    if (response.status === 401 || response.status === 403) {
      return `这个网页（${url}）拒绝访问（${response.status}）。`
    }
    if (response.status >= 500) {
      return `这个网页（${url}）的服务器出错了（${response.status}）。`
    }
    if (response.status < 200 || response.status >= 300) {
      return `无法获取 ${url}（HTTP ${response.status}）。`
    }

    const html = response.text
    let text = extractMainContent(html)
    if (!text || text.length < 100) text = stripHtml(html)

    const looksEmpty =
      text.length < 80 || (html.length > 3_000 && text.length < 100)
    if (looksEmpty && text.length < 30) {
      return `这个网页（${url}）没有可读取的正文，可能需要浏览器执行脚本后才能加载。`
    }

    if (text.length > MAX_PAGE_CHARS) {
      text = `${text.slice(0, MAX_PAGE_CHARS)}…（后文已截断）`
    }
    if (!text || text.length < 20) {
      return `这个网页（${url}）没有读到有效内容。`
    }

    return `打开了 ${response.url}，读到这些内容：\n${text}`
  } catch (error) {
    if (
      signal?.aborted ||
      (error instanceof SafeHttpError && error.code === 'ABORTED')
    ) {
      throw asAbortError(signal?.reason ?? error)
    }
    if (error instanceof SafeHttpError) {
      if (error.code === 'TIMEOUT') {
        return `打开 ${url} 超时了，请稍后再试。`
      }
      if (error.code === 'BLOCKED_ADDRESS') {
        return '出于安全原因，不能读取本机、内网或保留网络地址。'
      }
      if (error.code === 'CREDENTIALS_FORBIDDEN') {
        return '出于安全原因，不能读取网址中带有账号或密码的页面。'
      }
      if (
        error.code === 'INVALID_URL' ||
        error.code === 'UNSUPPORTED_PROTOCOL'
      ) {
        return '这个网址无效，只能读取普通的 HTTP 或 HTTPS 网页。'
      }
      if (error.code === 'UNSUPPORTED_CONTENT_TYPE') {
        return '这个链接不是可读取的 HTML 网页。'
      }
      if (error.code === 'RESPONSE_TOO_LARGE') {
        return '这个网页内容太大，已停止读取。'
      }
      if (error.code === 'REDIRECT_LIMIT') {
        return '这个网页重定向次数太多，已停止读取。'
      }
    }
    return `这个网页（${url}）暂时无法打开。`
  }
}

export async function executeOpenWebpage(url: string): Promise<string> {
  try {
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`
    const parsed = new URL(url)
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    ) {
      return '这个链接打不开，只能打开普通网页。'
    }
    await shell.openExternal(parsed.href)
    return `已经打开了 ${parsed.href}`
  } catch {
    return '这个网址无效，无法打开。'
  }
}

function createTimedSignal(
  rootSignal: AbortSignal | undefined,
  timeoutMs: number,
): {
  signal: AbortSignal
  timedOut(): boolean
  cleanup(): void
} {
  const controller = new AbortController()
  let didTimeOut = false
  const abortFromRoot = () => controller.abort(asAbortError(rootSignal?.reason))

  if (rootSignal?.aborted) abortFromRoot()
  else rootSignal?.addEventListener('abort', abortFromRoot, { once: true })

  const timer = setTimeout(() => {
    didTimeOut = true
    controller.abort(asAbortError(new Error('Tool timeout')))
  }, timeoutMs)
  timer.unref?.()

  return {
    signal: controller.signal,
    timedOut: () => didTimeOut,
    cleanup() {
      clearTimeout(timer)
      rootSignal?.removeEventListener('abort', abortFromRoot)
    },
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw asAbortError(signal.reason)
}

function asAbortError(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  const error = new Error('The operation was aborted', { cause: reason })
  error.name = 'AbortError'
  return error
}
