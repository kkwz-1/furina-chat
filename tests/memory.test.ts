import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryStore } from '../src/main/memory/store'
import { createMemoryRetriever } from '../src/main/memory/retriever'
import { createMemoryExtractor } from '../src/main/memory/extractor'
import { resolveEmbeddingConfig } from '../src/main/memory/embedding'
import { DEFAULT_SETTINGS, type AppSettings } from '../src/shared/types'
import type { MemoryFact } from '../src/main/memory/types'

void test('memory store migrates v2 facts to v4 user facts', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'furina-memory-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filePath = join(directory, 'memory.json')
  writeFileSync(
    filePath,
    JSON.stringify({
      version: 2,
      facts: [
        {
          id: 'mem_1',
          content: '用户喜欢咖啡',
          category: 'preference',
          importance: 7,
          createdAt: 100,
          lastRetrievedAt: 0,
          retrieveCount: 0,
          source: '用户说喜欢咖啡',
        },
      ],
      lastExtractedAt: 200,
    }),
  )

  const store = createMemoryStore({
    filePath,
    now: () => 1_000,
    createId: () => 'unused',
  })
  assert.equal(store.getAllFacts()[0]?.content, '用户喜欢咖啡')
  assert.equal(store.getAllFacts()[0]?.kind, 'user_fact')

  store.recordExtractionAttempt(5)

  const saved = JSON.parse(readFileSync(filePath, 'utf8')) as {
    version: number
    lastExtractionAttemptAt: number
    lastExtractionMessageCount: number
  }
  assert.equal(saved.version, 4)
  assert.equal(saved.lastExtractionAttemptAt, 1_000)
  assert.equal(saved.lastExtractionMessageCount, 5)
})

void test('memory v1 and v3 documents also migrate to v4', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'furina-memory-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))

  for (const version of [1, 3]) {
    const filePath = join(directory, `memory-v${version}.json`)
    writeFileSync(
      filePath,
      JSON.stringify({
        version,
        facts: [{
          id: `mem_${version}`,
          content: `legacy ${version}`,
          category: 'event',
          importance: 5,
          createdAt: 1,
          lastRetrievedAt: 0,
          retrieveCount: 0,
          source: '',
        }],
      }),
    )
    const store = createMemoryStore({ filePath, now: () => 2 })
    store.recordExtractionAttempt(1)
    const saved = JSON.parse(readFileSync(filePath, 'utf8')) as {
      version: number
      facts: MemoryFact[]
    }
    assert.equal(saved.version, 4)
    assert.equal(saved.facts[0]?.kind, 'user_fact')
  }
})

void test('memory store preserves a timestamped copy of a corrupted document', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'furina-memory-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filePath = join(directory, 'memory.json')
  writeFileSync(filePath, '{not valid json')

  const store = createMemoryStore({
    filePath,
    now: () => 12_345,
  })
  assert.deepEqual(store.getAllFacts(), [])

  const backups = readdirSync(directory).filter((name) =>
    name.startsWith('memory.corrupt-12345'),
  )
  assert.equal(backups.length, 1)
  assert.equal(
    readFileSync(join(directory, backups[0]), 'utf8'),
    '{not valid json',
  )
  assert.equal(existsSync(filePath), false)
})

void test('memory store preserves a structurally invalid fact document', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'furina-memory-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filePath = join(directory, 'memory.json')
  writeFileSync(
    filePath,
    JSON.stringify({
      version: 3,
      facts: [{ id: 'broken', content: 42 }],
    }),
  )

  const store = createMemoryStore({
    filePath,
    now: () => 54_321,
  })
  assert.deepEqual(store.getAllFacts(), [])
  assert.equal(
    readdirSync(directory).some((name) =>
      name.startsWith('memory.corrupt-54321'),
    ),
    true,
  )
})

void test('memory store clear removes facts and extraction checkpoints', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'furina-memory-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = createMemoryStore({
    filePath: join(directory, 'memory.json'),
    now: () => 1_000,
    createId: () => 'mem_created',
  })
  store.upsertFacts([
    {
      kind: 'user_fact',
      content: '用户喜欢咖啡',
      category: 'preference',
      importance: 7,
      source: 'test',
    },
  ])
  store.recordExtractionAttempt(5, 'message_5')

  store.clearAll()

  assert.deepEqual(store.getAllFacts(), [])
  assert.deepEqual(store.getExtractionState(), {
    lastAttemptAt: 0,
    lastMessageCount: 0,
    lastMessageMarker: null,
  })
})

