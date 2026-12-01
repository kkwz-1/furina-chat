import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { PiSessionStore } from '../src/main/agent/sessions'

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
