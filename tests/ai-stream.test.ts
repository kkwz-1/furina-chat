import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createStreamResponder,
  type StreamModelChunk,
  type StreamModelRequest,
  type StreamResponseAdapters,
} from '../src/main/ai/stream'
import { ConversationCancelledError } from '../src/main/conversation/runtime'
import { buildModelHistory } from '../src/main/conversation/production'
import { DEFAULT_SETTINGS } from '../src/shared/types'

function streamOf(
  ...chunks: Array<{
    choices: Array<{
      delta: {
        content?: string
        tool_calls?: Array<{
          index: number
          id?: string
          function?: { name?: string; arguments?: string }
        }>
      }
    }>
  }>
): AsyncIterable<(typeof chunks)[number]> {
  return {
    async *[Symbol.asyncIterator]() {
      await Promise.resolve()
      yield* chunks
    },
  }
}

void test('tool-disabled turns neither advertise nor execute tools', async () => {
  const requests: StreamModelRequest[] = []
  let executed = false
  const respond = createStreamResponder({
    createStream: (request) => {
      requests.push(request)
      return Promise.resolve(streamOf({
        choices: [{
          delta: {
            content: '安静地问候。',
            tool_calls: [{
              index: 0,
              id: 'unexpected-tool',
              function: {
                name: 'web_search',
                arguments: '{"query":"ignored"}',
              },
            }],
          },
        }],
      }))
    },
    executeTool: () => {
      executed = true
      return Promise.resolve('should not run')
    },
    createId: (prefix) => `${prefix}-1`,
  })

  const result = await respond('主动问候', [], [], {
    signal: new AbortController().signal,
    settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
    onToken: () => undefined,
    toolsEnabled: false,
  })

  assert.equal(result, '安静地问候。')
  assert.equal(requests[0]?.toolsEnabled, false)
  assert.equal(executed, false)
})

void test('structured tool results keep the provider call id and use role tool', async () => {
  const requests: StreamModelRequest[] = []
  const responses = [
    streamOf({
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            id: 'provider-call-17',
            function: {
              name: 'web_search',
              arguments: '{"query":"Fontaine"}',
            },
          }],
        },
      }],
    }),
    streamOf({
      choices: [{ delta: { content: '整理完成。' } }],
    }),
  ]
  const adapters: StreamResponseAdapters = {
    createStream: (request) => {
      requests.push(structuredClone(request))
      const response = responses.shift()
      assert.ok(response)
      return Promise.resolve(response)
    },
    executeTool: () => Promise.resolve('公开网页结果'),
    createId: (prefix) => `${prefix}-local`,
  }
  const respond = createStreamResponder(adapters)

  const result = await respond(
    '请查一下',
    [],
    [],
    {
      signal: new AbortController().signal,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
      onToken: () => undefined,
    },
  )

  assert.equal(result, '整理完成。')
  assert.equal(requests.length, 2)
  assert.equal(
    requests[0].messages.filter(
      (message) =>
        message.role === 'user'
        && message.content === '请查一下',
    ).length,
    1,
  )
  assert.deepEqual(requests[1].messages.slice(-2), [
    {
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'provider-call-17',
        type: 'function',
        function: {
          name: 'web_search',
          arguments: '{"query":"Fontaine"}',
        },
      }],
    },
    {
      role: 'tool',
      content: '公开网页结果',
      tool_call_id: 'provider-call-17',
    },
  ])
})

void test('DSML-only calls continue with the text compatibility transcript', async () => {
  const requests: StreamModelRequest[] = []
  const responses = [
    streamOf({
      choices: [{
        delta: {
          content:
            '我来查一下。<|DSML|tool_calls>'
            + '<|DSML|invoke name="web_search">'
            + '<|DSML|parameter name="query">不应显示的参数</|DSML|parameter>'
            + '</|DSML|invoke></|DSML|tool_calls>',
        },
      }],
    }),
    streamOf({
      choices: [{ delta: { content: '查好了。' } }],
    }),
  ]
  const respond = createStreamResponder({
    createStream: (request) => {
      requests.push(structuredClone(request))
      const response = responses.shift()
      assert.ok(response)
      return Promise.resolve(response)
    },
    executeTool: () => Promise.resolve('公开结果'),
    createId: (prefix) => `${prefix}-dsml`,
  })
  const tokens: string[] = []

  const result = await respond(
    '搜索',
    [],
    [],
    {
      signal: new AbortController().signal,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
      onToken: (token) => tokens.push(token),
    },
  )

  assert.equal(result, '我来查一下。查好了。')
  assert.equal(tokens.join(''), '我来查一下。查好了。')
  assert.deepEqual(requests[1].messages.slice(-2), [
    {
      role: 'assistant',
      content: '我来查一下。',
    },
    {
      role: 'user',
      content:
        '[查到的内容]\n[web_search 结果]\n公开结果\n'
        + '\n把这些信息整理一下，用你自己的话告诉旅行者。',
    },
  ])
})

