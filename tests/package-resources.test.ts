import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

void test('package includes voice scripts but no Python or model payload', () => {
  const root = process.cwd()
  const packageJson = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ) as {
    build?: {
      extraResources?: Array<{ from?: string; to?: string }>
    }
  }
  const resources = packageJson.build?.extraResources ?? []

  assert.equal(existsSync(join(root, 'scripts', 'voice_sidecar.py')), true)
  assert.equal(
    existsSync(join(root, 'scripts', 'voice_requirements.txt')),
    true,
  )
  assert.equal(existsSync(join(root, 'scripts', 'setup-voice.ps1')), true)
  assert.equal(existsSync(join(root, 'scripts', 'voice_setup.py')), true)
  assert.equal(
    resources.some(
      ({ from, to }) =>
        from === 'scripts/voice_sidecar.py'
        && to === 'voice/voice_sidecar.py',
    ),
    true,
  )
  assert.equal(
    resources.some(
      ({ from, to }) =>
        from === 'scripts/voice_requirements.txt'
        && to === 'voice/voice_requirements.txt',
    ),
    true,
  )
  assert.equal(
    resources.some(
      ({ from, to }) =>
        from === 'scripts/setup-voice.ps1'
        && to === 'voice/setup-voice.ps1',
    ),
    true,
  )
  assert.equal(
    resources.some(
      ({ from, to }) =>
        from === 'scripts/voice_setup.py'
        && to === 'voice/voice_setup.py',
    ),
    true,
  )
  assert.equal(
    resources.some(
      ({ from }) =>
        /(?:python\.exe|whisper|\.bin$|\.pt$|\.safetensors$)/i.test(
          from ?? '',
        ),
    ),
    false,
  )
})

void test('voice setup falls back to PATH Python when py has no registered interpreter', () => {
  const root = process.cwd()
  const fixtureDirectory = mkdtempSync(join(tmpdir(), 'furina-python-'))
  const fakeLauncher = join(fixtureDirectory, 'py.cmd')
  const fakePython = join(fixtureDirectory, 'python.cmd')
  const windowsDirectory = process.env.SystemRoot ?? 'C:\\Windows'
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'),
  )
  environment.Path = [
    fixtureDirectory,
    join(windowsDirectory, 'System32'),
    windowsDirectory,
  ].join(';')

  writeFileSync(fakeLauncher, '@echo off\r\nexit /b 1\r\n', 'utf8')
  writeFileSync(fakePython, '@echo off\r\nexit /b 0\r\n', 'utf8')
  try {
    const result = spawnSync(
      join(
        windowsDirectory,
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      ),
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(root, 'scripts', 'setup-voice.ps1'),
        '-ProbePython',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: environment,
      },
    )

    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.match(result.stdout, /python\.cmd/i)
  } finally {
    rmSync(fixtureDirectory, { recursive: true, force: true })
  }
})
