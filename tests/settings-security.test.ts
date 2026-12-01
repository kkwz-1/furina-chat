import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SecretStore,
  EMPTY_SECRETS,
  type SecretCrypto,
  type StoredSecrets,
} from '../src/main/storage/secret-store'
import { SettingsStore } from '../src/main/storage/settings'

const temporaryDirectories: string[] = []

function createTemporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'furina-settings-'))
  temporaryDirectories.push(directory)
  return directory
}

test.after(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function createFakeCrypto(): SecretCrypto {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext) =>
      Buffer.from(Buffer.from(plaintext, 'utf8').toString('base64'), 'utf8'),
    decryptString: (encrypted) =>
      Buffer.from(encrypted.toString('utf8'), 'base64').toString('utf8'),
  }
}

function createUnavailableCrypto(): SecretCrypto {
  return {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error('encryptString must not be called')
    },
    decryptString: () => {
      throw new Error('decryptString must not be called')
    },
  }
}

void test('SecretStore persists encrypted secrets and resolves them for main-process callers', () => {
  const directory = createTemporaryDirectory()
  const filePath = join(directory, 'secrets.dat')
  const secrets: StoredSecrets = {
    ...EMPTY_SECRETS,
    apiKey: 'sk-main-secret',
    tavilyApiKey: 'tvly-search-secret',
    embeddingApiKey: 'sk-embedding-secret',
  }
  const store = new SecretStore({ filePath, crypto: createFakeCrypto() })

  store.save(secrets)

  assert.deepEqual(store.load(), secrets)
  const persisted = readFileSync(filePath)
  assert.equal(persisted.includes(Buffer.from('sk-main-secret')), false)
  assert.equal(persisted.includes(Buffer.from('tvly-search-secret')), false)
  assert.equal(persisted.includes(Buffer.from('sk-embedding-secret')), false)
})

void test('native provider keys are independent, encrypted, and never returned in settings views', () => {
  const directory = createTemporaryDirectory()
  const settingsPath = join(directory, 'settings.json')
  writeFileSync(settingsPath, JSON.stringify({ baseURL: 'https://example.test/v1', model: 'legacy', apiKey: 'old-key' }))
  const options = {
    settingsPath,
    secretStore: new SecretStore({ filePath: join(directory, 'secrets.dat'), crypto: createFakeCrypto() }),
  }
  const store = new SettingsStore(options)
  assert.equal(store.loadView().provider, 'custom')
  assert.equal(store.loadView().focusMode, false)
  store.save({ provider: 'anthropic', anthropicModel: 'example-model', anthropicApiKey: 'native-secret' })
  const restored = new SettingsStore(options)
  assert.equal(restored.loadResolvedSettings().apiKey, 'old-key')
  assert.equal(restored.loadResolvedSettings().anthropicApiKey, 'native-secret')
  assert.equal(restored.loadView().hasAnthropicApiKey, true)
  assert.equal(JSON.stringify(restored.loadView()).includes('native-secret'), false)
  assert.equal(readFileSync(settingsPath, 'utf8').includes('native-secret'), false)
})

void test('SettingsStore migrates legacy plaintext only after encrypting it and exposes a sanitized view', () => {
  const directory = createTemporaryDirectory()
  const settingsPath = join(directory, 'settings.json')
  const secretsPath = join(directory, 'secrets.dat')
  writeFileSync(
    settingsPath,
    JSON.stringify({
      apiKey: 'sk-legacy-main',
      tavilyApiKey: 'tvly-legacy-search',
      embeddingApiKey: 'sk-legacy-embedding',
      characterName: 'Legacy Furina',
      theme: 'light',
    }),
    'utf8',
  )

  const store = new SettingsStore({
    settingsPath,
    secretStore: new SecretStore({
      filePath: secretsPath,
      crypto: createFakeCrypto(),
    }),
  })

  const view = store.loadView()
  assert.equal(view.schemaVersion, 3)
  assert.equal(view.characterName, 'Legacy Furina')
  assert.equal(view.memoryEnabled, true)
  assert.equal(view.hasApiKey, true)
  assert.equal(view.hasTavilyApiKey, true)
  assert.equal(view.hasEmbeddingApiKey, true)
  assert.equal('apiKey' in view, false)
  assert.equal('tavilyApiKey' in view, false)
  assert.equal('embeddingApiKey' in view, false)

  const resolved = store.loadResolvedSettings()
  assert.equal(resolved.apiKey, 'sk-legacy-main')
  assert.equal(resolved.tavilyApiKey, 'tvly-legacy-search')
  assert.equal(resolved.embeddingApiKey, 'sk-legacy-embedding')

  const persistedSettings = JSON.parse(
    readFileSync(settingsPath, 'utf8'),
  ) as Record<string, unknown>
  assert.equal(persistedSettings.schemaVersion, 3)
  assert.equal(persistedSettings.memoryEnabled, true)
  assert.equal('apiKey' in persistedSettings, false)
  assert.equal('tavilyApiKey' in persistedSettings, false)
  assert.equal('embeddingApiKey' in persistedSettings, false)
})

