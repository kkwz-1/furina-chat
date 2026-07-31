import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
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
      ({ from }) =>
        /(?:python\.exe|whisper|\.bin$|\.pt$|\.safetensors$)/i.test(
          from ?? '',
        ),
    ),
    false,
  )
})
