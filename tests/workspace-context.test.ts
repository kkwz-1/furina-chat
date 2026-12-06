import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  WORKSPACE_CONTEXT_FILES,
  loadWorkspaceContext,
} from '../src/main/agent/workspace-context'

async function createTempFixture() {
  const base = await mkdtemp(join(tmpdir(), 'furina-workspace-context-'))
  const workspace = join(base, 'workspace')
  const outside = join(base, 'outside')
  await mkdir(workspace, { recursive: true })
  await mkdir(outside, { recursive: true })
  return {
    base,
    workspace,
    outside,
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

void test('loadWorkspaceContext returns empty result for null, empty, or missing workspace', async () => {
  const nullResult = await loadWorkspaceContext(null)
  assert.deepEqual(nullResult, {
    files: [],
    promptSection: '',
    loadedFileNames: [],
  })

  const blankResult = await loadWorkspaceContext('   ')
  assert.deepEqual(blankResult, {
    files: [],
    promptSection: '',
    loadedFileNames: [],
  })

  const fixture = await createTempFixture()
  try {
    const missingResult = await loadWorkspaceContext(join(fixture.base, 'does-not-exist'))
    assert.deepEqual(missingResult, {
      files: [],
      promptSection: '',
      loadedFileNames: [],
    })
  } finally {
    await fixture.cleanup()
  }
})

void test('loadWorkspaceContext returns empty for an empty workspace and never walks parent directories', async () => {
  const fixture = await createTempFixture()
  try {
    // Put context files in the parent directory outside the workspace.
    await writeFile(join(fixture.base, 'AGENTS.md'), 'parent agents instructions', 'utf8')
    await writeFile(join(fixture.base, '.furina.md'), 'parent furina notes', 'utf8')
    await writeFile(join(fixture.base, 'CLAUDE.md'), 'parent claude notes', 'utf8')

    // Put a context file in a nested subdirectory inside the workspace.
    const nested = join(fixture.workspace, 'packages', 'sub')
    await mkdir(nested, { recursive: true })
    await writeFile(join(nested, 'AGENTS.md'), 'nested agents instructions', 'utf8')

    const result = await loadWorkspaceContext(fixture.workspace)
    assert.deepEqual(result, {
      files: [],
      promptSection: '',
      loadedFileNames: [],
    })
  } finally {
    await fixture.cleanup()
  }
})

void test('loadWorkspaceContext loads AGENTS.md, .furina.md, and CLAUDE.md in priority order with trimmed UTF-8 text', async () => {
  const fixture = await createTempFixture()
  try {
    assert.deepEqual(WORKSPACE_CONTEXT_FILES, ['AGENTS.md', '.furina.md', 'CLAUDE.md'])

    await writeFile(join(fixture.workspace, 'CLAUDE.md'), '  Claude rules\n  ', 'utf8')
    await writeFile(join(fixture.workspace, '.furina.md'), '\n\tFurina project notes\r\n\n', 'utf8')
    await writeFile(join(fixture.workspace, 'AGENTS.md'), '\uFEFF  Agent guidelines  \n', 'utf8')

    const result = await loadWorkspaceContext(fixture.workspace)

    assert.deepEqual(result.loadedFileNames, ['AGENTS.md', '.furina.md', 'CLAUDE.md'])
    assert.deepEqual(result.files, [
      { name: 'AGENTS.md', content: 'Agent guidelines', truncated: false },
      { name: '.furina.md', content: 'Furina project notes', truncated: false },
      { name: 'CLAUDE.md', content: 'Claude rules', truncated: false },
    ])

    assert.match(result.promptSection, /Workspace Context/)
    assert.match(result.promptSection, /repository-local conventions/i)
    assert.match(result.promptSection, /do NOT override host tool/i)
    const agentsIdx = result.promptSection.indexOf('### AGENTS.md')
    const furinaIdx = result.promptSection.indexOf('### .furina.md')
    const claudeIdx = result.promptSection.indexOf('### CLAUDE.md')
    assert.ok(agentsIdx >= 0 && furinaIdx > agentsIdx && claudeIdx > furinaIdx)
    assert.ok(result.promptSection.includes('Agent guidelines'))
    assert.ok(result.promptSection.includes('Furina project notes'))
    assert.ok(result.promptSection.includes('Claude rules'))
  } finally {
    await fixture.cleanup()
  }
})

void test('loadWorkspaceContext enforces per-file maxFileChars and total maxTotalChars budgets cleanly', async () => {
  const fixture = await createTempFixture()
  try {
    await writeFile(join(fixture.workspace, 'AGENTS.md'), 'A'.repeat(120), 'utf8')
    await writeFile(join(fixture.workspace, '.furina.md'), 'B'.repeat(80), 'utf8')
    await writeFile(join(fixture.workspace, 'CLAUDE.md'), 'C'.repeat(80), 'utf8')

    const result = await loadWorkspaceContext(fixture.workspace, {
      maxFileChars: 50,
      maxTotalChars: 90,
    })

    // First file truncated to <= 50 chars; second file gets remaining 40 chars; third file skipped.
    assert.deepEqual(result.loadedFileNames, ['AGENTS.md', '.furina.md'])
    assert.equal(result.files.length, 2)

    const [first, second] = result.files
    assert.equal(first.name, 'AGENTS.md')
    assert.equal(first.truncated, true)
    assert.ok(first.content.length <= 50)
    assert.ok(first.content.endsWith('\n...(truncated)'))
    assert.ok(first.content.startsWith('AAAA'))

    assert.equal(second.name, '.furina.md')
    assert.equal(second.truncated, true)
    assert.ok(second.content.length <= 40)
    assert.ok(second.content.endsWith('\n...(truncated)'))
    assert.ok(second.content.startsWith('BBBB'))

    const totalLoadedChars = result.files.reduce((sum, file) => sum + file.content.length, 0)
    assert.ok(totalLoadedChars <= 90)
    assert.ok(result.promptSection.includes('### AGENTS.md (truncated)'))
    assert.ok(result.promptSection.includes('### .furina.md (truncated)'))
    assert.ok(!result.promptSection.includes('CLAUDE.md'))
  } finally {
    await fixture.cleanup()
  }
})

void test('loadWorkspaceContext skips empty, whitespace-only, binary/null-byte, and invalid UTF-8 files', async () => {
  const fixture = await createTempFixture()
  try {
    // Empty/whitespace-only AGENTS.md
    await writeFile(join(fixture.workspace, 'AGENTS.md'), '   \r\n\t  ', 'utf8')
    // Binary .furina.md containing null bytes
    await writeFile(
      join(fixture.workspace, '.furina.md'),
      Buffer.from([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0x57, 0x6f, 0x72, 0x6c, 0x64]),
    )
    // Valid CLAUDE.md should still load cleanly
    await writeFile(join(fixture.workspace, 'CLAUDE.md'), 'Keep tests fast.', 'utf8')

    const result = await loadWorkspaceContext(fixture.workspace)
    assert.deepEqual(result.loadedFileNames, ['CLAUDE.md'])
    assert.deepEqual(result.files, [
      { name: 'CLAUDE.md', content: 'Keep tests fast.', truncated: false },
    ])

    // Invalid UTF-8 bytes (without null bytes) are also skipped
    await writeFile(join(fixture.workspace, 'AGENTS.md'), Buffer.from([0xff, 0xfe, 0x80, 0x81]))
    const resultInvalidUtf8 = await loadWorkspaceContext(fixture.workspace)
    assert.deepEqual(resultInvalidUtf8.loadedFileNames, ['CLAUDE.md'])
  } finally {
    await fixture.cleanup()
  }
})

void test('loadWorkspaceContext rejects symlinks and junctions escaping outside the workspace without throwing', async () => {
  const fixture = await createTempFixture()
  try {
    const outsideSecret = join(fixture.outside, 'secret.md')
    await writeFile(outsideSecret, 'TOP SECRET OUTSIDE WORKSPACE', 'utf8')
    await writeFile(join(fixture.workspace, 'CLAUDE.md'), 'Safe workspace rule', 'utf8')

    // Directory junction pointing outside workspace (works without elevation on Windows).
    await symlink(fixture.outside, join(fixture.workspace, 'AGENTS.md'), 'junction')

    // File symlink pointing outside workspace (verify when supported by platform/privileges).
    let createdFileSymlink = false
    try {
      await symlink(outsideSecret, join(fixture.workspace, '.furina.md'), 'file')
      createdFileSymlink = true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EACCES')) {
        throw error
      }
    }

    const result = await loadWorkspaceContext(fixture.workspace)
    assert.deepEqual(result.loadedFileNames, ['CLAUDE.md'])
    assert.equal(result.files.length, 1)
    assert.equal(result.files[0].content, 'Safe workspace rule')
    assert.ok(!result.promptSection.includes('TOP SECRET OUTSIDE WORKSPACE'))

    // Also verify a directory named AGENTS.md inside the workspace is safely skipped.
    await rm(join(fixture.workspace, 'AGENTS.md'), { recursive: true, force: true })
    await mkdir(join(fixture.workspace, 'AGENTS.md'))
    const resultWithDir = await loadWorkspaceContext(fixture.workspace)
    assert.deepEqual(resultWithDir.loadedFileNames, ['CLAUDE.md'])

    // Confirm file symlink check ran when privileges allowed.
    if (createdFileSymlink) {
      assert.ok(!result.loadedFileNames.includes('.furina.md'))
    }
  } finally {
    await fixture.cleanup()
  }
})
