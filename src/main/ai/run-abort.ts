export interface RunAbortScope {
  readonly signal: AbortSignal
  race<T>(operation: PromiseLike<T>): Promise<T>
  throwIfAborted(): void
  dispose(): void
}

export interface RunSerialLease {
  readonly epoch: number
  isCurrent(): boolean
  assertCurrent(): void
}

export interface RunSerialQueue {
  run<T>(
    signal: AbortSignal,
    operation: (lease: RunSerialLease) => Promise<T>,
  ): Promise<T>
}

function timeoutError(): Error {
  const error = new Error('TTS operation timed out')
  error.name = 'TimeoutError'
  return error
}

export function createRunAbortScope(
  rootSignal: AbortSignal | undefined,
  timeoutMs: number,
): RunAbortScope {
  const controller = new AbortController()
  const abortFromRoot = () => {
    controller.abort(
      rootSignal?.reason
      ?? new DOMException('cancelled', 'AbortError'),
    )
  }

  if (rootSignal?.aborted) abortFromRoot()
  else rootSignal?.addEventListener('abort', abortFromRoot, { once: true })

  const timer = setTimeout(
    () => controller.abort(timeoutError()),
    timeoutMs,
  )
  const throwIfAborted = () => {
    if (!controller.signal.aborted) return
    throw (
      controller.signal.reason
      ?? new DOMException('cancelled', 'AbortError')
    )
  }

  return {
    signal: controller.signal,
    async race<T>(operation: PromiseLike<T>): Promise<T> {
      const task = Promise.resolve(operation)
      if (controller.signal.aborted) {
        void task.catch(() => undefined)
        throwIfAborted()
      }
      let rejectAborted!: () => void
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectAborted = () => reject(cancellationReason(controller.signal))
        controller.signal.addEventListener('abort', rejectAborted, {
          once: true,
        })
      })
      try {
        const result = await Promise.race([
          task,
          aborted,
        ])
        throwIfAborted()
        return result
      } finally {
        controller.signal.removeEventListener('abort', rejectAborted)
      }
    },
    throwIfAborted,
    dispose() {
      clearTimeout(timer)
      rootSignal?.removeEventListener('abort', abortFromRoot)
    },
  }
}

function cancellationReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  return new DOMException(
    typeof reason === 'string' ? reason : 'cancelled',
    'AbortError',
  )
}

async function waitForRun<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw cancellationReason(signal)
  let rejectAborted!: () => void
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = () => reject(cancellationReason(signal))
    signal.addEventListener('abort', rejectAborted, { once: true })
  })
  try {
    const result = await Promise.race([work, aborted])
    if (signal.aborted) throw cancellationReason(signal)
    return result
  } finally {
    signal.removeEventListener('abort', rejectAborted)
  }
}

export function createRunSerialQueue(): RunSerialQueue {
  let currentEpoch = 0
  let tail: Promise<void> = Promise.resolve()

  return {
    run<T>(
      signal: AbortSignal,
      operation: (lease: RunSerialLease) => Promise<T>,
    ): Promise<T> {
      if (signal.aborted) {
        return Promise.reject(cancellationReason(signal))
      }

      const epoch = ++currentEpoch
      const lease: RunSerialLease = {
        epoch,
        isCurrent: () =>
          epoch === currentEpoch && !signal.aborted,
        assertCurrent() {
          if (this.isCurrent()) return
          throw signal.aborted
            ? cancellationReason(signal)
            : new DOMException('superseded', 'AbortError')
        },
      }

      const work = tail.then(async () => {
        lease.assertCurrent()
        return operation(lease)
      })
      tail = work.then(
        () => undefined,
        () => undefined,
      )
      return waitForRun(work, signal)
    },
  }
}

export function fetchConfiguration(
  input: string | URL | Request,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  return fetchImpl(input, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  })
}

export function invalidateCacheOnRunAbort(
  signal: AbortSignal,
  invalidate: () => void,
): () => void {
  if (signal.aborted) {
    invalidate()
    return () => {}
  }
  signal.addEventListener('abort', invalidate, { once: true })
  return () => signal.removeEventListener('abort', invalidate)
}