void test('SettingsStore leaves legacy plaintext untouched when secure storage is unavailable', () => {
  const directory = createTemporaryDirectory()
  const settingsPath = join(directory, 'settings.json')
  const legacyDocument = JSON.stringify({
    apiKey: 'sk-must-not-be-lost',
    characterName: 'Legacy Furina',
  })
  writeFileSync(settingsPath, legacyDocument, 'utf8')

  const store = new SettingsStore({
    settingsPath,
    secretStore: new SecretStore({
      filePath: join(directory, 'secrets.dat'),
      crypto: createUnavailableCrypto(),
    }),
  })

  const view = store.loadView()
  assert.equal(view.securityError?.code, 'SECURE_STORAGE_UNAVAILABLE')
  assert.equal(view.hasApiKey, true)
  assert.equal(store.loadResolvedSettings().apiKey, 'sk-must-not-be-lost')
  assert.equal(readFileSync(settingsPath, 'utf8'), legacyDocument)
})

void test('SettingsStore defaults memory off for a new installation and preserves empty secret inputs', () => {
  const directory = createTemporaryDirectory()
  const settingsPath = join(directory, 'settings.json')
  const secretsPath = join(directory, 'secrets.dat')
  const store = new SettingsStore({
    settingsPath,
    secretStore: new SecretStore({
      filePath: secretsPath,
      crypto: createFakeCrypto(),
    }),
  })

  assert.equal(store.loadView().memoryEnabled, false)
  assert.equal(store.loadView().schemaVersion, 3)

  const configured = store.save({
    apiKey: 'sk-configured',
    memoryEnabled: true,
  })
  assert.equal(configured.hasApiKey, true)
  assert.equal(configured.memoryEnabled, true)

  store.save({ apiKey: '' })
  assert.equal(store.loadResolvedSettings().apiKey, 'sk-configured')

  const cleared = store.save({ clearApiKey: true })
  assert.equal(cleared.hasApiKey, false)
  assert.equal(store.loadResolvedSettings().apiKey, '')
})

void test('SettingsStore retains configured-key indicators when encrypted secrets are temporarily unreadable', () => {
  const directory = createTemporaryDirectory()
  const settingsPath = join(directory, 'settings.json')
  const secretsPath = join(directory, 'secrets.dat')
  const writableStore = new SettingsStore({
    settingsPath,
    secretStore: new SecretStore({
      filePath: secretsPath,
      crypto: createFakeCrypto(),
    }),
  })
  writableStore.save({
    apiKey: 'sk-configured',
    tavilyApiKey: 'tvly-configured',
  })

  const unavailableStore = new SettingsStore({
    settingsPath,
    secretStore: new SecretStore({
      filePath: secretsPath,
      crypto: createUnavailableCrypto(),
    }),
  })

  const view = unavailableStore.loadView()
  assert.equal(view.securityError?.code, 'SECURE_STORAGE_UNAVAILABLE')
  assert.equal(view.hasApiKey, true)
  assert.equal(view.hasTavilyApiKey, true)
  assert.equal(view.hasEmbeddingApiKey, false)
  assert.equal(unavailableStore.loadResolvedSettings().apiKey, '')
})

