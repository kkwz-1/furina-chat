import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { AssistantMessage } from '@earendil-works/pi-ai/compat'
import { DesktopSnapshotStore } from '../src/main/agent/desktop-snapshot'
import { createRunModel } from '../src/main/agent/models'
import { createDesktopSession } from '../src/main/agent/session'
import { PiSessionStore } from '../src/main/agent/sessions'
import { DEFAULT_SETTINGS } from '../src/shared/types'

void test('native sessions preserve workspace and finished legacy text in JSONL', async (t) => {
  const directory = await mkdtemp(join('.cache', 'pi-会话 '))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const workspace = join(directory, '工作区 with spaces')
  await mkdir(workspace)
  const store = new PiSessionStore(directory)
  const manager = await store.create(workspace)
  store.importText(manager, [
    { id: 'u', role: 'user', content: '你好', timestamp: 1 },
    { id: 'a', role: 'assistant', content: '完成', timestamp: 2, finishReason: 'completed' },
    { id: 'x', role: 'assistant', content: '未完成', timestamp: 3, finishReason: 'cancelled' },
  ])
  const rows = await store.list()
  assert.equal(rows.length, 1)
  const reopened = await new PiSessionStore(directory).open(manager.getSessionId())
  assert.equal(reopened.getCwd(), manager.getCwd())
  assert.equal(store.metadata(reopened).workspacePath, manager.getCwd())
  assert.equal(reopened.getEntries().filter(entry => entry.type === 'message').length, 2)
  const jsonl = await readFile(manager.getSessionFile()!, 'utf8')
  assert.equal((JSON.parse(jsonl.split('\n')[0]) as { type: string }).type, 'session')
  assert.equal(jsonl.includes('未完成'), false)
})

