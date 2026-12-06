import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyToolApproval,
  isSafeReadOnlyPowerShellCommand,
  type TrustScope,
} from '../src/main/agent/approval-policy'

void test('isSafeReadOnlyPowerShellCommand allows explicit read-only commands', () => {
  const allowed = [
    'git status',
    'git status -sb',
    'git diff',
    'git diff --stat HEAD~1',
    'git diff "src/main/agent/tools.ts"',
    'git log --oneline -n 10',
    'git log --format="%h %s" -5',
    'git branch',
    'git branch -a',
    'git branch -vv',
    'git branch --show-current',
    'git branch --list',
    'git branch --list "feat/*"',
    'git branch --merged main',
    'git show HEAD',
    'git show --stat HEAD~1',
    'git rev-parse HEAD',
    'git rev-parse --abbrev-ref HEAD',
    'npm run check',
    'npm run test',
    'npm run lint',
    'npm run typecheck',
    'npm run typecheck:node',
    'npm run typecheck:web',
    'pwd',
    'PWD',
    'Get-Location',
    'get-location',
    'ls',
    'ls src/main',
    'dir',
    'dir src\\main',
    'Get-ChildItem',
    'get-childitem -Recurse -Depth 2 -Name',
    'Get-ChildItem -Path "src/main" -Force',
  ]

  for (const command of allowed) {
    assert.equal(
      isSafeReadOnlyPowerShellCommand(command),
      true,
      `Expected command to be allowed: ${command}`,
    )
  }
})

void test('isSafeReadOnlyPowerShellCommand rejects injection, chaining, redirection, and mutating flags', () => {
  const rejected = [
    '',
    '   ',
    'git status\nwhoami',
    'git status\r\ndir',
    'git status; rm -rf .',
    'git status | Out-File out.txt',
    'git status | Select-String main',
    'git status && whoami',
    'git status & calc.exe',
    'git status > out.txt',
    'git status 2>&1',
    'git log < input.txt',
    'git status `n whoami',
    'ls $(whoami)',
    'ls "${env:PATH}"',
    'ls @(whoami)',
    'ls (whoami)',
    'Get-ChildItem { whoami }',
    'git log --format="unclosed',
    'git branch -d feat',
    'git branch -D main',
    'git branch -m old new',
    'git branch -M old new',
    'git branch -f main',
    'git branch --delete main',
    'git branch --move old new',
    'git branch --copy old new',
    'git branch -aD main',
    'git branch -l foo',
    'git branch new-branch',
    'git branch -a new-branch',
    'git -c core.pager=calc status',
    'git -C ../other status',
    'git diff --output=leak.txt',
    'git diff --ext-diff',
    'git diff --no-index a b',
    'git commit -m "wip"',
    'git push origin main',
    'git checkout main',
    'git reset --hard',
    'git clean -fd',
    'npm install',
    'npm test',
    'npm run build',
    'npm run dev',
    'npm run check -- --extra',
    'pwd extra',
    'Remove-Item README.md',
    'powershell -Command "whoami"',
    'node -e "process.exit(1)"',
  ]

  for (const command of rejected) {
    assert.equal(
      isSafeReadOnlyPowerShellCommand(command),
      false,
      `Expected command to be rejected: ${command}`,
    )
  }
})

void test('classifyToolApproval auto-allows workspace read and web lookup tools regardless of origin', () => {
  const autoTools = ['read', 'ls', 'find', 'grep', 'web_search', 'fetch_webpage']
  const emptyTrust = new Set<TrustScope>()

  for (const origin of ['text', 'voice', 'proactive'] as const) {
    for (const toolName of autoTools) {
      const result = classifyToolApproval({
        toolName,
        args: {},
        origin,
        trustedScopes: emptyTrust,
      })
      assert.deepEqual(result, { tier: 'auto', decision: 'allow' })
    }
  }
})

