import test from 'node:test'
import assert from 'node:assert/strict'
import {
  configureSingleInstance,
} from '../src/main/windows/single-instance'

class FakeApp {
  quitCount = 0
  listener: (() => void) | null = null

  constructor(private readonly acquired: boolean) {}

  requestSingleInstanceLock(): boolean {
    return this.acquired
  }

  quit(): void {
    this.quitCount += 1
  }

  on(_event: 'second-instance', listener: () => void): void {
    this.listener = listener
  }
}

void test('a secondary tray process exits without registering activation work', () => {
  const app = new FakeApp(false)
  let activationCount = 0

  const acquired = configureSingleInstance(
    app,
    () => {
      activationCount += 1
    },
  )

  assert.equal(acquired, false)
  assert.equal(app.quitCount, 1)
  assert.equal(app.listener, null)
  assert.equal(activationCount, 0)
})

void test('the primary process restores its chat window on a second launch', () => {
  const app = new FakeApp(true)
  let activationCount = 0

  const acquired = configureSingleInstance(
    app,
    () => {
      activationCount += 1
    },
  )
  app.listener?.()

  assert.equal(acquired, true)
  assert.equal(app.quitCount, 0)
  assert.equal(activationCount, 1)
})