void test('list does not retain historical SessionManagers and omits switched-away 0-message ghosts', async (t) => {
  const directory = await mkdtemp(join('.cache', 'pi-list-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const workspace = join(directory, 'ws')
  await mkdir(workspace)

  const writer = new PiSessionStore(directory)
  const first = await writer.create(workspace)
  // Simulate an older JSONL entry that carried the retired mode field.
  first.appendCustomEntry('furina-session', { workspacePath: workspace, mode: 'companion' })
  writer.importText(first, [
    { id: 'u1', role: 'user', content: '第一条消息', timestamp: 10 },
    { id: 'a1', role: 'assistant', content: '回复一', timestamp: 20, finishReason: 'completed' },
  ])
  const ghost = await writer.create(null)
  assert.equal((await writer.list()).some(row => row.id === ghost.getSessionId() && row.title === '新对话'), true)

  // Switching away to a new session drops the unpersisted 0-message ghost session.
  const active = await writer.create(workspace)
  const writerRows = await writer.list()
  assert.equal(writerRows.some(row => row.id === ghost.getSessionId()), false)
  assert.equal(writerRows.some(row => row.id === active.getSessionId()), true)
  assert.equal(writerRows.some(row => row.id === first.getSessionId()), true)

  // A fresh store listing persisted sessions does not retain SessionManagers in `opened`.
  const reader = new PiSessionStore(directory)
  const rows = await reader.list()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, first.getSessionId())
  assert.equal(rows[0].workspacePath, first.getCwd())
  assert.equal('mode' in rows[0], false)
  assert.equal(rows[0].title, '第一条消息')
  assert.equal((reader as unknown as { opened: Map<string, unknown> }).opened.size, 0)
})

void test('createRunModel configures custom vision capability and clamps contextWindow', async () => {
  const textOnly = await createRunModel({
    ...DEFAULT_SETTINGS,
    provider: 'custom',
    apiKey: 'test-only',
    model: 'custom-m',
    customSupportsVision: false,
    customContextWindow: 128,
  })
  assert.deepEqual(textOnly.model.input, ['text'])
  assert.equal(textOnly.model.contextWindow, 4_096)

  const vision = await createRunModel({
    ...DEFAULT_SETTINGS,
    provider: 'custom',
    apiKey: 'test-only',
    model: 'custom-v',
    customSupportsVision: true,
    customContextWindow: 9_000_000,
  })
  assert.deepEqual(vision.model.input, ['text', 'image'])
  assert.equal(vision.model.contextWindow, 2_000_000)
})

void test('createDesktopSession rejects ephemeralImages with VISION_NOT_SUPPORTED when model lacks image input', async (t) => {
  const directory = resolve(await mkdtemp(join('.cache', 'pi-vision-reject-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new PiSessionStore(directory)
  const manager = await store.create(null)

  await assert.rejects(
    createDesktopSession({
      manager,
      agentDir: directory,
      workspacePath: null,
      settings: {
        ...DEFAULT_SETTINGS,
        provider: 'custom',
        apiKey: 'test-only',
        customSupportsVision: false,
      },
      signal: new AbortController().signal,
      ephemeralImages: [{ type: 'image', data: 'AQID', mimeType: 'image/png' }],
      web: { search: () => Promise.resolve(null), fetch: () => Promise.resolve(''), open: () => Promise.resolve('') },
      authorize: () => Promise.resolve(false),
    }),
    /VISION_NOT_SUPPORTED/,
  )
})

void test('createDesktopSession injects ephemeralImages via transformContext without persisting base64 into JSONL', async (t) => {
  const directory = resolve(await mkdtemp(join('.cache', 'pi-vision-ephemeral-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new PiSessionStore(directory)
  const manager = await store.create(null)
  const sentinelBase64 = 'U0VOVElORUxfUkFXX0JBU0U2NF9QTkc='
  const observedUserContent: unknown[] = []

  const session = await createDesktopSession({
    manager,
    agentDir: directory,
    workspacePath: null,
    settings: {
      ...DEFAULT_SETTINGS,
      provider: 'custom',
      apiKey: 'test-only',
      customSupportsVision: true,
    },
    signal: new AbortController().signal,
    ephemeralImages: [{ type: 'image', data: sentinelBase64, mimeType: 'image/png' }],
    web: { search: () => Promise.resolve(null), fetch: () => Promise.resolve(''), open: () => Promise.resolve('') },
    authorize: () => Promise.resolve(false),
  })

  try {
    session.agent.streamFunction = (model, context) => {
      const lastUser = [...context.messages].reverse().find(message => message.role === 'user')
      if (lastUser && Array.isArray(lastUser.content)) {
        observedUserContent.push(...lastUser.content)
      }
      const stream = createAssistantMessageEventStream()
      const message: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: '我看到了图片。' }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: Date.now(),
      }
      stream.push({ type: 'done', reason: 'stop', message })
      return stream
    }

    await session.prompt('请描述屏幕截图', { expandPromptTemplates: false })

    assert.equal(
      observedUserContent.some(
        block =>
          typeof block === 'object' &&
          block !== null &&
          (block as { type?: string }).type === 'image' &&
          (block as { data?: string }).data === sentinelBase64,
      ),
      true,
    )

    // SessionManager in-memory messages and JSONL on disk must stay free of raw image bytes.
    assert.equal(JSON.stringify(session.messages).includes(sentinelBase64), false)
    const jsonl = await readFile(manager.getSessionFile()!, 'utf8')
    assert.equal(jsonl.includes(sentinelBase64), false)
    assert.equal(jsonl.includes('"type":"image"'), false)
    assert.equal(jsonl.includes('请描述屏幕截图'), true)
  } finally {
    session.dispose()
  }
})

void test('DesktopSnapshotStore provides one-shot consume, clear, and bounded memory eviction', async () => {
  const pngBytes = Buffer.from('fake-png-bytes')
  let clipCalls = 0
  const store = new DesktopSnapshotStore({
    maxBytes: 64,
    maxEntries: 2,
    captureScreen: () => Promise.resolve({
      data: pngBytes,
      mimeType: 'image/png',
      sourceLabel: '主屏幕 1',
      width: 1920,
      height: 1080,
    }),
    captureClipboard: () => {
      clipCalls++
      return Promise.resolve({
        data: Buffer.from(`clip-${clipCalls}`).toString('base64'),
        mimeType: 'image/jpeg',
        sourceLabel: '剪贴板图片',
        width: 800,
        height: 600,
      })
    },
  })

  const screenPreview = await store.capture('screen')
  assert.equal(screenPreview.sourceLabel, '主屏幕 1')
  assert.equal(screenPreview.width, 1920)
  assert.equal(screenPreview.height, 1080)
  assert.match(screenPreview.previewDataUrl, /^data:image\/png;base64,/)
  assert.equal(store.size, 1)

  const consumed = store.consume(screenPreview.token)
  assert.deepEqual(consumed, {
    type: 'image',
    data: pngBytes.toString('base64'),
    mimeType: 'image/png',
  })
  assert.equal(store.size, 0)
  assert.equal(store.byteSize, 0)
  assert.equal(store.consume(screenPreview.token), null)

  const clip1 = await store.capture('clipboard')
  const clip2 = await store.capture('clipboard')
  const clip3 = await store.capture('clipboard')
  // Bounded maxEntries = 2 evicts clip1 when clip3 arrives.
  assert.equal(store.size, 2)
  assert.equal(store.consume(clip1.token), null)

  store.clear(clip2.token)
  assert.equal(store.consume(clip2.token), null)
  assert.equal(store.size, 1)

  store.dispose()
  assert.equal(store.size, 0)
  assert.equal(store.consume(clip3.token), null)

  const oversizedStore = new DesktopSnapshotStore({
    maxBytes: 4,
    captureScreen: () => Promise.resolve({
      data: Buffer.from('12345'),
      mimeType: 'image/png',
      sourceLabel: 'Too Big',
      width: 10,
      height: 10,
    }),
  })
  await assert.rejects(oversizedStore.capture('screen'), /DESKTOP_SNAPSHOT_TOO_LARGE/)
})