void test('memory retrieval excludes an important but semantically unrelated fact', async () => {
  const retrieved: string[][] = []
  const facts = [
    fact({
      id: 'coffee',
      content: '用户喜欢咖啡',
      importance: 1,
      createdAt: 100,
    }),
    fact({
      id: 'mars',
      content: '用户计划搬到火星',
      importance: 10,
      createdAt: 999,
    }),
  ]
  const retriever = createMemoryRetriever({
    getFacts: () => facts,
    markRetrieved: (ids) => retrieved.push(ids),
    getSettings: () => ({
      memoryEnabled: true,
      embeddingEnabled: false,
      vectorWeight: 0.7,
    }),
    embed: () => Promise.resolve([]),
    now: () => 1_000,
  })

  const result = await retriever.retrieveRelevantFacts('咖啡', [])

  assert.deepEqual(
    result.map(({ id }) => id),
    ['coffee'],
  )
  assert.deepEqual(retrieved, [['coffee']])
})

void test('memory retrieval does no work when long-term memory is disabled', async () => {
  let touchedStore = false
  let touchedEmbedding = false
  const retriever = createMemoryRetriever({
    getFacts: () => {
      touchedStore = true
      return []
    },
    markRetrieved: () => {},
    getSettings: () => ({
      memoryEnabled: false,
      embeddingEnabled: true,
      vectorWeight: 0.7,
    }),
    embed: () => {
      touchedEmbedding = true
      return Promise.resolve([])
    },
  })

  assert.deepEqual(
    await retriever.retrieveRelevantFacts('任何内容', []),
    [],
  )
  assert.equal(touchedStore, false)
  assert.equal(touchedEmbedding, false)
})

void test('memory retrieval requires cosine similarity of at least 0.35', async () => {
  const below = 0.34
  const threshold = 0.35
  const retriever = createMemoryRetriever({
    getFacts: () => [
      fact({
        id: 'below',
        content: '完全无关甲',
        category: 'other',
        embedding: [below, Math.sqrt(1 - below ** 2)],
      }),
      fact({
        id: 'threshold',
        content: '完全无关乙',
        category: 'other',
        embedding: [threshold, Math.sqrt(1 - threshold ** 2)],
      }),
    ],
    markRetrieved: () => {},
    getSettings: () => ({
      memoryEnabled: true,
      embeddingEnabled: true,
      vectorWeight: 1,
    }),
    embed: () => Promise.resolve([[1, 0]]),
    now: () => 1_000,
  })

  const result = await retriever.retrieveRelevantFacts('query', [])
  assert.deepEqual(
    result.map(({ id }) => id),
    ['threshold'],
  )
})

void test('memory retrieval does not treat category hints as keyword evidence', async () => {
  const retriever = createMemoryRetriever({
    getFacts: () => [
      fact({
        id: 'category-only',
        content: '用户收藏蓝色物品',
        category: 'preference',
        importance: 10,
      }),
    ],
    markRetrieved: () => {},
    getSettings: () => ({
      memoryEnabled: true,
      embeddingEnabled: false,
      vectorWeight: 0.7,
    }),
    embed: () => Promise.resolve([]),
  })

  const result = await retriever.retrieveRelevantFacts(
    '喜欢 讨厌 偏爱',
    [],
  )
  assert.deepEqual(result, [])
})

