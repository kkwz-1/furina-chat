/**
 * Optional OpenAI-compatible HTTP TTS and Push-to-Talk HTTP STT adapter.
 *
 * Pure zero-dependency implementation using Node built-in `fetch`, `FormData`,
 * and `Blob` per ADR 0007. Never leaks raw provider error bodies.
 */

export type SpeechProvider = 'custom' | 'openai' | 'anthropic' | 'google'

export interface SpeechSettingsInput {
  provider: SpeechProvider
  apiKey?: string
  baseURL?: string
  openaiApiKey?: string
  ttsEnabled?: boolean
  ttsBaseURL?: string
  ttsModel?: string
  ttsVoice?: string
  ttsApiKey?: string
  sttEnabled?: boolean
  sttBaseURL?: string
  sttModel?: string
  sttApiKey?: string
}

export interface ResolveSpeechConfigOptions {
  /** Ignore explicit `ttsEnabled === false` / `sttEnabled === false` flags (e.g. for connection tests). */
  ignoreDisabled?: boolean
}

export interface ResolvedTtsConfig {
  apiKey: string
  baseURL: string
  model: string
  voice: string
}

export interface ResolvedSttConfig {
  apiKey: string
  baseURL: string
  model: string
}

export type SpeechConfigErrorCode = 'INVALID_SPEECH_ENDPOINT'

export class SpeechConfigError extends Error {
  constructor(
    public readonly code: SpeechConfigErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'SpeechConfigError'
  }
}

export type HttpSpeechErrorCode =
  | 'INVALID_KEY'
  | 'ENDPOINT_ERROR'
  | 'TIMEOUT'
  | 'RESPONSE_TOO_LARGE'
  | 'AUDIO_TOO_LARGE'
  | 'ABORTED'
  | 'REQUEST_FAILED'

export class HttpSpeechError extends Error {
  public readonly status?: number

  constructor(
    public readonly code: HttpSpeechErrorCode,
    message: string,
    options?: { status?: number },
  ) {
    super(message)
    this.name = 'HttpSpeechError'
    if (options?.status !== undefined) {
      this.status = options.status
    }
  }
}

export type TtsResponseFormat = 'mp3' | 'opus' | 'aac' | 'flac' | 'wav' | 'pcm'

export interface SynthesizeHttpSpeechInput {
  text: string
  config: ResolvedTtsConfig
  responseFormat?: TtsResponseFormat
  signal?: AbortSignal
  timeoutMs?: number
  maxBytes?: number
}

export interface SynthesizedSpeechResult {
  audio: Uint8Array
  mimeType: string
}

export interface TranscribeHttpSpeechInput {
  audio: Uint8Array
  mimeType: string
  filename?: string
  language?: string
  config: ResolvedSttConfig
  signal?: AbortSignal
  timeoutMs?: number
  maxAudioBytes?: number
}

export const DEFAULT_OPENAI_SPEECH_BASE_URL = 'https://api.openai.com/v1'
export const DEFAULT_TTS_MODEL = 'tts-1'
export const DEFAULT_TTS_VOICE = 'alloy'
export const DEFAULT_TTS_RESPONSE_FORMAT: TtsResponseFormat = 'mp3'
export const DEFAULT_STT_MODEL = 'whisper-1'
export const DEFAULT_SPEECH_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_SPEECH_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_STT_RESPONSE_BYTES = 1024 * 1024

const MIME_BY_TTS_FORMAT: Readonly<Record<TtsResponseFormat, string>> = {
  mp3: 'audio/mpeg',
  opus: 'audio/opus',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  pcm: 'audio/pcm',
}

const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/flac': 'flac',
  'audio/aac': 'aac',
  'audio/opus': 'opus',
}

/**
 * Validates a user-configured HTTP speech base URL.
 * Allows only `http:` and `https:` URLs without embedded credentials, query strings, or fragments.
 * Returns the normalized base URL without trailing slashes.
 */
