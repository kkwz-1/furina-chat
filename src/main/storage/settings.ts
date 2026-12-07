import electron from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { APP_DATA_DIR, SETTINGS_FILE } from '../../shared/constants'
import {
  DEFAULT_RESOLVED_SETTINGS,
  type NonSensitiveSettings,
  type ResolvedAppSettings,
  type SettingsDocumentV3,
  type SettingsKeyStatus,
  type SettingsSecurityError,
  type SettingsUpdate,
  type SettingsView,
} from '../../shared/settings'
import type { AppSettings, McpServerConfig } from '../../shared/types'
import { validateMcpServerConfig } from '../agent/mcp-client'
import { isValidSkillId } from '../agent/skills'
import {
  EMPTY_SECRETS,
  SecretStore,
  SecretStoreError,
  type SecretCrypto,
  type StoredSecrets,
} from './secret-store'

const MAX_SETTINGS_FILE_BYTES = 1024 * 1024
const MAX_ENABLED_SKILL_IDS = 64
const MAX_MCP_SERVERS = 16
const { app, safeStorage } = electron

const NON_SENSITIVE_KEYS = [
  'provider',
  'openaiModel',
  'anthropicModel',
  'geminiModel',
  'focusMode',
  'characterName',
  'model',
  'baseURL',
  'embeddingEnabled',
  'embeddingModel',
  'embeddingBaseURL',
  'vectorWeight',
  'theme',
  'memoryEnabled',
  'customSupportsVision',
  'customContextWindow',
  'ttsEnabled',
  'ttsBaseURL',
  'ttsModel',
  'ttsVoice',
  'sttEnabled',
  'sttBaseURL',
  'sttModel',
  'workspaceContextEnabled',
  'enabledSkillIds',
  'mcpServers',
] as const satisfies ReadonlyArray<keyof NonSensitiveSettings>

interface SettingsState {
  resolved: ResolvedAppSettings
  securityError?: SettingsSecurityError
  keyStatusOverride?: SettingsKeyStatus
  blockWrites: boolean
}

export class SettingsStore {
  private readonly settingsPath: string
  private readonly secretStore: SecretStore
  private readonly now: () => number
  private cached: SettingsState | null = null

  constructor(options: {
    settingsPath: string
    secretStore: SecretStore
    now?: () => number
  }) {
    this.settingsPath = options.settingsPath
    this.secretStore = options.secretStore
    this.now = options.now ?? Date.now
  }

  loadResolvedSettings(): ResolvedAppSettings {
    const resolved = this.loadState().resolved
    return {
      ...resolved,
      enabledSkillIds: [...resolved.enabledSkillIds],
      mcpServers: cloneMcpServers(resolved.mcpServers),
    }
  }

  loadView(): SettingsView {
    return toSettingsView(this.loadState())
  }

  save(update: SettingsUpdate): SettingsView {
    const current = this.loadState()
    if (current.blockWrites) return toSettingsView(current)

    const nextResolved = applyNonSensitiveUpdate(current.resolved, update)
    const nextSecrets = applySecretUpdate(
      extractSecrets(current.resolved),
      update,
    )
    const secretsChanged = !sameSecrets(
      extractSecrets(current.resolved),
      nextSecrets,
    )

    if (secretsChanged) {
      try {
        this.secretStore.save(nextSecrets)
      } catch (error) {
        const failed: SettingsState = {
          ...current,
          securityError: securityErrorForSave(error),
          blockWrites: true,
        }
        this.cached = failed
        return toSettingsView(failed)
      }
    }

    const resolvedWithSecrets = withResolvedSecrets(nextResolved, nextSecrets)

    try {
      writeSettingsDocument(
        this.settingsPath,
        createDocument(resolvedWithSecrets),
      )
      const saved: SettingsState = {
        resolved: resolvedWithSecrets,
        blockWrites: false,
      }
      this.cached = saved
      return toSettingsView(saved)
    } catch {
      const failed: SettingsState = {
        resolved: resolvedWithSecrets,
        securityError: {
          code: 'SETTINGS_WRITE_FAILED',
          message: '设置文件写入失败，本次非敏感设置可能未保存。',
        },
        blockWrites: false,
      }
      this.cached = failed
      return toSettingsView(failed)
    }
  }

