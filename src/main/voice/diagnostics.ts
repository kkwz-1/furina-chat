import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  VoiceDiagnosticsReport,
  VoiceDiagnosticSession,
  VoiceDiagnosticTargetStatus,
} from '../../shared/voice-diagnostics'

const MAX_SESSIONS = 20
const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024

export type VoiceDiagnosticEvent =
  | {
      type: 'speech.started'
      utteranceId: string
      at: number
      interruptedPlayback: boolean
    }
  | {
      type: 'speech.stopped'
      utteranceId: string
      at: number
      segmentationMs: number
    }
  | {
      type: 'transcription.completed'
      utteranceId: string
      at: number
    }
  | { type: 'turn.started'; utteranceId: string; at: number }
  | { type: 'audio.first'; at: number }
  | { type: 'playback.stopped'; at: number }
  | { type: 'pipeline.failure'; at: number; code: string }

export interface VoiceSessionDiagnostics {
  record(event: VoiceDiagnosticEvent): void
  snapshot(): VoiceDiagnosticsReport
}

interface VoiceDiagnosticsOptions {
  logPath?: string
  maxLogBytes?: number
}

interface MutableSession {
  utteranceId: string
  startedAt: number
  interruptedPlayback: boolean
  stoppedAt?: number
  transcriptionAt?: number
  turnStartedAt?: number
  firstAudioAt?: number
  playbackStoppedAt?: number
  segmentationMs?: number
}

export function createVoiceSessionDiagnostics(
  options: VoiceDiagnosticsOptions = {},
): VoiceSessionDiagnostics {
  const sessions: MutableSession[] = []

  return {
    record(event): void {
      switch (event.type) {
        case 'speech.started': {
          const existing = findSession(sessions, event.utteranceId)
          if (existing) {
            existing.startedAt = event.at
            existing.interruptedPlayback = event.interruptedPlayback
          } else {
            sessions.push({
              utteranceId: event.utteranceId,
              startedAt: event.at,
              interruptedPlayback: event.interruptedPlayback,
            })
            if (sessions.length > MAX_SESSIONS) sessions.shift()
          }
          break
        }
        case 'speech.stopped': {
          const session = findSession(sessions, event.utteranceId)
          if (session) {
            session.stoppedAt = event.at
            session.segmentationMs = boundedDuration(event.segmentationMs)
          }
          break
        }
        case 'transcription.completed': {
          const session = findSession(sessions, event.utteranceId)
          if (session) session.transcriptionAt = event.at
          break
        }
        case 'turn.started': {
          const session = findSession(sessions, event.utteranceId)
          if (session) session.turnStartedAt = event.at
          break
        }
        case 'audio.first': {
          const session = [...sessions].reverse().find(
            (candidate) =>
              candidate.turnStartedAt !== undefined
              && candidate.firstAudioAt === undefined,
          )
          if (session) session.firstAudioAt = event.at
          break
        }
        case 'playback.stopped': {
          const session = [...sessions].reverse().find(
            (candidate) =>
              candidate.interruptedPlayback
              && candidate.playbackStoppedAt === undefined,
          )
          if (session && event.at >= session.startedAt) {
            session.playbackStoppedAt = event.at
          }
          break
        }
        case 'pipeline.failure':
          break
      }
      persistSanitizedEvent(options, event)
    },
    snapshot(): VoiceDiagnosticsReport {
      return { sessions: sessions.map(toPublicSession) }
    },
  }
}

function findSession(
  sessions: MutableSession[],
  utteranceId: string,
): MutableSession | undefined {
  return sessions.find((session) => session.utteranceId === utteranceId)
}

