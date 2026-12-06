import type { ToolCall } from '../../../shared/types'

const labels: Record<string, string> = { read: '读取文件', write: '写入文件', edit: '编辑文件', ls: '列出目录', find: '查找文件', grep: '搜索内容', powershell: '运行命令', web_search: '搜索网页', fetch_webpage: '读取网页', open_webpage: '打开网页' }
const statuses = { pending: '等待', running: '执行中', done: '完成', error: '失败或中断' }

function toolLabel(name: string): string {
  if (labels[name]) return labels[name]
  if (name.startsWith('mcp__')) {
    const rest = name.slice('mcp__'.length)
    const separator = rest.indexOf('__')
    if (separator > 0) {
      return `MCP · ${rest.slice(0, separator)} / ${rest.slice(separator + 2)}`
    }
    return `MCP · ${rest}`
  }
  return name
}

export default function ToolActivity({ tools }: { tools: ToolCall[] }) {
  const busy = tools.some(tool => tool.status === 'running' || tool.status === 'pending')
  return <details className="my-2 w-full rounded-xl border border-surface-200 dark:border-surface-700 text-xs text-surface-700 dark:text-surface-300">
    <summary className="cursor-pointer px-4 py-3">{busy ? '正在使用工具' : '工具活动'} · {tools.length} 项</summary>
    <div className="space-y-2 px-3 pb-3">{tools.map(tool => <details key={tool.id} className="rounded-lg bg-surface-100 dark:bg-surface-800 p-3">
      <summary className="cursor-pointer break-all">{toolLabel(tool.name)} · {statuses[tool.status]} {typeof tool.arguments.path === 'string' ? `· ${tool.arguments.path}` : ''}</summary>
      <p className="mt-3 text-surface-400">参数</p>
      <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-all py-2">{JSON.stringify(tool.arguments, null, 2)}</pre>
      {tool.result !== undefined && <><p className="text-surface-400">输出{tool.exitCode !== undefined ? ` · 退出码 ${tool.exitCode}` : ''}{tool.durationMs !== undefined ? ` · ${(tool.durationMs / 1000).toFixed(1)} 秒` : ''}</p><pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all py-2">{tool.result}</pre></>}
      {tool.diff && <><p className="text-surface-400">文件变更</p><pre className="max-h-72 overflow-auto py-2">{tool.diff}</pre></>}
    </details>)}</div>
  </details>
}
