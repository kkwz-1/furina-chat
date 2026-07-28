import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import {
  SafeHttpError,
  safeFetchText,
  type SafeHttpTransport,
} from '../src/main/security/safe-http'

void test('safeFetchText rejects a private literal address before transport', async () => {
  let transportCalled = false
  const transport: SafeHttpTransport = () => {
    transportCalled = true
    return Promise.reject(new Error('transport must not be called'))
  }

  await assert.rejects(
    safeFetchText('http://192.168.1.20/admin', { transport }),
    (error: unknown) =>
      error instanceof SafeHttpError && error.code === 'BLOCKED_ADDRESS',
  )
  assert.equal(transportCalled, false)
})

void test('safeFetchText rejects a hostname when any DNS answer is non-public', async () => {
  let transportCalled = false
  const transport: SafeHttpTransport = () => {
    transportCalled = true
    return Promise.reject(new Error('transport must not be called'))
  }

  await assert.rejects(
    safeFetchText('https://example.test/page', {
      resolver: () => Promise.resolve([
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ]),
      transport,
    }),
    (error: unknown) =>
      error instanceof SafeHttpError && error.code === 'BLOCKED_ADDRESS',
  )
  assert.equal(transportCalled, false)
})

void test('safeFetchText resolves and validates every redirect target', async () => {
  const resolved: string[] = []
  let transportCalls = 0

  await assert.rejects(
    safeFetchText('https://public.test/start', {
      resolver: (hostname) => {
        resolved.push(hostname)
        return Promise.resolve(hostname === 'public.test'
          ? [{ address: '93.184.216.34', family: 4 }]
          : [{ address: '127.0.0.1', family: 4 }],
        )
      },
      transport: () => {
        transportCalls++
        return Promise.resolve({
          status: 302,
          headers: { location: 'http://internal.test/secret' },
          body: emptyBody(),
        })
      },
    }),
    (error: unknown) =>
      error instanceof SafeHttpError && error.code === 'BLOCKED_ADDRESS',
  )

  assert.deepEqual(resolved, ['public.test', 'internal.test'])
  assert.equal(transportCalls, 1)
})

void test('safeFetchText returns HTML from the validated pinned address', async () => {
  let pinnedAddress = ''
  const result = await safeFetchText('https://page.test/article', {
    resolver: () => Promise.resolve([
      { address: '93.184.216.34', family: 4 },
    ]),
    transport: ({ address }) => {
      pinnedAddress = address.address
      return Promise.resolve({
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: bodyOf('<html><body>hello</body></html>'),
      })
    },
  })

  assert.equal(pinnedAddress, '93.184.216.34')
  assert.equal(result.text, '<html><body>hello</body></html>')
})

void test('safeFetchText applies the byte limit after decompression', async () => {
  const compressed = gzipSync(Buffer.from('x'.repeat(128)))

  await assert.rejects(
    safeFetchText('https://page.test/large', {
      maxBytes: 64,
      resolver: () => Promise.resolve([
        { address: '93.184.216.34', family: 4 },
      ]),
      transport: () => Promise.resolve({
        status: 200,
        headers: {
          'content-type': 'text/html',
          'content-encoding': 'gzip',
        },
        body: bytesBody(compressed),
      }),
    }),
    (error: unknown) =>
      error instanceof SafeHttpError &&
      error.code === 'RESPONSE_TOO_LARGE',
  )
})

void test('safeFetchText propagates the root abort signal to in-flight work', async () => {
  const root = new AbortController()
  let transportStarted!: () => void
  const started = new Promise<void>((resolve) => {
    transportStarted = resolve
  })

  const request = safeFetchText('https://page.test/slow', {
    signal: root.signal,
    resolver: () => Promise.resolve([
      { address: '93.184.216.34', family: 4 },
    ]),
    transport: async ({ signal }) => {
      transportStarted()
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(
            signal.reason instanceof Error
              ? signal.reason
              : new Error('transport aborted'),
          ),
          { once: true },
        )
        setTimeout(() => reject(new Error('transport was not aborted')), 50)
      })
      throw new Error('unreachable')
    },
  })

  await started
  root.abort()

  await assert.rejects(
    request,
    (error: unknown) =>
      error instanceof SafeHttpError && error.code === 'ABORTED',
  )
})

void test('safeFetchText rejects reserved IPv4 and IPv6 network ranges', async () => {
  const blocked = [
    '0.0.0.1',
    '100.64.0.1',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '[fc00::1]',
    '[fe80::1]',
    '[2001:db8::1]',
    '[ff02::1]',
  ]

  for (const host of blocked) {
    await assert.rejects(
      safeFetchText(`http://${host}/`, {
        transport: () =>
          Promise.reject(new Error('transport must not be called')),
      }),
      (error: unknown) =>
        error instanceof SafeHttpError && error.code === 'BLOCKED_ADDRESS',
      host,
    )
  }
})

