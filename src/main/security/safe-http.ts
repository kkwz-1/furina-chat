import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import * as http from 'node:http'
import * as https from 'node:https'
import { Readable } from 'node:stream'
import {
  createBrotliDecompress,
  createGunzip,
  createInflate,
} from 'node:zlib'

export type SafeHttpErrorCode =
  | 'INVALID_URL'
  | 'UNSUPPORTED_PROTOCOL'
  | 'CREDENTIALS_FORBIDDEN'
  | 'BLOCKED_ADDRESS'
  | 'DNS_FAILURE'
  | 'NETWORK_FAILURE'
  | 'REDIRECT_LIMIT'
  | 'UNSUPPORTED_CONTENT_TYPE'
  | 'UNSUPPORTED_CONTENT_ENCODING'
  | 'RESPONSE_TOO_LARGE'
  | 'TIMEOUT'
  | 'ABORTED'

export class SafeHttpError extends Error {
  constructor(
    public readonly code: SafeHttpErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'SafeHttpError'
  }
}

export interface ResolvedAddress {
  address: string
  family: 4 | 6
}

export type SafeHttpResolver = (
  hostname: string,
  signal: AbortSignal,
) => Promise<readonly ResolvedAddress[]>

export interface SafeHttpTransportRequest {
  url: URL
  address: ResolvedAddress
  signal: AbortSignal
  headers: Readonly<Record<string, string>>
}

export interface SafeHttpTransportResponse {
  status: number
  headers: Readonly<Record<string, string>>
  body: AsyncIterable<Uint8Array>
  dispose?: () => void
}

export type SafeHttpTransport = (
  request: SafeHttpTransportRequest,
) => Promise<SafeHttpTransportResponse>

export interface SafeFetchOptions {
  signal?: AbortSignal
  resolver?: SafeHttpResolver
  transport?: SafeHttpTransport
  timeoutMs?: number
  maxRedirects?: number
  maxBytes?: number
}

export interface SafeTextResponse {
  url: string
  status: number
  headers: Readonly<Record<string, string>>
  text: string
}

/**
 * Fetches an HTML document while keeping all address validation behind one
 * interface. Resolver and transport adapters are injectable so callers and
 * tests cross the same seam.
 */
export async function safeFetchText(
  input: string,
  options: SafeFetchOptions = {},
): Promise<SafeTextResponse> {
  const operation = createOperationSignal(
    options.signal,
    options.timeoutMs ?? 8_000,
  )
  try {
    let url = parseUrl(input)
    const maxRedirects = options.maxRedirects ?? 3

    for (let redirects = 0; ; redirects++) {
      const hostname = normalizeHostname(url.hostname)
      const addresses = await resolveAndValidate(
        hostname,
        options.resolver ?? defaultResolver,
        operation.signal,
      )
      const response = await awaitWithSignal(
        (options.transport ?? nodeHttpTransport)({
          url,
          address: addresses[0],
          signal: operation.signal,
          headers: DEFAULT_HEADERS,
        }),
        operation.signal,
      )

      if (isRedirect(response.status) && response.headers.location) {
        response.dispose?.()
        if (redirects >= maxRedirects) {
          throw new SafeHttpError(
            'REDIRECT_LIMIT',
            'The redirect limit was exceeded',
          )
        }
        url = parseUrl(new URL(response.headers.location, url).href)
        continue
      }

      const contentType = response.headers['content-type']
        ?.split(';', 1)[0]
        .trim()
        .toLowerCase()
      if (contentType !== 'text/html') {
        response.dispose?.()
        throw new SafeHttpError(
          'UNSUPPORTED_CONTENT_TYPE',
          'The response is not an HTML document',
        )
      }

      const text = await readBody(
        response.body,
        response.headers['content-encoding'],
        options.maxBytes ?? 2 * 1024 * 1024,
        operation.signal,
        response.dispose,
      )
      return {
        url: url.href,
        status: response.status,
        headers: response.headers,
        text,
      }
    }
  } catch (error) {
    if (operation.signal.aborted) {
      const reason: unknown = operation.signal.reason
      if (reason instanceof SafeHttpError) throw reason
      throw new SafeHttpError('ABORTED', 'The request was cancelled', {
        cause: error,
      })
    }
    if (error instanceof SafeHttpError) throw error
    throw new SafeHttpError('NETWORK_FAILURE', 'The request failed', {
      cause: error,
    })
  } finally {
    operation.cleanup()
  }
}