void test('empty extraction records an attempt and waits for five new user turns plus two minutes', async () => {
  let timestamp = 200_000
  let state = { lastAttemptAt: 0, lastMessageCount: 0 }
  let generations = 0
  const extractor = createMemoryExtractor({
    getSettings: () => ({
      memoryEnabled: true,
      apiKey: 'configured',
      model: 'test-model',
      embeddingEnabled: false,
    }),
    getExtractionState: () => state,
    recordExtractionAttempt: (messageCount) => {
      state = {
        lastAttemptAt: timestamp,
        lastMessageCount: messageCount,
      }
    },
    generate: () => {
      generations++
      return Promise.resolve('[]')
    },
    embed: () => Promise.resolve([]),
    upsertFacts: () => [],
    now: () => timestamp,
  })
  const fiveTurns = Array.from({ length: 5 }, (_, index) => ({
    role: 'user',
    content: `这是第 ${index + 1} 条足够长的用户消息，用于记忆提取。`,
  }))

  assert.deepEqual(await extractor.extractFacts(fiveTurns), [])
  assert.equal(generations, 1)
  assert.deepEqual(state, {
    lastAttemptAt: 200_000,
    lastMessageCount: 5,
  })

  timestamp += 120_001
  assert.deepEqual(await extractor.extractFacts(fiveTurns), [])
  assert.equal(generations, 1)

  const tenTurns = [
    ...fiveTurns,
    ...fiveTurns.map((message, index) => ({
      ...message,
      content: `${message.content} 新增 ${index + 1}`,
    })),
  ]
  assert.deepEqual(await extractor.extractFacts(tenTurns), [])
  assert.equal(generations, 2)
  assert.deepEqual(state, {
    lastAttemptAt: 320_001,
    lastMessageCount: 10,
  })
})

void test('memory extraction skips the model when long-term memory is disabled', async () => {
  let generated = false
  let touchedCheckpoint = false
  const extractor = createMemoryExtractor({
    getSettings: () => ({
      memoryEnabled: false,
      apiKey: 'configured',
      model: 'test-model',
      embeddingEnabled: false,
    }),
    getExtractionState: () => {
      touchedCheckpoint = true
      return { lastAttemptAt: 0, lastMessageCount: 0 }
    },
    recordExtractionAttempt: () => {
      touchedCheckpoint = true
    },
    generate: () => {
      generated = true
      return Promise.resolve('[]')
    },
    embed: () => Promise.resolve([]),
    upsertFacts: () => [],
  })

  const result = await extractor.extractFacts(
    Array.from({ length: 5 }, () => ({
      role: 'user',
      content: '这是一条足够长、原本可以参与提取的消息。',
    })),
  )
  assert.deepEqual(result, [])
  assert.equal(generated, false)
  assert.equal(touchedCheckpoint, false)
})

void test('memory extraction preserves schema-valid shared episodes', async () => {
  let stored: Array<{
    kind: string
    content: string
    category: string
  }> = []
  const extractor = createMemoryExtractor({
    getSettings: () => ({
      memoryEnabled: true,
      apiKey: 'configured',
      model: 'test-model',
      embeddingEnabled: false,
    }),
    getExtractionState: () => ({
      lastAttemptAt: 0,
      lastMessageCount: 0,
    }),
    recordExtractionAttempt: () => {},
    generate: () =>
      Promise.resolve(
        JSON.stringify([
          {
            kind: 'shared_episode',
            content: '我们一起规划了第一次桌面语音测试',
            category: 'event',
            importance: 8,
            source: '一起测试语音',
          },
        ]),
      ),
    embed: () => Promise.resolve([]),
    upsertFacts: (facts) => {
      stored = facts
      return []
    },
  })

  await extractor.extractFacts(
    Array.from({ length: 5 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `这是一段足够长的共同经历对话内容 ${index + 1}`,
    })).concat([
      {
        role: 'user',
        content: '最后确认这次共同测试值得记住。',
      },
      {
        role: 'user',
        content: '并且这里补足第五个用户回合。',
      },
    ]),
  )

  assert.equal(stored[0]?.kind, 'shared_episode')
  assert.equal(stored[0]?.category, 'event')
})

