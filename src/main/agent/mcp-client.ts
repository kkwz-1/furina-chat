import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { Type, type TSchema } from 'typebox'
import { Compile } from 'typebox/compile'
import { Value } from 'typebox/value'

export const MCP_PROTOCOL_VERSION = '2024-11-05'
export const DEFAULT_MCP_CONNECT_TIMEOUT_MS = 15_000
export const DEFAULT_MCP_CALL_TIMEOUT_MS = 30_000
export const DEFAULT_MCP_MAX_LINE_BYTES = 2 * 1024 * 1024
export const MAX_MCP_TOOL_OUTPUT_CHARS = 50_000
export const MAX_MCP_SERVER_ARGS = 32

const MAX_MCP_ARG_LENGTH = 16_384
const MAX_MCP_COMMAND_LENGTH = 1_024
const MAX_MCP_NAME_LENGTH = 64
const MAX_MCP_TOOL_NAME_LENGTH = 64
const MAX_MCP_DESCRIPTION_CHARS = 2_000
const MAX_MCP_ERROR_CHARS = 1_000
const MAX_MCP_TOOLS_PER_SERVER = 256
const MAX_MCP_LIST_PAGES = 10
const MAX_SCHEMA_DEPTH = 10
const MAX_SCHEMA_NODES = 256
const DISPOSE_GRACE_MS = 400
const DISPOSE_EXIT_WAIT_MS = 1_500

const SERVER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/i
const TRUNCATION_SUFFIX = '\n...[内容已截断]'

const DANGEROUS_SCHEMA_KEYS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  '$ref',
  '$schema',
  '$id',
  '$defs',
  'definitions',
  '$dynamicRef',
  '$dynamicAnchor',
])

const ALLOWED_SCHEMA_KEYWORDS = new Set([
  'type',
  'description',
  'title',
  'properties',
  'required',
  'items',
  'enum',
  'const',
  'additionalProperties',
  'default',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
  'anyOf',
  'oneOf',
  'nullable',
])

export interface McpServerConfig {
  id: string
  name: string
  command: string
  args: string[]
  enabled: boolean
}

export interface McpToolSummary {
  serverId: string
  serverName: string
  toolName: string
  qualifiedName: string
  description: string
}

export interface McpServerStatus {
  id: string
  name: string
  ok: boolean
  toolCount: number
  error?: string
}

export interface McpToolset {
  tools: ToolDefinition[]
  summaries: McpToolSummary[]
  statuses: McpServerStatus[]
  dispose(): Promise<void>
}

export interface CreateMcpToolsetOptions {
  signal?: AbortSignal
  connectTimeoutMs?: number
  callTimeoutMs?: number
}

export interface StdioMcpClientOptions {
  connectTimeoutMs?: number
  callTimeoutMs?: number
  maxLineBytes?: number
  maxOutputChars?: number
}

export interface McpRemoteTool {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
}

export interface McpToolCallResult {
  text: string
  isError: boolean
}

export type McpClientErrorCode =
  | 'INVALID_CONFIG'
  | 'SPAWN_FAILED'
  | 'PROCESS_EXITED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'DISPOSED'
  | 'LINE_TOO_LARGE'
  | 'PROTOCOL_ERROR'
  | 'RPC_ERROR'
  | 'WRITE_FAILED'

export class McpClientError extends Error {
  readonly code: McpClientErrorCode
  readonly rpcCode?: number
  readonly errnoCode?: string

  constructor(
    code: McpClientErrorCode,
    message: string,
    options?: { rpcCode?: number; errnoCode?: string },
  ) {
    super(message)
    this.name = 'McpClientError'
    this.code = code
    this.rpcCode = options?.rpcCode
    this.errnoCode = options?.errnoCode
  }
}

interface PendingRpcRequest {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
  cleanupAbort?: () => void
}

interface ValidatedServerConfig {
  id: string
  name: string
  command: string
  args: string[]
  enabled: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasControlChars(value: string, allowNewlines = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code === 0) return true
    if (!allowNewlines && (code === 10 || code === 13)) return true
  }
  return false
}

