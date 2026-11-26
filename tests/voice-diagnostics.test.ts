import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createVoiceSessionDiagnostics,
  type VoiceDiagnosticEvent,
} from '../src/main/voice/diagnostics'

const temporaryDirectories: string[] = []

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'furina-voice-diagnostics-'))
  temporaryDirectories.push(directory)
  return directory
}

test.after(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true })
  }
})

void test('voice diagnostics exposes interruption and first-audio latency through its interface', () => {
  const diagnostics = createVoiceSessionDiagnostics()

  diagnostics.record({
    type: 'speech.started',
    utteranceId: 'utterance-1',
    at: 1_000,
    interruptedPlayback: true,
  })
  diagnostics.record({ type: 'playback.stopped', at: 1_180 })
  diagnostics.record({
    type: 'speech.stopped',
    utteranceId: 'utterance-1',
    at: 2_000,
    segmentationMs: 600,
  })
  diagnostics.record({
    type: 'transcription.completed',
    utteranceId: 'utterance-1',
    at: 2_240,
  })
  diagnostics.record({
    type: 'turn.started',
    utteranceId: 'utterance-1',
    at: 2_300,
  })
  diagnostics.record({ type: 'audio.first', at: 4_100 })

  assert.deepEqual(diagnostics.snapshot().sessions, [{
    utteranceId: 'utterance-1',
    startedAt: 1_000,
    segmentationMs: 600,
    transcriptionLatencyMs: 240,
    firstAudioLatencyMs: 1_800,
    interruptStopLatencyMs: 180,
    targets: {
      segmentation: 'pass',
      firstAudio: 'pass',
      interruptStop: 'pass',
    },
  }])
})

void test('voice diagnostics keeps only the twenty most recent utterances', () => {
  const diagnostics = createVoiceSessionDiagnostics()
  for (let index = 0; index < 25; index += 1) {
    diagnostics.record({
      type: 'speech.started',
      utteranceId: `utterance-${index}`,
      at: index,
      interruptedPlayback: false,
    })
  }

  const sessions = diagnostics.snapshot().sessions
  assert.equal(sessions.length, 20)
  assert.equal(sessions[0].utteranceId, 'utterance-5')
  assert.equal(sessions.at(-1)?.utteranceId, 'utterance-24')
})

void test('rotating voice diagnostics log never persists text-like extra fields', () => {
  const directory = temporaryDirectory()
  const logPath = join(directory, 'voice-latest.jsonl')
  const diagnostics = createVoiceSessionDiagnostics({
    logPath,
    maxLogBytes: 600,
  })
  const event = {
    type: 'speech.started',
    utteranceId: 'utterance-secret',
    at: 1,
    interruptedPlayback: false,
    transcript: '不应写入日志的转写',
    prompt: '不应写入日志的提示词',
    pcm: 'raw-audio',
  } as unknown as VoiceDiagnosticEvent

  for (let index = 0; index < 30; index += 1) {
    diagnostics.record({ ...event, at: index } as VoiceDiagnosticEvent)
  }

  const current = readFileSync(logPath, 'utf8')
  assert.equal(current.includes('不应写入'), false)
  assert.equal(current.includes('raw-audio'), false)
  assert.ok(Buffer.byteLength(current) <= 600)
})
