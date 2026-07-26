import { shell } from 'electron'
import { loadSettings } from '../storage/settings'
import { stripHtml, extractMainContent } from '../utils/html'

// ===== 工具函数 =====

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

async function fetchWithTimeout(
  url: string,
  timeoutMs = 5000,
  headers?: Record<string, string>,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...headers,
      },
    })
  } finally {
    clearTimeout(timer)
  }
}

// ===== web_search（Tavily AI 搜索） =====

const TAVILY_URL = 'https://api.tavily.com/search'

export async function executeWebSearch(
  query: string,
): Promise<string | null> {
  const settings = loadSettings()
  if (!settings.tavilyApiKey) {
    return '搜索功能还没配置好——需要在设置里填一下 Tavily API Key。去 https://tavily.com 注册就能拿到免费的。'
  }

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)

    const res = await fetch(TAVILY_URL, {
      method: 'POST',
      signal: controller.signal,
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

    clearTimeout(timer)

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return '搜索 API Key 好像不对——检查一下设置里的 Tavily Key 填对了没有。'
      }
      if (res.status === 429) {
        return '搜索太频繁了，等几秒再试。'
      }
      console.error(`[Tavily] HTTP ${res.status}`)
      return null
    }

    const data = await res.json()
    const parts: string[] = []

    // AI 生成的答案摘要
    if (data.answer && typeof data.answer === 'string' && data.answer.trim()) {
      parts.push(data.answer.trim())
    }

    // 搜索结果列表
    const results = data.results
    if (results && Array.isArray(results) && results.length > 0) {
      const lines = results.map(
        (r: { title?: string; url?: string; content?: string }) =>
          `• ${r.title || '(无标题)'}${r.url ? `\n  🔗 ${r.url}` : ''}${r.content ? `\n  ${r.content}` : ''}`,
      )
      parts.push(`搜到了 ${results.length} 条结果：\n${lines.join('\n')}`)
    }

    if (parts.length === 0) return null
    return parts.join('\n\n')
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return '搜索超时了，可能是网络不太好。等会再试试。'
    }
    console.error('[Tavily] Search error:', err)
    return null
  }
}

// ===== fetch_webpage =====

const MAX_PAGE_CHARS = 8000

export async function executeFetchWebpage(
  url: string,
): Promise<string> {
  try {
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url
    new URL(url)

    const res = await fetchWithTimeout(url, 8000)

    // 检查 HTTP 错误状态，避免将 404/500 等错误页面的内容当作正文
    if (!res.ok) {
      if (res.status === 404) return `这个网页（${url}）不存在（404）。`
      if (res.status === 403 || res.status === 401) return `这个网页（${url}）拒绝访问（${res.status}）。`
      if (res.status >= 500) return `这个网页（${url}）的服务器出错了（${res.status}）。`
      return `无法获取 ${url}（HTTP ${res.status}）。`
    }

    const html = await res.text()

    let text = extractMainContent(html)
    if (!text || text.length < 100) {
      text = stripHtml(html)
    }

    // 页面太干净 → 很可能是动态加载的，内容拿不到
    const looksEmpty =
      text.length < 80 ||
      (html.length > 3000 && text.length < 100)

    if (looksEmpty) {
      if (text.length < 30) {
        return `这个网页（${url}）好像打不开——可能是那种需要浏览器才能加载的网站。换个网站试试，或者直接在浏览器里打开。`
      }
    }

    if (text.length > MAX_PAGE_CHARS) {
      text = text.slice(0, MAX_PAGE_CHARS) + '...（后面还有，太长了）'
    }

    if (!text || text.length < 20) {
      return `这个网页（${url}）没读到什么内容。换个网站试试。`
    }

    return `打开了 ${url}，读到这些：\n${text}`
  } catch (err: any) {
    if (err?.message?.includes('aborted')) {
      return `打开 ${url} 超时了，可能网不太好。换个网站试试。`
    }
    return `这个网页（${url}）打不开。`
  }
}

// ===== open_webpage =====

export async function executeOpenWebpage(
  url: string,
): Promise<string> {
  try {
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url
    const parsed = new URL(url)
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return '这个链接打不开，只能打开普通网页。'
    }
    await shell.openExternal(url)
    return `已经打开了 ${url}`
  } catch {
    return '这个网址好像不对，打不开。'
  }
}
