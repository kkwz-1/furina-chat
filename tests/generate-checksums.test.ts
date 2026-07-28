import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

interface ScriptResult {
  code: number | null
  stdout: string
  stderr: string
}

const checksumScript = resolve(
  process.cwd(),
  'scripts/generate-checksums.mjs',
)

void test('checksum manifest derives both artifact names from package metadata', async (t) => {
  const projectRoot = await createReleaseFixture()
  t.after(() => rm(projectRoot, { recursive: true, force: true }))

  const result = await runChecksumScript(projectRoot)

  assert.equal(result.code, 0, result.stderr)
  const manifest = await readFile(
    join(projectRoot, 'dist', 'SHA256SUMS.txt'),
    'utf8',
  )
  assert.match(
    manifest,
    /^[0-9a-f]{64} \*测试桌宠-Setup-9\.8\.7\.exe$/m,
  )
  assert.match(
    manifest,
    /^[0-9a-f]{64} \*测试桌宠-portable-9\.8\.7\.exe$/m,
  )
  assert.doesNotMatch(manifest, /stale-file/)
})

void test('checksum generation fails when a derived release artifact is missing', async (t) => {
  const projectRoot = await createReleaseFixture({ portable: false })
  t.after(() => rm(projectRoot, { recursive: true, force: true }))

  const result = await runChecksumScript(projectRoot)

  assert.notEqual(result.code, 0)
  assert.match(result.stderr, /测试桌宠-portable-9\.8\.7\.exe/)
  await assert.rejects(
    readFile(join(projectRoot, 'dist', 'SHA256SUMS.txt'), 'utf8'),
    { code: 'ENOENT' },
  )
})

async function createReleaseFixture(
  options: { portable?: boolean } = {},
): Promise<string> {
  const projectRoot = await mkdtemp(join(tmpdir(), 'furina-checksums-'))
  const outputDirectory = join(projectRoot, 'dist')
  await mkdir(outputDirectory)
  await writeFile(
    join(projectRoot, 'package.json'),
    JSON.stringify({
      version: '9.8.7',
      build: { productName: '测试桌宠' },
    }),
    'utf8',
  )
  await writeFile(
    join(outputDirectory, '测试桌宠-Setup-9.8.7.exe'),
    'setup artifact',
  )
  if (options.portable !== false) {
    await writeFile(
      join(outputDirectory, '测试桌宠-portable-9.8.7.exe'),
      'portable artifact',
    )
  }
  await writeFile(join(outputDirectory, 'stale-file.exe'), 'not released')
  return projectRoot
}

function runChecksumScript(projectRoot: string): Promise<ScriptResult> {
  return new Promise((resolveResult) => {
    execFile(
      process.execPath,
      [checksumScript, '--project-root', projectRoot],
      { encoding: 'utf8' },
      (error, stdout, stderr) => {
        resolveResult({
          code: error && 'code' in error && typeof error.code === 'number'
            ? error.code
            : error
              ? 1
              : 0,
          stdout,
          stderr,
        })
      },
    )
  })
}
