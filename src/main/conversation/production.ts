import electron from 'electron'
import { join } from 'node:path'
import type { ConversationUpdate } from '../../shared/conversation'
import type { AudioPacket } from '../../shared/audio'
import { createConversationRuntime, type DesktopConversationRuntime } from './runtime'
import { listSessions, loadSession } from '../storage/history'
import { loadResolvedSettings } from '../storage/settings'
import { PiSessionStore } from '../agent/sessions'
import { executeWebSearch, executeFetchWebpage, executeOpenWebpage } from '../ai/function-handlers'
import { APP_DATA_DIR } from '../../shared/constants'

export interface ConversationRuntimeOutput {
  update(update: ConversationUpdate): void
  audio(payload: AudioPacket): void
  audioDone(payload: { runId: string }): void
  audioReset(payload: { runId: string }): void
}

export function createProductionConversationRuntime(output: ConversationRuntimeOutput): DesktopConversationRuntime {
  const agentDir = join(electron.app.getPath('userData'), APP_DATA_DIR, 'pi')
  const runtime = createConversationRuntime({
    sessions: new PiSessionStore(agentDir),
    settingsSnapshot: loadResolvedSettings,
    legacy: { list: listSessions, load: loadSession },
    web: settings => ({
      search: (query, signal) => executeWebSearch(query, signal, settings),
      fetch: executeFetchWebpage, open: executeOpenWebpage,
    }),
    prepareCompanion: async context => {
      const { prepareCompanionTurn } = await import('./companion')
      return prepareCompanionTurn(context, output)
    },
    onAudioReset: runId => output.audioReset({ runId }),
  })
  runtime.subscribe(update => output.update(update))
  return runtime
}