  private loadState(): SettingsState {
    if (this.cached) return this.cached

    if (!fs.existsSync(this.settingsPath)) {
      const secretsResult = this.tryLoadSecrets()
      this.cached = {
        resolved: withResolvedSecrets(
          DEFAULT_RESOLVED_SETTINGS,
          secretsResult.secrets,
        ),
        securityError: secretsResult.securityError,
        blockWrites: Boolean(secretsResult.securityError),
      }
      return this.cached
    }

    let raw: Record<string, unknown>
    try {
      const stat = fs.statSync(this.settingsPath)
      if (stat.size > MAX_SETTINGS_FILE_BYTES) {
        throw new Error('Settings file is too large')
      }
      const parsed = JSON.parse(
        fs.readFileSync(this.settingsPath, 'utf8'),
      ) as unknown
      if (!isRecord(parsed)) throw new Error('Settings must be an object')
      raw = parsed
    } catch {
      preserveCorruptedSettings(this.settingsPath, this.now())
      this.cached = {
        resolved: {
          ...DEFAULT_RESOLVED_SETTINGS,
          enabledSkillIds: [...DEFAULT_RESOLVED_SETTINGS.enabledSkillIds],
          mcpServers: cloneMcpServers(DEFAULT_RESOLVED_SETTINGS.mcpServers),
          memoryEnabled: true,
        },
        securityError: {
          code: 'SETTINGS_READ_FAILED',
          message: '设置文件无法读取，原文件已保留，当前不会覆盖它。',
        },
        blockWrites: true,
      }
      return this.cached
    }

    const nonSensitive = normalizeNonSensitiveSettings(raw, true)
    const legacySecrets = extractLegacySecrets(raw)
    const secretLoad = this.tryLoadSecrets()
    const mergedSecrets = mergeLegacySecrets(
      secretLoad.secrets,
      legacySecrets,
    )
    const needsSanitization =
      raw.schemaVersion !== 3 || containsSecretFields(raw)
    if (
      !secretLoad.securityError
      && hasMissingPersistedSecret(raw, secretLoad.secrets)
    ) {
      this.cached = {
        resolved: withResolvedSecrets(nonSensitive, secretLoad.secrets),
        securityError: {
          code: 'SECRET_DECRYPT_FAILED',
          message:
            '设置显示密钥已配置，但加密密钥文件缺失或不完整；当前不会覆盖设置。',
        },
        keyStatusOverride: persistedKeyStatus(raw),
        blockWrites: true,
      }
      return this.cached
    }

    if (needsSanitization) {
      if (secretLoad.securityError) {
        this.cached = {
          resolved: withResolvedSecrets(nonSensitive, mergedSecrets),
          securityError: secretLoad.securityError,
          blockWrites: true,
        }
        return this.cached
      }

      const containsPlaintext = hasAnySecret(legacySecrets)
      if (containsPlaintext) {
        try {
          this.secretStore.save(mergedSecrets)
        } catch (error) {
          this.cached = {
            resolved: withResolvedSecrets(nonSensitive, mergedSecrets),
            securityError: securityErrorForMigration(error),
            blockWrites: true,
          }
          return this.cached
        }
      }

      try {
        writeSettingsDocument(
          this.settingsPath,
          createDocument(withResolvedSecrets(nonSensitive, mergedSecrets)),
        )
      } catch {
        this.cached = {
          resolved: withResolvedSecrets(nonSensitive, mergedSecrets),
          securityError: {
            code: 'SECRET_MIGRATION_FAILED',
            message:
              '密钥已加密，但旧设置尚未完成净化；原明文文件仍保留。',
          },
          blockWrites: true,
        }
        return this.cached
      }
    }

    this.cached = {
      resolved: withResolvedSecrets(nonSensitive, mergedSecrets),
      securityError: secretLoad.securityError,
      keyStatusOverride: secretLoad.securityError
        ? persistedKeyStatus(raw)
        : undefined,
      blockWrites: Boolean(secretLoad.securityError),
    }
    return this.cached
  }

