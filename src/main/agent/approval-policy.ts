export type ApprovalTier = 'auto' | 'session_trustable' | 'per_call'
export type TrustScope = 'workspace_edit' | 'safe_readonly_command'
export type TurnOrigin = 'text' | 'voice' | 'proactive'

export interface ClassifyToolApprovalInput {
  toolName: string
  args: Record<string, unknown>
  origin: TurnOrigin
  trustedScopes: ReadonlySet<TrustScope>
}

export interface ToolApprovalDecision {
  tier: ApprovalTier
  decision: 'allow' | 'ask'
  trustScope?: TrustScope
  reason?: string
}

const AUTO_ALLOW_TOOLS = new Set([
  'read',
  'ls',
  'find',
  'grep',
  'web_search',
  'fetch_webpage',
])

const VOICE_GUARDED_TOOLS = new Set([
  'write',
  'edit',
  'powershell',
  'open_webpage',
])

const ALLOWED_NPM_SCRIPTS = new Set([
  'check',
  'test',
  'lint',
  'typecheck',
  'typecheck:node',
  'typecheck:web',
])

const ALLOWED_GIT_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'branch',
  'show',
  'rev-parse',
])

const LISTING_COMMANDS = new Set(['ls', 'dir', 'get-childitem'])
const LOCATION_COMMANDS = new Set(['pwd', 'get-location'])

/** Reject shell chaining, pipelines, redirection, backticks, subexpressions, and multi-line input. */
const UNSAFE_SHELL_PATTERN = /[;|&><`\r\n\0]|\$\(|\$\{|@\(/

const GIT_BRANCH_SHORT_READONLY_FLAGS = new Set(['a', 'r', 'v', 'q'])

const GIT_BRANCH_BOOLEAN_LONG_FLAGS = new Set([
  '--all',
  '--remotes',
  '--verbose',
  '--quiet',
  '--show-current',
  '--color',
  '--no-color',
  '--abbrev',
  '--no-abbrev',
  '--column',
  '--no-column',
  '--ignore-case',
  '-i',
])

const GIT_BRANCH_VALUE_LONG_FLAGS = new Set([
  '--merged',
  '--no-merged',
  '--contains',
  '--no-contains',
  '--points-at',
  '--sort',
  '--format',
  '--color',
  '--column',
  '--abbrev',
])

function tokenizePowerShellCommand(command: string): string[] | null {
  const tokens: string[] = []
  let current = ''
  let hasToken = false
  let quote: '"' | "'" | null = null

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === ' ' || ch === '\t') {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    // Reject unquoted PowerShell grouping expressions (...) and script blocks {...}.
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      return null
    }
    current += ch
    hasToken = true
  }

  if (quote !== null) return null
  if (hasToken) tokens.push(current)
  return tokens
}

function isSafeGitBranchArgs(args: readonly string[]): boolean {
  let listMode = false
  let expectsOptionalValue = false

  for (const arg of args) {
    if (arg === '--') {
      return listMode
    }
    if (arg === '--list') {
      listMode = true
      expectsOptionalValue = false
      continue
    }
    if (arg.startsWith('--')) {
      expectsOptionalValue = false
      const eqIndex = arg.indexOf('=')
      const flagName = eqIndex >= 0 ? arg.slice(0, eqIndex) : arg
      if (eqIndex >= 0) {
        if (!GIT_BRANCH_VALUE_LONG_FLAGS.has(flagName)) return false
        continue
      }
      if (GIT_BRANCH_VALUE_LONG_FLAGS.has(flagName)) {
        expectsOptionalValue = true
        continue
      }
      if (GIT_BRANCH_BOOLEAN_LONG_FLAGS.has(flagName)) {
        continue
      }
      return false
    }
    if (arg.startsWith('-') && arg.length > 1) {
      expectsOptionalValue = false
      if (arg === '-i') continue
      for (const flag of arg.slice(1)) {
        if (!GIT_BRANCH_SHORT_READONLY_FLAGS.has(flag)) return false
      }
      continue
    }
    // Positional argument: allowed only for --list patterns or as value to a read-only filter flag.
    if (expectsOptionalValue) {
      expectsOptionalValue = false
      continue
    }
    if (listMode) {
      continue
    }
    return false
  }

  return true
}

function isSafeGitArgs(subcommand: string, args: readonly string[]): boolean {
  if (subcommand === 'branch') {
    return isSafeGitBranchArgs(args)
  }
  for (const arg of args) {
    if (arg === '--output' || arg.startsWith('--output=')) return false
    if (arg === '--ext-diff') return false
    if (subcommand === 'diff' && arg === '--no-index') return false
  }
  return true
}

export function isSafeReadOnlyPowerShellCommand(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed) return false
  if (UNSAFE_SHELL_PATTERN.test(command)) return false
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) return false

  const tokens = tokenizePowerShellCommand(trimmed)
  if (!tokens || tokens.length === 0) return false

  const executable = tokens[0].toLowerCase()

  if (executable === 'git') {
    if (tokens.length < 2) return false
    const subcommand = tokens[1]
    if (!ALLOWED_GIT_SUBCOMMANDS.has(subcommand)) return false
    return isSafeGitArgs(subcommand, tokens.slice(2))
  }

  if (executable === 'npm') {
    return (
      tokens.length === 3 &&
      tokens[1] === 'run' &&
      ALLOWED_NPM_SCRIPTS.has(tokens[2])
    )
  }

  if (LOCATION_COMMANDS.has(executable)) {
    return tokens.length === 1
  }

  if (LISTING_COMMANDS.has(executable)) {
    return true
  }

  return false
}

export function classifyToolApproval(
  input: ClassifyToolApprovalInput,
): ToolApprovalDecision {
  const { toolName, args, origin, trustedScopes } = input

  if (AUTO_ALLOW_TOOLS.has(toolName)) {
    return { tier: 'auto', decision: 'allow' }
  }

  if (toolName.startsWith('mcp__')) {
    return {
      tier: 'per_call',
      decision: 'ask',
      reason: 'MCP tool calls always require per-call confirmation.',
    }
  }

  // ADR 0005: Voice-triggered writes, commands, and browser opens are always per-call.
  if (origin === 'voice' && VOICE_GUARDED_TOOLS.has(toolName)) {
    return {
      tier: 'per_call',
      decision: 'ask',
      reason: 'Voice-triggered writes, commands, and browser opens always require per-call confirmation.',
    }
  }

  if (toolName === 'write' || toolName === 'edit') {
    const scope: TrustScope = 'workspace_edit'
    return {
      tier: 'session_trustable',
      trustScope: scope,
      decision: trustedScopes.has(scope) ? 'allow' : 'ask',
    }
  }

  if (toolName === 'powershell') {
    const command = typeof args.command === 'string' ? args.command : ''
    if (isSafeReadOnlyPowerShellCommand(command)) {
      const scope: TrustScope = 'safe_readonly_command'
      return {
        tier: 'session_trustable',
        trustScope: scope,
        decision: trustedScopes.has(scope) ? 'allow' : 'ask',
      }
    }
    return {
      tier: 'per_call',
      decision: 'ask',
      reason: 'PowerShell command is outside the read-only allowlist.',
    }
  }

  if (toolName === 'open_webpage') {
    return {
      tier: 'per_call',
      decision: 'ask',
      reason: 'Opening a webpage always requires per-call confirmation.',
    }
  }

  return {
    tier: 'per_call',
    decision: 'ask',
    reason: 'Unknown tool requires per-call confirmation.',
  }
}
