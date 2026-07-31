import {
  ipcMain,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MessagePortMain,
} from 'electron'
import {
  IPC_CHANNELS,
} from '../../shared/types'
import type { CompanionCommand } from '../../shared/companion'
import {
  MAX_MESSAGE_LENGTH,
  type ConversationCommand,
  type ConversationUpdate,
} from '../../shared/conversation'
import {
  createProductionConversationRuntime,
} from '../conversation/production'
import type { ConversationRuntime } from '../conversation/runtime'
import {
  createCompanionRuntime,
  type CompanionRuntime,
} from '../companion/runtime'
import { createLocalVoicePipeline } from '../voice/local-pipeline'
import { isPcmChunk } from '../voice/pipeline'
import { loadSettings } from '../storage/settings'
import { prewarmConfiguredSpeech } from '../voice/speech-output'
import type { WindowRegistry } from '../windows/registry'
import { isValidSessionId } from '../storage/history'
import { isTrustedMainFrameSender } from './trust'
import {
  getMascotTerminalOutcome,
} from '../windows/mascot-terminal'

let conversationRuntime: ConversationRuntime | null = null
let companionRuntime: CompanionRuntime | null = null
let audioPort: MessagePortMain | null = null

export function registerChatIpc(
  windows: WindowRegistry<BrowserWindow>,
): CompanionRuntime {
  if (companionRuntime) return companionRuntime

  let mascotRunId: string | null = null
  let mascotAssistantMessageId: string | null = null
  let mascotPhase: ConversationUpdate['phase'] = 'idle'
  conversationRuntime = createProductionConversationRuntime({
    update: (update) => {
      sendToWindow(
        windows.getMain(),
        IPC_CHANNELS.CONVERSATION_UPDATE,
        update,
      )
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
    audio: (payload) => {
      sendToWindow(windows.getMain(), IPC_CHANNELS.CHAT_AUDIO, payload)
      sendToWindow(windows.getMascot(), IPC_CHANNELS.CHAT_AUDIO, payload)
    },
    audioDone: (payload) => {
      sendToWindow(
        windows.getMain(),
        IPC_CHANNELS.CHAT_AUDIO_DONE,
        payload,
      )
      sendToWindow(
        windows.getMascot(),
        IPC_CHANNELS.CHAT_AUDIO_DONE,
        payload,
      )
    },
    audioReset: (payload) => {
      sendToWindow(
        windows.getMain(),
        IPC_CHANNELS.CHAT_AUDIO_RESET,
        payload,
      )
      sendToWindow(
        windows.getMascot(),
        IPC_CHANNELS.CHAT_AUDIO_RESET,
        payload,
      )
    },
  })
  const voicePipeline = createLocalVoicePipeline()
  companionRuntime = createCompanionRuntime({
    conversation: conversationRuntime,
    voice: voicePipeline,
    settingsSnapshot: loadSettings,
    createId: createRuntimeId,
    now: Date.now,
  })
  companionRuntime.subscribe((update) => {
    sendToWindow(
      windows.getMain(),
      IPC_CHANNELS.COMPANION_UPDATE,
      update,
    )
    sendToWindow(
      windows.getMascot(),
      IPC_CHANNELS.COMPANION_UPDATE,
      update,
    )
  })

  ipcMain.handle(
    IPC_CHANNELS.CONVERSATION_EXECUTE,
    async (event, input: unknown) => {
      assertTrustedMainRenderer(event, windows)
      const command = parseConversationCommand(input)
      if (command.type === 'send') {
        const result = await companionRuntime!.execute({
          type: 'submitText',
          text: command.text,
        })
        if (!result.conversationResult) {
          throw new Error('TEXT_TURN_DID_NOT_START')
        }
        return result.conversationResult
      }
      return conversationRuntime!.execute(command)
    },
  )
  ipcMain.handle(IPC_CHANNELS.CONVERSATION_SNAPSHOT, (event) => {
    assertTrustedMainRenderer(event, windows)
    return conversationRuntime!.snapshot()
  })
  ipcMain.handle(
    IPC_CHANNELS.COMPANION_EXECUTE,
    async (event, input: unknown) => {
      assertTrustedMainRenderer(event, windows)
      const command = parseCompanionCommand(input)
      if (command.type === 'enableVoice') {
        void prewarmConfiguredSpeech(loadSettings()).catch(() => {
          console.warn(
            '[TTS] Voice-mode prewarm failed; text replies remain available',
          )
        })
      }
      return companionRuntime!.execute(command)
    },
  )
  ipcMain.handle(IPC_CHANNELS.COMPANION_SNAPSHOT, (event) => {
    assertTrustedMainRenderer(event, windows)
    return companionRuntime!.snapshot()
  })
  ipcMain.on(
    IPC_CHANNELS.VOICE_AUDIO_PORT,
    (event) => {
      assertTrustedMainRendererEvent(event, windows)
      if (event.ports.length !== 1) return
      audioPort?.close()
      const port = event.ports[0]
      audioPort = port
      port.on('message', ({ data }) => {
        if (isPcmChunk(data)) voicePipeline.appendAudio(data)
      })
      port.on('close', () => {
        if (audioPort === port) audioPort = null
      })
      port.start()
    },
  )

  return companionRuntime
}

export function getConversationRuntime(): ConversationRuntime {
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
      return { type: 'send', commandId, text: input.text.trim() }
    }
    case 'cancel':
      return { type: 'cancel', commandId }
    case 'switchSession':
      return {
        type: 'switchSession',
        commandId,
        sessionId: parseHistorySessionId(input.sessionId),
      }
    case 'newSession':
      return { type: 'newSession', commandId }
    case 'deleteSession':
      return {
        type: 'deleteSession',
        commandId,
        sessionId: parseHistorySessionId(input.sessionId),
      }
    case 'deleteMessage':
      return {
        type: 'deleteMessage',
        commandId,
        messageId: parseIdentifier(input.messageId, 'messageId'),
      }
    case 'authorizeWebpage':
      if (typeof input.allowed !== 'boolean') {
        throw new Error('INVALID_CONVERSATION_COMMAND')
      }
      return {
        type: 'authorizeWebpage',
        commandId,
        requestId: parseIdentifier(input.requestId, 'requestId'),
        allowed: input.allowed,
      }
    default:
      throw new Error('INVALID_CONVERSATION_COMMAND')
  }
}

