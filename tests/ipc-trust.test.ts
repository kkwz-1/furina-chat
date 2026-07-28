import test from 'node:test'
import assert from 'node:assert/strict'
import { isTrustedMainFrameSender } from '../src/main/ipc/trust'

void test('IPC trust requires both the registered sender and its main frame', () => {
  const mainFrame = { id: 'main-frame' }
  const sender = { mainFrame }

  assert.equal(
    isTrustedMainFrameSender({ sender, senderFrame: mainFrame }, sender),
    true,
  )
  assert.equal(
    isTrustedMainFrameSender(
      { sender, senderFrame: { id: 'child-frame' } },
      sender,
    ),
    false,
  )
  assert.equal(
    isTrustedMainFrameSender(
      { sender: { mainFrame }, senderFrame: mainFrame },
      sender,
    ),
    false,
  )
  assert.equal(
    isTrustedMainFrameSender({ sender, senderFrame: mainFrame }, null),
    false,
  )
})