void test('classifyToolApproval enforces session trust for non-voice edits and safe read-only commands', () => {
  const emptyTrust = new Set<TrustScope>()
  const editTrust = new Set<TrustScope>(['workspace_edit'])
  const readonlyTrust = new Set<TrustScope>(['safe_readonly_command'])

  for (const toolName of ['write', 'edit']) {
    assert.deepEqual(
      classifyToolApproval({
        toolName,
        args: { path: 'src/a.ts' },
        origin: 'text',
        trustedScopes: emptyTrust,
      }),
      { tier: 'session_trustable', trustScope: 'workspace_edit', decision: 'ask' },
    )
    assert.deepEqual(
      classifyToolApproval({
        toolName,
        args: { path: 'src/a.ts' },
        origin: 'text',
        trustedScopes: editTrust,
      }),
      { tier: 'session_trustable', trustScope: 'workspace_edit', decision: 'allow' },
    )
    assert.deepEqual(
      classifyToolApproval({
        toolName,
        args: { path: 'src/a.ts' },
        origin: 'proactive',
        trustedScopes: readonlyTrust,
      }),
      { tier: 'session_trustable', trustScope: 'workspace_edit', decision: 'ask' },
    )
  }

  assert.deepEqual(
    classifyToolApproval({
      toolName: 'powershell',
      args: { command: 'git status' },
      origin: 'text',
      trustedScopes: emptyTrust,
    }),
    { tier: 'session_trustable', trustScope: 'safe_readonly_command', decision: 'ask' },
  )
  assert.deepEqual(
    classifyToolApproval({
      toolName: 'powershell',
      args: { command: 'npm run check' },
      origin: 'text',
      trustedScopes: readonlyTrust,
    }),
    { tier: 'session_trustable', trustScope: 'safe_readonly_command', decision: 'allow' },
  )

  const unsafeShell = classifyToolApproval({
    toolName: 'powershell',
    args: { command: 'git status; Remove-Item README.md' },
    origin: 'text',
    trustedScopes: new Set<TrustScope>(['workspace_edit', 'safe_readonly_command']),
  })
  assert.equal(unsafeShell.tier, 'per_call')
  assert.equal(unsafeShell.decision, 'ask')
  assert.equal(unsafeShell.trustScope, undefined)
})

void test('classifyToolApproval enforces ADR 0005 voice downgrade and per-call open_webpage even when trusted', () => {
  const fullTrust = new Set<TrustScope>(['workspace_edit', 'safe_readonly_command'])

  for (const [toolName, args] of [
    ['write', { path: 'notes.txt', content: 'hi' }],
    ['edit', { path: 'notes.txt' }],
    ['powershell', { command: 'git status' }],
    ['powershell', { command: 'npm run check' }],
    ['open_webpage', { url: 'https://example.com' }],
  ] as const) {
    const decision = classifyToolApproval({
      toolName,
      args: { ...args },
      origin: 'voice',
      trustedScopes: fullTrust,
    })
    assert.equal(decision.tier, 'per_call', `Voice ${toolName} must be per_call`)
    assert.equal(decision.decision, 'ask', `Voice ${toolName} must ask`)
    assert.equal(decision.trustScope, undefined, `Voice ${toolName} must not offer trustScope`)
  }

  for (const origin of ['text', 'proactive'] as const) {
    const openDecision = classifyToolApproval({
      toolName: 'open_webpage',
      args: { url: 'https://example.com' },
      origin,
      trustedScopes: fullTrust,
    })
    assert.equal(openDecision.tier, 'per_call')
    assert.equal(openDecision.decision, 'ask')
    assert.equal(openDecision.trustScope, undefined)
  }

  const unknownDecision = classifyToolApproval({
    toolName: 'unknown_dangerous_tool',
    args: {},
    origin: 'text',
    trustedScopes: fullTrust,
  })
  assert.equal(unknownDecision.tier, 'per_call')
  assert.equal(unknownDecision.decision, 'ask')
  assert.equal(unknownDecision.trustScope, undefined)

  for (const origin of ['text', 'voice', 'proactive'] as const) {
    const mcpDecision = classifyToolApproval({
      toolName: 'mcp__filesystem__read_file',
      args: { path: 'README.md' },
      origin,
      trustedScopes: fullTrust,
    })
    assert.equal(mcpDecision.tier, 'per_call')
    assert.equal(mcpDecision.decision, 'ask')
    assert.equal(mcpDecision.trustScope, undefined)
  }
})
