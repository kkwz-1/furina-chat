import {
  DEFAULT_SETTINGS,
  type AppSettings,
} from './types'

export const SECRET_SETTING_KEYS = [
  'apiKey',
  'tavilyApiKey',
  'embeddingApiKey',
  'openaiApiKey',
  'anthropicApiKey',
  'geminiApiKey',
  'ttsApiKey',
  'sttApiKey',
] as const

export type SecretSettingKey = (typeof SECRET_SETTING_KEYS)[number]

export interface ResolvedAppSettings extends AppSettings {
  memoryEnabled: boolean
}

export type NonSensitiveSettings = Omit<
  ResolvedAppSettings,
  SecretSettingKey
>

export type SettingsSecurityErrorCode =
  | 'SECURE_STORAGE_UNAVAILABLE'
  | 'SECRET_DECRYPT_FAILED'
  | 'SECRET_MIGRATION_FAILED'
  | 'SETTINGS_READ_FAILED'
  | 'SETTINGS_WRITE_FAILED'

export interface SettingsSecurityError {
  code: SettingsSecurityErrorCode
  message: string
}

export interface SettingsKeyStatus {
  hasOpenaiApiKey: boolean
  hasAnthropicApiKey: boolean
  hasGeminiApiKey: boolean
  hasApiKey: boolean
  hasTavilyApiKey: boolean
  hasEmbeddingApiKey: boolean
  hasTtsApiKey: boolean
  hasSttApiKey: boolean
}

export interface SettingsDocumentV3
  extends NonSensitiveSettings,
    SettingsKeyStatus {
  schemaVersion: 3
}

export interface SettingsView extends SettingsDocumentV3 {
  securityError?: SettingsSecurityError
}

export interface SettingsUpdate
  extends Partial<NonSensitiveSettings>,
    Partial<Record<SecretSettingKey, string>> {
  clearApiKey?: boolean
  clearTavilyApiKey?: boolean
  clearEmbeddingApiKey?: boolean
  clearOpenaiApiKey?: boolean
  clearAnthropicApiKey?: boolean
  clearGeminiApiKey?: boolean
  clearTtsApiKey?: boolean
  clearSttApiKey?: boolean
}

export const DEFAULT_RESOLVED_SETTINGS: ResolvedAppSettings = {
  ...DEFAULT_SETTINGS,
  memoryEnabled: false,
}