  private tryLoadSecrets(): {
    secrets: StoredSecrets
    securityError?: SettingsSecurityError
  } {
    try {
      return { secrets: this.secretStore.load() }
    } catch (error) {
      return {
        secrets: { ...EMPTY_SECRETS },
        securityError: securityErrorForLoad(error),
      }
    }
  }
}

let defaultStore: SettingsStore | null = null

function getDefaultStore(): SettingsStore {
  if (defaultStore) return defaultStore

  const directory = path.join(app.getPath('userData'), APP_DATA_DIR)
  const crypto: SecretCrypto = {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (plaintext) => safeStorage.encryptString(plaintext),
    decryptString: (encrypted) => safeStorage.decryptString(encrypted),
  }
  defaultStore = new SettingsStore({
    settingsPath: path.join(directory, SETTINGS_FILE),
    secretStore: new SecretStore({
      filePath: path.join(directory, 'secrets.dat'),
      crypto,
    }),
  })
  return defaultStore
}

/** Internal settings with resolved secrets. Never return this value to renderer code. */
export function loadResolvedSettings(): ResolvedAppSettings {
  return getDefaultStore().loadResolvedSettings()
}

/** Compatibility alias for existing main-process callers. */
export function loadSettings(): ResolvedAppSettings {
  return loadResolvedSettings()
}

export function loadSettingsView(): SettingsView {
  return getDefaultStore().loadView()
}

export function saveSettings(
  settings: SettingsUpdate | Partial<AppSettings>,
): SettingsView {
  return getDefaultStore().save(settings as SettingsUpdate)
}

function normalizeNonSensitiveSettings(
  raw: Record<string, unknown>,
  existingInstallation: boolean,
): NonSensitiveSettings {
  const result = {
    ...DEFAULT_RESOLVED_SETTINGS,
    enabledSkillIds: [...DEFAULT_RESOLVED_SETTINGS.enabledSkillIds],
    mcpServers: cloneMcpServers(DEFAULT_RESOLVED_SETTINGS.mcpServers),
    memoryEnabled: existingInstallation,
  } as NonSensitiveSettings

  for (const key of NON_SENSITIVE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue
    const normalized = normalizeSettingValue(key, raw[key])
    if (normalized.valid) {
      ;(result as Record<string, unknown>)[key] = normalized.value
    }
  }
  return result
}

function applyNonSensitiveUpdate(
  current: ResolvedAppSettings,
  update: SettingsUpdate,
): NonSensitiveSettings {
  const result = {
    ...current,
    enabledSkillIds: [...current.enabledSkillIds],
    mcpServers: cloneMcpServers(current.mcpServers),
  } as NonSensitiveSettings
  const raw = update as Record<string, unknown>
  for (const key of NON_SENSITIVE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue
    const normalized = normalizeSettingValue(key, raw[key])
    if (normalized.valid) {
      ;(result as Record<string, unknown>)[key] = normalized.value
    }
  }
  return result
}

function normalizeSettingValue(
  key: (typeof NON_SENSITIVE_KEYS)[number],
  value: unknown,
): { valid: true; value: unknown } | { valid: false } {
  if (key === 'enabledSkillIds') {
    const normalized = normalizeEnabledSkillIds(value)
    return normalized ? { valid: true, value: normalized } : { valid: false }
  }
  if (key === 'mcpServers') {
    const normalized = normalizeMcpServers(value)
    return normalized ? { valid: true, value: normalized } : { valid: false }
  }
  if (!isValidSettingValue(key, value)) return { valid: false }
  return { valid: true, value }
}

function normalizeEnabledSkillIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_ENABLED_SKILL_IDS) return null
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !isValidSkillId(item)) return null
    if (seen.has(item)) continue
    seen.add(item)
    result.push(item)
  }
  return result
}

function normalizeMcpServers(value: unknown): McpServerConfig[] | null {
  if (!Array.isArray(value) || value.length > MAX_MCP_SERVERS) return null
  const result: McpServerConfig[] = []
  const seenIds = new Set<string>()
  for (const item of value) {
    const validated = validateMcpServerConfig(item)
    if (!validated) return null
    const normalizedId = validated.id.toLowerCase()
    if (seenIds.has(normalizedId)) return null
    seenIds.add(normalizedId)
    result.push({
      id: validated.id,
      name: validated.name,
      command: validated.command,
      args: [...validated.args],
      enabled: validated.enabled,
    })
  }
  return result
}