void test('SettingsStore blocks writes when v2 key indicators exist but secrets.dat is missing', () => {
  const directory = createTemporaryDirectory()
  const settingsPath = join(directory, 'settings.json')
  const original = JSON.stringify({
    schemaVersion: 2,
    hasApiKey: true,
    hasTavilyApiKey: false,
    hasEmbeddingApiKey: false,
    characterName: 'Furina',
    theme: 'dark',
  })
  writeFileSync(settingsPath, original, 'utf8')
  const store = new SettingsStore({
    settingsPath,
    secretStore: new SecretStore({
      filePath: join(directory, 'secrets.dat'),
      crypto: createFakeCrypto(),
    }),
  })

  const view = store.loadView()
  assert.equal(view.hasApiKey, true)
  assert.equal(view.securityError?.code, 'SECRET_DECRYPT_FAILED')

  const afterSave = store.save({ theme: 'light' })
  assert.equal(afterSave.securityError?.code, 'SECRET_DECRYPT_FAILED')
  assert.equal(readFileSync(settingsPath, 'utf8'), original)
})

void test('SettingsStore loads legacy settings containing retired companionEnabled and TTS/voice keys cleanly and strips them on save', () => {
  const directory = createTemporaryDirectory()
  const settingsPath = join(directory, 'settings.json')
  writeFileSync(
    settingsPath,
    JSON.stringify({
      schemaVersion: 3,
      provider: 'custom',
      characterName: '芙宁娜',
      theme: 'dark',
      companionEnabled: true,
      ttsEnabled: true,
      ttsEngine: 'gpt-sovits',
      gptSovitsWorkPath: 'D:\\gpt-sovits\\src',
      gptModelPath: 'model.ckpt',
      sovitsModelPath: 'model.pth',
      genieTtsWorkPath: 'D:\\genie',
      onnxModelDir: 'D:\\onnx',
      refAudioPath: 'ref_normal.wav',
      promptText: '你好',
      promptLang: 'zh',
      speedFactor: 1.2,
      voicePythonPath: 'C:\\Python311\\python.exe',
      voiceModelPath: 'D:\\whisper',
      voiceDevice: 'cuda',
      voiceComputeType: 'float16',
      voiceLanguage: 'zh',
      voiceProactivityEnabled: true,
      voiceDoNotDisturb: true,
      voiceQuietHoursStart: 22,
      voiceQuietHoursEnd: 7,
      voiceSilenceMinutes: 15,
    }),
    'utf8',
  )

  const store = new SettingsStore({
    settingsPath,
    secretStore: new SecretStore({
      filePath: join(directory, 'secrets.dat'),
      crypto: createFakeCrypto(),
    }),
  })

  const view = store.loadView()
  assert.equal(view.securityError, undefined)
  assert.equal(view.focusMode, false)
  assert.equal('companionEnabled' in view, false)
  assert.equal('ttsEnabled' in view, false)
  assert.equal('voicePythonPath' in view, false)
  assert.equal('voiceProactivityEnabled' in view, false)

  const resolved = store.loadResolvedSettings()
  assert.equal(resolved.focusMode, false)
  assert.equal('companionEnabled' in resolved, false)
  assert.equal('ttsEnabled' in resolved, false)
  assert.equal('voiceModelPath' in resolved, false)

  const savedView = store.save({ theme: 'light', focusMode: true })
  assert.equal(savedView.theme, 'light')
  assert.equal(savedView.focusMode, true)
  assert.equal(savedView.securityError, undefined)

  const persisted = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
  assert.equal(persisted.theme, 'light')
  assert.equal(persisted.focusMode, true)
  for (const retiredKey of [
    'companionEnabled',
    'ttsEnabled',
    'ttsEngine',
    'gptSovitsWorkPath',
    'gptModelPath',
    'sovitsModelPath',
    'genieTtsWorkPath',
    'onnxModelDir',
    'refAudioPath',
    'promptText',
    'promptLang',
    'speedFactor',
    'voicePythonPath',
    'voiceModelPath',
    'voiceDevice',
    'voiceComputeType',
    'voiceLanguage',
    'voiceProactivityEnabled',
    'voiceDoNotDisturb',
    'voiceQuietHoursStart',
    'voiceQuietHoursEnd',
    'voiceSilenceMinutes',
  ]) {
    assert.equal(retiredKey in persisted, false, `Expected retired key ${retiredKey} to be stripped`)
  }
})
