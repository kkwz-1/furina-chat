export type VoiceDiagnosticTargetStatus = 'pass' | 'fail' | 'pending'

export interface VoiceDiagnosticSession {
  utteranceId: string
  startedAt: number
  segmentationMs?: number
  transcriptionLatencyMs?: number
  firstAudioLatencyMs?: number
  interruptStopLatencyMs?: number
  targets: {
    segmentation: VoiceDiagnosticTargetStatus
    firstAudio: VoiceDiagnosticTargetStatus
    interruptStop: VoiceDiagnosticTargetStatus
  }
}

export interface VoiceDiagnosticsReport {
  sessions: VoiceDiagnosticSession[]
}
