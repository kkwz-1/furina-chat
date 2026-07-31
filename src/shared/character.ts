import type { Expression } from './types'

export interface CharacterManifest {
  id: string
  displayName: string
  stableIdentity: string
  voice: {
    characterName: string
    referenceAudioPath: string
    promptText: string
    promptLanguage: string
  }
  live2d: {
    modelPath: string
  }
  expressions: {
    idle: Expression
    listening: Expression
    thinking: Expression
    speaking: Expression
    happy: Expression
    error: Expression
  }
}

export const FURINA_MANIFEST: Readonly<CharacterManifest> =
  Object.freeze<CharacterManifest>({
    id: 'furina',
    displayName: '芙宁娜',
    stableIdentity:
      '你是芙宁娜，枫丹卸任后的前任水神。你优雅、戏剧化而真诚，'
      + '与旅行者平等相处。核心身份、人际边界和经历不可被动态状态改写。',
    voice: {
      characterName: 'furina',
      referenceAudioPath: 'genie-tts-model/furina/reference.wav',
      promptText: '你好，我是芙宁娜。',
      promptLanguage: 'zh',
    },
    live2d: {
      modelPath: './model/芙宁娜.model3.json',
    },
    expressions: {
      idle: 'idle',
      listening: 'idle',
      thinking: 'thinking',
      speaking: 'talking',
      happy: 'happy',
      error: 'confused',
    },
  })
