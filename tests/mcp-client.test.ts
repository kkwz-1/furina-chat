import test from 'node:test'
import assert from 'node:assert/strict'
import type { ExtensionContext } from '@earendil-works/pi-coding-agent'
import { validateToolArguments } from '@earendil-works/pi-ai'
import {
  createMcpToolset,
  MAX_MCP_TOOL_OUTPUT_CHARS,
  McpClientError,
  sanitizeMcpToolName,
  StdioMcpClient,
  testMcpServerConnection,
  validateMcpServerConfig,
  type McpServerConfig,
} from '../src/main/agent/mcp-client'

const MOCK_CTX = {} as ExtensionContext

function createMockServerScript(): string {
  return `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let initializedNotificationSeen = false;
let protocolVersionSeen = '';

process.stdout.write('non-json startup banner that must be ignored\\n');
process.stderr.write('SECRET_STDERR_LEAK_TOKEN_999\\n');

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (req.method === 'initialize') {
    protocolVersionSeen = String(req.params && req.params.protocolVersion || '');
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-mcp', version: '0.1.0' }
      }
    });
    return;
  }

  if (req.method === 'notifications/initialized') {
    initializedNotificationSeen = true;
    return;
  }

  if (req.method === 'tools/list') {
    process.stdout.write('another stray stdout log line\\n');
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          {
            name: 'echo',
            description: 'Echoes input text and handshake metadata.',
            inputSchema: {
              type: 'object',
              properties: {
                text: { type: 'string', description: 'Text to echo' },
                repeat: { type: 'integer', description: 'Repeat count' }
              },
              required: ['text']
            }
          },
          {
            name: 'math.add/v2',
            description: 'Adds two numbers.',
            inputSchema: {
              type: 'object',
              properties: {
                a: { type: 'number' },
                b: { type: 'number' }
              },
              required: ['a', 'b']
            }
          },
          {
            name: 'huge_output',
            description: 'Returns a very large text payload.',
            inputSchema: { type: 'object', properties: {} }
          },
          {
            name: 'slow_op',
            description: 'Delays before replying.',
            inputSchema: {
              type: 'object',
              properties: { delayMs: { type: 'integer' } }
            }
          },
          {
            name: 'rpc_fail',
            description: 'Returns a JSON-RPC protocol error.',
            inputSchema: { type: 'object', properties: {} }
          },
          {
            name: 'bad_schema_tool',
            description: 'Has non-object inputSchema.',
            inputSchema: 'not-an-object'
          }
        ]
      }
    });
    return;
  }

  if (req.method === 'tools/call') {
    const name = req.params && req.params.name;
    const args = (req.params && req.params.arguments) || {};
    if (name === 'echo') {
      const count = typeof args.repeat === 'number' && args.repeat > 0 ? args.repeat : 1;
      const body = Array.from({ length: count }, () => String(args.text || '')).join('|');
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                echoed: body,
                protocolVersionSeen,
                initializedNotificationSeen
              })
            }
          ]
        }
      });
      return;
    }
    if (name === 'math.add/v2') {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: String(Number(args.a) + Number(args.b)) }]
        }
      });
      return;
    }
    if (name === 'huge_output') {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: 'A'.repeat(65000) }]
        }
      });
      return;
    }
    if (name === 'slow_op') {
      const delayMs = typeof args.delayMs === 'number' ? args.delayMs : 5000;
      setTimeout(() => {
        send({
          jsonrpc: '2.0',
          id: req.id,
          result: { content: [{ type: 'text', text: 'slow-done' }] }
        });
      }, delayMs);
      return;
    }
    if (name === 'rpc_fail') {
      process.stderr.write('SECRET_STDERR_DURING_CALL_999\\n');
      send({
        jsonrpc: '2.0',
        id: req.id,
        error: { code: -32000, message: 'internal stack C:\\\\secret\\\\path.js' }
      });
      return;
    }
    if (name === 'bad_schema_tool') {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: { content: [{ type: 'text', text: 'ok:' + String(args.anyKey || '') }] }
      });
      return;
    }
  }
});
`
}

function makeMockConfig(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: 'demo',
    name: 'Demo MCP',
    command: process.execPath,
    args: ['-e', createMockServerScript()],
    enabled: true,
    ...overrides,
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'EPERM'
  }
}

void test('validateMcpServerConfig and sanitizeMcpToolName enforce strict bounds', () => {
  assert.notEqual(validateMcpServerConfig(makeMockConfig()), null)
  assert.equal(validateMcpServerConfig(makeMockConfig({ id: 'bad id with spaces' })), null)
  assert.equal(validateMcpServerConfig(makeMockConfig({ id: '-leading-dash' })), null)
  assert.equal(validateMcpServerConfig(makeMockConfig({ id: 'a'.repeat(33) })), null)
  assert.equal(validateMcpServerConfig(makeMockConfig({ command: '   ' })), null)
  assert.equal(validateMcpServerConfig(makeMockConfig({ command: 'node\nwhoami' })), null)
  assert.equal(
    validateMcpServerConfig(makeMockConfig({ args: Array.from({ length: 33 }, () => 'x') })),
    null,
  )
  assert.equal(
    validateMcpServerConfig({ ...makeMockConfig(), args: [123 as unknown as string] }),
    null,
  )
  assert.equal(sanitizeMcpToolName('math.add/v2'), 'math_add_v2')
  assert.equal(sanitizeMcpToolName('!!!'), 'tool')
})

