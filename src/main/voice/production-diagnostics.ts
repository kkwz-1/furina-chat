import electron from 'electron'
const { app } = electron
import { join } from 'node:path'
import { APP_DATA_DIR } from '../../shared/constants'
import {
  createVoiceSessionDiagnostics,
  type VoiceSessionDiagnostics,
} from './diagnostics'

let diagnostics: VoiceSessionDiagnostics | null = null

export function getVoiceSessionDiagnostics(): VoiceSessionDiagnostics {
  if (diagnostics) return diagnostics
  diagnostics = createVoiceSessionDiagnostics({
    logPath: join(
      app.getPath('userData'),
      APP_DATA_DIR,
      'diagnostics',
      'voice-latest.jsonl',
    ),
  })
  return diagnostics
}
