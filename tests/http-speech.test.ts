import test from 'node:test'
import assert from 'node:assert/strict'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  DEFAULT_OPENAI_SPEECH_BASE_URL,
  DEFAULT_STT_MODEL,
  DEFAULT_TTS_MODEL,
  DEFAULT_TTS_VOICE,
  HttpSpeechError,
  SpeechConfigError,
  resolveHttpSttConfig,
  resolveHttpTtsConfig,
  splitSpeechSentences,
  synthesizeHttpSpeech,
  transcribeHttpSpeech,
  validateSpeechBaseURL,
  type SpeechSettingsInput,
} from '../src/main/ai/http-speech'

interface MockServerHandle {
  baseURL: string
  close: () => Promise<void>
}

async function startMockServer(
  handler: http.RequestListener,
): Promise<MockServerHandle> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address() as AddressInfo
  return {
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.()
        server.close((err) => {
          if (err) reject(err)
          else resolve()
        })
      }),
  }
}

async function readIncomingBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array))
  }
  return Buffer.concat(chunks)
}

void test('resolveHttpTtsConfig and resolveHttpSttConfig follow provider-specific fallbacks and explicit overrides', () => {
  const openaiBase: SpeechSettingsInput = {
    provider: 'openai',
    openaiApiKey: 'sk-openai',
    apiKey: 'sk-custom-ignored',
    baseURL: 'https://custom.example/v1',
  }

  assert.deepEqual(resolveHttpTtsConfig(openaiBase), {
    apiKey: 'sk-openai',
    baseURL: DEFAULT_OPENAI_SPEECH_BASE_URL,
    model: DEFAULT_TTS_MODEL,
    voice: DEFAULT_TTS_VOICE,
  })
  assert.deepEqual(resolveHttpSttConfig(openaiBase), {
    apiKey: 'sk-openai',
    baseURL: DEFAULT_OPENAI_SPEECH_BASE_URL,
    model: DEFAULT_STT_MODEL,
  })

  assert.deepEqual(
    resolveHttpTtsConfig({
      ...openaiBase,
      ttsEnabled: true,
      ttsApiKey: 'sk-tts-override',
      ttsBaseURL: 'https://tts.example/v1///',
      ttsModel: 'gpt-4o-mini-tts',
      ttsVoice: 'furina',
    }),
    {
      apiKey: 'sk-tts-override',
      baseURL: 'https://tts.example/v1',
      model: 'gpt-4o-mini-tts',
      voice: 'furina',
    },
  )
  assert.deepEqual(
    resolveHttpSttConfig({
      ...openaiBase,
      sttEnabled: true,
      sttApiKey: 'sk-stt-override',
      sttBaseURL: 'http://127.0.0.1:8080/v1/',
      sttModel: 'gpt-4o-mini-transcribe',
    }),
    {
      apiKey: 'sk-stt-override',
      baseURL: 'http://127.0.0.1:8080/v1',
      model: 'gpt-4o-mini-transcribe',
    },
  )

  // OpenAI provider without openaiApiKey must NOT fall back to custom apiKey
  assert.equal(
    resolveHttpTtsConfig({
      provider: 'openai',
      openaiApiKey: '',
      apiKey: 'sk-custom-must-not-leak',
      baseURL: 'https://custom.example/v1',
    }),
    null,
  )
  assert.equal(
    resolveHttpSttConfig({
      provider: 'openai',
      openaiApiKey: '',
      apiKey: 'sk-custom-must-not-leak',
      baseURL: 'https://custom.example/v1',
    }),
    null,
  )

  // Custom provider falls back to custom apiKey + baseURL
  assert.deepEqual(
    resolveHttpTtsConfig({
      provider: 'custom',
      apiKey: 'sk-custom',
      baseURL: 'https://custom.example/v1/',
    }),
    {
      apiKey: 'sk-custom',
      baseURL: 'https://custom.example/v1',
      model: DEFAULT_TTS_MODEL,
      voice: DEFAULT_TTS_VOICE,
    },
  )
  assert.equal(
    resolveHttpSttConfig({
      provider: 'custom',
      apiKey: 'sk-custom',
      baseURL: '',
    }),
    null,
  )

  // Disabled flags return null unless ignoreDisabled is requested
  assert.equal(
    resolveHttpTtsConfig({ ...openaiBase, ttsEnabled: false }),
    null,
  )
  assert.equal(
    resolveHttpSttConfig({ ...openaiBase, sttEnabled: false }),
    null,
  )
  assert.notEqual(
    resolveHttpTtsConfig(
      { ...openaiBase, ttsEnabled: false },
      { ignoreDisabled: true },
    ),
    null,
  )
  assert.notEqual(
    resolveHttpSttConfig(
      { ...openaiBase, sttEnabled: false },
      { ignoreDisabled: true },
    ),
    null,
  )

  // Anthropic / Google never silently fall back to custom/openai keys
  for (const provider of ['anthropic', 'google'] as const) {
    const baseSettings: SpeechSettingsInput = {
      provider,
      openaiApiKey: 'sk-openai',
      apiKey: 'sk-custom',
      baseURL: 'https://custom.example/v1',
    }
    assert.equal(resolveHttpTtsConfig(baseSettings), null)
    assert.equal(resolveHttpSttConfig(baseSettings), null)
    assert.equal(
      resolveHttpTtsConfig({ ...baseSettings, ttsApiKey: 'sk-tts', ttsBaseURL: '' }),
      null,
    )
    assert.equal(
      resolveHttpSttConfig({ ...baseSettings, sttApiKey: '', sttBaseURL: 'https://stt.example/v1' }),
      null,
    )
    assert.deepEqual(
      resolveHttpTtsConfig({
        ...baseSettings,
        ttsApiKey: 'sk-tts',
        ttsBaseURL: 'https://tts.example/v1',
      }),
      {
        apiKey: 'sk-tts',
        baseURL: 'https://tts.example/v1',
        model: DEFAULT_TTS_MODEL,
        voice: DEFAULT_TTS_VOICE,
      },
    )
    assert.deepEqual(
      resolveHttpSttConfig({
        ...baseSettings,
        sttApiKey: 'sk-stt',
        sttBaseURL: 'https://stt.example/v1',
      }),
      {
        apiKey: 'sk-stt',
        baseURL: 'https://stt.example/v1',
        model: DEFAULT_STT_MODEL,
      },
    )
  }
})