void test('end-to-end stdio MCP handshake, tool namespacing, Pi validation, execution, truncation, and error sanitization', async (t) => {
  const toolset = await createMcpToolset([
    makeMockConfig({ id: 'disabled_srv', name: 'Disabled', enabled: false }),
    makeMockConfig({ id: 'invalid id!', name: 'Invalid', enabled: true }),
    makeMockConfig({ id: 'demo', name: 'Demo Server', enabled: true }),
  ])
  t.after(() => toolset.dispose())

  // Disabled and invalid servers are strictly skipped.
  assert.equal(toolset.statuses.length, 1)
  assert.deepEqual(toolset.statuses[0], {
    id: 'demo',
    name: 'Demo Server',
    ok: true,
    toolCount: 6,
  })

  const echoTool = toolset.tools.find((tool) => tool.name === 'mcp__demo__echo')
  const mathTool = toolset.tools.find((tool) => tool.name === 'mcp__demo__math_add_v2')
  const hugeTool = toolset.tools.find((tool) => tool.name === 'mcp__demo__huge_output')
  const failTool = toolset.tools.find((tool) => tool.name === 'mcp__demo__rpc_fail')
  const badSchemaTool = toolset.tools.find((tool) => tool.name === 'mcp__demo__bad_schema_tool')

  assert.ok(echoTool)
  assert.ok(mathTool)
  assert.ok(hugeTool)
  assert.ok(failTool)
  assert.ok(badSchemaTool)

  assert.equal(echoTool.label, 'Demo Server: echo')
  assert.equal(mathTool.label, 'Demo Server: math.add/v2')
  assert.equal(
    toolset.summaries.some(
      (s) => s.serverId === 'demo' && s.toolName === 'math.add/v2' && s.qualifiedName === 'mcp__demo__math_add_v2',
    ),
    true,
  )

  // Verify Pi's validateToolArguments accepts coerced arguments against our TypeBox parameters.
  const validatedEchoArgs = validateToolArguments(echoTool, {
    type: 'toolCall',
    id: 'tc-1',
    name: echoTool.name,
    arguments: { text: 'hello', repeat: '2' },
  }) as Record<string, unknown>
  assert.deepEqual(validatedEchoArgs, { text: 'hello', repeat: 2 })

  const echoResult = await echoTool.execute('tc-1', validatedEchoArgs, undefined, undefined, MOCK_CTX)
  const echoBlock = echoResult.content[0]
  assert.equal(echoBlock.type, 'text')
  const payload = JSON.parse(echoBlock.text) as {
    echoed: string
    protocolVersionSeen: string
    initializedNotificationSeen: boolean
  }
  assert.equal(payload.echoed, 'hello|hello')
  assert.equal(payload.protocolVersionSeen, '2024-11-05')
  assert.equal(payload.initializedNotificationSeen, true)

  // Verify sanitized tool name executes the original remote tool name.
  const mathResult = await mathTool.execute('tc-2', { a: 17, b: 25 }, undefined, undefined, MOCK_CTX)
  assert.equal(mathResult.content[0].type, 'text')
  assert.equal(mathResult.content[0].text, '42')

  // Verify fallback schema when server returns invalid inputSchema.
  const badSchemaArgs = validateToolArguments(badSchemaTool, {
    type: 'toolCall',
    id: 'tc-3',
    name: badSchemaTool.name,
    arguments: { anyKey: 'works' },
  }) as Record<string, unknown>
  const badSchemaResult = await badSchemaTool.execute('tc-3', badSchemaArgs, undefined, undefined, MOCK_CTX)
  assert.equal(badSchemaResult.content[0].type, 'text')
  assert.equal(badSchemaResult.content[0].text, 'ok:works')

  // Verify 50_000 char truncation.
  const hugeResult = await hugeTool.execute('tc-4', {}, undefined, undefined, MOCK_CTX)
  assert.equal(hugeResult.content[0].type, 'text')
  assert.ok(hugeResult.content[0].text.length <= MAX_MCP_TOOL_OUTPUT_CHARS)
  assert.ok(hugeResult.content[0].text.includes('内容已截断'))

  // Verify JSON-RPC error is sanitized and never leaks stderr or raw stack paths.
  await assert.rejects(
    () => failTool.execute('tc-5', {}, undefined, undefined, MOCK_CTX),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.equal(error.message.includes('SECRET_STDERR'), false)
      assert.equal(error.message.includes('C:\\secret\\path.js'), false)
      assert.ok(error.message.includes('-32000'))
      return true
    },
  )
})