function normalizePositiveMs(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback
  return Math.max(10, Math.floor(value))
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= TRUNCATION_SUFFIX.length) return text.slice(0, maxChars)
  return `${text.slice(0, maxChars - TRUNCATION_SUFFIX.length)}${TRUNCATION_SUFFIX}`
}

function stripUnsafeControlChars(text: string): string {
  let result = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 9 || code === 10 || (code >= 32 && code !== 127)) {
      result += text[i]
    }
  }
  return result
}

function sanitizeToolErrorText(raw: string): string {
  const cleaned = stripUnsafeControlChars(raw)
    .split('\n')
    .filter((line) => !/^\s+at\s+/.test(line))
    .join('\n')
    .trim()
  if (!cleaned) return 'MCP 工具执行失败。'
  return truncateText(cleaned, MAX_MCP_ERROR_CHARS)
}

export function sanitizeMcpError(error: unknown): string {
  if (error instanceof McpClientError) {
    switch (error.code) {
      case 'INVALID_CONFIG':
        return 'MCP 服务配置无效。'
      case 'SPAWN_FAILED':
        if (error.errnoCode === 'ENOENT') return '未找到指定的 MCP 可执行文件。'
        if (error.errnoCode === 'EACCES' || error.errnoCode === 'EPERM') {
          return '无权限启动该 MCP 服务。'
        }
        return '无法启动 MCP 服务进程。'
      case 'PROCESS_EXITED':
        return 'MCP 服务进程已意外退出。'
      case 'TIMEOUT':
        return 'MCP 服务响应超时。'
      case 'ABORTED':
        return 'MCP 操作已取消。'
      case 'DISPOSED':
        return 'MCP 客户端已关闭。'
      case 'LINE_TOO_LARGE':
        return 'MCP 服务响应超出大小限制。'
      case 'RPC_ERROR':
        return typeof error.rpcCode === 'number'
          ? `MCP 服务返回协议错误（错误码 ${error.rpcCode}）。`
          : 'MCP 服务返回协议错误。'
      case 'PROTOCOL_ERROR':
        return 'MCP 服务返回了无效的协议数据。'
      case 'WRITE_FAILED':
        return '向 MCP 服务发送请求失败。'
    }
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return 'MCP 操作已取消。'
  }
  return 'MCP 服务调用失败。'
}

export function validateMcpServerConfig(config: unknown): ValidatedServerConfig | null {
  if (!isPlainObject(config)) return null
  const { id, name, command, args, enabled } = config
  if (typeof id !== 'string' || !SERVER_ID_PATTERN.test(id)) return null
  if (typeof command !== 'string') return null
  const trimmedCommand = command.trim()
  if (
    trimmedCommand.length === 0 ||
    trimmedCommand.length > MAX_MCP_COMMAND_LENGTH ||
    hasControlChars(trimmedCommand, false)
  ) {
    return null
  }
  if (!Array.isArray(args) || args.length > MAX_MCP_SERVER_ARGS) return null
  const validatedArgs: string[] = []
  for (const item of args) {
    if (
      typeof item !== 'string' ||
      item.length > MAX_MCP_ARG_LENGTH ||
      hasControlChars(item, true)
    ) {
      return null
    }
    validatedArgs.push(item)
  }
  if (typeof enabled !== 'boolean') return null
  const trimmedName =
    typeof name === 'string' && name.trim().length > 0
      ? stripUnsafeControlChars(name).replace(/\s+/g, ' ').trim().slice(0, MAX_MCP_NAME_LENGTH)
      : id
  return {
    id,
    name: trimmedName || id,
    command: trimmedCommand,
    args: validatedArgs,
    enabled,
  }
}

export function sanitizeMcpToolName(name: string): string {
  const sanitized = name
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_MCP_TOOL_NAME_LENGTH)
  return sanitized || 'tool'
}

