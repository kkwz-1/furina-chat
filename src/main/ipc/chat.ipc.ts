import {
  ipcMain,
  dialog,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from 'electron'
import {
  IPC_CHANNELS,
} from '../../shared/types'
import {
  MAX_MESSAGE_LENGTH,
  type ConversationCommand,
  type ConversationUpdate,
  type MascotStatusBubble,
} from '../../shared/conversation'
import {
  createProductionConversationRuntime,
} from '../conversation/production'
import type { DesktopConversationRuntime } from '../conversation/runtime'
import { resolveWorkspaceRoot } from '../agent/workspace'
import { createModelCatalog } from '../agent/models'
import type { DesktopSnapshotMode } from '../agent/desktop-snapshot'
import type { WindowRegistry } from '../windows/registry'
import { isValidSessionId } from '../storage/history'
import { loadResolvedSettings } from '../storage/settings'
import { isTrustedMainFrameSender } from './trust'
import { createSpeechCoordinator } from './speech.ipc'
import {
  getMascotTerminalOutcome,
} from '../windows/mascot-terminal'

let conversationRuntime: DesktopConversationRuntime | null = null

export interface ChatIpcOptions {
  onAuthorizing?: () => void
}

export function registerChatIpc(
  windows: WindowRegistry<BrowserWindow>,
  options: ChatIpcOptions = {},
): DesktopConversationRuntime {
  if (conversationRuntime) return conversationRuntime

  const speechCoordinator = createSpeechCoordinator({
    windows,
    loadSettings: loadResolvedSettings,
  })
  let mascotRunId: string | null = null
  let mascotAssistantMessageId: string | null = null
  let mascotPhase: ConversationUpdate['phase'] = 'idle'
  let lastBroadcastPhase: ConversationUpdate['phase'] = 'idle'
  conversationRuntime = createProductionConversationRuntime({
    onSpeechText: (runId, text, signal) => {
      void speechCoordinator.speak(runId, text, signal)
    },
    onSpeechReset: (runId) => {
      speechCoordinator.reset(runId)
    },
    update: (update) => {
      sendToWindow(
        windows.getMain(),
        IPC_CHANNELS.CONVERSATION_UPDATE,
        update,
      )
      sendToWindow(
        windows.getQuickBar(),
        IPC_CHANNELS.CONVERSATION_UPDATE,
        update,
      )
      if (update.phase === 'authorizing' && lastBroadcastPhase !== 'authorizing') {
        const quickbar = windows.getQuickBar()
        if (quickbar && !quickbar.isDestroyed()) {
          quickbar.hide()
        }
        if (options.onAuthorizing) {
          options.onAuthorizing()
        } else {
          const main = windows.getMain()
          if (main && !main.isDestroyed()) {
            if (main.isMinimized()) main.restore()
            main.show()
            main.focus()
          }
        }
      }
      lastBroadcastPhase = update.phase
      reflectUpdateToMascot(update, windows, {
        get runId() {
          return mascotRunId
        },
        set runId(value) {
          mascotRunId = value
        },
        get assistantMessageId() {
          return mascotAssistantMessageId
        },
        set assistantMessageId(value) {
          mascotAssistantMessageId = value
        },
        get phase() {
          return mascotPhase
        },
        set phase(value) {
          mascotPhase = value
        },
      })
    },
  })
  const selectedWorkspaces = new Set<string>()
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CHOOSE, async event => {
    assertTrustedMainRenderer(event, windows)
    const choice = await dialog.showOpenDialog(windows.getMain()!, { title: '选择工作区', properties: ['openDirectory'] })
    if (choice.canceled || !choice.filePaths[0]) return null
    const path = await resolveWorkspaceRoot(choice.filePaths[0])
    selectedWorkspaces.add(path)
    return path
  })
  ipcMain.handle(IPC_CHANNELS.MODELS_LIST, async event => {
    assertTrustedMainRenderer(event, windows)
    const catalog = await createModelCatalog()
    return catalog.getModels().filter(model => ['openai', 'anthropic', 'google'].includes(model.provider)).map(model => ({ provider: model.provider, id: model.id, name: model.name }))
  })

  ipcMain.handle(
    IPC_CHANNELS.CONVERSATION_EXECUTE,
    async (event, input: unknown) => {
      const fromMain = isTrustedMainRenderer(event, windows)
      const fromQuickBar = !fromMain && isTrustedQuickBarRenderer(event, windows)
      if (!fromMain && !fromQuickBar) {
        throw new Error('FORBIDDEN_IPC_SENDER')
      }
      const command = parseConversationCommand(input)
      if (fromQuickBar && command.type !== 'send' && command.type !== 'cancel') {
        throw new Error('FORBIDDEN_IPC_SENDER')
      }
      if (command.type === 'newSession' && command.workspacePath && !selectedWorkspaces.has(command.workspacePath)) throw new Error('WORKSPACE_NOT_SELECTED')
      return conversationRuntime!.execute(command)
    },
  )
  ipcMain.handle(IPC_CHANNELS.CONVERSATION_SNAPSHOT, (event) => {
    assertTrustedMainOrQuickBarRenderer(event, windows)
    return conversationRuntime!.snapshot()
  })

  ipcMain.handle(
    IPC_CHANNELS.SNAPSHOT_CAPTURE,
    async (event, modeInput: unknown) => {
      assertTrustedMainOrQuickBarRenderer(event, windows)
      const mode = parseSnapshotMode(modeInput)
      return conversationRuntime!.captureDesktopSnapshot(mode)
    },
  )
  ipcMain.handle(
    IPC_CHANNELS.SNAPSHOT_CLEAR,
    async (event, tokenInput: unknown) => {
      assertTrustedMainOrQuickBarRenderer(event, windows)
      const token =
        tokenInput === undefined
          ? undefined
          : parseIdentifier(tokenInput, 'snapshotToken')
      await conversationRuntime!.clearDesktopSnapshot(token)
    },
  )

  ipcMain.handle(IPC_CHANNELS.SESSION_CHANGES_LIST, async (event) => {
    assertTrustedMainRenderer(event, windows)
    return conversationRuntime!.listSessionChanges()
  })
  ipcMain.handle(
    IPC_CHANNELS.SESSION_CHANGE_REVERT,
    async (event, changeIdInput: unknown) => {
      assertTrustedMainRenderer(event, windows)
      const changeId = parseIdentifier(changeIdInput, 'changeId')
      return conversationRuntime!.revertSessionChange(changeId)
    },
  )

  return conversationRuntime
}

