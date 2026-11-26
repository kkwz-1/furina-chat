import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PiSessionStore } from '../src/main/agent/sessions'

void test('native sessions preserve workspace and finished legacy text in JSONL', async () => {
  const directory = await mkdtemp(join('.cache', 'pi-会话 '))
  const workspace = join(directory, '工作区 with spaces')
  await mkdir(workspace)
  const store = new PiSessionStore(directory)
  const manager = await store.create(workspace, 'agent')
  store.importText(manager, [
    { id: 'u', role: 'user', content: '你好', timestamp: 1 },
    { id: 'a', role: 'assistant', content: '完成', timestamp: 2, finishReason: 'completed' },
    { id: 'x', role: 'assistant', content: '未完成', timestamp: 3, finishReason: 'cancelled' },
  ])
  const rows = await store.list()
  assert.equal(rows.length, 1)
  const reopened = await new PiSessionStore(directory).open(manager.getSessionId())
  assert.equal(reopened.getCwd(), manager.getCwd())
  assert.equal(store.metadata(reopened).mode, 'agent')
  assert.equal(reopened.getEntries().filter(entry => entry.type === 'message').length, 2)
  const jsonl = await readFile(manager.getSessionFile()!, 'utf8')
  assert.equal((JSON.parse(jsonl.split('\n')[0]) as { type: string }).type, 'session')
  assert.equal(jsonl.includes('未完成'), false)
})