function cloneMcpServers(servers: readonly McpServerConfig[]): McpServerConfig[] {
  return servers.map((server) => ({
    ...server,
    args: [...server.args],
  }))
}

function isValidSettingValue(
  key: (typeof NON_SENSITIVE_KEYS)[number],
  value: unknown,
): boolean {
  if (key === 'provider') return ['custom', 'openai', 'anthropic', 'google'].includes(String(value))
  if (key === 'theme') return value === 'light' || value === 'dark'
  if (key === 'vectorWeight') {
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= 1
    )
  }
  if (key === 'customContextWindow') {
    return (
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 4_096 &&
      value <= 2_000_000
    )
  }

  const defaultValue = DEFAULT_RESOLVED_SETTINGS[key]
  return typeof value === typeof defaultValue
}

function applySecretUpdate(
  current: StoredSecrets,
  update: SettingsUpdate,
): StoredSecrets {
  return {
    openaiApiKey: update.clearOpenaiApiKey ? '' : replacementOrCurrent(update.openaiApiKey, current.openaiApiKey ?? ''),
    anthropicApiKey: update.clearAnthropicApiKey ? '' : replacementOrCurrent(update.anthropicApiKey, current.anthropicApiKey ?? ''),
    geminiApiKey: update.clearGeminiApiKey ? '' : replacementOrCurrent(update.geminiApiKey, current.geminiApiKey ?? ''),
    apiKey: update.clearApiKey
      ? ''
      : replacementOrCurrent(update.apiKey, current.apiKey),
    tavilyApiKey: update.clearTavilyApiKey
      ? ''
      : replacementOrCurrent(update.tavilyApiKey, current.tavilyApiKey),
    embeddingApiKey: update.clearEmbeddingApiKey
      ? ''
      : replacementOrCurrent(
          update.embeddingApiKey,
          current.embeddingApiKey,
        ),
    ttsApiKey: update.clearTtsApiKey
      ? ''
      : replacementOrCurrent(update.ttsApiKey, current.ttsApiKey ?? ''),
    sttApiKey: update.clearSttApiKey
      ? ''
      : replacementOrCurrent(update.sttApiKey, current.sttApiKey ?? ''),
  }
}

function replacementOrCurrent(
  replacement: string | undefined,
  current: string,
): string {
  if (typeof replacement !== 'string' || replacement.trim() === '') {
    return current
  }
  return replacement.trim()
}

function extractLegacySecrets(raw: Record<string, unknown>): StoredSecrets {
  return {
    openaiApiKey: typeof raw.openaiApiKey === 'string' ? raw.openaiApiKey : '',
    anthropicApiKey: typeof raw.anthropicApiKey === 'string' ? raw.anthropicApiKey : '',
    geminiApiKey: typeof raw.geminiApiKey === 'string' ? raw.geminiApiKey : '',
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
    tavilyApiKey:
      typeof raw.tavilyApiKey === 'string' ? raw.tavilyApiKey : '',
    embeddingApiKey:
      typeof raw.embeddingApiKey === 'string' ? raw.embeddingApiKey : '',
    ttsApiKey: typeof raw.ttsApiKey === 'string' ? raw.ttsApiKey : '',
    sttApiKey: typeof raw.sttApiKey === 'string' ? raw.sttApiKey : '',
  }
}

function extractSecrets(settings: ResolvedAppSettings): StoredSecrets {
  return {
    openaiApiKey: settings.openaiApiKey,
    anthropicApiKey: settings.anthropicApiKey,
    geminiApiKey: settings.geminiApiKey,
    apiKey: settings.apiKey,
    tavilyApiKey: settings.tavilyApiKey,
    embeddingApiKey: settings.embeddingApiKey,
    ttsApiKey: settings.ttsApiKey,
    sttApiKey: settings.sttApiKey,
  }
}