void test('validateSpeechBaseURL rejects invalid protocols, credentials, and malformed URLs', () => {
  assert.equal(
    validateSpeechBaseURL('https://api.openai.com/v1/'),
    'https://api.openai.com/v1',
  )
  assert.equal(
    validateSpeechBaseURL('http://127.0.0.1:9000'),
    'http://127.0.0.1:9000',
  )

  const invalidUrls = [
    '',
    '   ',
    'not-a-url',
    'file:///etc/passwd',
    'ftp://speech.example/v1',
    'javascript:alert(1)',
    'https://user:secret@speech.example/v1',
    'https://user@speech.example/v1',
    'https://:secret@speech.example/v1',
    'https://speech.example/v1?api_key=leak',
    'https://speech.example/v1#fragment',
  ]

  for (const invalid of invalidUrls) {
    assert.throws(
      () => validateSpeechBaseURL(invalid),
      (error: unknown) =>
        error instanceof SpeechConfigError &&
        error.code === 'INVALID_SPEECH_ENDPOINT',
      invalid,
    )
    assert.equal(
      resolveHttpTtsConfig({
        provider: 'anthropic',
        ttsApiKey: 'sk-tts',
        ttsBaseURL: invalid,
      }),
      null,
      invalid,
    )
    assert.equal(
      resolveHttpSttConfig({
        provider: 'google',
        sttApiKey: 'sk-stt',
        sttBaseURL: invalid,
      }),
      null,
      invalid,
    )
  }
})