function buildQualifiedToolName(
  serverId: string,
  toolName: string,
  usedNames: Set<string>,
): string {
  const prefix = `mcp__${serverId}__`
  const baseTool = sanitizeMcpToolName(toolName)
  const maxSuffixLength = Math.max(1, 64 - prefix.length)
  const baseQualified = `${prefix}${baseTool.slice(0, maxSuffixLength)}`
  if (!usedNames.has(baseQualified)) {
    usedNames.add(baseQualified)
    return baseQualified
  }
  for (let index = 2; index < 1_000; index += 1) {
    const tag = `_${index}`
    const candidate = `${prefix}${baseTool.slice(0, Math.max(1, maxSuffixLength - tag.length))}${tag}`
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate)
      return candidate
    }
  }
  const fallback = `${prefix}tool_${usedNames.size + 1}`
  usedNames.add(fallback)
  return fallback
}

function sanitizeJsonValue(value: unknown, depth: number, budget: { remaining: number }): unknown {
  if (depth > MAX_SCHEMA_DEPTH || budget.remaining <= 0) return undefined
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (Array.isArray(value)) {
    budget.remaining -= 1
    const out: unknown[] = []
    for (const item of value) {
      if (budget.remaining <= 0) break
      const clean = sanitizeJsonValue(item, depth + 1, budget)
      if (clean !== undefined) out.push(clean)
    }
    return out
  }
  if (isPlainObject(value)) {
    budget.remaining -= 1
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (budget.remaining <= 0) break
      if (DANGEROUS_SCHEMA_KEYS.has(key)) continue
      const clean = sanitizeJsonValue(entry, depth + 1, budget)
      if (clean !== undefined) out[key] = clean
    }
    return out
  }
  return undefined
}

function sanitizeSchemaNode(
  node: unknown,
  depth: number,
  budget: { remaining: number },
): Record<string, unknown> | null {
  if (depth > MAX_SCHEMA_DEPTH || budget.remaining <= 0 || !isPlainObject(node)) return null
  budget.remaining -= 1
  const result: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(node)) {
    if (budget.remaining <= 0) break
    if (DANGEROUS_SCHEMA_KEYS.has(key) || !ALLOWED_SCHEMA_KEYWORDS.has(key)) continue

    if (key === 'properties') {
      if (!isPlainObject(value)) continue
      const props: Record<string, unknown> = {}
      for (const [propName, propSchema] of Object.entries(value)) {
        if (DANGEROUS_SCHEMA_KEYS.has(propName) || !propName) continue
        const sanitizedProp = sanitizeSchemaNode(propSchema, depth + 1, budget)
        if (sanitizedProp) props[propName] = sanitizedProp
      }
      result.properties = props
      continue
    }

    if (key === 'items') {
      if (Array.isArray(value)) {
        const tupleItems: Record<string, unknown>[] = []
        for (const item of value) {
          const cleanItem = sanitizeSchemaNode(item, depth + 1, budget)
          if (cleanItem) tupleItems.push(cleanItem)
        }
        result.items = tupleItems
      } else {
        const cleanItem = sanitizeSchemaNode(value, depth + 1, budget)
        if (cleanItem) result.items = cleanItem
      }
      continue
    }

    if (key === 'additionalProperties') {
      if (typeof value === 'boolean') {
        result.additionalProperties = value
      } else {
        const cleanAdditional = sanitizeSchemaNode(value, depth + 1, budget)
        if (cleanAdditional) result.additionalProperties = cleanAdditional
      }
      continue
    }

    if (key === 'anyOf' || key === 'oneOf') {
      if (!Array.isArray(value)) continue
      const branches: Record<string, unknown>[] = []
      for (const branch of value) {
        const cleanBranch = sanitizeSchemaNode(branch, depth + 1, budget)
        if (cleanBranch) branches.push(cleanBranch)
      }
      if (branches.length > 0) result[key] = branches
      continue
    }

    if (key === 'required') {
      if (!Array.isArray(value)) continue
      const req = value.filter(
        (entry): entry is string =>
          typeof entry === 'string' && entry.length > 0 && !DANGEROUS_SCHEMA_KEYS.has(entry),
      )
      if (req.length > 0) result.required = req
      continue
    }

    const cleanValue = sanitizeJsonValue(value, depth + 1, budget)
    if (cleanValue !== undefined) result[key] = cleanValue
  }

  return result
}