export function getConversationRuntime(): DesktopConversationRuntime {
  if (!conversationRuntime) {
    throw new Error('Conversation runtime is not initialized')
  }
  return conversationRuntime
}

function parseConversationCommand(input: unknown): ConversationCommand {
  if (!isRecord(input)) throw new Error('INVALID_CONVERSATION_COMMAND')
  const commandId = parseIdentifier(input.commandId, 'commandId')

  switch (input.type) {
    case 'send': {
      if (
        typeof input.text !== 'string'
        || input.text.length === 0
        || input.text.length > MAX_MESSAGE_LENGTH
      ) {
        throw new Error('INVALID_CONVERSATION_COMMAND')
      }
      if (
        input.origin !== undefined
        && input.origin !== 'text'
        && input.origin !== 'voice'
      ) {
        throw new Error('INVALID_CONVERSATION_COMMAND')
      }
      const snapshotToken =
        input.snapshotToken === undefined
          ? undefined
          : parseIdentifier(input.snapshotToken, 'snapshotToken')
      return {
        type: 'send',
        commandId,
        text: input.text.trim(),
        ...(input.origin ? { origin: input.origin } : {}),
        ...(snapshotToken ? { snapshotToken } : {}),
      }
    }
    case 'cancel':
      return { type: 'cancel', commandId }
    case 'importLegacy':
    case 'switchSession':
      return {
        type: input.type,
        commandId,
        sessionId: parseHistorySessionId(input.sessionId),
      }
    case 'newSession':
      if (input.workspacePath != null && (typeof input.workspacePath !== 'string' || input.workspacePath.length > 4096)) throw new Error('INVALID_WORKSPACE')
      return { type: 'newSession', commandId, workspacePath: input.workspacePath }
    case 'deleteSession':
      return {
        type: 'deleteSession',
        commandId,
        sessionId: parseHistorySessionId(input.sessionId),
      }
    case 'authorizeTool': {
      if (typeof input.allowed !== 'boolean') {
        throw new Error('INVALID_CONVERSATION_COMMAND')
      }
      if (
        input.trustSession !== undefined
        && typeof input.trustSession !== 'boolean'
      ) {
        throw new Error('INVALID_CONVERSATION_COMMAND')
      }
      return {
        type: 'authorizeTool',
        commandId,
        requestId: parseIdentifier(input.requestId, 'requestId'),
        allowed: input.allowed,
        ...(typeof input.trustSession === 'boolean'
          ? { trustSession: input.trustSession }
          : {}),
      }
    }
    case 'authorizeWebpage':
      if (typeof input.allowed !== 'boolean') {
        throw new Error('INVALID_CONVERSATION_COMMAND')
      }
      return {
        type: input.type,
        commandId,
        requestId: parseIdentifier(input.requestId, 'requestId'),
        allowed: input.allowed,
      }
    default:
      throw new Error('INVALID_CONVERSATION_COMMAND')
  }
}

function parseIdentifier(value: unknown, _name: string): string {
  if (
    typeof value !== 'string'
    || value.length === 0
    || value.length > 160
    || !/^[a-z0-9_-]+$/i.test(value)
  ) {
    throw new Error('INVALID_CONVERSATION_COMMAND')
  }
  return value
}

function parseHistorySessionId(value: unknown): string {
  const sessionId = parseIdentifier(value, 'sessionId')
  if (!isValidSessionId(sessionId) && !/^[a-f0-9-]{36}$/i.test(sessionId)) {
    throw new Error('INVALID_CONVERSATION_COMMAND')
  }
  return sessionId
}

