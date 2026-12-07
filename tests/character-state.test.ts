import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyCharacterEvolutionDelta,
  applyCharacterStateDelta,
  applyLocalCharacterRules,
  createCharacterStateStore,
  FURINA_MANIFEST,
} from '../src/main/character'
import { buildSystemPrompt } from '../src/main/ai/personality'
import { DEFAULT_SETTINGS } from '../src/shared/types'

void test('character manifest binds identity, voice and avatar assets', () => {
  assert.equal(FURINA_MANIFEST.id, 'furina')
  assert.equal(FURINA_MANIFEST.voice.characterName, 'furina')
  assert.equal('referenceAudioPath' in FURINA_MANIFEST.voice, false)
  assert.match(FURINA_MANIFEST.live2d.modelPath, /芙宁娜/)
  assert.equal(FURINA_MANIFEST.expressions.listening, 'idle')
})

void test('character state delta cannot rewrite identity or skip stages', () => {
  const initial = {
    version: 1 as const,
    mood: 'composed' as const,
    relationshipStage: 'acquaintance' as const,
    interactionCount: 4,
    updatedAt: 100,
  }

  const updated = applyCharacterStateDelta(
    initial,
    {
      mood: 'warm',
      relationshipDelta: 99,
      interactionDelta: 99,
      coreIdentity: 'someone else',
    },
    200,
  )

  assert.equal(updated.mood, 'warm')
  assert.equal(updated.relationshipStage, 'friend')
  assert.equal(updated.interactionCount, 5)
  assert.equal('coreIdentity' in updated, false)
})

void test('character state store backs up corruption and restores defaults', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'furina-character-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filePath = join(directory, 'character-state.json')
  writeFileSync(filePath, '{broken')

  const store = createCharacterStateStore({
    filePath,
    now: () => 12_345,
  })

  assert.equal(store.snapshot().mood, 'composed')
  assert.equal(existsSync(filePath), false)
  assert.equal(
    readdirSync(directory).some((name) =>
      name.startsWith('character-state.corrupt-12345'),
    ),
    true,
  )
})

void test('system prompt combines manifest, state and separated memories', () => {
  const prompt = buildSystemPrompt(
    DEFAULT_SETTINGS,
    [
      {
        id: 'fact',
        kind: 'user_fact',
        content: '用户喜欢雨天',
        category: 'preference',
        importance: 6,
        createdAt: 0,
        lastRetrievedAt: 0,
        retrieveCount: 0,
        source: '',
      },
      {
        id: 'episode',
        kind: 'shared_episode',
        content: '我们一起听过雨声',
        category: 'event',
        importance: 8,
        createdAt: 0,
        lastRetrievedAt: 0,
        retrieveCount: 0,
        source: '',
      },
    ],
    {
      version: 1,
      mood: 'warm',
      relationshipStage: 'friend',
      interactionCount: 12,
      updatedAt: 100,
    },
  )

  assert.match(prompt, /核心身份/)
  assert.match(prompt, /warm/)
  assert.match(prompt, /用户事实/)
  assert.match(prompt, /共同经历/)
})

