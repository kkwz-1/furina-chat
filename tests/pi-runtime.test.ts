import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { AssistantMessage } from '@earendil-works/pi-ai/compat'
import type { SessionEntry, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { DesktopSnapshotStore } from '../src/main/agent/desktop-snapshot'
import { EditSnapshotStore } from '../src/main/agent/edit-snapshots'
import { PiSessionStore } from '../src/main/agent/sessions'
import { createDesktopSession } from '../src/main/agent/session'
import { loadEnabledLocalSkills } from '../src/main/agent/skills'
import { createDesktopTools } from '../src/main/agent/tools'
import { loadWorkspaceContext } from '../src/main/agent/workspace-context'
import { createRunModel } from '../src/main/agent/models'
import { projectSession } from '../src/main/agent/projection'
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
    await until(runtime, state => Boolean(state.toolAuthorization) || !state.run)
    const prompt = runtime.snapshot().toolAuthorization
    assert.ok(prompt)
    assert.equal(prompt.toolName, 'write')
    assert.equal(prompt.tier, 'session_trustable')
    assert.equal(prompt.trustScope, 'workspace_edit')
    await runtime.execute({ type: 'authorizeTool', commandId: 'allow-write', requestId: prompt.requestId, allowed: true, trustSession: true })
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

void test('ls returns Path not found on missing workspace path while still rejecting traversal', async (t) => {
  const directory = resolve(await mkdtemp(join('.cache', 'pi-ls-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'sub'))
  const tools = createDesktopTools(
    directory,
    { search: () => Promise.resolve(null), fetch: () => Promise.resolve(''), open: () => Promise.resolve('') },
    () => undefined,
  )
  const ls = tools.find(tool => tool.name === 'ls')
  assert.ok(ls)

  const existing = await ls.execute('call_ok', { path: '.' }, undefined, undefined, undefined as never)
  assert.match((existing.content[0] as { text: string }).text, /sub\//)

  await assert.rejects(
    ls.execute('call_missing', { path: 'missing-dir' }, undefined, undefined, undefined as never),
    /Path not found/,
  )
  await assert.rejects(
    ls.execute('call_escape', { path: '../outside' }, undefined, undefined, undefined as never),
    /路径超出当前工作目录/,
  )
})

void test('projectSession disambiguates same-ms IDs, retains live message, and omits finishReason while streaming', () => {
  const mkAssistant = (text: string, timestamp: number): AssistantMessage => ({
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'furina-custom',
    model: 'test-model',
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop',
    timestamp,
  })
  const first = mkAssistant('第一段', 1_000)
  const live = mkAssistant('流式第二段', 1_000)
  const entries: SessionEntry[] = [
    { type: 'message', id: 'e1', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: first },
  ]

  const streaming = projectSession(entries, live, true)
  assert.equal(streaming.length, 2)
  assert.equal(streaming[0].id, 'msg_assistant_1000')
  assert.equal(streaming[0].isStreaming, false)
  assert.equal(streaming[0].finishReason, 'completed')
  assert.equal(streaming[1].id, 'msg_assistant_1000_2')
  assert.equal(streaming[1].content, '流式第二段')
  assert.equal(streaming[1].isStreaming, true)
  assert.equal('finishReason' in streaming[1], false)

  const finished = projectSession([...entries, { type: 'message', id: 'e2', parentId: 'e1', timestamp: '2026-01-01T00:00:01.000Z', message: live }], undefined, false)
  assert.equal(finished[1].id, 'msg_assistant_1000_2')
  assert.equal(finished[1].isStreaming, false)
  assert.equal(finished[1].finishReason, 'completed')
})

void test('createRunModel throws INVALID_MODEL_ENDPOINT on malformed custom baseURL', async () => {
  for (const baseURL of ['', 'not-a-url', 'ftp://example.com/v1']) {
    await assert.rejects(
      createRunModel({ ...DEFAULT_SETTINGS, provider: 'custom', apiKey: 'sk-test', model: 'm', baseURL }),
      /INVALID_MODEL_ENDPOINT/,
    )
  }
})

void test('runtime syncs disambiguated assistantMessageId, avoids tts phase, and maps config errors safely', async (t) => {
  const directory = resolve(await mkdtemp(join('.cache', 'pi-runtime-fixes-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sessions = new PiSessionStore(join(directory, 'data'))
  const fixedTs = 1_700_000_000_123
  let step = 0
  let finishedText = ''
  let finishHadToolUse = false
  let finishTurnFailed = true
  let observedFocusMode: boolean | undefined
  let resolveFinish!: () => void
  const finishDone = new Promise<void>(resolve => { resolveFinish = resolve })
  const observedSnapshots: ConversationSnapshot[] = []

  const runtime = createConversationRuntime({
    sessions,
    settingsSnapshot: () => ({ ...DEFAULT_SETTINGS, focusMode: false, apiKey: 'test-only', memoryEnabled: false }),
    web: () => ({ search: () => Promise.resolve(null), fetch: () => Promise.resolve(''), open: () => Promise.resolve('') }),
    prepareCompanion: (ctx) => {
      observedFocusMode = ctx.focusMode
      return Promise.resolve({
        systemPrompt: 'test prompt',
        finish: (text, outcome) => {
          finishedText = text
          finishHadToolUse = outcome.hadToolUse
          finishTurnFailed = outcome.turnFailed
          resolveFinish()
          return Promise.resolve()
        },
      })
    },
    createSession: async options => {
      const session = await createDesktopSession(options)
      session.agent.streamFunction = model => {
        step++
        const stream = createAssistantMessageEventStream()
        if (step === 1) {
          const msg: AssistantMessage = {
            role: 'assistant',
            content: [{ type: 'toolCall', id: 'call_1', name: 'web_search', arguments: { query: 'q' } }],
            api: model.api, provider: model.provider, model: model.id,
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'toolUse', timestamp: fixedTs,
          }
          stream.push({ type: 'done', reason: 'toolUse', message: msg })
        } else {
          const partial: AssistantMessage = {
            role: 'assistant',
            content: [{ type: 'text', text: '半截回复' }],
            api: model.api, provider: model.provider, model: model.id,
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'stop', timestamp: fixedTs,
          }
          stream.push({ type: 'start', partial })
          stream.push({ type: 'text_delta', contentIndex: 0, delta: '半截回复', partial })
          stream.push({ type: 'done', reason: 'stop', message: partial })
        }
        return stream
      }
      return session
    },
  })

  const unsubscribe = runtime.subscribe(update => observedSnapshots.push(update.snapshot))
  try {
    await runtime.execute({ type: 'newSession', commandId: 'new-unified' })
    await runtime.execute({ type: 'send', commandId: 'send', text: '测试同步' })
    await until(runtime, state => !state.run)
    await finishDone

    assert.equal(observedFocusMode, false)
    assert.equal(finishedText, '半截回复')
    assert.equal(finishHadToolUse, true)
    assert.equal(finishTurnFailed, false)
    assert.equal(observedSnapshots.some(snap => snap.run && !['generating', 'tool', 'authorizing', 'cancelling'].includes(snap.run.phase)), false)
    const synced = observedSnapshots.find(snap => snap.run?.assistantMessageId === `msg_assistant_${fixedTs}_2`)
    assert.ok(synced, 'expected run.assistantMessageId to match disambiguated projected message ID')
    const streamingMsg = synced.messages.find(msg => msg.id === `msg_assistant_${fixedTs}_2`)
    assert.equal(streamingMsg?.isStreaming, true)
    assert.equal(streamingMsg?.finishReason, undefined)
  } finally {
    unsubscribe()
    await runtime.shutdown()
  }

  for (const [errorCode, expectedPattern] of [
    ['MODEL_NOT_CONFIGURED', /配置模型和 API Key/],
    ['MODEL_NOT_FOUND', /找不到所选模型/],
    ['INVALID_MODEL_ENDPOINT', /服务地址无效/],
    ['WORKSPACE_CHANGED', /工作区目录已变更/],
    ['RAW_PROVIDER_ERROR: sk-secret-123', /任务失败，请检查模型配置/],
  ] as const) {
    const errRuntime = createConversationRuntime({
      sessions: new PiSessionStore(join(directory, `data-${errorCode.slice(0, 8)}`)),
      settingsSnapshot: () => ({ ...DEFAULT_SETTINGS, apiKey: 'test-only', memoryEnabled: false }),
      web: () => ({ search: () => Promise.resolve(null), fetch: () => Promise.resolve(''), open: () => Promise.resolve('') }),
      createSession: () => Promise.reject(new Error(errorCode)),
    })
    try {
      await errRuntime.execute({ type: 'send', commandId: 'send-err', text: 'hello' })
      await until(errRuntime, state => !state.run)
      const failure = errRuntime.snapshot().failure
      assert.ok(failure)
      assert.equal(failure.code, 'GENERATION_FAILED')
      assert.match(failure.message, expectedPattern)
      assert.equal(failure.message.includes('sk-secret-123'), false)
    } finally {
      await errRuntime.shutdown()
    }
  }
})

void test('post-turn background hook does not block run unlocking, serializes across turns, and aborts on shutdown', async (t) => {
  const directory = resolve(await mkdtemp(join('.cache', 'pi-runtime-bg-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sessions = new PiSessionStore(join(directory, 'data'))
  let turnNumber = 0
  let finish1Started = false
  let finish1Completed = false
  let finish1Aborted = false
  let finish2Started = false
  let finish2Aborted = false
  let resolveFinish1!: () => void
  const finish1Gate = new Promise<void>(resolve => { resolveFinish1 = resolve })
  let notifyFinish2Started!: () => void
  const finish2StartedPromise = new Promise<void>(resolve => { notifyFinish2Started = resolve })
  const observedContexts: Array<{ workspacePath: string | null; focusMode: boolean }> = []
  let currentFocusMode = false

  const runtime = createConversationRuntime({
    sessions,
    settingsSnapshot: () => ({ ...DEFAULT_SETTINGS, focusMode: currentFocusMode, apiKey: 'test-only', memoryEnabled: false }),
    web: () => ({ search: () => Promise.resolve(null), fetch: () => Promise.resolve(''), open: () => Promise.resolve('') }),
    prepareCompanion: (ctx) => {
      observedContexts.push({ workspacePath: ctx.workspacePath, focusMode: ctx.focusMode })
      const myTurn = ++turnNumber
      return Promise.resolve({
        systemPrompt: 'furina unified prompt',
        finish: async (_text, outcome) => {
          if (myTurn === 1) {
            finish1Started = true
            outcome.signal.addEventListener('abort', () => { finish1Aborted = true }, { once: true })
            await finish1Gate
            finish1Completed = true
          } else {
            finish2Started = true
            notifyFinish2Started()
            await new Promise<void>(resolve => {
              if (outcome.signal.aborted) {
                finish2Aborted = true
                resolve()
                return
              }
              outcome.signal.addEventListener('abort', () => {
                finish2Aborted = true
                resolve()
              }, { once: true })
            })
          }
        },
      })
    },
    createSession: async options => {
      const session = await createDesktopSession(options)
      session.agent.streamFunction = model => {
        const stream = createAssistantMessageEventStream()
        const message: AssistantMessage = {
          role: 'assistant',
          content: [{ type: 'text', text: `回复 ${turnNumber}` }],
          api: model.api, provider: model.provider, model: model.id,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: 'stop', timestamp: Date.now() + turnNumber,
        }
        stream.push({ type: 'done', reason: 'stop', message })
        return stream
      }
      return session
    },
  })

  try {
    // Turn 1: unlocks state.run immediately even while background finish1 is blocked.
    await runtime.execute({ type: 'send', commandId: 'send-1', text: '第一句' })
    await until(runtime, state => !state.run)
    assert.equal(runtime.snapshot().run, null)
    assert.equal(finish1Completed, false)

    // Turn 2 with focusMode enabled: starts & completes without aborting finish1, and queues behind finish1.
    currentFocusMode = true
    const blockedProactive = await runtime.startTurn({ origin: 'proactive', prompt: '主动打招呼' })
    assert.equal(blockedProactive.ok, false)

    await runtime.execute({ type: 'send', commandId: 'send-2', text: '第二句' })
    await until(runtime, state => !state.run)
    assert.equal(runtime.snapshot().run, null)
    assert.equal(finish1Started, true)
    assert.equal(finish1Aborted, false)
    assert.equal(finish2Started, false)

    assert.deepEqual(observedContexts, [
      { workspacePath: null, focusMode: false },
      { workspacePath: null, focusMode: true },
    ])

    // Release finish1 -> serialized queue starts finish2.
    resolveFinish1()
    await finish2StartedPromise
    assert.equal(finish1Completed, true)
    assert.equal(finish2Started, true)
    assert.equal(finish2Aborted, false)

    // Shutdown aborts in-flight background task and waits for it to finish cleanly.
    await runtime.shutdown()
    assert.equal(finish2Aborted, true)
  } finally {
    resolveFinish1()
    await runtime.shutdown()
  }
})

void test('runtime enforces three-tier approvals, session trust, voice downgrade, and resets trust on session switch', async (t) => {
  const directory = resolve(await mkdtemp(join('.cache', 'pi-runtime-tiers-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sessions = new PiSessionStore(join(directory, 'data'))
  const workspace = join(directory, 'ws')
  await mkdir(workspace)

  const queuedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
    // Turn 1 (text): write #1 -> asks, grant trustSession -> write #2 auto-allows
    { name: 'write', arguments: { path: 'a.txt', content: 'first' } },
    { name: 'write', arguments: { path: 'b.txt', content: 'second' } },
  ]
  const runtime = createConversationRuntime({
    sessions,
    settingsSnapshot: () => ({ ...DEFAULT_SETTINGS, apiKey: 'test-only', memoryEnabled: false }),
    web: () => ({ search: () => Promise.resolve(null), fetch: () => Promise.resolve(''), open: () => Promise.resolve('opened') }),
    createSession: async options => {
      const session = await createDesktopSession(options)
      session.agent.streamFunction = model => {
        const call = queuedCalls.shift()
        const stream = createAssistantMessageEventStream()
        const message: AssistantMessage = {
          role: 'assistant',
          content: call ? [{ type: 'toolCall', id: `call_${Math.random().toString(36).slice(2, 8)}`, ...call }] : [{ type: 'text', text: '完成。' }],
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

  try {
    await runtime.execute({ type: 'newSession', commandId: 'ws', workspacePath: workspace })

    // Turn 1: text write asks once -> trustSession: true -> 2nd write auto-allows.
    await runtime.execute({ type: 'send', commandId: 't1', text: 'write two files' })
    await until(runtime, state => Boolean(state.toolAuthorization) || !state.run)
    const p1 = runtime.snapshot().toolAuthorization
    assert.ok(p1)
    assert.equal(p1.tier, 'session_trustable')
    assert.equal(p1.trustScope, 'workspace_edit')
    assert.equal(p1.origin, 'text')
    await runtime.execute({ type: 'authorizeTool', commandId: 'a1', requestId: p1.requestId, allowed: true, trustSession: true })
    await until(runtime, state => !state.run)
    assert.deepEqual(runtime.snapshot().trustedScopes, ['workspace_edit'])
    assert.equal(await readFile(join(workspace, 'a.txt'), 'utf8'), 'first')
    assert.equal(await readFile(join(workspace, 'b.txt'), 'utf8'), 'second')

    // Turn 2: voice write still asks (per_call), cannot grant trust, and denied write is blocked cleanly.
    queuedCalls.push({ name: 'write', arguments: { path: 'voice.txt', content: 'from voice' } })
    await runtime.execute({ type: 'send', commandId: 't2', text: '语音写入', origin: 'voice' })
    await until(runtime, state => Boolean(state.toolAuthorization) || !state.run)
    const pVoice = runtime.snapshot().toolAuthorization
    assert.ok(pVoice)
    assert.equal(pVoice.tier, 'per_call')
    assert.equal(pVoice.trustScope, undefined)
    assert.equal(pVoice.origin, 'voice')
    await runtime.execute({ type: 'authorizeTool', commandId: 'a-voice', requestId: pVoice.requestId, allowed: false, trustSession: true })
    await until(runtime, state => !state.run)
    assert.deepEqual(runtime.snapshot().trustedScopes, ['workspace_edit'])
    const deniedTool = runtime.snapshot().messages.flatMap(m => m.toolCalls ?? []).at(-1)
    assert.equal(deniedTool?.status, 'error')
    assert.match(deniedTool?.result ?? '', /denied this operation/i)
    await assert.rejects(stat(join(workspace, 'voice.txt')))

    // Turn 3: open_webpage always asks via webpageAuthorization; unsafe powershell always asks per_call.
    queuedCalls.push(
      { name: 'open_webpage', arguments: { url: 'https://example.com' } },
      { name: 'powershell', arguments: { command: "Write-Output 'unsafe'; exit 0" } },
    )
    await runtime.execute({ type: 'send', commandId: 't3', text: 'open and run' })
    await until(runtime, state => Boolean(state.webpageAuthorization) || !state.run)
    const webPrompt = runtime.snapshot().webpageAuthorization
    assert.ok(webPrompt)
    assert.equal(webPrompt.url, 'https://example.com')
    await runtime.execute({ type: 'authorizeWebpage', commandId: 'a-web', requestId: webPrompt.requestId, allowed: true })

    await until(runtime, state => Boolean(state.toolAuthorization) || !state.run)
    const psPrompt = runtime.snapshot().toolAuthorization
    assert.ok(psPrompt)
    assert.equal(psPrompt.tier, 'per_call')
    assert.equal(psPrompt.trustScope, undefined)
    await runtime.execute({ type: 'authorizeTool', commandId: 'a-ps', requestId: psPrompt.requestId, allowed: true, trustSession: true })
    await until(runtime, state => !state.run)
    assert.deepEqual(runtime.snapshot().trustedScopes, ['workspace_edit'])

    // Switching to a new session clears trustedScopes.
    await runtime.execute({ type: 'newSession', commandId: 'clear-trust', workspacePath: workspace })
    assert.deepEqual(runtime.snapshot().trustedScopes, [])
  } finally {
    await runtime.shutdown()
  }
})

void test('runtime wires DesktopSnapshotStore one-shot vision, VISION_NOT_SUPPORTED failure, and EditSnapshotStore revert', async (t) => {
  const directory = resolve(await mkdtemp(join('.cache', 'pi-runtime-vision-edit-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sessions = new PiSessionStore(join(directory, 'data'))
  const workspace = join(directory, 'ws')
  await mkdir(workspace)
  await writeFile(join(workspace, 'existing.txt'), 'line1\nline2\n', 'utf8')

  const editSnapshots = new EditSnapshotStore({ snapshotRoot: join(directory, 'edit-snapshots') })
  const sentinelBase64 = 'UlVOVElNRV9WSVNJT05fU0VOVElORUw='
  const snapshots = new DesktopSnapshotStore({
    captureScreen: () => Promise.resolve({
      data: sentinelBase64,
      mimeType: 'image/png',
      sourceLabel: '主屏幕',
      width: 1280,
      height: 720,
    }),
    captureClipboard: () => Promise.resolve(null),
  })

  let supportsVision = false
  const observedImagesInModel: unknown[] = []
  const speechTexts: string[] = []
  const speechResets: string[] = []
  const queuedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []

  const runtime = createConversationRuntime({
    sessions,
    editSnapshots,
    snapshots,
    onSpeechText: (_runId, text) => { speechTexts.push(text) },
    onSpeechReset: runId => { speechResets.push(runId) },
    settingsSnapshot: () => ({
      ...DEFAULT_SETTINGS,
      apiKey: 'test-only',
      memoryEnabled: false,
      customSupportsVision: supportsVision,
    }),
    web: () => ({ search: () => Promise.resolve(null), fetch: () => Promise.resolve(''), open: () => Promise.resolve('') }),
    createSession: async options => {
      const session = await createDesktopSession(options)
      session.agent.streamFunction = (model, context) => {
        for (const msg of context.messages) {
          if (msg.role === 'user' && Array.isArray(msg.content)) {
            for (const block of msg.content) {
              if (block.type === 'image') observedImagesInModel.push(block)
            }
          }
        }
        const call = queuedCalls.shift()
        const stream = createAssistantMessageEventStream()
        const message: AssistantMessage = {
          role: 'assistant',
          content: call ? [{ type: 'toolCall', id: `call_${Math.random().toString(36).slice(2, 8)}`, ...call }] : [{ type: 'text', text: '已处理完成。' }],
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

  try {
    await runtime.execute({ type: 'newSession', commandId: 'ws', workspacePath: workspace })

    // Empty clipboard capture returns null cleanly.
    assert.equal(await runtime.captureDesktopSnapshot('clipboard'), null)

    // 1. Vision disabled -> VISION_NOT_SUPPORTED failure, token consumed once.
    const snap1 = await runtime.captureDesktopSnapshot('screen')
    assert.ok(snap1)
    await runtime.execute({ type: 'send', commandId: 'vis-fail', text: '看下屏幕', snapshotToken: snap1.token })
    await until(runtime, state => !state.run)
    assert.equal(runtime.snapshot().failure?.code, 'VISION_NOT_SUPPORTED')
    assert.match(runtime.snapshot().failure?.message ?? '', /不支持图片输入/)
    assert.equal(snapshots.consume(snap1.token), null)

    // 2. Clear snapshot explicitly.
    const snapCleared = await runtime.captureDesktopSnapshot('screen')
    assert.ok(snapCleared)
    await runtime.clearDesktopSnapshot(snapCleared.token)
    assert.equal(snapshots.consume(snapCleared.token), null)

    // 3. Vision enabled + write/edit/failing-edit -> EditSnapshotStore + revertSessionChange.
    supportsVision = true
    const snap2 = await runtime.captureDesktopSnapshot('screen')
    assert.ok(snap2)
    queuedCalls.push(
      { name: 'write', arguments: { path: 'created.txt', content: 'brand new' } },
      { name: 'edit', arguments: { path: 'existing.txt', edits: [{ oldText: 'line1', newText: 'line1-edited' }] } },
      { name: 'edit', arguments: { path: 'existing.txt', edits: [{ oldText: 'NOT_PRESENT', newText: 'x' }] } },
    )
    await runtime.execute({ type: 'send', commandId: 'vis-ok', text: '修改文件', snapshotToken: snap2.token })
    await until(runtime, state => Boolean(state.toolAuthorization) || !state.run)
    const writePrompt = runtime.snapshot().toolAuthorization
    assert.ok(writePrompt)
    await runtime.execute({ type: 'authorizeTool', commandId: 'trust-edits', requestId: writePrompt.requestId, allowed: true, trustSession: true })
    await until(runtime, state => !state.run)

    assert.equal(runtime.snapshot().failure, null)
    assert.equal(observedImagesInModel.length > 0, true)
    assert.deepEqual(observedImagesInModel[0], { type: 'image', data: sentinelBase64, mimeType: 'image/png' })
    assert.deepEqual(speechTexts, ['已处理完成。'])
    assert.equal(speechResets.length, 0)

    // Persisted JSONL has text placeholder and zero raw base64.
    const sessionId = runtime.snapshot().sessionId
    const restored = await new PiSessionStore(sessions.agentDir).open(sessionId)
    const jsonl = await readFile(restored.getSessionFile()!, 'utf8')
    assert.equal(jsonl.includes(sentinelBase64), false)
    assert.match(runtime.snapshot().messages[0]?.content ?? '', /已附带桌面截图/)

    // Only the 2 succeeded edits were committed (the failed edit was discarded).
    const changes = await runtime.listSessionChanges()
    assert.equal(changes.length, 2)
    assert.equal(changes[0].relativePath, 'existing.txt')
    assert.equal(changes[1].relativePath, 'created.txt')
    assert.equal(await readFile(join(workspace, 'existing.txt'), 'utf8'), 'line1-edited\nline2\n')
    assert.equal(await readFile(join(workspace, 'created.txt'), 'utf8'), 'brand new')

    // Revert both changes and verify exact restoration.
    const revertedExisting = await runtime.revertSessionChange(changes[0].id)
    assert.equal(revertedExisting.reverted, true)
    assert.equal(await readFile(join(workspace, 'existing.txt'), 'utf8'), 'line1\nline2\n')

    const revertedCreated = await runtime.revertSessionChange(changes[1].id)
    assert.equal(revertedCreated.reverted, true)
    await assert.rejects(stat(join(workspace, 'created.txt')))
    assert.equal(runtime.snapshot().sessionChanges?.every(change => change.reverted), true)
  } finally {
    await runtime.shutdown()
  }
})

void test('runtime injects workspace/skill extraSystemPrompts, gates mcp__* per-call with argsSummary, and disposes extensions on finish, error, and abort', async (t) => {
  const directory = resolve(await mkdtemp(join('.cache', 'pi-runtime-ext-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sessions = new PiSessionStore(join(directory, 'data'))
  const workspace = join(directory, 'ws')
  const skillsRoot = join(directory, 'skills')
  await mkdir(workspace)
  await mkdir(join(skillsRoot, 'helper-skill'), { recursive: true })
  await writeFile(join(workspace, 'AGENTS.md'), 'Always respond with concise test facts.', 'utf8')
  await writeFile(
    join(skillsRoot, 'helper-skill', 'SKILL.md'),
    '---\nname: Helper Skill\ndescription: Test skill\n---\nFollow the helper checklist.',
    'utf8',
  )

  let disposeCount = 0
  let observedSystemPrompt = ''
  let failSession = false
  const queuedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []

  const runtime = createConversationRuntime({
    sessions,
    settingsSnapshot: () => ({
      ...DEFAULT_SETTINGS,
      apiKey: 'test-only',
      memoryEnabled: false,
      workspaceContextEnabled: true,
      enabledSkillIds: ['helper-skill'],
    }),
    web: () => ({ search: () => Promise.resolve(null), fetch: () => Promise.resolve(''), open: () => Promise.resolve('') }),
    prepareExtensions: async ({ workspacePath }) => {
      const ws = await loadWorkspaceContext(workspacePath)
      const sk = await loadEnabledLocalSkills(skillsRoot, ['helper-skill'])
      const mcpTool: ToolDefinition = {
        name: 'mcp__demo__ping',
        label: 'Demo: ping',
        description: 'Echoes a message via MCP.',
        parameters: Type.Object({ message: Type.String() }),
        execute: (_id, params) => {
          const msg = (params as { message?: unknown }).message
          return Promise.resolve({
            content: [{ type: 'text', text: `pong:${typeof msg === 'string' ? msg : ''}` }],
            details: { ok: true },
          })
        },
      }
      return {
        extraSystemPrompts: [ws.promptSection, sk.promptSection].filter(Boolean),
        extraTools: [mcpTool],
        dispose: () => {
          disposeCount += 1
          return Promise.resolve()
        },
      }
    },
    createSession: async options => {
      if (failSession) throw new Error('MODEL_NOT_CONFIGURED')
      const session = await createDesktopSession(options)
      session.agent.streamFunction = (model, context) => {
        observedSystemPrompt = context.systemPrompt ?? ''
        const stream = createAssistantMessageEventStream()
        const call = queuedCalls.shift()
        const message: AssistantMessage = {
          role: 'assistant',
          content: call ? [{ type: 'toolCall', id: `call_${Math.random().toString(36).slice(2, 8)}`, ...call }] : [{ type: 'text', text: '扩展完成。' }],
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

  try {
    await runtime.execute({ type: 'newSession', commandId: 'ws', workspacePath: workspace })

    // 1. Two consecutive mcp__ calls: both require per_call confirmation even with trustSession: true,
    //    and extraSystemPrompts contain AGENTS.md + enabled skill instructions.
    queuedCalls.push(
      { name: 'mcp__demo__ping', arguments: { message: 'first' } },
      { name: 'mcp__demo__ping', arguments: { message: 'second' } },
    )
    await runtime.execute({ type: 'send', commandId: 'ext-1', text: 'call mcp twice' })
    await until(runtime, state => Boolean(state.toolAuthorization) || !state.run)
    const p1 = runtime.snapshot().toolAuthorization
    assert.ok(p1)
    assert.equal(p1.toolName, 'mcp__demo__ping')
    assert.equal(p1.tier, 'per_call')
    assert.equal(p1.trustScope, undefined)
    assert.match(p1.argsSummary ?? '', /"message": "first"/)
    await runtime.execute({ type: 'authorizeTool', commandId: 'a1', requestId: p1.requestId, allowed: true, trustSession: true })

    await until(runtime, state => Boolean(state.toolAuthorization) && state.toolAuthorization?.requestId !== p1.requestId)
    const p2 = runtime.snapshot().toolAuthorization
    assert.ok(p2)
    assert.equal(p2.toolName, 'mcp__demo__ping')
    assert.equal(p2.tier, 'per_call')
    assert.match(p2.argsSummary ?? '', /"message": "second"/)
    await runtime.execute({ type: 'authorizeTool', commandId: 'a2', requestId: p2.requestId, allowed: true })

    await until(runtime, state => !state.run)
    assert.equal(runtime.snapshot().failure, null)
    assert.match(observedSystemPrompt, /Always respond with concise test facts\./)
    assert.match(observedSystemPrompt, /Follow the helper checklist\./)
    assert.deepEqual(runtime.snapshot().trustedScopes, [])
    assert.equal(disposeCount, 1)

    const tools = runtime.snapshot().messages.flatMap(m => m.toolCalls ?? [])
    assert.equal(tools.length, 2)
    assert.equal(tools[0].result, 'pong:first')
    assert.equal(tools[1].result, 'pong:second')

    // 2. dispose() runs when createSession fails.
    failSession = true
    await runtime.execute({ type: 'send', commandId: 'ext-err', text: 'should fail' })
    await until(runtime, state => !state.run)
    assert.equal(runtime.snapshot().failure?.code, 'GENERATION_FAILED')
    assert.equal(disposeCount, 2)

    // 3. dispose() runs when turn is cancelled/aborted while awaiting approval.
    failSession = false
    queuedCalls.push({ name: 'mcp__demo__ping', arguments: { message: 'abort-me' } })
    await runtime.execute({ type: 'send', commandId: 'ext-abort', text: 'abort mcp' })
    await until(runtime, state => Boolean(state.toolAuthorization))
    await runtime.execute({ type: 'cancel', commandId: 'cancel-ext' })
    assert.equal(runtime.snapshot().run, null)
    assert.equal(disposeCount, 3)
  } finally {
    await runtime.shutdown()
  }
})
