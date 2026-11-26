import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { AssistantMessage } from '@earendil-works/pi-ai/compat'
import { PiSessionStore } from '../src/main/agent/sessions'
import { createDesktopSession } from '../src/main/agent/session'
import { createConversationRuntime } from '../src/main/conversation/runtime'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import type { ConversationSnapshot } from '../src/shared/conversation'

async function fixture(calls: Array<{ name: string; arguments: Record<string, unknown> }>, workspace = true) {
  const directory = resolve(await mkdtemp(join('.cache', 'pi-runtime 中文 ')))
  const sessions = new PiSessionStore(join(directory, 'data'))
  let modelRequests = 0
  const runtime = createConversationRuntime({
    sessions,
    settingsSnapshot: () => ({ ...DEFAULT_SETTINGS, apiKey: 'test-only', memoryEnabled: false }),
    web: () => ({ search: () => Promise.resolve('search result'), fetch: () => Promise.resolve('page'), open: () => Promise.resolve('opened') }),
    createSession: async options => {
      const session = await createDesktopSession(options)
      session.agent.streamFunction = model => {
        modelRequests++
        const call = calls.shift()
        const stream = createAssistantMessageEventStream()
        const message: AssistantMessage = {
          role: 'assistant', content: call ? [{ type: 'toolCall', id: `call_${modelRequests}`, ...call }] : [{ type: 'text', text: '完成。' }],
          api: model.api, provider: model.provider, model: model.id,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: call ? 'toolUse' : 'stop', timestamp: Date.now(),
        }
        stream.push({ type: 'done', reason: call ? 'toolUse' : 'stop', message })
        return stream
      }
      return session
    },
  })
  await runtime.execute({ type: 'newSession', commandId: 'new', workspacePath: workspace ? directory : null })
  return { runtime, sessions, directory, requests: () => modelRequests }
}

function until(runtime: ReturnType<typeof createConversationRuntime>, predicate: (state: ConversationSnapshot) => boolean): Promise<void> {
  if (predicate(runtime.snapshot())) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { unsubscribe(); reject(new Error('Timed out waiting for runtime: ' + JSON.stringify(runtime.snapshot()))) }, 15_000)
    const unsubscribe = runtime.subscribe(({ snapshot }) => {
      if (predicate(snapshot)) { clearTimeout(timer); unsubscribe(); resolve() }
    })
  })
}

void test('Pi executes guarded write and edit, persists native results before terminal and resumes', async () => {
  const { runtime, sessions, directory } = await fixture([
    { name: 'write', arguments: { path: '文件 with space.txt', content: 'hello world' } },
    { name: 'edit', arguments: { path: '文件 with space.txt', edits: [{ oldText: 'world', newText: 'Pi' }] } },
  ])
  try {
    await runtime.execute({ type: 'send', commandId: 'send', text: '改写文件' })
    await until(runtime, state => !state.run)
    assert.equal(runtime.snapshot().failure, null)
    assert.equal(await readFile(join(directory, '文件 with space.txt'), 'utf8'), 'hello Pi')
    const tools = runtime.snapshot().messages.flatMap(message => message.toolCalls ?? [])
    assert.equal(tools.length, 2)
    assert.equal(tools.every(tool => tool.status === 'done'), true)
    assert.match(tools[1].diff ?? '', /Pi/)
    const id = runtime.snapshot().sessionId
    const restored = await new PiSessionStore(sessions.agentDir).open(id)
    const entries = restored.getEntries()
    assert.equal(entries.filter(entry => entry.type === 'message' && entry.message.role === 'toolResult').length, 2)
    await runtime.execute({ type: 'newSession', commandId: 'new2' })
    await runtime.execute({ type: 'switchSession', commandId: 'switch', sessionId: id })
    assert.equal(runtime.snapshot().messages.at(-1)?.content, '完成。')
  } finally { await runtime.shutdown() }
})

void test('every terminal call needs a matching one-use approval, switch cancels pending approval', async () => {
  const { runtime, directory, requests } = await fixture([
    { name: 'powershell', arguments: { command: "Write-Output 'approved 中文'" } },
    { name: 'powershell', arguments: { command: "Write-Output 'must not run'" } },
  ])
  try {
    await runtime.execute({ type: 'send', commandId: 'send', text: '执行两条命令' })
    await until(runtime, state => Boolean(state.toolAuthorization) || !state.run)
    const prompt = runtime.snapshot().toolAuthorization
    assert.ok(prompt, JSON.stringify(runtime.snapshot()))
    assert.equal(prompt.cwd, directory)
    await runtime.execute({ type: 'authorizeTool', commandId: 'stale', requestId: 'stale', allowed: true })
    assert.equal(runtime.snapshot().toolAuthorization?.requestId, prompt.requestId)
    await runtime.execute({ type: 'authorizeTool', commandId: 'allow', requestId: prompt.requestId, allowed: true })
    await until(runtime, state => Boolean(state.toolAuthorization) || !state.run)
    assert.notEqual(runtime.snapshot().toolAuthorization?.requestId, prompt.requestId)
    await runtime.execute({ type: 'newSession', commandId: 'switch' })
    const count = requests()
    await runtime.execute({ type: 'authorizeTool', commandId: 'late', requestId: prompt.requestId, allowed: true })
    assert.equal(runtime.snapshot().run, null)
    assert.equal(runtime.snapshot().messages.length, 0)
    assert.equal(requests(), count)
  } finally { await runtime.shutdown() }
})

void test('no workspace exposes only web tools and rejects hallucinated file tools', async () => {
  const { runtime } = await fixture([{ name: 'read', arguments: { path: 'package.json' } }], false)
  try {
    await runtime.execute({ type: 'send', commandId: 'send', text: 'read file' })
    await until(runtime, state => !state.run)
    const tool = runtime.snapshot().messages.flatMap(message => message.toolCalls ?? [])[0]
    assert.equal(tool.status, 'error')
    assert.match(tool.result ?? '', /not found|not available|unknown/i)
  } finally { await runtime.shutdown() }
})

void test('failed terminal commands retain their exit code and output in native history', async () => {
  const { runtime } = await fixture([{ name: 'powershell', arguments: { command: "Write-Output 'failure detail'; exit 7" } }])
  try {
    await runtime.execute({ type: 'send', commandId: 'send', text: '运行命令' })
    await until(runtime, state => Boolean(state.toolAuthorization) || !state.run)
    const prompt = runtime.snapshot().toolAuthorization
    assert.ok(prompt)
    await runtime.execute({ type: 'authorizeTool', commandId: 'allow', requestId: prompt.requestId, allowed: true })
    await until(runtime, state => !state.run)
    const tool = runtime.snapshot().messages.flatMap(message => message.toolCalls ?? [])[0]
    assert.equal(tool.status, 'error')
    assert.equal(tool.exitCode, 7)
    assert.match(tool.result ?? '', /failure detail/)
  } finally { await runtime.shutdown() }
})
