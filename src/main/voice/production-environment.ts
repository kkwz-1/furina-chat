import electron from 'electron'
const { app } = electron
import { join } from 'node:path'
import type { ResolvedAppSettings } from '../../shared/settings'
import type { SettingsView } from '../../shared/settings'
import type { VoiceHealthReport } from '../../shared/voice-environment'
import { checkGenieServerHealth } from '../ai/genie-tts'
import { checkGptSovitsHealth } from '../ai/gpt-sovits-tts'
import { prewarmConfiguredSpeech } from './speech-output'
import {
  createSystemVoiceInspector,
  createVoiceEnvironment,
  defaultVoiceRuntimeManifestPath,
  type VoiceEnvironment,
  type VoiceEnvironmentSettings,
} from './environment'

let environment: VoiceEnvironment | null = null

export function resolveConfiguredVoiceSettings<
  T extends VoiceEnvironmentSettings,
>(settings: T): T {
  const runtime = getVoiceEnvironment().resolve(settings)
  return {
    ...settings,
    voicePythonPath: runtime.pythonPath,
    voiceModelPath: runtime.modelPath,
    voiceDevice: runtime.device,
    voiceComputeType: runtime.computeType,
    voiceLanguage: runtime.language,
  }
}

export function resolveVoiceSettingsView(
  settings: SettingsView,
): SettingsView {
  const runtime = getVoiceEnvironment().resolve(settings)
  return {
    ...settings,
    voicePythonPath: runtime.pythonPath,
    voiceModelPath: runtime.modelPath,
    voiceDevice: runtime.device,
    voiceComputeType: runtime.computeType,
    voiceLanguage: runtime.language,
    voiceRuntimeSource: runtime.source,
  }
}

export async function probeConfiguredVoiceEnvironment(
  settings: ResolvedAppSettings,
): Promise<VoiceHealthReport> {
  if (settings.ttsEnabled) {
    await prewarmConfiguredSpeech(settings).catch(() => {
      // The report will expose only the bounded TTS readiness result.
    })
  }
  return getVoiceEnvironment().probe(settings)
}

function getVoiceEnvironment(): VoiceEnvironment {
  if (environment) return environment
  const sidecarPath = app.isPackaged
    ? join(process.resourcesPath, 'voice', 'voice_sidecar.py')
    : join(app.getAppPath(), 'scripts', 'voice_sidecar.py')
  environment = createVoiceEnvironment({
    manifestPath: defaultVoiceRuntimeManifestPath(),
    inspect: createSystemVoiceInspector({
      sidecarPath,
      checkTts: async (tts) => {
        if (!tts.enabled) return false
        return tts.engine === 'genie'
          ? checkGenieServerHealth()
          : checkGptSovitsHealth()
      },
    }),
  })
  return environment
}
