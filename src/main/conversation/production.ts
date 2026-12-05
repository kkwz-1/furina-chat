import electron from 'electron'
import { join } from 'node:path'
import type { ConversationUpdate } from '../../shared/conversation'
import { createConversationRuntime, type DesktopConversationRuntime } from './runtime'
import { listSessions, loadSession } from '../storage/history'
import { loadResolvedSettings } from '../storage/settings'
import { DesktopSnapshotStore } from '../agent/desktop-snapshot'
import { EditSnapshotStore } from '../agent/edit-snapshots'
import { PiSessionStore } from '../agent/sessions'
import { executeWebSearch, executeFetchWebpage, executeOpenWebpage } from '../ai/function-handlers'
import { APP_DATA_DIR } from '../../shared/constants'

export interface ConversationRuntimeOutput {
  update(update: ConversationUpdate): void
  onSpeechText?: (runId: string, text: string, signal: AbortSignal) => void
  onSpeechReset?: (runId: string) => void
}

export function createProductionConversationRuntime(output: ConversationRuntimeOutput): DesktopConversationRuntime {
  const appDataDir = join(electron.app.getPath('userData'), APP_DATA_DIR)
  const agentDir = join(appDataDir, 'pi')
  const editSnapshots = new EditSnapshotStore({ snapshotRoot: join(appDataDir, 'edit-snapshots') })
  const snapshots = new DesktopSnapshotStore()
  const runtime = createConversationRuntime({
    sessions: new PiSessionStore(agentDir),
    settingsSnapshot: loadResolvedSettings,
    legacy: { list: listSessions, load: loadSession },
    editSnapshots,
    snapshots,
    onSpeechText: output.onSpeechText,
    onSpeechReset: output.onSpeechReset,
    web: settings => ({
      search: (query, signal) => executeWebSearch(query, signal, settings),
      fetch: executeFetchWebpage, open: executeOpenWebpage,
    }),
    prepareCompanion: async context => {
      const { prepareCompanionTurn } = await import('./companion')
      return prepareCompanionTurn(context)
    },
  })
  runtime.subscribe(update => output.update(update))
  return runtime
}