void test('batched memory extraction parses combined facts + characterDelta and enforces personal-only prompt', async () => {
  let capturedPrompt = ''
  const deltas: Array<{ mood?: string; relationshipDelta?: number }> = []
  const stored: Array<{ kind: string; content: string }> = []
  const extractor = createMemoryExtractor({
    getSettings: () => ({
      memoryEnabled: true,
      apiKey: 'configured',
      model: 'test-model',
      embeddingEnabled: false,
    }),
    getExtractionState: () => ({
      lastAttemptAt: 0,
      lastMessageCount: 0,
    }),
    recordExtractionAttempt: () => {},
    generate: (prompt) => {
      capturedPrompt = prompt
      return Promise.resolve(
        JSON.stringify({
          facts: [
            {
              kind: 'user_fact',
              content: '用户平时喜欢喝伯爵红茶',
              category: 'preference',
              importance: 7,
              source: '聊起下午茶',
            },
            {
              kind: 'shared_episode',
              content: '我们在雨夜聊了很久各自最喜欢的舞台剧',
              category: 'relationship',
              importance: 9,
              source: '深夜聊天',
            },
          ],
          characterDelta: {
            mood: 'warm',
            relationshipDelta: 5,
            coreIdentity: 'should-be-ignored',
            interactionDelta: 99,
          },
        }),
      )
    },
    embed: () => Promise.resolve([]),
    upsertFacts: (facts) => {
      stored.push(
        ...facts.map(({ kind, content }) => ({ kind, content })),
      )
      return facts.map((item, index) => ({
        id: `fact_${index}`,
        ...item,
        createdAt: 100,
        lastRetrievedAt: 0,
        retrieveCount: 0,
      }))
    },
    onCharacterDelta: (delta) => {
      deltas.push(delta)
    },
  })

  const messages = Array.from({ length: 5 }, (_, index) => ({
    id: `u_${index}`,
    role: 'user',
    content: `这是一条足够长的个人对话内容，用于测试批量提取 ${index + 1}`,
  }))

  const extracted = await extractor.extractFacts(messages)

  assert.equal(extracted.length, 2)
  assert.deepEqual(stored, [
    { kind: 'user_fact', content: '用户平时喜欢喝伯爵红茶' },
    { kind: 'shared_episode', content: '我们在雨夜聊了很久各自最喜欢的舞台剧' },
  ])
  assert.deepEqual(deltas, [{ mood: 'warm', relationshipDelta: 1 }])
  assert.equal('coreIdentity' in deltas[0], false)
  assert.equal('interactionDelta' in deltas[0], false)

  // Prompt must explicitly exclude repository/codebase details per ADR 0004
  assert.match(capturedPrompt, /文件路径/)
  assert.match(capturedPrompt, /依赖包/)
  assert.match(capturedPrompt, /构建或测试命令/)
  assert.match(capturedPrompt, /代码架构/)
  assert.match(capturedPrompt, /Git 分支/)
  assert.match(capturedPrompt, /Workspace Context/)
})

void test('batched extraction applies characterDelta even when facts array is empty and stays compatible with plain arrays', async () => {
  const deltas: Array<{ mood?: string; relationshipDelta?: number }> = []
  let upsertCalls = 0
  const deltaOnlyExtractor = createMemoryExtractor({
    getSettings: () => ({
      memoryEnabled: true,
      apiKey: 'configured',
      model: 'test-model',
      embeddingEnabled: false,
    }),
    getExtractionState: () => ({
      lastAttemptAt: 0,
      lastMessageCount: 0,
    }),
    recordExtractionAttempt: () => {},
    generate: () =>
      Promise.resolve(
        JSON.stringify({
          facts: [],
          characterDelta: { mood: 'playful', relationshipDelta: 0 },
        }),
      ),
    embed: () => Promise.resolve([]),
    upsertFacts: () => {
      upsertCalls++
      return []
    },
    onCharacterDelta: (delta) => {
      deltas.push(delta)
    },
  })

  const fiveMessages = Array.from({ length: 5 }, (_, index) => ({
    role: 'user',
    content: `足够长的测试消息，满足提取阈值要求，编号 ${index + 1}`,
  }))

  const batchResult = await deltaOnlyExtractor.extractBatch(fiveMessages)
  assert.deepEqual(batchResult.facts, [])
  assert.deepEqual(batchResult.characterDelta, {
    mood: 'playful',
    relationshipDelta: 0,
  })
  assert.equal(upsertCalls, 0)
  assert.deepEqual(deltas, [{ mood: 'playful', relationshipDelta: 0 }])

  let plainArrayDeltaCalled = false
  const plainArrayExtractor = createMemoryExtractor({
    getSettings: () => ({
      memoryEnabled: true,
      apiKey: 'configured',
      model: 'test-model',
      embeddingEnabled: false,
    }),
    getExtractionState: () => ({
      lastAttemptAt: 0,
      lastMessageCount: 0,
    }),
    recordExtractionAttempt: () => {},
    generate: () =>
      Promise.resolve(
        JSON.stringify([
          {
            kind: 'user_fact',
            content: '用户喜欢在周末散步',
            category: 'habit',
            importance: 6,
            source: '周末聊天',
          },
        ]),
      ),
    embed: () => Promise.resolve([]),
    upsertFacts: (facts) =>
      facts.map((item) => ({
        id: 'plain_1',
        ...item,
        createdAt: 1,
        lastRetrievedAt: 0,
        retrieveCount: 0,
      })),
    onCharacterDelta: () => {
      plainArrayDeltaCalled = true
    },
  })

  const plainFacts = await plainArrayExtractor.extractFacts(fiveMessages)
  assert.equal(plainFacts.length, 1)
  assert.equal(plainFacts[0]?.content, '用户喜欢在周末散步')
  assert.equal(plainArrayDeltaCalled, false)
})

