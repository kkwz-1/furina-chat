export type VoiceRuntimeSource = 'settings' | 'manifest' | 'none'

export interface VoiceRuntimeManifestV1 {
  schemaVersion: 1
  pythonPath: string
  modelPath: string
  device: 'cpu' | 'cuda'
  computeType: 'int8' | 'int8_float16' | 'float16'
  installedAt: string
  versions: Record<string, string>
}

export interface VoiceRuntimeResolution {
  source: VoiceRuntimeSource
  pythonPath: string
  modelPath: string
  device: 'auto' | 'cpu' | 'cuda'
  computeType: 'auto' | 'int8' | 'int8_float16' | 'float16'
  language: string
}

export type VoiceHealthCheckId =
  | 'configuration'
  | 'python'
  | 'dependencies'
  | 'model'
  | 'accelerator'
  | 'sidecar'
  | 'tts'

export interface VoiceHealthCheck {
  id: VoiceHealthCheckId
  status: 'pass' | 'warn' | 'fail'
  message: string
}

export interface VoiceHealthReport {
  status: 'ready' | 'degraded' | 'blocked'
  source: VoiceRuntimeSource
  checkedAt: number
  runtime: VoiceRuntimeResolution
  checks: VoiceHealthCheck[]
}