function createOperationSignal(
  rootSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup(): void } {
  const controller = new AbortController()
  const abortFromRoot = () => {
    controller.abort(
      new SafeHttpError('ABORTED', 'The request was cancelled', {
        cause: rootSignal?.reason,
      }),
    )
  }
  if (rootSignal?.aborted) {
    abortFromRoot()
  } else {
    rootSignal?.addEventListener('abort', abortFromRoot, { once: true })
  }

  const timer = setTimeout(() => {
    controller.abort(
      new SafeHttpError('TIMEOUT', 'The request timed out'),
    )
  }, Math.max(1, timeoutMs))
  timer.unref?.()

  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer)
      rootSignal?.removeEventListener('abort', abortFromRoot)
    },
  }
}

async function readBody(
  body: AsyncIterable<Uint8Array>,
  contentEncoding: string | undefined,
  maxBytes: number,
  signal: AbortSignal,
  dispose?: () => void,
): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  let iterator: AsyncIterator<Uint8Array> | undefined
  try {
    iterator = decodeBody(body, contentEncoding)[Symbol.asyncIterator]()
    for (;;) {
      const next = await awaitWithSignal(
        Promise.resolve(iterator.next()),
        signal,
      )
      if (next.done) break
      const chunk = next.value
      size += chunk.byteLength
      if (size > maxBytes) {
        throw new SafeHttpError(
          'RESPONSE_TOO_LARGE',
          'The response exceeded the allowed size',
        )
      }
      chunks.push(Buffer.from(chunk))
    }
    return Buffer.concat(chunks).toString('utf8')
  } catch (error) {
    dispose?.()
    await Promise.resolve(iterator?.return?.()).catch(() => undefined)
    throw error
  }
}

const DEFAULT_HEADERS: Readonly<Record<string, string>> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
  Accept: 'text/html',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'Accept-Encoding': 'gzip, deflate, br',
}

async function nodeHttpTransport(
  request: SafeHttpTransportRequest,
): Promise<SafeHttpTransportResponse> {
  const { url, address, signal } = request
  const client = url.protocol === 'https:' ? https : http
  return new Promise<SafeHttpTransportResponse>((resolve, reject) => {
    const req = client.request(
      {
        protocol: url.protocol,
        hostname: address.address,
        family: address.family,
        port: url.port || undefined,
        method: 'GET',
        path: `${url.pathname}${url.search}`,
        headers: {
          ...request.headers,
          Host: url.host,
        },
        servername:
          url.protocol === 'https:'
            ? normalizeHostname(url.hostname)
            : undefined,
        signal,
        agent: false,
      },
      (response) => {
        const headers: Record<string, string> = {}
        for (const [name, value] of Object.entries(response.headers)) {
          if (typeof value === 'string') headers[name.toLowerCase()] = value
          else if (Array.isArray(value)) {
            headers[name.toLowerCase()] = value.join(', ')
          }
        }
        resolve({
          status: response.statusCode ?? 0,
          headers,
          body: response,
          dispose: () => response.destroy(),
        })
      },
    )
    req.once('error', reject)
    req.end()
  })
}

function decodeBody(
  body: AsyncIterable<Uint8Array>,
  contentEncoding: string | undefined,
): AsyncIterable<Uint8Array> {
  const encoding = contentEncoding?.trim().toLowerCase() || 'identity'
  const readable = Readable.from(body)
  if (encoding === 'identity') return readable
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    return readable.pipe(createGunzip())
  }
  if (encoding === 'deflate') {
    return readable.pipe(createInflate())
  }
  if (encoding === 'br') {
    return readable.pipe(createBrotliDecompress())
  }
  readable.destroy()
  throw new SafeHttpError(
    'UNSUPPORTED_CONTENT_ENCODING',
    'The response uses an unsupported content encoding',
  )
}

function parseUrl(input: string): URL {
  let url: URL
  try {
    url = new URL(input)
  } catch (cause) {
    throw new SafeHttpError('INVALID_URL', 'Invalid URL', { cause })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SafeHttpError(
      'UNSUPPORTED_PROTOCOL',
      'Only HTTP and HTTPS URLs are allowed',
    )
  }
  if (url.username || url.password) {
    throw new SafeHttpError(
      'CREDENTIALS_FORBIDDEN',
      'URLs containing credentials are not allowed',
    )
  }
  return url
}

function isRedirect(status: number): boolean {
  return (
    status === 301 ||
    status === 302 ||
    status === 303 ||
    status === 307 ||
    status === 308
  )
}