export function validateSpeechBaseURL(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new SpeechConfigError(
      'INVALID_SPEECH_ENDPOINT',
      'Speech endpoint URL is empty',
    )
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new SpeechConfigError(
      'INVALID_SPEECH_ENDPOINT',
      'Speech endpoint URL is invalid',
    )
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SpeechConfigError(
      'INVALID_SPEECH_ENDPOINT',
      'Speech endpoint URL must use http or https',
    )
  }

  if (parsed.username || parsed.password) {
    throw new SpeechConfigError(
      'INVALID_SPEECH_ENDPOINT',
      'Speech endpoint URL must not contain embedded credentials',
    )
  }

  if (parsed.search || parsed.hash) {
    throw new SpeechConfigError(
      'INVALID_SPEECH_ENDPOINT',
      'Speech endpoint base URL must not contain query parameters or fragments',
    )
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${normalizedPath}`
}

function resolveSpeechCredentials(
  settings: SpeechSettingsInput,
  explicitApiKey: string | undefined,
  explicitBaseURL: string | undefined,
): { apiKey: string; baseURL: string } | null {
  let apiKey = (explicitApiKey ?? '').trim()
  let baseURL = (explicitBaseURL ?? '').trim()

  if (settings.provider === 'openai') {
    apiKey ||= (settings.openaiApiKey ?? '').trim()
    baseURL ||= DEFAULT_OPENAI_SPEECH_BASE_URL
  } else if (settings.provider === 'custom') {
    apiKey ||= (settings.apiKey ?? '').trim()
    baseURL ||= (settings.baseURL ?? '').trim()
  }

  if (!apiKey || !baseURL) return null

  try {
    return {
      apiKey,
      baseURL: validateSpeechBaseURL(baseURL),
    }
  } catch {
    return null
  }
}

export function resolveHttpTtsConfig(
  settings: SpeechSettingsInput,
  options?: ResolveSpeechConfigOptions,
): ResolvedTtsConfig | null {
  if (!options?.ignoreDisabled && settings.ttsEnabled === false) {
    return null
  }

  const credentials = resolveSpeechCredentials(
    settings,
    settings.ttsApiKey,
    settings.ttsBaseURL,
  )
  if (!credentials) return null

  return {
    apiKey: credentials.apiKey,
    baseURL: credentials.baseURL,
    model: (settings.ttsModel ?? '').trim() || DEFAULT_TTS_MODEL,
    voice: (settings.ttsVoice ?? '').trim() || DEFAULT_TTS_VOICE,
  }
}

export function resolveHttpSttConfig(
  settings: SpeechSettingsInput,
  options?: ResolveSpeechConfigOptions,
): ResolvedSttConfig | null {
  if (!options?.ignoreDisabled && settings.sttEnabled === false) {
    return null
  }

  const credentials = resolveSpeechCredentials(
    settings,
    settings.sttApiKey,
    settings.sttBaseURL,
  )
  if (!credentials) return null

  return {
    apiKey: credentials.apiKey,
    baseURL: credentials.baseURL,
    model: (settings.sttModel ?? '').trim() || DEFAULT_STT_MODEL,
  }
}

interface RequestOperation {
  signal: AbortSignal
  getAbortKind: () => 'caller' | 'timeout' | null
  abortInternal: () => void
  cleanup: () => void
}

function createRequestOperation(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): RequestOperation {
  const controller = new AbortController()
  let abortKind: 'caller' | 'timeout' | null = null

  const onCallerAbort = (): void => {
    if (!controller.signal.aborted) {
      abortKind = 'caller'
      controller.abort(callerSignal?.reason)
    }
  }

  if (callerSignal) {
    if (callerSignal.aborted) {
      abortKind = 'caller'
      controller.abort(callerSignal.reason)
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  if (!controller.signal.aborted && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        abortKind = 'timeout'
        controller.abort(new DOMException('Speech request timed out', 'TimeoutError'))
      }
    }, timeoutMs)
  }

  return {
    signal: controller.signal,
    getAbortKind: () => abortKind,
    abortInternal: () => {
      if (!controller.signal.aborted) {
        controller.abort()
      }
    },
    cleanup: () => {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      callerSignal?.removeEventListener('abort', onCallerAbort)
    },
  }
}

async function cancelBodySafely(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (!body) return
  try {
    await body.cancel()
  } catch {
    // Ignore cancellation failures while cleaning up rejected responses.
  }
}

async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
  operation: RequestOperation,
): Promise<Uint8Array> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader)
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await cancelBodySafely(response.body)
      operation.abortInternal()
      throw new HttpSpeechError(
        'RESPONSE_TOO_LARGE',
        `Speech response exceeds the ${maxBytes} byte limit`,
      )
    }
  }

  if (!response.body) {
    return new Uint8Array(0)
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength === 0) continue

      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined)
        operation.abortInternal()
        throw new HttpSpeechError(
          'RESPONSE_TOO_LARGE',
          `Speech response exceeds the ${maxBytes} byte limit`,
        )
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const combined = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}

function normalizeMimeType(contentType: string | null): string {
  if (!contentType) return ''
  return contentType.split(';', 1)[0].trim().toLowerCase()
}

function classifyHttpError(status: number): HttpSpeechError {
  if (status === 401 || status === 403) {
    return new HttpSpeechError(
      'INVALID_KEY',
      'Speech API authentication failed',
      { status },
    )
  }
  return new HttpSpeechError(
    'ENDPOINT_ERROR',
    `Speech endpoint returned HTTP ${status}`,
    { status },
  )
}

function mapCaughtSpeechError(
  error: unknown,
  operation: RequestOperation,
): never {
  if (error instanceof HttpSpeechError || error instanceof SpeechConfigError) {
    throw error
  }
  const abortKind = operation.getAbortKind()
  if (abortKind === 'caller') {
    throw new HttpSpeechError('ABORTED', 'Speech request was aborted')
  }
  if (abortKind === 'timeout') {
    throw new HttpSpeechError('TIMEOUT', 'Speech request timed out')
  }
  throw new HttpSpeechError('REQUEST_FAILED', 'Speech request failed')
}

export async function synthesizeHttpSpeech(
  input: SynthesizeHttpSpeechInput,
): Promise<SynthesizedSpeechResult> {
  const text = input.text.trim()
  if (!text) {
    throw new HttpSpeechError(
      'REQUEST_FAILED',
      'Speech synthesis input text is empty',
    )
  }

  const baseURL = validateSpeechBaseURL(input.config.baseURL)
  const apiKey = input.config.apiKey.trim()
  if (!apiKey) {
    throw new HttpSpeechError('INVALID_KEY', 'Speech API key is missing')
  }

  const maxBytes = input.maxBytes ?? DEFAULT_MAX_SPEECH_BYTES
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new HttpSpeechError(
      'REQUEST_FAILED',
      'Speech response byte limit must be positive',
    )
  }

  if (input.signal?.aborted) {
    throw new HttpSpeechError('ABORTED', 'Speech request was aborted')
  }

  const responseFormat = input.responseFormat ?? DEFAULT_TTS_RESPONSE_FORMAT
  const timeoutMs = input.timeoutMs ?? DEFAULT_SPEECH_TIMEOUT_MS
  const operation = createRequestOperation(input.signal, timeoutMs)

  try {
    const response = await fetch(`${baseURL}/audio/speech`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: input.config.model,
        voice: input.config.voice,
        input: text,
        response_format: responseFormat,
      }),
      signal: operation.signal,
    })

    if (!response.ok) {
      await cancelBodySafely(response.body)
      throw classifyHttpError(response.status)
    }

    const normalizedType = normalizeMimeType(response.headers.get('content-type'))
    if (
      normalizedType &&
      !normalizedType.startsWith('audio/') &&
      normalizedType !== 'application/octet-stream'
    ) {
      await cancelBodySafely(response.body)
      throw new HttpSpeechError(
        'ENDPOINT_ERROR',
        'Speech endpoint returned a non-audio response',
        { status: response.status },
      )
    }

    const audio = await readBoundedResponseBytes(response, maxBytes, operation)
    if (audio.byteLength === 0) {
      throw new HttpSpeechError(
        'ENDPOINT_ERROR',
        'Speech endpoint returned an empty audio response',
        { status: response.status },
      )
    }

    const mimeType = normalizedType.startsWith('audio/')
      ? normalizedType
      : MIME_BY_TTS_FORMAT[responseFormat]

    return { audio, mimeType }
  } catch (error: unknown) {
    mapCaughtSpeechError(error, operation)
  } finally {
    operation.cleanup()
  }
}

function inferTranscriptionFilename(mimeType: string, explicitFilename?: string): string {
  const trimmed = explicitFilename?.trim()
  if (trimmed) return trimmed
  const normalized = normalizeMimeType(mimeType)
  const ext = EXTENSION_BY_MIME[normalized] ?? 'audio'
  return `utterance.${ext}`
}

export async function transcribeHttpSpeech(
  input: TranscribeHttpSpeechInput,
): Promise<string> {
  const maxAudioBytes = input.maxAudioBytes ?? DEFAULT_MAX_SPEECH_BYTES
  if (!Number.isFinite(maxAudioBytes) || maxAudioBytes <= 0) {
    throw new HttpSpeechError(
      'REQUEST_FAILED',
      'Speech upload byte limit must be positive',
    )
  }

  if (input.audio.byteLength === 0) {
    throw new HttpSpeechError(
      'REQUEST_FAILED',
      'Speech transcription audio payload is empty',
    )
  }

  if (input.audio.byteLength > maxAudioBytes) {
    throw new HttpSpeechError(
      'AUDIO_TOO_LARGE',
      `Speech audio payload exceeds the ${maxAudioBytes} byte limit`,
    )
  }

  const baseURL = validateSpeechBaseURL(input.config.baseURL)
  const apiKey = input.config.apiKey.trim()
  if (!apiKey) {
    throw new HttpSpeechError('INVALID_KEY', 'Speech API key is missing')
  }

  if (input.signal?.aborted) {
    throw new HttpSpeechError('ABORTED', 'Speech request was aborted')
  }

  const mimeType = input.mimeType.trim() || 'application/octet-stream'
  const filename = inferTranscriptionFilename(mimeType, input.filename)
  const audioCopy = new Uint8Array(input.audio.byteLength)
  audioCopy.set(input.audio)

  const formData = new FormData()
  formData.append('file', new Blob([audioCopy], { type: mimeType }), filename)
  formData.append('model', input.config.model)
  const language = input.language?.trim()
  if (language) {
    formData.append('language', language)
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_SPEECH_TIMEOUT_MS
  const operation = createRequestOperation(input.signal, timeoutMs)

  try {
    const response = await fetch(`${baseURL}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
      signal: operation.signal,
    })

    if (!response.ok) {
      await cancelBodySafely(response.body)
      throw classifyHttpError(response.status)
    }

    const bytes = await readBoundedResponseBytes(
      response,
      DEFAULT_MAX_STT_RESPONSE_BYTES,
      operation,
    )
    const rawText = new TextDecoder().decode(bytes)
    const normalizedType = normalizeMimeType(response.headers.get('content-type'))
    const isJsonContentType =
      normalizedType === 'application/json' || normalizedType.endsWith('+json')

    if (isJsonContentType || rawText.trimStart().startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(rawText)
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          'text' in parsed &&
          typeof (parsed as { text: unknown }).text === 'string'
        ) {
          return (parsed as { text: string }).text.trim()
        }
        if (isJsonContentType) {
          throw new HttpSpeechError(
            'ENDPOINT_ERROR',
            'Speech transcription response was malformed',
            { status: response.status },
          )
        }
      } catch (parseError: unknown) {
        if (parseError instanceof HttpSpeechError) {
          throw parseError
        }
        if (isJsonContentType) {
          throw new HttpSpeechError(
            'ENDPOINT_ERROR',
            'Speech transcription response was malformed',
            { status: response.status },
          )
        }
      }
    }

    return rawText.trim()
  } catch (error: unknown) {
    mapCaughtSpeechError(error, operation)
  } finally {
    operation.cleanup()
  }
}

