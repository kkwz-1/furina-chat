import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

void test('package extraResources keeps tray/pi-tools and excludes retired voice/TTS/Python payloads', () => {
  const root = process.cwd()
  const packageJson = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ) as {
    build?: {
      extraResources?: Array<{ from?: string; to?: string }>
    }
  }
  const resources = packageJson.build?.extraResources ?? []

  assert.equal(
    resources.some(
      ({ from, to }) => from === 'build/tray.png' && to === 'tray.png',
    ),
    true,
  )
  assert.equal(
    resources.some(
      ({ from, to }) =>
        from === '.cache/pi-tools/bin' && to === 'pi-tools/bin',
    ),
    true,
  )
  assert.equal(
    resources.some(
      ({ from, to }) =>
        from === '.cache/pi-tools/licenses' && to === 'pi-tools/licenses',
    ),
    true,
  )

  for (const retiredPath of [
    'ref_normal.wav',
    'docs/TTS.md',
    'docs/VOICE.md',
    'scripts/voice_sidecar.py',
    'scripts/voice_requirements.txt',
    'scripts/setup-voice.ps1',
    'scripts/voice_setup.py',
  ]) {
    assert.equal(existsSync(join(root, retiredPath)), false, `Expected ${retiredPath} to be deleted`)
  }

  assert.equal(
    resources.some(
      ({ from, to }) =>
        /(?:voice|tts|ref_normal|\.py$|\.wav$|python\.exe|whisper|\.bin$|\.pt$|\.safetensors$)/i.test(
          `${from ?? ''} ${to ?? ''}`,
        ),
    ),
    false,
  )
})