function toPublicSession(session: MutableSession): VoiceDiagnosticSession {
  const transcriptionLatencyMs = durationBetween(
    session.stoppedAt,
    session.transcriptionAt,
  )
  const firstAudioLatencyMs = durationBetween(
    session.turnStartedAt,
    session.firstAudioAt,
  )
  const interruptStopLatencyMs = session.interruptedPlayback
    ? durationBetween(session.startedAt, session.playbackStoppedAt)
    : undefined
  return {
    utteranceId: session.utteranceId,
    startedAt: session.startedAt,
    ...(session.segmentationMs === undefined
      ? {}
      : { segmentationMs: session.segmentationMs }),
    ...(transcriptionLatencyMs === undefined
      ? {}
      : { transcriptionLatencyMs }),
    ...(firstAudioLatencyMs === undefined ? {} : { firstAudioLatencyMs }),
    ...(interruptStopLatencyMs === undefined
      ? {}
      : { interruptStopLatencyMs }),
    targets: {
      segmentation: target(session.segmentationMs, 700),
      firstAudio: target(firstAudioLatencyMs, 3_000),
      interruptStop: session.interruptedPlayback
        ? target(interruptStopLatencyMs, 250)
        : 'pending',
    },
  }
}

function target(
  duration: number | undefined,
  maximum: number,
): VoiceDiagnosticTargetStatus {
  if (duration === undefined) return 'pending'
  return duration <= maximum ? 'pass' : 'fail'
}

function durationBetween(
  start: number | undefined,
  end: number | undefined,
): number | undefined {
  if (start === undefined || end === undefined || end < start) return undefined
  return boundedDuration(end - start)
}

function boundedDuration(value: number): number {
  return Number.isFinite(value)
    ? Math.max(0, Math.min(Math.round(value), 24 * 60 * 60_000))
    : 0
}

function persistSanitizedEvent(
  options: VoiceDiagnosticsOptions,
  event: VoiceDiagnosticEvent,
): void {
  if (!options.logPath) return
  const entry = sanitizeEvent(event)
  const line = `${JSON.stringify(entry)}\n`
  const maxBytes = Math.max(256, options.maxLogBytes ?? DEFAULT_MAX_LOG_BYTES)
  try {
    fs.mkdirSync(path.dirname(options.logPath), { recursive: true })
    const currentBytes = fs.existsSync(options.logPath)
      ? fs.statSync(options.logPath).size
      : 0
    if (currentBytes + Buffer.byteLength(line) > maxBytes) {
      const rotatedPath = `${options.logPath}.1`
      try {
        fs.unlinkSync(rotatedPath)
      } catch {
        // The prior rotated log is optional.
      }
      if (fs.existsSync(options.logPath)) {
        fs.renameSync(options.logPath, rotatedPath)
      }
    }
    fs.appendFileSync(options.logPath, line, 'utf8')
  } catch {
    // Diagnostics must never interrupt the companion.
  }
}

function sanitizeEvent(
  event: VoiceDiagnosticEvent,
): Record<string, string | number | boolean> {
  const base: Record<string, string | number | boolean> = {
    type: event.type,
    at: boundedTimestamp(event.at),
  }
  switch (event.type) {
    case 'speech.started':
      return {
        ...base,
        utteranceId: boundedIdentifier(event.utteranceId),
        interruptedPlayback: event.interruptedPlayback,
      }
    case 'speech.stopped':
      return {
        ...base,
        utteranceId: boundedIdentifier(event.utteranceId),
        segmentationMs: boundedDuration(event.segmentationMs),
      }
    case 'transcription.completed':
    case 'turn.started':
      return {
        ...base,
        utteranceId: boundedIdentifier(event.utteranceId),
      }
    case 'pipeline.failure':
      return { ...base, code: boundedIdentifier(event.code) }
    case 'audio.first':
    case 'playback.stopped':
      return base
  }
}

function boundedTimestamp(value: number): number {
  return Number.isFinite(value)
    ? Math.max(0, Math.min(Math.round(value), Number.MAX_SAFE_INTEGER))
    : 0
}

function boundedIdentifier(value: string): string {
  return typeof value === 'string'
    ? value.replace(/[^a-z0-9_.-]/gi, '').slice(0, 160)
    : ''
}
