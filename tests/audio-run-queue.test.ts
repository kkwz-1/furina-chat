import test from 'node:test'
import assert from 'node:assert/strict'
import { createAudioRunQueue } from '../src/renderer/hooks/audioRunQueue'

void test('audio queue replaces an old run and ignores a late reset from that run', () => {
  const queue = createAudioRunQueue()
  const oldAudio = new Uint8Array([1])
  const newAudio = new Uint8Array([2])

  queue.enqueue(packet('run-old', 0, oldAudio))
  queue.enqueue(packet('run-new', 0, newAudio))

  assert.equal(queue.size(), 1)
  assert.equal(queue.activeRunId(), 'run-new')
  assert.equal(queue.reset({ runId: 'run-old' }), false)

  const next = queue.take()
  assert.equal(next?.runId, 'run-new')
  assert.equal(next?.data, newAudio)
  assert.equal(queue.isCurrent(next), true)
})

void test('reset invalidates already taken audio so asynchronous decoding cannot revive it', () => {
  const queue = createAudioRunQueue()
  queue.enqueue(packet('run-1', 0, new Uint8Array([1, 2, 3])))
  const inFlight = queue.take()
  assert.ok(inFlight)

  assert.equal(queue.reset({ runId: 'run-1' }), true)
  assert.equal(queue.isCurrent(inFlight), false)
  assert.equal(queue.size(), 0)
  assert.equal(queue.activeRunId(), null)
})

void test('audio queue drops duplicate and out-of-order packets', () => {
  const queue = createAudioRunQueue()
  queue.enqueue(packet('run-1', 1, new Uint8Array([1])))
  queue.enqueue(packet('run-1', 1, new Uint8Array([2])))
  queue.enqueue(packet('run-1', 0, new Uint8Array([3])))
  queue.enqueue(packet('run-1', 2, new Uint8Array([4])))

  assert.equal(queue.size(), 2)
  assert.equal(queue.take()?.sequence, 1)
  assert.equal(queue.take()?.sequence, 2)
})

function packet(
  runId: string,
  sequence: number,
  data: Uint8Array,
) {
  return {
    runId,
    sequence,
    format: 'wav' as const,
    sampleRate: 32_000,
    channels: 1 as const,
    data,
  }
}