function isTrustedMainRenderer(
  event: IpcMainInvokeEvent,
  windows: WindowRegistry<BrowserWindow>,
): boolean {
  const main = windows.getMain()
  return Boolean(
    main
    && windows.isMainSender(event.sender)
    && isTrustedMainFrameSender(event, main.webContents),
  )
}

function isTrustedQuickBarRenderer(
  event: IpcMainInvokeEvent,
  windows: WindowRegistry<BrowserWindow>,
): boolean {
  const quickbar = windows.getQuickBar()
  return Boolean(
    quickbar
    && windows.isQuickBarSender(event.sender)
    && isTrustedMainFrameSender(event, quickbar.webContents),
  )
}

function assertTrustedMainRenderer(
  event: IpcMainInvokeEvent,
  windows: WindowRegistry<BrowserWindow>,
): void {
  if (!isTrustedMainRenderer(event, windows)) {
    throw new Error('FORBIDDEN_IPC_SENDER')
  }
}

function assertTrustedMainOrQuickBarRenderer(
  event: IpcMainInvokeEvent,
  windows: WindowRegistry<BrowserWindow>,
): void {
  if (
    !isTrustedMainRenderer(event, windows)
    && !isTrustedQuickBarRenderer(event, windows)
  ) {
    throw new Error('FORBIDDEN_IPC_SENDER')
  }
}

function parseSnapshotMode(value: unknown): DesktopSnapshotMode {
  if (value === undefined) return 'screen'
  if (value === 'screen' || value === 'clipboard') return value
  throw new Error('INVALID_SNAPSHOT_MODE')
}

function sendToWindow(
  window: BrowserWindow | null,
  channel: string,
  payload: unknown,
): void {
  if (!window || window.isDestroyed()) return
  try {
    window.webContents.send(channel, payload)
  } catch {
    // The window may be navigating or closing.
  }
}

interface MascotReflectionState {
  runId: string | null
  assistantMessageId: string | null
  phase: ConversationUpdate['phase']
}

function reflectUpdateToMascot(
  update: ConversationUpdate,
  windows: WindowRegistry<BrowserWindow>,
  state: MascotReflectionState,
): void {
  const mascot = windows.getMascot()
  if (!mascot) return

  if (update.runId) {
    if (!state.runId) {
      sendToWindow(mascot, IPC_CHANNELS.CHAT_TOKEN, {
        runId: update.runId,
      })
    }
    state.runId = update.runId
    state.assistantMessageId =
      update.snapshot.run?.assistantMessageId
      ?? state.assistantMessageId
  }
  if (update.phase === 'tool' && state.phase !== 'tool') {
    sendToWindow(mascot, IPC_CHANNELS.CHAT_TOOL_START, {
      runId: update.runId,
    })
    sendToWindow(mascot, IPC_CHANNELS.MASCOT_STATUS_BUBBLE, {
      text: '正在使用工具…',
      tone: 'working',
    } satisfies MascotStatusBubble)
  } else if (
    state.phase === 'tool'
    && update.phase !== 'tool'
    && update.runId
  ) {
    sendToWindow(mascot, IPC_CHANNELS.CHAT_TOOL_DONE, {
      runId: update.runId,
    })
    if (update.phase !== 'authorizing' && !update.terminal) {
      sendToWindow(mascot, IPC_CHANNELS.MASCOT_STATUS_BUBBLE, null)
    }
  }

  if (update.phase === 'authorizing' && state.phase !== 'authorizing') {
    sendToWindow(mascot, IPC_CHANNELS.MASCOT_STATUS_BUBBLE, {
      text: '等待主窗口确认…',
      tone: 'approval',
    } satisfies MascotStatusBubble)
  } else if (
    state.phase === 'authorizing'
    && update.phase !== 'authorizing'
    && update.phase !== 'tool'
    && !update.terminal
  ) {
    sendToWindow(mascot, IPC_CHANNELS.MASCOT_STATUS_BUBBLE, null)
  }

  if (update.terminal && state.runId) {
    const outcome = getMascotTerminalOutcome(
      update,
      state.assistantMessageId,
    )
    const channel = outcome === 'failed'
      ? IPC_CHANNELS.CHAT_ERROR
      : IPC_CHANNELS.CHAT_DONE
    sendToWindow(mascot, channel, {
      runId: state.runId,
      outcome,
    })
    const bubble: MascotStatusBubble | null =
      outcome === 'failed'
        ? { text: '执行遇到问题', tone: 'error', ttlMs: 4000 }
        : outcome === 'completed'
          ? { text: '已完成', tone: 'done', ttlMs: 3000 }
          : null
    sendToWindow(mascot, IPC_CHANNELS.MASCOT_STATUS_BUBBLE, bubble)
    state.runId = null
    state.assistantMessageId = null
  }
  state.phase = update.phase
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