void test('synthesizeHttpSpeech sends OpenAI-compatible JSON request and returns audio bytes', async (t) => {
  const expectedAudio = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x01, 0x02])
  let capturedPath = ''
  let capturedAuth = ''
  let capturedContentType = ''
  let capturedBody: Record<string, unknown> = {}

  const server = await startMockServer((req, res) => {
    void (async () => {
      capturedPath = req.url ?? ''
      capturedAuth = req.headers.authorization ?? ''
      capturedContentType = req.headers['content-type'] ?? ''
      const raw = await readIncomingBody(req)
      capturedBody = JSON.parse(raw.toString('utf8')) as Record<string, unknown>

      res.writeHead(200, {
        'content-type': 'audio/mpeg; charset=binary',
        'content-length': String(expectedAudio.byteLength),
      })
      res.end(expectedAudio)
    })()
  })
  t.after(() => server.close())

  const result = await synthesizeHttpSpeech({
    text: '你好，旅行者！',
    config: {
      apiKey: 'sk-secret-tts',
      baseURL: server.baseURL,
      model: 'tts-1',
      voice: 'nova',
    },
  })

  assert.equal(capturedPath, '/v1/audio/speech')
  assert.equal(capturedAuth, 'Bearer sk-secret-tts')
  assert.match(capturedContentType, /^application\/json/i)
  assert.deepEqual(capturedBody, {
    model: 'tts-1',
    voice: 'nova',
    input: '你好，旅行者！',
    response_format: 'mp3',
  })
  assert.equal(result.mimeType, 'audio/mpeg')
  assert.deepEqual(Buffer.from(result.audio), expectedAudio)
})

void test('synthesizeHttpSpeech maps 401/403 to INVALID_KEY and sanitizes provider error bodies', async (t) => {
  const rawLeak = 'RAW_PROVIDER_SECRET_STACK_TRACE_DO_NOT_EXPOSE'
  let nextStatus = 401

  const server = await startMockServer((_req, res) => {
    res.writeHead(nextStatus, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: rawLeak } }))
  })
  t.after(() => server.close())

  const config = {
    apiKey: 'sk-bad',
    baseURL: server.baseURL,
    model: 'tts-1',
    voice: 'alloy',
  }

  for (const status of [401, 403]) {
    nextStatus = status
    await assert.rejects(
      synthesizeHttpSpeech({ text: 'hello', config }),
      (error: unknown) => {
        assert.ok(error instanceof HttpSpeechError)
        assert.equal(error.code, 'INVALID_KEY')
        assert.equal(error.status, status)
        assert.equal(error.message.includes(rawLeak), false)
        return true
      },
    )
  }

  nextStatus = 500
  await assert.rejects(
    synthesizeHttpSpeech({ text: 'hello', config }),
    (error: unknown) => {
      assert.ok(error instanceof HttpSpeechError)
      assert.equal(error.code, 'ENDPOINT_ERROR')
      assert.equal(error.status, 500)
      assert.equal(error.message.includes(rawLeak), false)
      return true
    },
  )

  nextStatus = 200
  await assert.rejects(
    synthesizeHttpSpeech({ text: 'hello', config }),
    (error: unknown) => {
      assert.ok(error instanceof HttpSpeechError)
      assert.equal(error.code, 'ENDPOINT_ERROR')
      assert.equal(error.message.includes(rawLeak), false)
      return true
    },
  )
})

void test('synthesizeHttpSpeech rejects oversized responses both via Content-Length and streaming', async (t) => {
  let mode: 'content-length' | 'chunked' = 'content-length'

  const server = await startMockServer((_req, res) => {
    if (mode === 'content-length') {
      const payload = Buffer.alloc(128, 0xaa)
      res.writeHead(200, {
        'content-type': 'audio/mpeg',
        'content-length': String(payload.byteLength),
      })
      res.end(payload)
      return
    }

    res.writeHead(200, { 'content-type': 'audio/mpeg' })
    res.write(Buffer.alloc(40, 0x01))
    res.write(Buffer.alloc(40, 0x02))
    res.end(Buffer.alloc(40, 0x03))
  })
  t.after(() => server.close())

  const config = {
    apiKey: 'sk-ok',
    baseURL: server.baseURL,
    model: 'tts-1',
    voice: 'alloy',
  }

  mode = 'content-length'
  await assert.rejects(
    synthesizeHttpSpeech({ text: 'too large', config, maxBytes: 64 }),
    (error: unknown) =>
      error instanceof HttpSpeechError && error.code === 'RESPONSE_TOO_LARGE',
  )

  mode = 'chunked'
  await assert.rejects(
    synthesizeHttpSpeech({ text: 'too large stream', config, maxBytes: 64 }),
    (error: unknown) =>
      error instanceof HttpSpeechError && error.code === 'RESPONSE_TOO_LARGE',
  )
})