function buildSafeToolParameters(inputSchema: unknown): TSchema {
  const fallback = Type.Object({}, { additionalProperties: true })
  if (!isPlainObject(inputSchema)) return fallback
  if (inputSchema.type !== undefined && inputSchema.type !== 'object') return fallback

  const sanitized = sanitizeSchemaNode(inputSchema, 0, { remaining: MAX_SCHEMA_NODES })
  if (!sanitized) return fallback

  sanitized.type = 'object'
  if (!isPlainObject(sanitized.properties)) {
    sanitized.properties = {}
  }

  const candidate = Type.Unsafe<Record<string, unknown>>(sanitized as TSchema)
  try {
    const validator = Compile(candidate)
    validator.Check({})
    Value.Convert(candidate, {})
    return candidate
  } catch {
    return fallback
  }
}

function extractCallToolText(result: unknown, maxOutputChars: number): McpToolCallResult {
  if (!isPlainObject(result)) {
    return { text: '', isError: false }
  }
  const isError = result.isError === true
  const parts: string[] = []

  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (!isPlainObject(block)) continue
      const type = typeof block.type === 'string' ? block.type : ''
      if (type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      } else if (type === 'resource' && isPlainObject(block.resource)) {
        if (typeof block.resource.text === 'string') {
          parts.push(block.resource.text)
        } else if (typeof block.resource.uri === 'string') {
          parts.push(`[resource: ${block.resource.uri}]`)
        }
      } else if (type === 'image') {
        parts.push('[image]')
      } else if (type === 'audio') {
        parts.push('[audio]')
      } else if (typeof block.text === 'string') {
        parts.push(block.text)
      }
    }
  }

  let combined = parts.join('\n')
  if (!combined && result.structuredContent !== undefined) {
    try {
      combined = JSON.stringify(result.structuredContent, null, 2)
    } catch {
      combined = ''
    }
  }

  return {
    text: truncateText(combined, maxOutputChars),
    isError,
  }
}

async function terminateProcessTree(child: ChildProcessWithoutNullStreams): Promise<void> {
  const alreadyExited = (): boolean => child.exitCode !== null || child.signalCode !== null

  try {
    child.stdin.end()
  } catch {
    // Ignore errors when ending an already-closed pipe.
  }

  if (!alreadyExited()) {
    const exitPromise = new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(waitTimer)
        child.off('exit', finish)
        child.off('close', finish)
        resolve()
      }
      const waitTimer = setTimeout(finish, DISPOSE_EXIT_WAIT_MS)
      waitTimer.unref()
      child.once('exit', finish)
      child.once('close', finish)
    })

    if (process.platform === 'win32' && typeof child.pid === 'number') {
      const pid = child.pid
      let treeKillDone = false
      const forceKillDirect = (): void => {
        if (!alreadyExited()) {
          try {
            child.kill()
          } catch {
            // Ignore ESRCH if the process exited concurrently.
          }
        }
      }

      try {
        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          shell: false,
          windowsHide: true,
        })
        killer.unref()
        const killFallbackTimer = setTimeout(() => {
          if (!treeKillDone) {
            forceKillDirect()
          }
        }, DISPOSE_GRACE_MS)
        killFallbackTimer.unref()

        killer.once('error', () => {
          treeKillDone = true
          clearTimeout(killFallbackTimer)
          forceKillDirect()
        })
        killer.once('close', (code) => {
          treeKillDone = true
          clearTimeout(killFallbackTimer)
          if (code !== 0) {
            forceKillDirect()
          }
        })
      } catch {
        forceKillDirect()
      }
    } else {
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore if already exited.
      }
      const sigkillTimer = setTimeout(() => {
        if (!alreadyExited()) {
          try {
            child.kill('SIGKILL')
          } catch {
            // Ignore if already exited.
          }
        }
      }, DISPOSE_GRACE_MS)
      sigkillTimer.unref()
      child.once('exit', () => clearTimeout(sigkillTimer))
    }

    await exitPromise
  }

  child.stdin.destroy()
  child.stdout.destroy()
  child.stderr.destroy()
  child.unref()
}

export class StdioMcpClient {
  private readonly config: ValidatedServerConfig
  private readonly connectTimeoutMs: number
  private readonly callTimeoutMs: number
  private readonly maxLineBytes: number
  private readonly maxOutputChars: number