function mergeLegacySecrets(
  encrypted: StoredSecrets,
  legacy: StoredSecrets,
): StoredSecrets {
  return {
    ...encrypted,
    openaiApiKey: legacy.openaiApiKey || encrypted.openaiApiKey || '',
    anthropicApiKey: legacy.anthropicApiKey || encrypted.anthropicApiKey || '',
    geminiApiKey: legacy.geminiApiKey || encrypted.geminiApiKey || '',
    apiKey: legacy.apiKey || encrypted.apiKey,
    tavilyApiKey: legacy.tavilyApiKey || encrypted.tavilyApiKey,
    embeddingApiKey:
      legacy.embeddingApiKey || encrypted.embeddingApiKey,
    ttsApiKey: legacy.ttsApiKey || encrypted.ttsApiKey || '',
    sttApiKey: legacy.sttApiKey || encrypted.sttApiKey || '',
  }
}

function containsSecretFields(raw: Record<string, unknown>): boolean {
  return (
    ['openaiApiKey', 'anthropicApiKey', 'geminiApiKey', 'ttsApiKey', 'sttApiKey'].some(
      (key) => Object.prototype.hasOwnProperty.call(raw, key),
    ) ||
    Object.prototype.hasOwnProperty.call(raw, 'apiKey') ||
    Object.prototype.hasOwnProperty.call(raw, 'tavilyApiKey') ||
    Object.prototype.hasOwnProperty.call(raw, 'embeddingApiKey')
  )
}

function hasAnySecret(secrets: StoredSecrets): boolean {
  return Boolean(
    secrets.openaiApiKey || secrets.anthropicApiKey || secrets.geminiApiKey ||
    secrets.apiKey ||
      secrets.tavilyApiKey ||
      secrets.embeddingApiKey ||
      secrets.ttsApiKey ||
      secrets.sttApiKey,
  )
}

function sameSecrets(left: StoredSecrets, right: StoredSecrets): boolean {
  return (
    (left.openaiApiKey ?? '') === (right.openaiApiKey ?? '') &&
    (left.anthropicApiKey ?? '') === (right.anthropicApiKey ?? '') &&
    (left.geminiApiKey ?? '') === (right.geminiApiKey ?? '') &&
    left.apiKey === right.apiKey &&
    left.tavilyApiKey === right.tavilyApiKey &&
    left.embeddingApiKey === right.embeddingApiKey &&
    (left.ttsApiKey ?? '') === (right.ttsApiKey ?? '') &&
    (left.sttApiKey ?? '') === (right.sttApiKey ?? '')
  )
}

function createDocument(
  resolved: ResolvedAppSettings,
): SettingsDocumentV3 {
  const nonSensitive = {} as NonSensitiveSettings
  for (const key of NON_SENSITIVE_KEYS) {
    if (key === 'enabledSkillIds') {
      nonSensitive.enabledSkillIds = [...resolved.enabledSkillIds]
    } else if (key === 'mcpServers') {
      nonSensitive.mcpServers = cloneMcpServers(resolved.mcpServers)
    } else {
      ;(nonSensitive as Record<string, unknown>)[key] = resolved[key]
    }
  }
  return {
    schemaVersion: 3,
    ...nonSensitive,
    ...keyStatus(resolved),
  }
}

function toSettingsView(state: SettingsState): SettingsView {
  const view: SettingsView = {
    ...createDocument(state.resolved),
    ...state.keyStatusOverride,
  }
  if (state.securityError) {
    view.securityError = { ...state.securityError }
  }
  return view
}

function persistedKeyStatus(
  raw: Record<string, unknown>,
): SettingsKeyStatus {
  return {
    hasOpenaiApiKey: raw.hasOpenaiApiKey === true,
    hasAnthropicApiKey: raw.hasAnthropicApiKey === true,
    hasGeminiApiKey: raw.hasGeminiApiKey === true,
    hasApiKey: raw.hasApiKey === true,
    hasTavilyApiKey: raw.hasTavilyApiKey === true,
    hasEmbeddingApiKey: raw.hasEmbeddingApiKey === true,
    hasTtsApiKey: raw.hasTtsApiKey === true,
    hasSttApiKey: raw.hasSttApiKey === true,
  }
}