void test('mixed calls deduplicate by name and arguments with structured priority', async () => {
  const requests: StreamModelRequest[] = []
  const invocations: Array<{ id: string; source: string }> = []
  const responses = [
    streamOf({
      choices: [{
        delta: {
          content:
            '<|DSML|tool_calls><|DSML|invoke name="web_search">'
            + '<|DSML|parameter name="query">same query</|DSML|parameter>'
            + '</|DSML|invoke></|DSML|tool_calls>',
          tool_calls: [{
            index: 0,
            id: 'provider-mixed-3',
            function: {
              name: 'web_search',
              arguments: '{"query":"same query"}',
            },
          }],
        },
      }],
    }),
    streamOf({
      choices: [{ delta: { content: '唯一结果。' } }],
    }),
  ]
  const respond = createStreamResponder({
    createStream: (request) => {
      requests.push(structuredClone(request))
      const response = responses.shift()
      assert.ok(response)
      return Promise.resolve(response)
    },
    executeTool: (call) => {
      invocations.push({ id: call.id, source: call.source })
      return Promise.resolve('结果')
    },
    createId: (prefix) => `${prefix}-unused`,
  })

  await respond(
    '搜索',
    [],
    [],
    {
      signal: new AbortController().signal,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
      onToken: () => undefined,
    },
  )

  assert.deepEqual(invocations, [{
    id: 'provider-mixed-3',
    source: 'structured',
  }])
  assert.deepEqual(requests[1].messages.slice(-2), [
    {
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'provider-mixed-3',
        type: 'function',
        function: {
          name: 'web_search',
          arguments: '{"query":"same query"}',
        },
      }],
    },
    {
      role: 'tool',
      content: '结果',
      tool_call_id: 'provider-mixed-3',
    },
  ])
})

void test('mixed unique DSML calls receive local ids in a valid transcript', async () => {
  const requests: StreamModelRequest[] = []
  const invokedIds: string[] = []
  const responses = [
    streamOf({
      choices: [{
        delta: {
          content:
            '<|DSML|tool_calls><|DSML|invoke name="fetch_webpage">'
            + '<|DSML|parameter name="url">https://example.com</|DSML|parameter>'
            + '</|DSML|invoke></|DSML|tool_calls>',
          tool_calls: [{
            index: 0,
            id: 'provider-search-unique',
            function: {
              name: 'web_search',
              arguments: '{"query":"different"}',
            },
          }],
        },
      }],
    }),
    streamOf({
      choices: [{ delta: { content: '完成。' } }],
    }),
  ]
  const respond = createStreamResponder({
    createStream: (request) => {
      requests.push(structuredClone(request))
      const response = responses.shift()
      assert.ok(response)
      return Promise.resolve(response)
    },
    executeTool: (call) => {
      invokedIds.push(call.id)
      return Promise.resolve('结果')
    },
    createId: (prefix) => `${prefix}-dsml-unique`,
  })

  await respond(
    '混合调用',
    [],
    [],
    {
      signal: new AbortController().signal,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
      onToken: () => undefined,
    },
  )

  assert.deepEqual(invokedIds, [
    'provider-search-unique',
    'call-dsml-unique',
  ])
  const transcript = requests[1].messages.slice(-3)
  assert.deepEqual(
    transcript
      .filter((message) => message.role === 'tool')
      .map((message) => message.tool_call_id),
    ['provider-search-unique', 'call-dsml-unique'],
  )
  const assistant = transcript[0]
  assert.equal(assistant.role, 'assistant')
  if (assistant.role === 'assistant') {
    assert.deepEqual(
      assistant.tool_calls?.map((call) => call.id),
      ['provider-search-unique', 'call-dsml-unique'],
    )
  }
})