const CLOSING_PUNCTUATION = new Set([
  '"',
  "'",
  '”',
  '’',
  '」',
  '』',
  '）',
  ')',
  ']',
  '】',
])
const CJK_TERMINATORS = new Set(['。', '！', '？', '…'])
const ASCII_TERMINATORS = new Set(['.', '!', '?'])
const SPEAKABLE_RE = /[\p{L}\p{N}]/u
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

function stripSpeechMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    // Remove fenced code blocks (closed or unclosed trailing fences during streaming)
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, '\n')
    // Remove markdown images completely so URLs/alt syntax aren't spoken
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    // Preserve readable link label while stripping destination URL
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:|www\.)[^)]*\)/gi, '$1')
    // Strip bare URLs while preserving trailing sentence punctuation
    .replace(
      /\b(?:https?:\/\/|www\.)[^\s<>()[\]"'，。！？；：、]+?(?=[.,!?;:]*(?:\s|$|[<>()[\]"'，。！？；：、]))/gi,
      ' ',
    )
    // Unwrap inline code backticks without discarding natural inline nouns/terms
    .replace(/`([^`\n]+)`/g, '$1')
    // Strip markdown heading, blockquote, and list markers at line start
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+)/gm, '')
    // Strip bold/strikethrough/italic emphasis markers
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/(^|[\s(（“"'「])\*([^*\n]+)\*(?=$|[\s.,!?;:，。！？；：)）”"'」])/g, '$1$2')
}

function splitParagraphIntoSentences(paragraph: string): string[] {
  const line = paragraph
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]+([.,!?;:，。！？；：])/g, '$1')
    .trim()
  if (!line || !SPEAKABLE_RE.test(line)) return []

  const sentences: string[] = []
  let start = 0
  let i = 0

  while (i < line.length) {
    const ch = line[i]
    const isCjkTerminator = CJK_TERMINATORS.has(ch)
    const isAsciiTerminator = ASCII_TERMINATORS.has(ch)

    if (!isCjkTerminator && !isAsciiTerminator) {
      i++
      continue
    }

    let end = i + 1
    while (
      end < line.length &&
      (CJK_TERMINATORS.has(line[end]) || ASCII_TERMINATORS.has(line[end]))
    ) {
      end++
    }
    while (end < line.length && CLOSING_PUNCTUATION.has(line[end])) {
      end++
    }

    const nextChar = end < line.length ? line[end] : ''
    const hasBoundary =
      isCjkTerminator ||
      end >= line.length ||
      /\s/.test(nextChar) ||
      ((ch === '!' || ch === '?') && CJK_CHAR_RE.test(nextChar))

    if (hasBoundary) {
      const candidate = line.slice(start, end).trim()
      if (candidate && SPEAKABLE_RE.test(candidate)) {
        sentences.push(candidate)
      }
      start = end
      while (start < line.length && /\s/.test(line[start])) {
        start++
      }
      i = start
    } else {
      i = end
    }
  }

  if (start < line.length) {
    const tail = line.slice(start).trim()
    if (tail && SPEAKABLE_RE.test(tail)) {
      sentences.push(tail)
    }
  }

  return sentences
}

/**
 * Splits assistant text into speakable sentences for incremental TTS playback,
 * stripping fenced code blocks, URLs, and markdown noise.
 */
export function splitSpeechSentences(text: string): string[] {
  const cleaned = stripSpeechMarkdown(text)
  const sentences: string[] = []
  for (const paragraph of cleaned.split(/\n+/)) {
    sentences.push(...splitParagraphIntoSentences(paragraph))
  }
  return sentences
}