void test('applyLocalCharacterRules updates mood and interactionCount synchronously with bounded invariants', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'furina-local-rules-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let clock = new Date(2026, 2, 10, 14, 0, 0).getTime()
  const store = createCharacterStateStore({
    filePath: join(directory, 'character-state.json'),
    now: () => clock,
  })

  // 1. Daytime tool-use turn -> playful, +1 interaction, stage unchanged
  const afterTool = applyLocalCharacterRules(
    {
      userText: '帮我查一下构建日志',
      assistantText: '已经核查完了。',
      origin: 'text',
      hadToolUse: true,
      now: clock,
      lastInteractionAt: clock - 5 * 60 * 1_000,
      state: store.snapshot(),
    },
    store,
  )
  assert.equal(afterTool.mood, 'playful')
  assert.equal(afterTool.interactionCount, 1)
  assert.equal(afterTool.relationshipStage, 'acquaintance')

  // 2. Failed turn -> concerned, +1 interaction
  clock += 60_000
  const afterFailure = applyLocalCharacterRules(
    {
      userText: '再试一次',
      assistantText: '刚才的工具调用失败了。',
      origin: 'text',
      hadToolUse: true,
      turnFailed: true,
      now: clock,
      lastInteractionAt: clock - 60_000,
      state: store.snapshot(),
    },
    store,
  )
  assert.equal(afterFailure.mood, 'concerned')
  assert.equal(afterFailure.interactionCount, 2)
  assert.equal(afterFailure.relationshipStage, 'acquaintance')

  // 3. Recovery tool-use turn from concerned -> warm
  clock += 60_000
  const afterRecoveryTool = applyLocalCharacterRules(
    {
      userText: '这次修好了吗',
      assistantText: '全部通过了。',
      origin: 'text',
      hadToolUse: true,
      now: clock,
      lastInteractionAt: clock - 60_000,
      state: store.snapshot(),
    },
    store,
  )
  assert.equal(afterRecoveryTool.mood, 'warm')
  assert.equal(afterRecoveryTool.interactionCount, 3)

  // 4. Late-night hours (23:30 and 02:15) -> concerned
  const lateNight23 = new Date(2026, 2, 10, 23, 30, 0).getTime()
  clock = lateNight23
  const afterLateNight23 = applyLocalCharacterRules(
    {
      userText: '还在加班',
      assistantText: '夜深了，注意休息。',
      origin: 'text',
      now: lateNight23,
      lastInteractionAt: lateNight23 - 10 * 60 * 1_000,
      state: store.snapshot(),
    },
    store,
  )
  assert.equal(afterLateNight23.mood, 'concerned')
  assert.equal(afterLateNight23.interactionCount, 4)

  const lateNight02 = new Date(2026, 2, 11, 2, 15, 0).getTime()
  clock = lateNight02
  const afterLateNight02 = applyLocalCharacterRules(
    {
      userText: '还没睡',
      assistantText: '早点休息吧。',
      origin: 'voice',
      now: lateNight02,
      lastInteractionAt: lateNight23,
      state: store.snapshot(),
    },
    store,
  )
  assert.equal(afterLateNight02.mood, 'concerned')
  assert.equal(afterLateNight02.interactionCount, 5)

  // 5. Return after >= 6h gap during daytime -> warm
  const nextMorning = new Date(2026, 2, 11, 10, 30, 0).getTime()
  clock = nextMorning
  const afterReturnGap = applyLocalCharacterRules(
    {
      userText: '早安',
      assistantText: '早安，睡得好吗？',
      origin: 'text',
      now: nextMorning,
      lastInteractionAt: lateNight02,
      state: store.snapshot(),
    },
    store,
  )
  assert.equal(afterReturnGap.mood, 'warm')
  assert.equal(afterReturnGap.interactionCount, 6)

  // 6. Calm daytime turn preserves current non-concerned mood without mutating stage
  clock = nextMorning + 5 * 60 * 1_000
  const afterCalmTurn = applyLocalCharacterRules(
    {
      userText: '今天天气不错',
      assistantText: '确实很适合喝杯下午茶。',
      origin: 'text',
      now: clock,
      lastInteractionAt: nextMorning,
      state: store.snapshot(),
    },
    store,
  )
  assert.equal(afterCalmTurn.mood, 'warm')
  assert.equal(afterCalmTurn.interactionCount, 7)
  assert.equal(afterCalmTurn.relationshipStage, 'acquaintance')
})

void test('applyCharacterEvolutionDelta applies bounded mood/relationship delta without double-counting interactions', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'furina-delta-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = createCharacterStateStore({
    filePath: join(directory, 'character-state.json'),
    now: () => 500,
  })

  // Seed 3 local interactions first
  store.apply({ interactionDelta: 1 })
  store.apply({ interactionDelta: 1 })
  store.apply({ interactionDelta: 1 })

  const evolved = applyCharacterEvolutionDelta(
    {
      mood: 'pensive',
      relationshipDelta: 99,
      interactionDelta: 10,
      coreIdentity: 'someone else',
    },
    store,
  )

  assert.equal(evolved.mood, 'pensive')
  assert.equal(evolved.relationshipStage, 'friend')
  assert.equal(evolved.interactionCount, 3)
  assert.equal('coreIdentity' in evolved, false)
})

void test('buildSystemPrompt adapts cleanly for Focus Mode and bound vs unbound workspace', () => {
  const state = {
    version: 1 as const,
    mood: 'composed' as const,
    relationshipStage: 'friend' as const,
    interactionCount: 15,
    updatedAt: 1_000,
  }

  const normalWithWorkspace = buildSystemPrompt(DEFAULT_SETTINGS, [], state, {
    workspacePath: 'E:\\project\\furina',
    focusMode: false,
  })
  assert.match(normalWithWorkspace, /核心身份/)
  assert.match(normalWithWorkspace, /E:\\project\\furina/)
  assert.match(normalWithWorkspace, /PowerShell/)
  assert.match(normalWithWorkspace, /读取、查看、搜索代码/)
  assert.match(normalWithWorkspace, /芙宁娜的人格与表达/)
  assert.doesNotMatch(normalWithWorkspace, /## Focus Mode/)

  const focusWithoutWorkspace = buildSystemPrompt(DEFAULT_SETTINGS, [], state, {
    workspacePath: null,
    focusMode: true,
  })
  assert.match(focusWithoutWorkspace, /核心身份/)
  assert.match(focusWithoutWorkspace, /## Focus Mode/)
  assert.match(focusWithoutWorkspace, /跳过寒暄、戏腔/)
  assert.match(focusWithoutWorkspace, /未绑定本地工作区/)
  assert.doesNotMatch(focusWithoutWorkspace, /当前会话已绑定工作区/)
  assert.doesNotMatch(focusWithoutWorkspace, /## 芙宁娜的人格与表达/)
})