void test('typed cancellation never becomes a partial successful response', async () => {
  let round = 0
  const respond = createStreamResponder({
    createStream: () => {
      round += 1
      if (round === 2) {
        return Promise.reject(new ConversationCancelledError())
      }
      return Promise.resolve(streamOf({
        choices: [{
          delta: {
            content: '正在搜索。',
            tool_calls: [{
              index: 0,
              id: 'provider-cancel-1',
              function: {
                name: 'web_search',
                arguments: '{"query":"cancel me"}',
              },
            }],
          },
        }],
      }))
    },
    executeTool: () => Promise.resolve('迟到结果'),
    createId: (prefix) => `${prefix}-local`,
  })

  await assert.rejects(
    respond(
      '搜索',
      [],
      [],
      {
        signal: new AbortController().signal,
        settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
        onToken: () => undefined,
      },
    ),
    ConversationCancelledError,
  )
})

void test('stored UI tool metadata never becomes model transcript state', () => {
  const history = buildModelHistory([
    {
      id: 'system',
      role: 'system',
      content: 'legacy system',
      timestamp: 1,
    },
    {
      id: 'user',
      role: 'user',
      content: '上一问',
      timestamp: 2,
    },
    {
      id: 'assistant',
      role: 'assistant',
      content: '上一答',
      timestamp: 3,
      finishReason: 'completed',
      toolCalls: [{
        id: 'ui-only-call',
        name: 'web_search',
        arguments: { query: 'old' },
        result: 'old result',
        status: 'done',
      }],
    },
    {
      id: 'tool',
      role: 'tool',
      content: 'legacy tool row',
      timestamp: 4,
    },
    {
      id: 'cancelled',
      role: 'assistant',
      content: '未完成片段',
      timestamp: 5,
      finishReason: 'cancelled',
    },
  ])

  assert.deepEqual(history, [
    { role: 'user', content: '上一问' },
    { role: 'assistant', content: '上一答' },
  ])
})

void test('multiple structured calls each receive one matching tool result', async () => {
  const requests: StreamModelRequest[] = []
  const responses = [
    streamOf({
      choices: [{
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'provider-search',
              function: {
                name: 'web_search',
                arguments: '{"query":"one"}',
              },
            },
            {
              index: 1,
              id: 'provider-fetch',
              function: {
                name: 'fetch_webpage',
                arguments: '{"url":"https://example.com"}',
              },
            },
          ],
        },
      }],
    }),
    streamOf({
      choices: [{ delta: { content: '两个工具都处理完了。' } }],
    }),
  ]
  const respond = createStreamResponder({
    createStream: (request) => {
      requests.push(structuredClone(request))
      const response = responses.shift()
      assert.ok(response)
      return Promise.resolve(response)
    },
    executeTool: (call) => {
      if (call.name === 'web_search') return Promise.resolve('搜索结果')
      return Promise.reject(
        new Error('provider details must stay private'),
      )
    },
    createId: (prefix) => `${prefix}-local`,
  })

  await respond(
    '使用两个工具',
    [],
    [],
    {
      signal: new AbortController().signal,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
      onToken: () => undefined,
    },
  )

  assert.deepEqual(requests[1].messages.slice(-3), [
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'provider-search',
          type: 'function',
          function: {
            name: 'web_search',
            arguments: '{"query":"one"}',
          },
        },
        {
          id: 'provider-fetch',
          type: 'function',
          function: {
            name: 'fetch_webpage',
            arguments: '{"url":"https://example.com"}',
          },
        },
      ],
    },
    {
      role: 'tool',
      content: '搜索结果',
      tool_call_id: 'provider-search',
    },
    {
      role: 'tool',
      content: '工具执行失败，请稍后重试。',
      tool_call_id: 'provider-fetch',
    },
  ])
})