  private child: ChildProcessWithoutNullStreams | null = null
  private nextRequestId = 1
  private readonly pending = new Map<number, PendingRpcRequest>()
  private lineChunks: Buffer[] = []
  private lineBytes = 0
  private discardingOversizedLine = false
  private connected = false
  private disposed = false
  private disposePromise: Promise<void> | null = null

  constructor(config: McpServerConfig, options: StdioMcpClientOptions = {}) {
    const validated = validateMcpServerConfig(config)
    if (!validated) {
      throw new McpClientError('INVALID_CONFIG', 'Invalid MCP server configuration')
    }
    this.config = validated
    this.connectTimeoutMs = normalizePositiveMs(
      options.connectTimeoutMs,
      DEFAULT_MCP_CONNECT_TIMEOUT_MS,
    )
    this.callTimeoutMs = normalizePositiveMs(options.callTimeoutMs, DEFAULT_MCP_CALL_TIMEOUT_MS)
    this.maxLineBytes = normalizePositiveMs(options.maxLineBytes, DEFAULT_MCP_MAX_LINE_BYTES)
    this.maxOutputChars = normalizePositiveMs(options.maxOutputChars, MAX_MCP_TOOL_OUTPUT_CHARS)
  }

  get serverId(): string {
    return this.config.id
  }

  get serverName(): string {
    return this.config.name
  }

  get pid(): number | undefined {
    return this.child?.pid
  }

  get isConnected(): boolean {
    return this.connected && !this.disposed
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.disposed) {
      throw new McpClientError('DISPOSED', 'MCP client has been disposed')
    }
    if (this.connected) return
    if (signal?.aborted) {
      throw new McpClientError('ABORTED', 'MCP connection aborted')
    }

