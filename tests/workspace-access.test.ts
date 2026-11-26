import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveWorkspaceRoot, resolveWorkspacePath } from '../src/main/agent/workspace'

void test('workspace tools allow normal and new files but reject traversal and junction escapes', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'furina-access-'))
  try {
    const root = join(temporary, '中文 project')
    const outside = join(temporary, 'outside')
    await mkdir(root)
    await mkdir(outside)
    await writeFile(join(root, 'hello.txt'), 'hello')
    await symlink(outside, join(root, 'escape'), 'junction')
    const canonical = await resolveWorkspaceRoot(root)
    assert.equal(await resolveWorkspacePath(canonical, 'hello.txt'), join(canonical, 'hello.txt'))
    assert.equal(await resolveWorkspacePath(canonical, 'new/child.txt', true), join(canonical, 'new', 'child.txt'))
    await assert.rejects(resolveWorkspacePath(canonical, '../outside'))
    await assert.rejects(resolveWorkspacePath(canonical, join(outside, 'secret.txt'), true))
    await assert.rejects(resolveWorkspacePath(canonical, 'escape/new.txt', true))
    await assert.rejects(resolveWorkspaceRoot(join(root, 'missing')))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})
