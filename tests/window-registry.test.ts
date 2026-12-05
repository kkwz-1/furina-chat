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

void test('window registry manages quickbar slot and preserves backward-compatible set', () => {
  const registry = createWindowRegistry<FakeWindow>()
  const main = fakeWindow(10)
  const mascot = fakeWindow(11)
  const quickbar = fakeWindow(12)
  const recreatedQuickbar = fakeWindow(13)

  registry.set({ main, mascot })
  assert.equal(registry.getQuickBar(), null)
  assert.equal(registry.isQuickBarSender(main.webContents), false)

  registry.setQuickBar(quickbar)
  assert.equal(registry.getQuickBar(), quickbar)
  assert.equal(registry.isQuickBarSender(quickbar.webContents), true)
  assert.equal(registry.isMainSender(quickbar.webContents), false)

  // Calling set without quickbar keeps existing quickbar reference
  registry.set({ main, mascot })
  assert.equal(registry.getQuickBar(), quickbar)

  registry.set({ main, mascot, quickbar: recreatedQuickbar })
  assert.equal(registry.getQuickBar(), recreatedQuickbar)
  assert.equal(registry.isQuickBarSender(quickbar.webContents), false)
  assert.equal(registry.isQuickBarSender(recreatedQuickbar.webContents), true)

  recreatedQuickbar.destroyed = true
  assert.equal(registry.getQuickBar(), null)
  assert.equal(registry.isQuickBarSender(recreatedQuickbar.webContents), false)
})