void test('distinct structured ids are never deduplicated', async () => {
  const invokedIds: string[] = []
  const requests: StreamModelRequest[] = []
  const responses = [
    streamOf({
      choices: [{
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'provider-duplicate-a',
              function: {
                name: 'web_search',
                arguments: '{"query":"same"}',
              },
            },
            {
              index: 1,
              id: 'provider-duplicate-b',
              function: {
                name: 'web_search',
                arguments: '{"query":"same"}',
              },
            },
          ],
        },
      }],
    }),
    streamOf({
      choices: [{ delta: { content: '完成。' } }],
    }),
  ]
  const respond = createStreamResponder({
    createStream: (request) => {
      requests.push(structuredClone(request))
      const response = responses.shift()
      assert.ok(response)
      return Promise.resolve(response)
    },
    executeTool: (call) => {
      invokedIds.push(call.id)
      return Promise.resolve(`结果 ${call.id}`)
    },
    createId: (prefix) => `${prefix}-local`,
  })

  await respond(
    '重复调用',
    [],
    [],
    {
      signal: new AbortController().signal,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
      onToken: () => undefined,
    },
  )

  assert.deepEqual(invokedIds, [
    'provider-duplicate-a',
    'provider-duplicate-b',
  ])
  assert.deepEqual(
    requests[1].messages
      .filter((message) => message.role === 'tool')
      .map((message) => message.tool_call_id),
    ['provider-duplicate-a', 'provider-duplicate-b'],
  )
})

void test('a late model adapter result is discarded after cancellation', async () => {
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tokens: string[] = []
  const controller = new AbortController()
  const respond = createStreamResponder({
    createStream: async () => {
      await gate
      return streamOf() as AsyncIterable<StreamModelChunk>
    },
    executeTool: () => Promise.resolve('不应执行'),
    createId: (prefix) => `${prefix}-local`,
  })
  const result = respond(
    '取消',
    [],
    [],
    {
      signal: controller.signal,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
      onToken: (token) => tokens.push(token),
    },
  )

  controller.abort(new ConversationCancelledError())
  release?.()

  await assert.rejects(result, ConversationCancelledError)
  assert.deepEqual(tokens, [])
})

void test('structured tool transcript keeps the shared result budget', async () => {
  const requests: StreamModelRequest[] = []
  const responses = [
    streamOf({
      choices: [{
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'provider-large',
              function: {
                name: 'web_search',
                arguments: '{"query":"large"}',
              },
            },
            {
              index: 1,
              id: 'provider-after-large',
              function: {
                name: 'fetch_webpage',
                arguments: '{"url":"https://example.com"}',
              },
            },
          ],
        },
      }],
    }),
    streamOf({
      choices: [{ delta: { content: '完成。' } }],
    }),
  ]
  const respond = createStreamResponder({
    createStream: (request) => {
      requests.push(structuredClone(request))
      const response = responses.shift()
      assert.ok(response)
      return Promise.resolve(response)
    },
    executeTool: (call) => Promise.resolve(
      call.id === 'provider-large'
        ? 'x'.repeat(4_000)
        : '第二个结果',
    ),
    createId: (prefix) => `${prefix}-local`,
  })

  await respond(
    '处理很长的工具结果',
    [],
    [],
    {
      signal: new AbortController().signal,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
      onToken: () => undefined,
    },
  )

  const toolMessages = requests[1].messages.filter(
    (message) => message.role === 'tool',
  )
  assert.deepEqual(
    toolMessages.map((message) => message.tool_call_id),
    ['provider-large', 'provider-after-large'],
  )
  assert.ok(
    toolMessages.reduce((total, message) => total + message.content.length, 0)
      <= 3_000,
  )
})

void test('a late tool adapter result cannot emit done or start another round', async () => {
  const controller = new AbortController()
  let releaseTool: (() => void) | undefined
  let markToolStarted: (() => void) | undefined
  const toolStarted = new Promise<void>((resolve) => {
    markToolStarted = resolve
  })
  const toolGate = new Promise<void>((resolve) => {
    releaseTool = resolve
  })
  let modelRounds = 0
  const toolStatuses: string[] = []
  const respond = createStreamResponder({
    createStream: () => {
      modelRounds += 1
      return Promise.resolve(streamOf({
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: 'provider-late-tool',
              function: {
                name: 'web_search',
                arguments: '{"query":"late"}',
              },
            }],
          },
        }],
      }))
    },
    executeTool: async () => {
      markToolStarted?.()
      await toolGate
      return '迟到结果'
    },
    createId: (prefix) => `${prefix}-local`,
  })
  const result = respond(
    '测试工具取消',
    [],
    [],
    {
      signal: controller.signal,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-only' },
      onToken: () => undefined,
      onTool: (update) => toolStatuses.push(update.status),
    },
  )

  await toolStarted
  controller.abort(new ConversationCancelledError())
  releaseTool?.()

  await assert.rejects(result, ConversationCancelledError)
  assert.equal(modelRounds, 1)
  assert.deepEqual(toolStatuses, ['running'])
})
