import * as fs from 'node:fs'
import * as path from 'node:path'

export interface StoredSecrets {
  openaiApiKey?: string
  anthropicApiKey?: string
  geminiApiKey?: string
  apiKey: string
  tavilyApiKey: string
  embeddingApiKey: string
  ttsApiKey?: string
  sttApiKey?: string
}

export interface SecretCrypto {
  isEncryptionAvailable(): boolean
  encryptString(plaintext: string): Buffer
  decryptString(encrypted: Buffer): string
}

export type SecretStoreErrorCode =
  | 'encryption_unavailable'
  | 'encrypt_failed'
  | 'decrypt_failed'
  | 'secret_io_failed'

export class SecretStoreError extends Error {
  constructor(
    readonly code: SecretStoreErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'SecretStoreError'
  }
}

interface SecretDocument {
  version: 1
  secrets: StoredSecrets
}

export const EMPTY_SECRETS: StoredSecrets = Object.freeze({
  apiKey: '',
  tavilyApiKey: '',
  embeddingApiKey: '',
})

export class SecretStore {
  private readonly filePath: string
  private readonly crypto: SecretCrypto

  constructor(options: { filePath: string; crypto: SecretCrypto }) {
    this.filePath = options.filePath
    this.crypto = options.crypto
  }

  load(): StoredSecrets {
    if (!fs.existsSync(this.filePath)) return { ...EMPTY_SECRETS }
    if (!this.crypto.isEncryptionAvailable()) {
      throw new SecretStoreError(
        'encryption_unavailable',
        '系统安全存储当前不可用，无法读取已保存的密钥。',
      )
    }

    let encrypted: Buffer
    try {
      encrypted = fs.readFileSync(this.filePath)
    } catch (cause) {
      throw new SecretStoreError(
        'secret_io_failed',
        '无法读取加密密钥文件。',
        { cause },
      )
    }

    try {
      const plaintext = this.crypto.decryptString(encrypted)
      const parsed = JSON.parse(plaintext) as Partial<SecretDocument>
      if (parsed.version !== 1 || !isStoredSecrets(parsed.secrets)) {
        throw new Error('Unsupported or malformed secret document')
      }
      return { ...parsed.secrets }
    } catch (cause) {
      throw new SecretStoreError(
        'decrypt_failed',
        '无法解密已保存的密钥。',
        { cause },
      )
    }
  }

  save(secrets: StoredSecrets): void {
    if (!this.crypto.isEncryptionAvailable()) {
      throw new SecretStoreError(
        'encryption_unavailable',
        '系统安全存储当前不可用，密钥未保存。',
      )
    }

    const document: SecretDocument = {
      version: 1,
      secrets: normalizeSecrets(secrets),
    }

    let encrypted: Buffer
    try {
      encrypted = this.crypto.encryptString(JSON.stringify(document))
    } catch (cause) {
      throw new SecretStoreError(
        'encrypt_failed',
        '无法加密密钥，密钥未保存。',
        { cause },
      )
    }

    try {
      atomicWriteBuffer(this.filePath, encrypted)
    } catch (cause) {
      throw new SecretStoreError(
        'secret_io_failed',
        '无法写入加密密钥文件。',
        { cause },
      )
    }
  }
}

function normalizeSecrets(secrets: StoredSecrets): StoredSecrets {
  return {
    ...(secrets.openaiApiKey !== undefined ? { openaiApiKey: secrets.openaiApiKey } : {}),
    ...(secrets.anthropicApiKey !== undefined ? { anthropicApiKey: secrets.anthropicApiKey } : {}),
    ...(secrets.geminiApiKey !== undefined ? { geminiApiKey: secrets.geminiApiKey } : {}),
    apiKey: typeof secrets.apiKey === 'string' ? secrets.apiKey : '',
    tavilyApiKey:
      typeof secrets.tavilyApiKey === 'string' ? secrets.tavilyApiKey : '',
    embeddingApiKey:
      typeof secrets.embeddingApiKey === 'string'
        ? secrets.embeddingApiKey
        : '',
    ...(secrets.ttsApiKey !== undefined ? { ttsApiKey: secrets.ttsApiKey } : {}),
    ...(secrets.sttApiKey !== undefined ? { sttApiKey: secrets.sttApiKey } : {}),
  }
}

function isStoredSecrets(value: unknown): value is StoredSecrets {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    ['openaiApiKey', 'anthropicApiKey', 'geminiApiKey', 'ttsApiKey', 'sttApiKey'].every(
      (key) => candidate[key] === undefined || typeof candidate[key] === 'string',
    ) &&
    typeof candidate.apiKey === 'string' &&
    typeof candidate.tavilyApiKey === 'string' &&
    typeof candidate.embeddingApiKey === 'string'
  )
}

function atomicWriteBuffer(filePath: string, contents: Buffer): void {
  const directory = path.dirname(filePath)
  fs.mkdirSync(directory, { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`

  try {
    fs.writeFileSync(temporaryPath, contents, { mode: 0o600 })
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
