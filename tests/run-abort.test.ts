import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createRunAbortScope,
  createRunSerialQueue,
  fetchConfiguration,
  invalidateCacheOnRunAbort,
} from '../src/main/ai/run-abort'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => {
    resolve = next
  })
  return { promise, resolve }
}

void test('run abort rejects promptly even when a TTS transport returns late', async () => {
  const root = new AbortController()
  const transport = deferred<string>()
  const scope = createRunAbortScope(root.signal, 60_000)

  const result = scope.race(transport.promise)
  root.abort(new DOMException('cancelled', 'AbortError'))

  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(scope.signal.aborted, true)

  transport.resolve('late response')
  scope.dispose()
})

void test('completed work is returned while the run remains live', async () => {
  const root = new AbortController()
  const scope = createRunAbortScope(root.signal, 60_000)

  assert.equal(await scope.race(Promise.resolve('audio')), 'audio')

  scope.dispose()
  assert.equal(root.signal.aborted, false)
})

void test('a new run waits for old configuration settlement and owns the cache epoch', async () => {
  const queue = createRunSerialQueue()
  const oldStarted = deferred<void>()
  const oldTransport = deferred<void>()
  const oldRun = new AbortController()
  const newRun = new AbortController()
  const starts: string[] = []
  const cacheWrites: string[] = []

  const oldResult = queue.run(oldRun.signal, async (lease) => {
    starts.push('old')
    oldStarted.resolve()
    await oldTransport.promise
    if (lease.isCurrent()) cacheWrites.push('old')
  })
  await oldStarted.promise
  oldRun.abort(new DOMException('cancelled', 'AbortError'))

  const newResult = queue.run(newRun.signal, (lease) => {
    starts.push('new')
    if (lease.isCurrent()) cacheWrites.push('new')
    return Promise.resolve()
  })

  await assert.rejects(oldResult, { name: 'AbortError' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(starts, ['old'])

  oldTransport.resolve()
  await newResult

  assert.deepEqual(starts, ['old', 'new'])
  assert.deepEqual(cacheWrites, ['new'])
})

void test('configuration transport has a timeout independent from the run signal', async () => {
  let transportSignal: AbortSignal | null = null
  const transport = (
    _input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    transportSignal = init?.signal as AbortSignal
    return new Promise((_resolve, reject) => {
      transportSignal?.addEventListener(
        'abort',
        () => {
          const reason: unknown = transportSignal?.reason
          reject(
            reason instanceof Error
              ? reason
              : new DOMException('cancelled', 'AbortError'),
          )
        },
        { once: true },
      )
    })
  }

  const keepEventLoopAlive = setTimeout(() => {}, 50)
  try {
    await assert.rejects(
      fetchConfiguration(
        'http://127.0.0.1/configure',
        {},
        5,
        transport,
      ),
      { name: 'TimeoutError' },
    )
  } finally {
    clearTimeout(keepEventLoopAlive)
  }
  assert.equal(
    (transportSignal as AbortSignal | null)?.aborted,
    true,
  )
})

void test('root cancellation invalidates configuration cache immediately', () => {
  const root = new AbortController()
  let cachedModel: string | null = 'model-a'
  const dispose = invalidateCacheOnRunAbort(
    root.signal,
    () => {
      cachedModel = null
    },
  )

  root.abort(new DOMException('cancelled', 'AbortError'))

  assert.equal(cachedModel, null)
  dispose()
})