void test('synthesizeHttpSpeech respects caller abort signal and request timeout', async (t) => {
  let requestArrived!: () => void
  const arrived = new Promise<void>((resolve) => {
    requestArrived = resolve
  })

  const server = await startMockServer((_req, res) => {
    requestArrived()
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'audio/mpeg' })
        res.end(Buffer.from([1, 2, 3]))
      }
    }, 5_000)
    res.on('close', () => clearTimeout(timer))
  })
  t.after(() => server.close())

  const config = {
    apiKey: 'sk-ok',
    baseURL: server.baseURL,
    model: 'tts-1',
    voice: 'alloy',
  }

  // Caller aborts in-flight request
  const controller = new AbortController()
  const inflight = synthesizeHttpSpeech({
    text: 'wait for abort',
    config,
    signal: controller.signal,
    timeoutMs: 5_000,
  })
  await arrived
  controller.abort()

  await assert.rejects(
    inflight,
    (error: unknown) =>
      error instanceof HttpSpeechError && error.code === 'ABORTED',
  )

  // Timeout triggers TIMEOUT error
  await assert.rejects(
    synthesizeHttpSpeech({
      text: 'wait for timeout',
      config,
      timeoutMs: 40,
    }),
    (error: unknown) =>
      error instanceof HttpSpeechError && error.code === 'TIMEOUT',
  )
})

void test('transcribeHttpSpeech uploads multipart form-data and parses JSON or plain text responses', async (t) => {
  const sampleAudio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x86, 0x81, 0x01])
  let mode: 'json' | 'plain' | 'malformed-json' | 'error-401' | 'error-403' | 'error-502' = 'json'
  let capturedPath = ''
  let capturedAuth = ''
  let capturedContentType = ''
  let capturedRawBody: Buffer = Buffer.alloc(0)

  const server = await startMockServer((req, res) => {
    void (async () => {
      capturedPath = req.url ?? ''
      capturedAuth = req.headers.authorization ?? ''
      capturedContentType = req.headers['content-type'] ?? ''
      capturedRawBody = await readIncomingBody(req)

      if (mode === 'json') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ text: '  你好，今天天气不错。  ' }))
      } else if (mode === 'plain') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('  Hello Furina! \n')
      } else if (mode === 'malformed-json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ unexpected: 'RAW_SENSITIVE_DETAIL' }))
      } else if (mode === 'error-401' || mode === 'error-403') {
        const status = mode === 'error-401' ? 401 : 403
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'RAW_AUTH_SECRET_FAILURE' }))
      } else {
        res.writeHead(502, { 'content-type': 'text/plain' })
        res.end('UPSTREAM_SECRET_HTML_TRACE')
      }
    })()
  })
  t.after(() => server.close())

  const config = {
    apiKey: 'sk-stt-secret',
    baseURL: server.baseURL,
    model: 'whisper-1',
  }

  const jsonTranscript = await transcribeHttpSpeech({
    audio: sampleAudio,
    mimeType: 'audio/webm',
    filename: 'clip.webm',
    language: 'zh',
    config,
  })

  assert.equal(jsonTranscript, '你好，今天天气不错。')
  assert.equal(capturedPath, '/v1/audio/transcriptions')
  assert.equal(capturedAuth, 'Bearer sk-stt-secret')
  assert.match(capturedContentType, /^multipart\/form-data;\s*boundary=/i)
  const bodyAscii = capturedRawBody.toString('latin1')
  assert.match(bodyAscii, /name="file";\s*filename="clip\.webm"/)
  assert.match(bodyAscii, /content-type:\s*audio\/webm/i)
  assert.equal(capturedRawBody.includes(Buffer.from(sampleAudio)), true)
  assert.match(bodyAscii, /name="model"\r\n\r\nwhisper-1/)
  assert.match(bodyAscii, /name="language"\r\n\r\nzh/)

  mode = 'plain'
  const plainTranscript = await transcribeHttpSpeech({
    audio: sampleAudio,
    mimeType: 'audio/ogg',
    config,
  })
  assert.equal(plainTranscript, 'Hello Furina!')
  assert.match(
    capturedRawBody.toString('latin1'),
    /name="file";\s*filename="utterance\.ogg"/,
  )

  mode = 'malformed-json'
  await assert.rejects(
    transcribeHttpSpeech({ audio: sampleAudio, mimeType: 'audio/webm', config }),
    (error: unknown) => {
      assert.ok(error instanceof HttpSpeechError)
      assert.equal(error.code, 'ENDPOINT_ERROR')
      assert.equal(error.message.includes('RAW_SENSITIVE_DETAIL'), false)
      return true
    },
  )

  for (const [authMode, expectedStatus] of [
    ['error-401', 401],
    ['error-403', 403],
  ] as const) {
    mode = authMode
    await assert.rejects(
      transcribeHttpSpeech({ audio: sampleAudio, mimeType: 'audio/webm', config }),
      (error: unknown) => {
        assert.ok(error instanceof HttpSpeechError)
        assert.equal(error.code, 'INVALID_KEY')
        assert.equal(error.status, expectedStatus)
        assert.equal(error.message.includes('RAW_AUTH_SECRET_FAILURE'), false)
        return true
      },
    )
  }

  mode = 'error-502'
  await assert.rejects(
    transcribeHttpSpeech({ audio: sampleAudio, mimeType: 'audio/webm', config }),
    (error: unknown) => {
      assert.ok(error instanceof HttpSpeechError)
      assert.equal(error.code, 'ENDPOINT_ERROR')
      assert.equal(error.status, 502)
      assert.equal(error.message.includes('UPSTREAM_SECRET_HTML_TRACE'), false)
      return true
    },
  )
})