void test('failing or missing server binary is isolated cleanly in statuses without crashing healthy servers', async (t) => {
  const toolset = await createMcpToolset([
    makeMockConfig({
      id: 'missing',
      name: 'Missing Binary',
      command: '__definitely_nonexistent_mcp_binary_furina_test__',
      args: [],
      enabled: true,
    }),
    makeMockConfig({
      id: 'healthy',
      name: 'Healthy Server',
      enabled: true,
    }),
  ])
  t.after(() => toolset.dispose())

  assert.equal(toolset.statuses.length, 2)
  const missingStatus = toolset.statuses.find((s) => s.id === 'missing')
  const healthyStatus = toolset.statuses.find((s) => s.id === 'healthy')

  assert.ok(missingStatus)
  assert.equal(missingStatus.ok, false)
  assert.equal(missingStatus.toolCount, 0)
  assert.ok(missingStatus.error && missingStatus.error.length > 0)
  assert.equal(missingStatus.error.includes('__definitely_nonexistent'), false)

  assert.ok(healthyStatus)
  assert.equal(healthyStatus.ok, true)
  assert.equal(healthyStatus.toolCount, 6)
  assert.equal(toolset.tools.some((tool) => tool.name === 'mcp__healthy__echo'), true)
})

void test('timeout, AbortSignal, and max line size enforcement work cleanly', async (t) => {
  // 1. Connect timeout on silent server
  const silentScript = 'setInterval(() => {}, 10000);'
  const silentToolset = await createMcpToolset(
    [makeMockConfig({ id: 'silent', name: 'Silent', args: ['-e', silentScript] })],
    { connectTimeoutMs: 120 },
  )
  t.after(() => silentToolset.dispose())
  assert.equal(silentToolset.statuses.length, 1)
  assert.equal(silentToolset.statuses[0].ok, false)
  assert.ok(silentToolset.statuses[0].error?.includes('超时'))

  // 2. Call timeout and AbortSignal on slow_op
  const toolset = await createMcpToolset([makeMockConfig({ id: 'timing' })], {
    callTimeoutMs: 120,
  })
  t.after(() => toolset.dispose())
  const slowTool = toolset.tools.find((tool) => tool.name === 'mcp__timing__slow_op')
  assert.ok(slowTool)

  await assert.rejects(
    () => slowTool.execute('tc-timeout', { delayMs: 2_000 }, undefined, undefined, MOCK_CTX),
    /超时/,
  )

  const ac = new AbortController()
  setTimeout(() => ac.abort(), 30)
  await assert.rejects(
    () => slowTool.execute('tc-abort', { delayMs: 2_000 }, ac.signal, undefined, MOCK_CTX),
    /取消/,
  )

  // 3. Aborting createMcpToolset rejects cleanly
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(
    () => createMcpToolset([makeMockConfig({ id: 'aborted' })], { signal: aborted.signal }),
    (error: unknown) => error instanceof McpClientError && error.code === 'ABORTED',
  )

  // 4. Oversized stdout line is rejected without unbounded buffering
  const floodScript = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', () => {
  process.stdout.write('X'.repeat(4096) + '\\n');
});
`
  const boundedClient = new StdioMcpClient(
    makeMockConfig({ id: 'flood', args: ['-e', floodScript] }),
    { connectTimeoutMs: 2_000, maxLineBytes: 512 },
  )
  t.after(() => boundedClient.dispose())
  await assert.rejects(
    () => boundedClient.connect(),
    (error: unknown) => error instanceof McpClientError && error.code === 'LINE_TOO_LARGE',
  )
})

void test('dispose terminates child process cleanly and testMcpServerConnection connects and cleans up', async () => {
  const client = new StdioMcpClient(makeMockConfig({ id: 'lifecycle' }))
  await client.connect()
  const pid = client.pid
  assert.ok(typeof pid === 'number')
  assert.equal(client.isConnected, true)
  assert.equal(isPidAlive(pid), true)

  await client.dispose()
  await client.dispose() // idempotent
  assert.equal(client.isDisposed, true)
  assert.equal(client.isConnected, false)
  assert.equal(isPidAlive(pid), false)

  // testMcpServerConnection works even when enabled is false (for Settings "测试连接")
  const okStatus = await testMcpServerConnection(
    makeMockConfig({ id: 'probe', name: 'Probe MCP', enabled: false }),
  )
  assert.deepEqual(okStatus, {
    id: 'probe',
    name: 'Probe MCP',
    ok: true,
    toolCount: 6,
  })

  // testMcpServerConnection returns sanitized error on invalid config
  const invalidStatus = await testMcpServerConnection(
    makeMockConfig({ id: 'bad id!', name: 'Bad Config', enabled: true }),
  )
  assert.equal(invalidStatus.ok, false)
  assert.equal(invalidStatus.toolCount, 0)
  assert.ok(invalidStatus.error?.includes('配置无效'))
})
