import test from 'node:test'
import assert from 'node:assert/strict'
import { createAudioRunQueue } from '../src/renderer/hooks/audioRunQueue'

void test('audio queue replaces an old run and ignores a late reset from that run', () => {
  const queue = createAudioRunQueue()
  const oldAudio = new Uint8Array([1])
  const newAudio = new Uint8Array([2])

  queue.enqueue({ runId: 'run-old', audioData: oldAudio })
  queue.enqueue({ runId: 'run-new', audioData: newAudio })

  assert.equal(queue.size(), 1)
  assert.equal(queue.activeRunId(), 'run-new')
  assert.equal(queue.reset({ runId: 'run-old' }), false)

  const next = queue.take()
  assert.equal(next?.runId, 'run-new')
  assert.equal(next?.audioData, newAudio)
  assert.equal(queue.isCurrent(next), true)
})

void test('reset invalidates already taken audio so asynchronous decoding cannot revive it', () => {
  const queue = createAudioRunQueue()
  queue.enqueue({ runId: 'run-1', audioData: new Uint8Array([1, 2, 3]) })
  const inFlight = queue.take()
  assert.ok(inFlight)

  assert.equal(queue.reset({ runId: 'run-1' }), true)
  assert.equal(queue.isCurrent(inFlight), false)
  assert.equal(queue.size(), 0)
  assert.equal(queue.activeRunId(), null)
})