void test('transcribeHttpSpeech rejects oversized or empty audio before contacting the server', async (t) => {
  let requests = 0
  const server = await startMockServer((_req, res) => {
    requests++
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text: 'should not be called' }))
  })
  t.after(() => server.close())

  const config = {
    apiKey: 'sk-stt',
    baseURL: server.baseURL,
    model: 'whisper-1',
  }

  await assert.rejects(
    transcribeHttpSpeech({
      audio: new Uint8Array(256),
      mimeType: 'audio/webm',
      maxAudioBytes: 128,
      config,
    }),
    (error: unknown) =>
      error instanceof HttpSpeechError && error.code === 'AUDIO_TOO_LARGE',
  )

  await assert.rejects(
    transcribeHttpSpeech({
      audio: new Uint8Array(0),
      mimeType: 'audio/webm',
      config,
    }),
    (error: unknown) =>
      error instanceof HttpSpeechError && error.code === 'REQUEST_FAILED',
  )

  assert.equal(requests, 0)
})

void test('splitSpeechSentences strips fenced code blocks and URLs and splits Chinese and English sentences cleanly', () => {
  const input = [
    '好呀，我来帮你看这段代码！',
    '```ts',
    'const token = "do-not-read-aloud"',
    'console.log(token)',
    '```',
    '她说：“这样就能运行了！”然后笑了。',
    '',
    'Check [the guide](https://example.com/docs/v1) or https://api.openai.com/v1/audio for v1.2 details. Ready to try? Let us go!',
  ].join('\n')

  assert.deepEqual(splitSpeechSentences(input), [
    '好呀，我来帮你看这段代码！',
    '她说：“这样就能运行了！”',
    '然后笑了。',
    'Check the guide or for v1.2 details.',
    'Ready to try?',
    'Let us go!',
  ])

  // Unclosed trailing code fence (streaming) and code-only messages
  assert.deepEqual(
    splitSpeechSentences('先看看输出：\n```python\nprint("secret")\n'),
    ['先看看输出：'],
  )
  assert.deepEqual(
    splitSpeechSentences('```json\n{"a": 1}\n```'),
    [],
  )

  // Bare URL right before sentence punctuation, images, and decimals/filenames
  assert.deepEqual(
    splitSpeechSentences(
      '请参考 https://example.com/manual。![preview](https://example.com/img.png) 版本是 v2.3.1，文件是 `http-speech.ts`！',
    ),
    [
      '请参考。',
      '版本是 v2.3.1，文件是 http-speech.ts！',
    ],
  )
})