function fact(
  overrides: Partial<MemoryFact> &
    Pick<MemoryFact, 'id' | 'content'>,
): MemoryFact {
  return {
    id: overrides.id,
    content: overrides.content,
    kind: overrides.kind ?? 'user_fact',
    category: overrides.category ?? 'preference',
    importance: overrides.importance ?? 5,
    createdAt: overrides.createdAt ?? 0,
    lastRetrievedAt: overrides.lastRetrievedAt ?? 0,
    retrieveCount: overrides.retrieveCount ?? 0,
    source: overrides.source ?? '',
    embedding: overrides.embedding,
  }
}

void test('resolveEmbeddingConfig applies provider-specific fallbacks and rejects incomplete configs', () => {
  assert.deepEqual(
    resolveEmbeddingConfig({
      ...DEFAULT_SETTINGS,
      provider: 'openai',
      openaiApiKey: 'sk-openai',
      embeddingApiKey: '',
      embeddingBaseURL: '',
    }),
    { apiKey: 'sk-openai', baseURL: 'https://api.openai.com/v1' },
  )
  assert.deepEqual(
    resolveEmbeddingConfig({
      ...DEFAULT_SETTINGS,
      provider: 'openai',
      openaiApiKey: 'sk-openai',
      embeddingApiKey: 'sk-embed',
      embeddingBaseURL: 'https://embed.example/v1',
    }),
    { apiKey: 'sk-embed', baseURL: 'https://embed.example/v1' },
  )
  assert.equal(
    resolveEmbeddingConfig({
      ...DEFAULT_SETTINGS,
      provider: 'openai',
      openaiApiKey: '',
      apiKey: 'sk-custom-should-not-leak',
      embeddingApiKey: '',
      embeddingBaseURL: '',
    }),
    null,
  )

  assert.deepEqual(
    resolveEmbeddingConfig({
      ...DEFAULT_SETTINGS,
      provider: 'custom',
      apiKey: 'sk-custom',
      baseURL: 'https://custom.example/v1',
      embeddingApiKey: '',
      embeddingBaseURL: '',
    }),
    { apiKey: 'sk-custom', baseURL: 'https://custom.example/v1' },
  )
  assert.equal(
    resolveEmbeddingConfig({
      ...DEFAULT_SETTINGS,
      provider: 'custom',
      apiKey: 'sk-custom',
      baseURL: '',
      embeddingApiKey: '',
      embeddingBaseURL: '',
    }),
    null,
  )

  for (const provider of ['anthropic', 'google'] as const) {
    const withProviderKeys: AppSettings = {
      ...DEFAULT_SETTINGS,
      provider,
      openaiApiKey: 'sk-openai',
      anthropicApiKey: 'sk-anthropic',
      geminiApiKey: 'sk-gemini',
      apiKey: 'sk-custom',
      baseURL: 'https://custom.example/v1',
      embeddingApiKey: '',
      embeddingBaseURL: '',
    }
    assert.equal(resolveEmbeddingConfig(withProviderKeys), null)
    assert.equal(
      resolveEmbeddingConfig({
        ...DEFAULT_SETTINGS,
        provider,
        embeddingApiKey: 'sk-embed',
        embeddingBaseURL: '',
      }),
      null,
    )
    assert.equal(
      resolveEmbeddingConfig({
        ...DEFAULT_SETTINGS,
        provider,
        embeddingApiKey: '',
        embeddingBaseURL: 'https://embed.example/v1',
      }),
      null,
    )
    assert.deepEqual(
      resolveEmbeddingConfig({
        ...DEFAULT_SETTINGS,
        provider,
        embeddingApiKey: 'sk-embed',
        embeddingBaseURL: 'https://embed.example/v1',
      }),
      { apiKey: 'sk-embed', baseURL: 'https://embed.example/v1' },
    )
  }
})