function parseCompanionCommand(input: unknown): CompanionCommand {
  if (!isRecord(input)) throw new Error('INVALID_COMPANION_COMMAND')
  if (input.type === 'enableVoice' || input.type === 'disableVoice') {
    return { type: input.type }
  }
  if (
    input.type === 'setPlaybackActive'
    && typeof input.active === 'boolean'
  ) {
    return { type: 'setPlaybackActive', active: input.active }
  }
  if (
    input.type === 'submitText'
    && typeof input.text === 'string'
    && input.text.trim().length > 0
    && input.text.length <= MAX_MESSAGE_LENGTH
  ) {
    return { type: 'submitText', text: input.text.trim() }
  }
  throw new Error('INVALID_COMPANION_COMMAND')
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
  if (!isValidSessionId(sessionId)) {
    throw new Error('INVALID_CONVERSATION_COMMAND')
  }
  return sessionId
}

function assertTrustedMainRenderer(
  event: IpcMainInvokeEvent,
  windows: WindowRegistry<BrowserWindow>,
): void {
  const main = windows.getMain()
  if (
    !main
    || !windows.isMainSender(event.sender)
    || !isTrustedMainFrameSender(event, main.webContents)
  ) {
    throw new Error('FORBIDDEN_IPC_SENDER')
  }
}

function assertTrustedMainRendererEvent(
  event: IpcMainEvent,
  windows: WindowRegistry<BrowserWindow>,
): void {
  const main = windows.getMain()
  if (
    !main
    || !windows.isMainSender(event.sender)
    || !isTrustedMainFrameSender(event, main.webContents)
  ) {
    throw new Error('FORBIDDEN_IPC_SENDER')
  }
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
  } else if (
    state.phase === 'tool'
    && update.phase !== 'tool'
    && update.runId
  ) {
    sendToWindow(mascot, IPC_CHANNELS.CHAT_TOOL_DONE, {
      runId: update.runId,
    })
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
    state.runId = null
    state.assistantMessageId = null
  }
  state.phase = update.phase
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function createRuntimeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}
