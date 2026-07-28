import test from 'node:test'
import assert from 'node:assert/strict'
import { createWindowRegistry } from '../src/main/windows/registry'

interface FakeWindow {
  destroyed: boolean
  webContents: { id: number }
  isDestroyed(): boolean
}

function fakeWindow(id: number): FakeWindow {
  return {
    destroyed: false,
    webContents: { id },
    isDestroyed() {
      return this.destroyed
    },
  }
}

void test('window registry always resolves the latest live window and its sender', () => {
  const registry = createWindowRegistry<FakeWindow>()
  const firstMain = fakeWindow(1)
  const mascot = fakeWindow(2)
  const recreatedMain = fakeWindow(3)

  registry.set({ main: firstMain, mascot })
  assert.equal(registry.getMain(), firstMain)
  assert.equal(registry.isMainSender(firstMain.webContents), true)
  assert.equal(registry.isMascotSender(firstMain.webContents), false)

  firstMain.destroyed = true
  registry.setMain(recreatedMain)

  assert.equal(registry.getMain(), recreatedMain)
  assert.equal(registry.isMainSender(firstMain.webContents), false)
  assert.equal(registry.isMainSender(recreatedMain.webContents), true)

  mascot.destroyed = true
  assert.equal(registry.getMascot(), null)
  assert.equal(registry.isMascotSender(mascot.webContents), false)
})
