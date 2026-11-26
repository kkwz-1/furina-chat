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
  applyCharacterStateDelta,
  createCharacterStateStore,
} from '../src/main/character/state'
import { FURINA_MANIFEST } from '../src/main/character/manifest'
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
