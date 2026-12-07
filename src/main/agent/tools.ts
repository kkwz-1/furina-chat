import {
  createReadToolDefinition, createWriteToolDefinition, createEditToolDefinition,
  createLsToolDefinition, createFindToolDefinition, createGrepToolDefinition,
  createPowerShellToolDefinition, createLocalPowerShellOperations,
  generateUnifiedPatch, type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import { access, readFile, writeFile, mkdir, stat, readdir } from 'node:fs/promises'
import { Type, type TSchema, type Static } from 'typebox'
import type { EditSnapshotStore } from './edit-snapshots'
import { resolveWorkspacePath } from './workspace'

export interface WebTools {
  search(query: string, signal?: AbortSignal): Promise<string | null>
  fetch(url: string, signal?: AbortSignal): Promise<string>
  open(url: string): Promise<string>
}

export interface CreateDesktopToolsOptions {
  editSnapshots?: EditSnapshotStore
  sessionId?: string
}

async function withEditSnapshot<T>(
  editSnapshots: EditSnapshotStore | undefined,
  sessionId: string | undefined,
  workspace: string,
  targetPath: string,
  run: () => Promise<{ result: T; getAfterContent: () => Promise<string> }>,
): Promise<T> {
  const capture = editSnapshots && sessionId
    ? await editSnapshots.captureBeforeEdit(sessionId, workspace, targetPath)
    : null
  try {
    const { result, getAfterContent } = await run()
    if (capture && editSnapshots) {
      await editSnapshots.commitEdit(capture, await getAfterContent())
    }
    return result
  } catch (error) {
    if (capture && editSnapshots) {
      await editSnapshots.discardCapture(capture).catch(() => undefined)
    }
    throw error
  }
}

// Pi validates arguments against parameters before execute. Its TUI renderers
// have schema-specific types; only the executable definition crosses this seam.
function desktopTool<T extends TSchema, D, S>(tool: ToolDefinition<T, D, S>): ToolDefinition {
  return {
    name: tool.name, label: tool.label, description: tool.description, parameters: tool.parameters,
    execute: (id, args, signal, update, context) => tool.execute(id, args as Static<T>, signal, update, context),
  }
}

export interface TerminalResult { exitCode: number | null; durationMs: number }
export function createDesktopTools(
  workspace: string | null, web: WebTools,
  onTerminalEnd: (id: string, result: TerminalResult) => void,
  options: CreateDesktopToolsOptions = {},
): ToolDefinition[] {
  const { editSnapshots, sessionId } = options
  const text = (value: string | null) => ({ content: [{ type: 'text' as const, text: value ?? '没有结果。' }], details: {} })
  const tools: ToolDefinition[] = [
    desktopTool({
      name: 'web_search', label: '搜索网页', description: 'Search the web using Tavily.',
      parameters: Type.Object({ query: Type.String() }),
      execute: async (_id, args, signal) => text(await web.search(args.query, signal)),
    }),
    desktopTool({
      name: 'fetch_webpage', label: '读取网页', description: 'Read the text of a public HTTP(S) webpage.',
      parameters: Type.Object({ url: Type.String() }),
      execute: async (_id, args, signal) => text(await web.fetch(args.url, signal)),
    }),
    desktopTool({
      name: 'open_webpage', label: '打开网页', description: 'Open a webpage in the browser. Requires user approval for each call.',
      parameters: Type.Object({ url: Type.String() }),
      execute: async (_id, args, signal) => {
        signal?.throwIfAborted()
        return text(await web.open(args.url))
      },
    }),
  ]
  if (!workspace) return tools
  const checked = (path: string, writing = false) => resolveWorkspacePath(workspace, path, writing)
  const read = async (path: string) => readFile(await checked(path))
  const checkAccess = async (path: string) => access(await checked(path))
  const guardedEdit = desktopTool(createEditToolDefinition(workspace, { operations: {
    readFile: read, access: checkAccess,
    writeFile: async (path, content) => writeFile(await checked(path), content, 'utf8'),
  } }))
  const editExecute = guardedEdit.execute.bind(guardedEdit)
  guardedEdit.execute = async (id, input, signal, onUpdate, context) => {
    const args = input as { path: string }
    return withEditSnapshot(editSnapshots, sessionId, workspace, args.path, async () => {
      const result = await editExecute(id, input, signal, onUpdate, context)
      return {
        result,
        getAfterContent: async () => readFile(await checked(args.path), 'utf8'),
      }
    })
  }
  tools.push(
    desktopTool(createReadToolDefinition(workspace, { operations: { readFile: read, access: checkAccess } })),
    guardedEdit,
    desktopTool(createLsToolDefinition(workspace, { operations: {
      exists: async path => {
        try {
          await checked(path)
          return true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
          throw error
        }
      },
      stat: async path => stat(await checked(path)),
      readdir: async path => readdir(await checked(path)),
    } })),
    desktopTool(createFindToolDefinition(workspace)),
    desktopTool(createGrepToolDefinition(workspace, { operations: {
      isDirectory: async path => (await stat(await checked(path))).isDirectory(),
      readFile: async path => readFile(await checked(path), 'utf8'),
    } })),
  )
  const write = createWriteToolDefinition(workspace, { operations: {
    writeFile: async (path, content) => writeFile(await checked(path, true), content, 'utf8'),
    mkdir: async path => { await mkdir(await checked(path, true), { recursive: true }) },
  } })
  const guardedWrite = desktopTool(write)
  const writeExecute = guardedWrite.execute.bind(guardedWrite)
  guardedWrite.execute = async (id, input, signal, onUpdate, context) => {
    const args = input as { path: string; content: string }
    const target = await checked(args.path, true)
    const before = await readFile(target, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    return withEditSnapshot(editSnapshots, sessionId, workspace, args.path, async () => {
      const result = await writeExecute(id, args, signal, onUpdate, context)
      return {
        result: { ...result, details: { diff: generateUnifiedPatch(args.path, before, args.content).slice(0, 32_000) } },
        getAfterContent: () => Promise.resolve(args.content),
      }
    })
  }
  tools.push(guardedWrite)
  const localShell = createLocalPowerShellOperations()
  let exitCode: number | null = null
  const powershell = createPowerShellToolDefinition(workspace, { operations: {
    exec: async (command, cwd, options) => {
      exitCode = null
      const result = await localShell.exec(command, await checked(cwd), {
        ...options, timeout: Math.min(Math.max(options.timeout ?? 120, 1), 600),
      })
      exitCode = result.exitCode
      return result
    },
  } })
  const shellExecute = powershell.execute.bind(powershell)
  powershell.execute = async (id, args, signal, onUpdate, context) => {
    const startedAt = Date.now()
    exitCode = null
    try { return await shellExecute(id, args, signal, onUpdate, context) }
    finally { onTerminalEnd(id, { exitCode, durationMs: Date.now() - startedAt }) }
  }
  tools.push(desktopTool(powershell))
  return tools
}