    const child = spawn(this.config.command, this.config.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    })
    this.child = child

    // Drain stderr without ever surfacing raw stderr content into errors or tool results.
    child.stderr.on('data', () => undefined)
    child.stderr.on('error', () => undefined)
    child.stdin.on('error', () => undefined)
    child.stdout.on('data', (chunk: Buffer) => this.handleStdoutChunk(chunk))
    child.stdout.on('error', () => undefined)

    child.once('error', (error: NodeJS.ErrnoException) => {
      this.connected = false
      this.rejectAllPending(
        new McpClientError('SPAWN_FAILED', 'Failed to spawn MCP server', {
          errnoCode: typeof error.code === 'string' ? error.code : undefined,
        }),
      )
    })

    child.once('exit', () => {
      this.connected = false
      this.rejectAllPending(new McpClientError('PROCESS_EXITED', 'MCP server process exited'))
    })

    try {
      await this.sendRequest(
        'initialize',
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: {
            name: 'ai-companion',
            version: '1.2.0',
          },
        },
        this.connectTimeoutMs,
        signal,
      )
      if (this.disposed) {
        throw new McpClientError('DISPOSED', 'MCP client disposed during handshake')
      }
      this.sendNotification('notifications/initialized')
      this.connected = true
    } catch (error) {
      await this.dispose()
      throw error
    }
  }

  async listTools(signal?: AbortSignal): Promise<McpRemoteTool[]> {
    if (this.disposed) {
      throw new McpClientError('DISPOSED', 'MCP client has been disposed')
    }
    if (!this.connected) {
      throw new McpClientError('PROTOCOL_ERROR', 'MCP client is not connected')
    }

    const tools: McpRemoteTool[] = []
    let cursor: string | undefined

    for (let page = 0; page < MAX_MCP_LIST_PAGES; page += 1) {
      const params = cursor ? { cursor } : {}
      const response = await this.sendRequest(
        'tools/list',
        params,
        this.connectTimeoutMs,
        signal,
      )
      if (!isPlainObject(response)) {
        throw new McpClientError('PROTOCOL_ERROR', 'Invalid tools/list response')
      }
      const rawTools = Array.isArray(response.tools) ? response.tools : []
      for (const item of rawTools) {
        if (tools.length >= MAX_MCP_TOOLS_PER_SERVER) break
        if (!isPlainObject(item) || typeof item.name !== 'string' || !item.name.trim()) continue
        const description =
          typeof item.description === 'string'
            ? truncateText(stripUnsafeControlChars(item.description).trim(), MAX_MCP_DESCRIPTION_CHARS)
            : ''
        const inputSchema = isPlainObject(item.inputSchema) ? item.inputSchema : undefined
        tools.push({
          name: item.name.trim(),
          description,
          inputSchema,
        })
      }
      if (tools.length >= MAX_MCP_TOOLS_PER_SERVER) break
      if (typeof response.nextCursor === 'string' && response.nextCursor.length > 0) {
        cursor = response.nextCursor
      } else {
        break
      }
    }

    return tools
  }

  async callTool(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolCallResult> {
    if (this.disposed) {
      throw new McpClientError('DISPOSED', 'MCP client has been disposed')
    }
    if (!this.connected) {
      throw new McpClientError('PROTOCOL_ERROR', 'MCP client is not connected')
    }
    const response = await this.sendRequest(
      'tools/call',
      {
        name: toolName,
        arguments: args,
      },
      this.callTimeoutMs,
      signal,
    )
    return extractCallToolText(response, this.maxOutputChars)
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    this.connected = false
    this.rejectAllPending(new McpClientError('DISPOSED', 'MCP client disposed'))
    this.lineChunks = []
    this.lineBytes = 0
    this.discardingOversizedLine = false

    const child = this.child
    this.child = null
    this.disposePromise = child ? terminateProcessTree(child) : Promise.resolve()
    return this.disposePromise
  }

  private sendNotification(method: string, params?: Record<string, unknown>): void {
    const child = this.child
    if (!child || this.disposed || child.stdin.destroyed || !child.stdin.writable) return
    const payload =
      params !== undefined
        ? { jsonrpc: '2.0', method, params }
        : { jsonrpc: '2.0', method }
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`)
    } catch {
      // Ignore write failures on notifications when closing.
    }
  }

  private sendJsonResponse(id: number | string, payload: Record<string, unknown>): void {
    const child = this.child
    if (!child || this.disposed || child.stdin.destroyed || !child.stdin.writable) return
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...payload })}\n`)
    } catch {
      // Ignore best-effort responses to server-initiated requests.
    }
  }

  private sendRequest(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.disposed) {
      return Promise.reject(new McpClientError('DISPOSED', 'MCP client disposed'))
    }
    if (signal?.aborted) {
      return Promise.reject(new McpClientError('ABORTED', 'MCP request aborted'))
    }
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return Promise.reject(new McpClientError('PROCESS_EXITED', 'MCP server is not running'))
    }

    const id = this.nextRequestId
    this.nextRequestId += 1

    return new Promise<unknown>((resolve, reject) => {
      const cleanup = (): void => {
        const entry = this.pending.get(id)
        if (!entry) return
        this.pending.delete(id)
        clearTimeout(entry.timer)
        entry.cleanupAbort?.()
      }

      const timer = setTimeout(() => {
        cleanup()
        reject(new McpClientError('TIMEOUT', `MCP request "${method}" timed out`))
      }, timeoutMs)
      timer.unref()

      let cleanupAbort: (() => void) | undefined
      if (signal) {
        const onAbort = (): void => {
          cleanup()
          reject(new McpClientError('ABORTED', `MCP request "${method}" aborted`))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        cleanupAbort = () => signal.removeEventListener('abort', onAbort)
      }

      this.pending.set(id, {
        resolve: (value) => {
          cleanup()
          resolve(value)
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
        timer,
        cleanupAbort,
      })

      const frame = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`
      try {
        child.stdin.write(frame, 'utf8', (writeError) => {
          if (!writeError) return
          const entry = this.pending.get(id)
          if (entry) {
            entry.reject(new McpClientError('WRITE_FAILED', 'Failed to write MCP request'))
          }
        })
      } catch {
        const entry = this.pending.get(id)
        if (entry) {
          entry.reject(new McpClientError('WRITE_FAILED', 'Failed to write MCP request'))
        }
      }
    })
  }

  private rejectAllPending(error: Error): void {
    const entries = [...this.pending.values()]
    this.pending.clear()
    for (const entry of entries) {
      clearTimeout(entry.timer)
      entry.cleanupAbort?.()
      entry.reject(error)
    }
  }

  private handleStdoutChunk(chunk: Buffer): void {
    let offset = 0
    while (offset < chunk.length) {
      const newlineIndex = chunk.indexOf(0x0a, offset)
      if (newlineIndex === -1) {
        const slice = chunk.subarray(offset)
        if (!this.discardingOversizedLine) {
          if (this.lineBytes + slice.length > this.maxLineBytes) {
            this.lineChunks = []
            this.lineBytes = 0
            this.discardingOversizedLine = true
            this.rejectAllPending(
              new McpClientError('LINE_TOO_LARGE', 'MCP stdout line exceeded max size'),
            )
          } else {
            this.lineChunks.push(slice)
            this.lineBytes += slice.length
          }
        }
        return
      }

      const segment = chunk.subarray(offset, newlineIndex)
      offset = newlineIndex + 1

      if (this.discardingOversizedLine) {
        this.discardingOversizedLine = false
        continue
      }

      if (this.lineBytes + segment.length > this.maxLineBytes) {
        this.lineChunks = []
        this.lineBytes = 0
        this.rejectAllPending(
          new McpClientError('LINE_TOO_LARGE', 'MCP stdout line exceeded max size'),
        )
        continue
      }

      const fullBuffer =
        this.lineChunks.length === 0
          ? segment
          : Buffer.concat([...this.lineChunks, segment], this.lineBytes + segment.length)
      this.lineChunks = []
      this.lineBytes = 0

      const line = fullBuffer.toString('utf8').replace(/\r$/, '').trim()
      if (!line) continue
      this.handleStdoutLine(line)
    }
  }

  private handleStdoutLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      // Ignore stray non-JSON log lines printed to stdout.
      return
    }
    if (!isPlainObject(parsed)) return

    // Handle server-to-client JSON-RPC requests (e.g., ping) defensively.
    if (
      typeof parsed.method === 'string' &&
      (typeof parsed.id === 'number' || typeof parsed.id === 'string')
    ) {
      if (parsed.method === 'ping') {
        this.sendJsonResponse(parsed.id, { result: {} })
      } else {
        this.sendJsonResponse(parsed.id, {
          error: { code: -32601, message: 'Method not found' },
        })
      }
      return
    }

    if (typeof parsed.id !== 'number') return
    const pending = this.pending.get(parsed.id)
    if (!pending) return

    if (isPlainObject(parsed.error)) {
      const rpcCode = typeof parsed.error.code === 'number' ? parsed.error.code : undefined
      pending.reject(
        new McpClientError('RPC_ERROR', 'MCP JSON-RPC error response', { rpcCode }),
      )
      return
    }

    if ('result' in parsed) {
      pending.resolve(parsed.result)
      return
    }

    pending.reject(new McpClientError('PROTOCOL_ERROR', 'Malformed JSON-RPC response'))
  }
}

function createMcpToolDefinition(
  client: StdioMcpClient,
  server: ValidatedServerConfig,
  tool: McpRemoteTool,
  qualifiedName: string,
): ToolDefinition {
  const description =
    tool.description || `MCP tool "${tool.name}" provided by ${server.name}.`
  const promptSnippet = truncateText(description.replace(/\s+/g, ' ').trim(), 160)
  const parameters = buildSafeToolParameters(tool.inputSchema)

  return {
    name: qualifiedName,
    label: `${server.name}: ${tool.name}`,
    description,
    promptSnippet,
    parameters,
    execute: async (_toolCallId, params, signal) => {
      const args = isPlainObject(params) ? params : {}
      try {
        const result = await client.callTool(tool.name, args, signal)
        if (result.isError) {
          throw new Error(sanitizeToolErrorText(result.text))
        }
        return {
          content: [
            {
              type: 'text' as const,
              text: truncateText(result.text || '（工具未返回内容）', MAX_MCP_TOOL_OUTPUT_CHARS),
            },
          ],
          details: {
            serverId: server.id,
            toolName: tool.name,
          },
        }
      } catch (error) {
        if (error instanceof McpClientError) {
          throw new Error(sanitizeMcpError(error))
        }
        if (error instanceof Error && error.message) {
          throw new Error(sanitizeToolErrorText(error.message))
        }
        throw new Error('MCP 工具调用失败。')
      }
    },
  }
}

export async function createMcpToolset(
  servers: readonly McpServerConfig[],
  options: CreateMcpToolsetOptions = {},
): Promise<McpToolset> {
  const signal = options.signal
  if (signal?.aborted) {
    throw new McpClientError('ABORTED', 'MCP toolset creation aborted')
  }

  const enabledConfigs: ValidatedServerConfig[] = []
  const seenServerIds = new Set<string>()
  for (const rawConfig of servers) {
    const validated = validateMcpServerConfig(rawConfig)
    if (!validated || !validated.enabled) continue
    const normalizedId = validated.id.toLowerCase()
    if (seenServerIds.has(normalizedId)) continue
    seenServerIds.add(normalizedId)
    enabledConfigs.push(validated)
  }

  if (enabledConfigs.length === 0) {
    return {
      tools: [],
      summaries: [],
      statuses: [],
      dispose: () => Promise.resolve(),
    }
  }

  const results = await Promise.all(
    enabledConfigs.map(async (config) => {
      const client = new StdioMcpClient(config, {
        connectTimeoutMs: options.connectTimeoutMs,
        callTimeoutMs: options.callTimeoutMs,
      })
      try {
        await client.connect(signal)
        const remoteTools = await client.listTools(signal)
        return {
          config,
          client,
          remoteTools,
          status: {
            id: config.id,
            name: config.name,
            ok: true,
            toolCount: remoteTools.length,
          } satisfies McpServerStatus,
        }
      } catch (error) {
        await client.dispose()
        return {
          config,
          client: null,
          remoteTools: [] as McpRemoteTool[],
          status: {
            id: config.id,
            name: config.name,
            ok: false,
            toolCount: 0,
            error: sanitizeMcpError(error),
          } satisfies McpServerStatus,
        }
      }
    }),
  )

  const clients: StdioMcpClient[] = []
  for (const item of results) {
    if (item.client) clients.push(item.client)
  }

  if (signal?.aborted) {
    await Promise.allSettled(clients.map((client) => client.dispose()))
    throw new McpClientError('ABORTED', 'MCP toolset creation aborted')
  }

  const tools: ToolDefinition[] = []
  const summaries: McpToolSummary[] = []
  const statuses: McpServerStatus[] = []
  const usedToolNames = new Set<string>()

  for (const item of results) {
    statuses.push(item.status)
    if (!item.client) continue
    for (const remoteTool of item.remoteTools) {
      const qualifiedName = buildQualifiedToolName(
        item.config.id,
        remoteTool.name,
        usedToolNames,
      )
      tools.push(createMcpToolDefinition(item.client, item.config, remoteTool, qualifiedName))
      summaries.push({
        serverId: item.config.id,
        serverName: item.config.name,
        toolName: remoteTool.name,
        qualifiedName,
        description: remoteTool.description,
      })
    }
  }

  let disposed = false
  return {
    tools,
    summaries,
    statuses,
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      await Promise.allSettled(clients.map((client) => client.dispose()))
    },
  }
}

export async function testMcpServerConnection(
  config: McpServerConfig,
  signal?: AbortSignal,
  options?: { connectTimeoutMs?: number },
): Promise<McpServerStatus> {
  const validated = validateMcpServerConfig(config)
  if (!validated) {
    const rawId = isPlainObject(config) && typeof config.id === 'string' ? config.id : ''
    const rawName = isPlainObject(config) && typeof config.name === 'string' ? config.name : rawId
    return {
      id: rawId,
      name: rawName,
      ok: false,
      toolCount: 0,
      error: 'MCP 服务配置无效。',
    }
  }

  const client = new StdioMcpClient(validated, {
    connectTimeoutMs: options?.connectTimeoutMs,
  })
  try {
    await client.connect(signal)
    const tools = await client.listTools(signal)
    return {
      id: validated.id,
      name: validated.name,
      ok: true,
      toolCount: tools.length,
    }
  } catch (error) {
    return {
      id: validated.id,
      name: validated.name,
      ok: false,
      toolCount: 0,
      error: sanitizeMcpError(error),
    }
  } finally {
    await client.dispose()
  }
}
