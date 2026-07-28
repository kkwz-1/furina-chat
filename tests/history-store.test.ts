import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  HistoryStore,
  isValidSessionId,
} from '../src/main/storage/history'

void test('history session identifiers use the same strict format as IPC', () => {
  assert.equal(isValidSessionId('chat_1700000000000_abc123'), true)
  assert.equal(isValidSessionId('session_1700000000000_abc123'), false)
  assert.equal(isValidSessionId('chat_invalid'), false)
})

void test('legacy history remains readable and completed replies are saved', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'furina-history-'))
  const sessionId = 'chat_1700000000000_abc123'
  fs.writeFileSync(
    path.join(directory, `${sessionId}.json`),
    JSON.stringify({
      title: '旧会话',
      messages: [
        {
          id: 'old_user',
          role: 'user',
          content: '旧消息',
          timestamp: 1,
        },
        {
          id: 'old_assistant',
          role: 'assistant',
          content: '旧回复',
          timestamp: 2,
          toolCalls: [
            {
              id: 'old_tool',
              name: 'web_search',
              arguments: { query: '旧查询' },
              result: '旧结果',
              status: 'done',
            },
          ],
        },
      ],
      createdAt: 1,
      updatedAt: 2,
    }),
  )
  const store = new HistoryStore({ directory, now: () => 10 })

  const legacy = store.load(sessionId)
  assert.equal(legacy?.messages[0].content, '旧消息')
  assert.deepEqual(legacy?.messages[1].toolCalls, [
    {
      id: 'old_tool',
      name: 'web_search',
      arguments: { query: '旧查询' },
      result: '旧结果',
      status: 'done',
    },
  ])
  store.save(sessionId, {
    title: '旧会话',
    messages: [
      ...legacy.messages,
      {
        id: 'assistant',
        role: 'assistant',
        content: '已完成',
        timestamp: 3,
        isStreaming: false,
        finishReason: 'completed',
      },
    ],
    createdAt: 1,
    updatedAt: 3,
  })
  assert.equal(store.load(sessionId)?.messages[2].finishReason, 'completed')
})

void test('a corrupt history file is retained as a timestamped recovery copy', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'furina-history-'))
  const sessionId = 'chat_1700000000000_bad123'
  const filePath = path.join(directory, `${sessionId}.json`)
  fs.writeFileSync(filePath, '{not json', 'utf8')
  const store = new HistoryStore({ directory, now: () => 1234 })

  assert.equal(store.load(sessionId), null)
  assert.equal(fs.readFileSync(filePath, 'utf8'), '{not json')
  assert.equal(
    fs.readFileSync(`${filePath}.corrupt-1234`, 'utf8'),
    '{not json',
  )
})
