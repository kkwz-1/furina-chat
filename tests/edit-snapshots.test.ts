import test from 'node:test'
import assert from 'node:assert/strict'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EditSnapshotStore } from '../src/main/agent/edit-snapshots'

async function createTempFixture() {
  const base = await mkdtemp(join(tmpdir(), 'furina-edit-snapshots-'))
  const workspace = join(base, 'plain-folder-no-git')
  const snapshotRoot = join(base, 'snapshots')
  const outside = join(base, 'outside')
  await mkdir(workspace, { recursive: true })
  await mkdir(snapshotRoot, { recursive: true })
  await mkdir(outside, { recursive: true })
  return {
    base,
    workspace,
    snapshotRoot,
    outside,
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

void test('EditSnapshotStore captures existing file, produces unified diff, and reverts exact bytes in a non-Git folder', async () => {
  const fixture = await createTempFixture()
  const store = new EditSnapshotStore({ snapshotRoot: fixture.snapshotRoot })

  try {
    const filePath = join(fixture.workspace, 'notes.txt')
    // Include UTF-8 BOM + CRLF + Chinese text to verify byte-exact restoration.
    const originalBytes = Buffer.from('\uFEFF第一行\r\n第二行\r\n', 'utf8')
    await writeFile(filePath, originalBytes)

    const capture = await store.captureBeforeEdit('session-1', fixture.workspace, 'notes.txt')
    assert.equal(capture.existedBefore, true)
    assert.equal(capture.relativePath, 'notes.txt')
    assert.ok(capture.backupPath)
    await access(capture.backupPath)

    const updatedContent = '第一行\n已修改\n'
    await writeFile(filePath, updatedContent, 'utf8')

    const change = await store.commitEdit(capture, updatedContent)
    assert.equal(change.id, capture.id)
    assert.equal(change.sessionId, 'session-1')
    assert.equal(change.relativePath, 'notes.txt')
    assert.equal(change.existedBefore, true)
    assert.equal(change.reverted, false)
    assert.match(change.diff, /--- .*notes\.txt/)
    assert.match(change.diff, /\+已修改/)

    const listed = store.list('session-1')
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, change.id)

    const reverted = await store.revert('session-1', fixture.workspace, change.id)
    assert.equal(reverted.reverted, true)

    const restoredBytes = await readFile(filePath)
    assert.deepEqual(restoredBytes, originalBytes)

    // Double revert is rejected to avoid clobbering subsequent edits.
    await assert.rejects(store.revert('session-1', fixture.workspace, change.id))
  } finally {
    await store.dispose()
    await fixture.cleanup()
  }
})

void test('EditSnapshotStore tracks newly created files, deletes them on revert, and lists newest-first', async () => {
  const fixture = await createTempFixture()
  const store = new EditSnapshotStore({ snapshotRoot: fixture.snapshotRoot })

  try {
    const firstCapture = await store.captureBeforeEdit(
      'session-a',
      fixture.workspace,
      'nested/created.txt',
    )
    assert.equal(firstCapture.existedBefore, false)
    assert.equal(firstCapture.relativePath, 'nested/created.txt')
    assert.equal(firstCapture.backupPath, null)
    assert.ok(firstCapture.metadataPath)

    const createdPath = join(fixture.workspace, 'nested', 'created.txt')
    await mkdir(join(fixture.workspace, 'nested'), { recursive: true })
    await writeFile(createdPath, 'hello new file\n', 'utf8')
    const firstChange = await store.commitEdit(firstCapture, 'hello new file\n')

    const secondPath = join(fixture.workspace, 'second.txt')
    await writeFile(secondPath, 'before\n', 'utf8')
    const secondCapture = await store.captureBeforeEdit('session-a', fixture.workspace, 'second.txt')
    await writeFile(secondPath, 'after\n', 'utf8')
    const secondChange = await store.commitEdit(secondCapture, 'after\n')

    const listed = store.list('session-a')
    assert.deepEqual(
      listed.map((item) => item.id),
      [secondChange.id, firstChange.id],
    )
    assert.deepEqual(store.list('other-session'), [])

    const reverted = await store.revert('session-a', fixture.workspace, firstChange.id)
    assert.equal(reverted.reverted, true)
    await assert.rejects(access(createdPath))
  } finally {
    await store.dispose()
    await fixture.cleanup()
  }
})

void test('EditSnapshotStore enforces workspace traversal and post-edit junction escape guards', async () => {
  const fixture = await createTempFixture()
  const store = new EditSnapshotStore({ snapshotRoot: fixture.snapshotRoot })

  try {
    await writeFile(join(fixture.outside, 'secret.txt'), 'outside-secret', 'utf8')
    await symlink(fixture.outside, join(fixture.workspace, 'escape'), 'junction')

    // Reject traversal, absolute outside path, and junction escape on capture.
    await assert.rejects(
      store.captureBeforeEdit('sec-1', fixture.workspace, '../outside/secret.txt'),
    )
    await assert.rejects(
      store.captureBeforeEdit('sec-1', fixture.workspace, join(fixture.outside, 'secret.txt')),
    )
    await assert.rejects(
      store.captureBeforeEdit('sec-1', fixture.workspace, 'escape/secret.txt'),
    )

    // Legitimately capture and edit sub/target.txt, then replace sub/ with a junction to outside/.
    const subDir = join(fixture.workspace, 'sub')
    const targetFile = join(subDir, 'secret.txt')
    await mkdir(subDir, { recursive: true })
    await writeFile(targetFile, 'workspace-original', 'utf8')

    const capture = await store.captureBeforeEdit('sec-1', fixture.workspace, 'sub/secret.txt')
    await writeFile(targetFile, 'workspace-edited', 'utf8')
    const change = await store.commitEdit(capture, 'workspace-edited')

    // Swap sub/ to point outside workspace after the edit.
    await rm(subDir, { recursive: true, force: true })
    await symlink(fixture.outside, subDir, 'junction')

    await assert.rejects(store.revert('sec-1', fixture.workspace, change.id))
    // Verify outside file was NOT overwritten and change remains un-reverted.
    assert.equal(
      await readFile(join(fixture.outside, 'secret.txt'), 'utf8'),
      'outside-secret',
    )
    assert.equal(store.list('sec-1')[0].reverted, false)
  } finally {
    await store.dispose()
    await fixture.cleanup()
  }
})

void test('EditSnapshotStore truncates large diffs, enforces maxBytesPerFile, and cleans up on clearSession/dispose', async () => {
  const fixture = await createTempFixture()
  const store = new EditSnapshotStore({
    snapshotRoot: fixture.snapshotRoot,
    maxBytesPerFile: 128,
  })

  try {
    const bigFile = join(fixture.workspace, 'too-big.txt')
    await writeFile(bigFile, 'x'.repeat(256), 'utf8')
    await assert.rejects(store.captureBeforeEdit('s1', fixture.workspace, 'too-big.txt'))

    // New file with huge afterContent should have its diff cleanly capped to 32_000 chars.
    const cap1 = await store.captureBeforeEdit('s1', fixture.workspace, 'huge-new.txt')
    const hugeContent = Array.from({ length: 2000 }, (_, i) => `line-${i}-${'a'.repeat(25)}`).join('\n')
    const change1 = await store.commitEdit(cap1, hugeContent)
    assert.ok(change1.diff.length <= 32_000)
    assert.match(change1.diff, /\[diff truncated\]$/)

    // Second session to verify clearSession only deletes the requested session.
    const smallPath = join(fixture.workspace, 'small.txt')
    await writeFile(smallPath, 'v1', 'utf8')
    const cap2 = await store.captureBeforeEdit('s2', fixture.workspace, 'small.txt')
    await store.commitEdit(cap2, 'v2')

    assert.equal((await readdir(fixture.snapshotRoot)).sort().join(','), 's1,s2')

    await store.clearSession('s1')
    assert.deepEqual(store.list('s1'), [])
    assert.equal(store.list('s2').length, 1)
    assert.deepEqual(await readdir(fixture.snapshotRoot), ['s2'])

    await store.dispose()
    assert.deepEqual(store.list('s2'), [])
    assert.deepEqual(await readdir(fixture.snapshotRoot), [])
  } finally {
    await store.dispose()
    await fixture.cleanup()
  }
})