async function defaultResolver(
  hostname: string,
  _signal: AbortSignal,
): Promise<readonly ResolvedAddress[]> {
  const results = await lookup(hostname, { all: true, verbatim: true })
  return results.map(({ address, family }) => ({
    address,
    family: family as 4 | 6,
  }))
}

async function resolveAndValidate(
  hostname: string,
  resolver: SafeHttpResolver,
  signal: AbortSignal,
): Promise<readonly ResolvedAddress[]> {
  const normalizedName = hostname.toLowerCase().replace(/\.+$/, '')
  if (
    normalizedName === 'localhost' ||
    normalizedName.endsWith('.localhost')
  ) {
    throw new SafeHttpError(
      'BLOCKED_ADDRESS',
      'The target address is not publicly routable',
    )
  }

  const literalFamily = isIP(hostname)
  let addresses: readonly ResolvedAddress[]
  try {
    addresses =
      literalFamily === 0
        ? await awaitWithSignal(resolver(hostname, signal), signal)
        : [{ address: hostname, family: literalFamily as 4 | 6 }]
  } catch (error) {
    if (signal.aborted || error instanceof SafeHttpError) throw error
    throw new SafeHttpError('DNS_FAILURE', 'The hostname could not be resolved', {
      cause: error,
    })
  }

  if (
    addresses.length === 0 ||
    addresses.some(
      ({ address, family }) =>
        isIP(address) !== family || !isPublicAddress(address),
    )
  ) {
    throw new SafeHttpError(
      'BLOCKED_ADDRESS',
      'The target address is not publicly routable',
    )
  }
  return addresses
}

function awaitWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      reject(abortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(toError(error, 'The operation failed'))
      },
    )
  })
}

function abortReason(signal: AbortSignal): Error {
  return toError(signal.reason, 'The operation was cancelled')
}

function toError(reason: unknown, fallbackMessage: string): Error {
  return reason instanceof Error ? reason : new Error(fallbackMessage)
}

function normalizeHostname(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname
}

function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const value = ipv4ToNumber(address)
    return !BLOCKED_IPV4_RANGES.some(([base, prefix]) =>
      inIpv4Range(value, base, prefix),
    )
  }
  if (isIP(address) === 6) {
    const value = ipv6ToBigInt(address)
    if (value === null) return false
    // Currently allocated globally routable unicast space.
    if (!inIpv6Range(value, '2000::', 3)) return false
    return !BLOCKED_IPV6_RANGES.some(([base, prefix]) =>
      inIpv6Range(value, base, prefix),
    )
  }
  return false
}

const BLOCKED_IPV4_RANGES: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

const BLOCKED_IPV6_RANGES: ReadonlyArray<readonly [string, number]> = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
]

function ipv4ToNumber(address: string): number {
  return address
    .split('.')
    .map(Number)
    .reduce((value, octet) => (value * 256 + octet) >>> 0, 0)
}

function inIpv4Range(
  value: number,
  baseAddress: string,
  prefix: number,
): boolean {
  const base = ipv4ToNumber(baseAddress)
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  return (value & mask) === (base & mask)
}

function inIpv6Range(
  value: bigint,
  baseAddress: string,
  prefix: number,
): boolean {
  const base = ipv6ToBigInt(baseAddress)
  if (base === null) return false
  const shift = BigInt(128 - prefix)
  return value >> shift === base >> shift
}

function ipv6ToBigInt(address: string): bigint | null {
  let source = address.toLowerCase()
  const zoneIndex = source.indexOf('%')
  if (zoneIndex !== -1) source = source.slice(0, zoneIndex)

  if (source.includes('.')) {
    const lastColon = source.lastIndexOf(':')
    const ipv4 = source.slice(lastColon + 1)
    if (isIP(ipv4) !== 4) return null
    const value = ipv4ToNumber(ipv4)
    source =
      source.slice(0, lastColon + 1) +
      `${((value >>> 16) & 0xffff).toString(16)}:${(value & 0xffff).toString(16)}`
  }

  const halves = source.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - left.length - right.length
  if (
    missing < 0 ||
    (halves.length === 1 && missing !== 0) ||
    (halves.length === 2 && missing < 1)
  ) {
    return null
  }

  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => '0'),
    ...right,
  ]
  if (
    groups.length !== 8 ||
    groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))
  ) {
    return null
  }

  return groups.reduce(
    (value, group) => (value << 16n) | BigInt(`0x${group}`),
    0n,
  )
}