void test('safeFetchText aborts promptly even when the resolver returns late', async () => {
  const root = new AbortController()
  const request = safeFetchText('https://late-dns.test/', {
    signal: root.signal,
    resolver: async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return [{ address: '93.184.216.34', family: 4 }]
    },
    transport: () =>
      Promise.reject(new Error('transport must not be called')),
  })

  root.abort()
  const outcome = await Promise.race([
    request.then(
      () => 'resolved',
      (error: unknown) =>
        error instanceof SafeHttpError ? error.code : 'unexpected',
    ),
    new Promise<string>((resolve) =>
      setTimeout(() => resolve('still-pending'), 30),
    ),
  ])

  assert.equal(outcome, 'ABORTED')
})

void test('safeFetchText reports DNS failures without attempting transport', async () => {
  let transportCalled = false
  await assert.rejects(
    safeFetchText('https://missing.test/', {
      resolver: () =>
        Promise.reject(
          new Error('getaddrinfo ENOTFOUND secret-hostname'),
        ),
      transport: () => {
        transportCalled = true
        return Promise.reject(new Error('transport must not be called'))
      },
    }),
    (error: unknown) =>
      error instanceof SafeHttpError && error.code === 'DNS_FAILURE',
  )
  assert.equal(transportCalled, false)
})

void test('safeFetchText rejects credentials and non-HTTP protocols', async () => {
  for (const [url, code] of [
    ['https://user:password@example.test/', 'CREDENTIALS_FORBIDDEN'],
    ['file:///etc/passwd', 'UNSUPPORTED_PROTOCOL'],
  ] as const) {
    await assert.rejects(
      safeFetchText(url, {
        transport: () =>
          Promise.reject(new Error('transport must not be called')),
      }),
      (error: unknown) =>
        error instanceof SafeHttpError && error.code === code,
    )
  }
})

void test('safeFetchText follows at most three redirects', async () => {
  let calls = 0
  await assert.rejects(
    safeFetchText('https://redirect.test/0', {
      resolver: () => Promise.resolve([
        { address: '93.184.216.34', family: 4 },
      ]),
      transport: ({ url }) => {
        calls++
        const step = Number(url.pathname.slice(1))
        return Promise.resolve({
          status: 302,
          headers: { location: `/${step + 1}` },
          body: emptyBody(),
        })
      },
    }),
    (error: unknown) =>
      error instanceof SafeHttpError && error.code === 'REDIRECT_LIMIT',
  )
  assert.equal(calls, 4)
})

void test('safeFetchText rejects a successful non-HTML response', async () => {
  await assert.rejects(
    safeFetchText('https://page.test/data.json', {
      resolver: () => Promise.resolve([
        { address: '93.184.216.34', family: 4 },
      ]),
      transport: () => Promise.resolve({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: bodyOf('{}'),
      }),
    }),
    (error: unknown) =>
      error instanceof SafeHttpError &&
      error.code === 'UNSUPPORTED_CONTENT_TYPE',
  )
})

void test('safeFetchText explicitly rejects application/xhtml+xml', async () => {
  await assert.rejects(
    safeFetchText('https://page.test/document.xhtml', {
      resolver: () => Promise.resolve([
        { address: '93.184.216.34', family: 4 },
      ]),
      transport: () => Promise.resolve({
        status: 200,
        headers: { 'content-type': 'application/xhtml+xml; charset=utf-8' },
        body: bodyOf('<html xmlns="http://www.w3.org/1999/xhtml"/>'),
      }),
    }),
    (error: unknown) =>
      error instanceof SafeHttpError
      && error.code === 'UNSUPPORTED_CONTENT_TYPE',
  )
})

void test('safeFetchText rejects non-HTML bodies for non-success responses too', async () => {
  await assert.rejects(
    safeFetchText('https://page.test/not-found', {
      resolver: () => Promise.resolve([
        { address: '93.184.216.34', family: 4 },
      ]),
      transport: () => Promise.resolve({
        status: 404,
        headers: { 'content-type': 'application/octet-stream' },
        body: bodyOf('binary error payload'),
      }),
    }),
    (error: unknown) =>
      error instanceof SafeHttpError
      && error.code === 'UNSUPPORTED_CONTENT_TYPE',
  )
})

function emptyBody(): AsyncIterable<Uint8Array> {
  return bytesBody(new Uint8Array())
}

function bodyOf(text: string): AsyncIterable<Uint8Array> {
  return bytesBody(Buffer.from(text))
}

function bytesBody(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  return Readable.from([bytes])
}