function hasMissingPersistedSecret(
  raw: Record<string, unknown>,
  secrets: StoredSecrets,
): boolean {
  const persisted = persistedKeyStatus(raw)
  return (
    (persisted.hasOpenaiApiKey && !secrets.openaiApiKey)
    || (persisted.hasAnthropicApiKey && !secrets.anthropicApiKey)
    || (persisted.hasGeminiApiKey && !secrets.geminiApiKey)
    ||
    (persisted.hasApiKey && secrets.apiKey.length === 0)
    || (
      persisted.hasTavilyApiKey
      && secrets.tavilyApiKey.length === 0
    )
    || (
      persisted.hasEmbeddingApiKey
      && secrets.embeddingApiKey.length === 0
    )
    || (persisted.hasTtsApiKey && !secrets.ttsApiKey)
    || (persisted.hasSttApiKey && !secrets.sttApiKey)
  )
}

function keyStatus(settings: ResolvedAppSettings): SettingsKeyStatus {
  return {
    hasOpenaiApiKey: Boolean(settings.openaiApiKey),
    hasAnthropicApiKey: Boolean(settings.anthropicApiKey),
    hasGeminiApiKey: Boolean(settings.geminiApiKey),
    hasApiKey: settings.apiKey.length > 0,
    hasTavilyApiKey: settings.tavilyApiKey.length > 0,
    hasEmbeddingApiKey: settings.embeddingApiKey.length > 0,
    hasTtsApiKey: Boolean(settings.ttsApiKey),
    hasSttApiKey: Boolean(settings.sttApiKey),
  }
}

function writeSettingsDocument(
  filePath: string,
  document: SettingsDocumentV3,
): void {
  const directory = path.dirname(filePath)
  fs.mkdirSync(directory, { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`

  try {
    fs.writeFileSync(
      temporaryPath,
      JSON.stringify(document, null, 2),
      'utf8',
    )
    fs.renameSync(temporaryPath, filePath)
  } catch (error) {
    try {
      fs.unlinkSync(temporaryPath)
    } catch {
      // The temporary file may not have been created.
    }
    throw error
  }
}

function preserveCorruptedSettings(filePath: string, timestamp: number): void {
  try {
    fs.copyFileSync(filePath, `${filePath}.corrupt-${timestamp}`)
  } catch {
    // The primary rule is to avoid overwriting the unreadable source.
  }
}

function securityErrorForLoad(error: unknown): SettingsSecurityError {
  if (error instanceof SecretStoreError) {
    if (error.code === 'encryption_unavailable') {
      return {
        code: 'SECURE_STORAGE_UNAVAILABLE',
        message: 'Windows 安全存储当前不可用，已保存密钥无法读取。',
      }
    }
    if (error.code === 'decrypt_failed') {
      return {
        code: 'SECRET_DECRYPT_FAILED',
        message: '已保存密钥无法解密，请勿覆盖原密钥文件。',
      }
    }
  }
  return {
    code: 'SECRET_DECRYPT_FAILED',
    message: '加密密钥文件无法读取，请勿覆盖原文件。',
  }
}

function securityErrorForMigration(error: unknown): SettingsSecurityError {
  if (
    error instanceof SecretStoreError &&
    error.code === 'encryption_unavailable'
  ) {
    return {
      code: 'SECURE_STORAGE_UNAVAILABLE',
      message:
        'Windows 安全存储当前不可用，旧版明文密钥尚未迁移且不会被删除。',
    }
  }
  return {
    code: 'SECRET_MIGRATION_FAILED',
    message: '密钥迁移失败，旧版明文设置仍保留且不会被覆盖。',
  }
}

function securityErrorForSave(error: unknown): SettingsSecurityError {
  if (
    error instanceof SecretStoreError &&
    error.code === 'encryption_unavailable'
  ) {
    return {
      code: 'SECURE_STORAGE_UNAVAILABLE',
      message: 'Windows 安全存储当前不可用，本次设置未保存。',
    }
  }
  return {
    code: 'SECRET_MIGRATION_FAILED',
    message: '密钥加密失败，本次设置未保存。',
  }
}

function withResolvedSecrets(
  nonSensitive: NonSensitiveSettings,
  secrets: StoredSecrets,
): ResolvedAppSettings {
  return {
    ...nonSensitive,
    ...secrets,
    ttsApiKey: secrets.ttsApiKey ?? '',
    sttApiKey: secrets.sttApiKey ?? '',
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
