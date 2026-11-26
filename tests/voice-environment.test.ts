import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createVoiceEnvironment,
  createSystemVoiceInspector,
  type VoiceEnvironmentSettings,
} from '../src/main/voice/environment'

const temporaryDirectories: string[] = []

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'furina-voice-environment-'))
  temporaryDirectories.push(directory)
  return directory
}

test.after(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function emptySettings(
  overrides: Partial<VoiceEnvironmentSettings> = {},
): VoiceEnvironmentSettings {
  return {
    voicePythonPath: '',
    voiceModelPath: '',
    voiceDevice: 'auto',
    voiceComputeType: 'auto',
    voiceLanguage: 'zh',
    ttsEnabled: true,
    ttsEngine: 'gpt-sovits',
    gptSovitsWorkPath: 'D:\\gpt-sovits\\src',
    genieTtsWorkPath: '',
    ...overrides,
  }
}

void test('voice runtime manifest supplies defaults without replacing explicit settings', () => {
  const directory = temporaryDirectory()
  const manifestPath = join(directory, 'runtime.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      pythonPath: 'C:\\voice\\venv\\Scripts\\python.exe',
      modelPath: 'C:\\voice\\models\\turbo',
      device: 'cuda',
      computeType: 'int8_float16',
      installedAt: '2026-08-06T00:00:00.000Z',
      versions: { fasterWhisper: '1.2.0', sileroVad: '6.2.0' },
    }),
    'utf8',
  )
  const environment = createVoiceEnvironment({
    manifestPath,
    now: () => Date.parse('2026-08-06T01:00:00.000Z'),
    inspect: () => Promise.resolve([]),
  })

  const discovered = environment.resolve(emptySettings())
  assert.deepEqual(discovered, {
    source: 'manifest',
    pythonPath: 'C:\\voice\\venv\\Scripts\\python.exe',
    modelPath: 'C:\\voice\\models\\turbo',
    device: 'cuda',
    computeType: 'int8_float16',
    language: 'zh',
  })

  const explicit = environment.resolve(emptySettings({
    voicePythonPath: 'D:\\manual\\python.exe',
    voiceModelPath: 'D:\\manual\\model',
    voiceDevice: 'cpu',
    voiceComputeType: 'int8',
  }))
  assert.deepEqual(explicit, {
    source: 'settings',
    pythonPath: 'D:\\manual\\python.exe',
    modelPath: 'D:\\manual\\model',
    device: 'cpu',
    computeType: 'int8',
    language: 'zh',
  })
})

void test('voice environment reports corrupt or absent configuration as blocked', async () => {
  const directory = temporaryDirectory()
  const manifestPath = join(directory, 'runtime.json')
  writeFileSync(manifestPath, '{broken', 'utf8')
  let inspected = false
  const environment = createVoiceEnvironment({
    manifestPath,
    now: () => 1_786_000_000_000,
    inspect: () => {
      inspected = true
      return Promise.resolve([])
    },
  })

  const report = await environment.probe(emptySettings())

  assert.equal(report.status, 'blocked')
  assert.equal(report.source, 'none')
  assert.equal(report.checkedAt, 1_786_000_000_000)
  assert.deepEqual(report.checks, [{
    id: 'configuration',
    status: 'fail',
    message: '未找到可用的本地语音 Python 与模型配置。',
  }])
  assert.equal(inspected, false)
})

void test('voice environment derives one sanitized health status from runtime checks', async () => {
  const environment = createVoiceEnvironment({
    manifestPath: join(temporaryDirectory(), 'missing.json'),
    now: () => 1_786_000_000_123,
    inspect: (request) => {
      assert.equal(request.runtime.pythonPath, 'D:\\voice\\python.exe')
      assert.equal(request.tts.engine, 'gpt-sovits')
      return Promise.resolve([
        { id: 'python', status: 'pass', message: 'Python 3.11.9' },
        {
          id: 'accelerator',
          status: 'warn',
          message: 'CUDA 不可用，将使用 CPU int8。',
        },
        { id: 'sidecar', status: 'pass', message: '模型加载成功' },
        { id: 'tts', status: 'pass', message: 'GPT-SoVITS 可用' },
      ])
    },
  })

  const report = await environment.probe(emptySettings({
    voicePythonPath: 'D:\\voice\\python.exe',
    voiceModelPath: 'D:\\voice\\model',
    voiceDevice: 'cpu',
    voiceComputeType: 'int8',
  }))

  assert.equal(report.status, 'degraded')
  assert.equal(report.source, 'settings')
  assert.equal(report.checks.length, 4)
  assert.equal('stdout' in report, false)
  assert.equal('stderr' in report, false)
})

void test('system voice inspector reports actual sidecar readiness without exposing process output', async () => {
  const inspectedArguments: string[][] = []
  const inspect = createSystemVoiceInspector({
    sidecarPath: 'C:\\app\\voice_sidecar.py',
    exists: () => true,
    run: (_executable, args) => {
      inspectedArguments.push([...args])
      return Promise.resolve({
        exitCode: 0,
        stdout: JSON.stringify({
          type: 'probe.result',
          ok: true,
          pythonVersion: '3.11.9',
          fasterWhisperVersion: '1.2.0',
          sileroVadVersion: '6.2.0',
          device: 'cuda',
          computeType: 'int8_float16',
        }),
        stderr: 'a local path that must not escape',
      })
    },
    checkTts: () => Promise.resolve(true),
  })

  const checks = await inspect({
    runtime: {
      source: 'manifest',
      pythonPath: 'C:\\voice\\python.exe',
      modelPath: 'C:\\voice\\model',
      device: 'cuda',
      computeType: 'int8_float16',
      language: 'zh',
    },
    tts: {
      enabled: true,
      engine: 'gpt-sovits',
      workPath: 'D:\\gpt-sovits\\src',
    },
  })

  assert.deepEqual(checks, [
    { id: 'python', status: 'pass', message: 'Python 3.11.9' },
    {
      id: 'dependencies',
      status: 'pass',
      message: 'faster-whisper 1.2.0；Silero VAD 6.2.0',
    },
    { id: 'model', status: 'pass', message: 'Whisper 模型加载成功' },
    {
      id: 'accelerator',
      status: 'pass',
      message: 'CUDA int8_float16 推理可用',
    },
    { id: 'sidecar', status: 'pass', message: '本地语音 sidecar 可用' },
    { id: 'tts', status: 'pass', message: 'GPT-SoVITS 可用' },
  ])
  assert.equal(inspectedArguments.length, 1)
  assert.equal(inspectedArguments[0].includes('--probe'), true)
  assert.equal(JSON.stringify(checks).includes('local path'), false)
})
