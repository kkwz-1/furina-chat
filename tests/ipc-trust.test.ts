import test from 'node:test'
import assert from 'node:assert/strict'
import { isTrustedMainFrameSender } from '../src/main/ipc/trust'
import { isTrustedAudioMediaRequest } from '../src/main/security/microphone'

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

void test('microphone permission allows only audio from the main frame', () => {
  assert.equal(
    isTrustedAudioMediaRequest({
      trustedSender: true,
      permission: 'media',
      isMainFrame: true,
      mediaTypes: ['audio'],
    }),
    true,
  )
  assert.equal(
    isTrustedAudioMediaRequest({
      trustedSender: true,
      permission: 'media',
      isMainFrame: true,
      mediaTypes: ['audio', 'video'],
    }),
    false,
  )
  assert.equal(
    isTrustedAudioMediaRequest({
      trustedSender: true,
      permission: 'media',
      isMainFrame: false,
      mediaTypes: ['audio'],
    }),
    false,
  )
  assert.equal(
    isTrustedAudioMediaRequest({
      trustedSender: false,
      permission: 'media',
      isMainFrame: true,
      mediaTypes: ['audio'],
    }),
    false,
  )
})
