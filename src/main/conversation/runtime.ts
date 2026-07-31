import type { Message } from '../../shared/types'
import {
  MAX_MESSAGE_LENGTH,
  type ActiveConversationRun,
  type ConversationCommand,
  type ConversationCommandResult,
  type ConversationRunPhase,
  type ConversationSnapshot,
  type ConversationUpdate,
  type PublicFailure,
  type RuntimeToolUpdate,
  type WebpageAuthorizationPrompt,
} from '../../shared/conversation'

type MaybePromise<T> = T | Promise<T>

export interface SessionDocument {
  title: string
  messages: Message[]
  createdAt: number
  updatedAt: number
}

export interface SessionStore {
  list(): unknown[]
  load(sessionId: string): MaybePromise<SessionDocument | null>
  save(sessionId: string, document: SessionDocument): MaybePromise<void>
  delete(sessionId: string): MaybePromise<boolean>
}

export interface RunContext {
  readonly runId: string
  readonly sessionId: string
  readonly userMessageId?: string
  readonly assistantMessageId: string
  readonly origin: ConversationTurnOrigin
  readonly text: string
  readonly history: ReadonlyArray<Readonly<Message>>
  readonly messageIds: Readonly<{
    user?: string
    assistant: string
  }>
  readonly settingsSnapshot: Readonly<Record<string, unknown>>
  readonly rootAbortSignal: AbortSignal
  emitToken(token: string): void
  emitTool(update: RuntimeToolUpdate): void
  setPhase(phase: ConversationRunPhase): void
  emitSentence(sentence: string): void
  waitForSpeech(): Promise<void>
  requestWebpageAuthorization(url: string): Promise<void>
}

export interface SpeechContext {
  readonly runId: string
  readonly sessionId: string
  readonly text: string
  readonly signal: AbortSignal
  readonly settingsSnapshot: Readonly<Record<string, unknown>>
}

export interface ConversationRuntimeDependencies {
  sessions: SessionStore
  generate(context: RunContext): Promise<string | void>
  speak(context: SpeechContext): Promise<void>
  createId(prefix: string): string
  now(): number
  settingsSnapshot?(): Record<string, unknown>
  initialSessionId?: string
  cancellationTimeoutMs?: number
  authorizationTimeoutMs?: number
  updateIntervalMs?: number
  onAudioReset?(runId: string): void
}

export interface ConversationRuntime {
  execute(command: ConversationCommand): Promise<ConversationCommandResult>
  startTurn(
    request: ConversationTurnRequest,
  ): Promise<ConversationCommandResult>
  snapshot(): ConversationSnapshot
  subscribe(listener: (update: ConversationUpdate) => void): () => void
  shutdown(): Promise<void>
}

export type ConversationTurnOrigin = 'text' | 'voice' | 'proactive'

export interface ConversationTurnRequest {
  origin: ConversationTurnOrigin
  /** Model-visible input for this turn. */
  prompt: string
  /** User-visible text. Omit only for proactive turns. */
  visibleUserText?: string
}

interface PendingAuthorization {
  prompt: WebpageAuthorizationPrompt
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface InternalRun {
  readonly publicRun: ActiveConversationRun
  readonly controller: AbortController
  readonly originMessages: Message[]
  originTitle: string
  readonly originCreatedAt: number
  readonly settingsSnapshot: Readonly<Record<string, unknown>>
  generationTask: Promise<string | void> | null
  speechTasks: Set<Promise<void>>
  speechTail: Promise<void>
  finalized: boolean
}

const PUBLIC_FAILURES = {
  INVALID_COMMAND: {
    code: 'INVALID_COMMAND',
    message: '请求格式无效，请重试。',
  },
  MESSAGE_TOO_LONG: {
    code: 'MESSAGE_TOO_LONG',
    message: '消息不能超过 8000 个字符。',
  },
  GENERATION_FAILED: {
    code: 'GENERATION_FAILED',
    message: '回复生成失败，请稍后重试。',
  },
  SESSION_NOT_FOUND: {
    code: 'SESSION_NOT_FOUND',
    message: '找不到该会话。',
  },
  WEBPAGE_DENIED: {
    code: 'WEBPAGE_DENIED',
    message: '网页访问未获授权。',
  },
  STORAGE_FAILED: {
    code: 'STORAGE_FAILED',
    message: '本地数据保存失败，请检查磁盘后重试。',
  },
} as const satisfies Record<PublicFailure['code'], PublicFailure>

export class ConversationCancelledError extends Error {
  constructor(message = 'Conversation run cancelled') {
    super(message)
    this.name = 'ConversationCancelledError'
  }
}

export function isConversationCancelled(error: unknown): boolean {
  return (
    error instanceof ConversationCancelledError
    || (error instanceof DOMException && error.name === 'AbortError')
    || (
      typeof error === 'object'
      && error !== null
      && 'name' in error
      && (error as { name?: unknown }).name === 'AbortError'
    )
  )
}

function cloneMessage(message: Message): Message {
  return {
    ...message,
    toolCalls: message.toolCalls?.map((tool) => ({
      ...tool,
      arguments: { ...tool.arguments },
    })),
  }
}

function cloneMessages(messages: readonly Message[]): Message[] {
  return messages.map(cloneMessage)
}

function defaultTitle(messages: readonly Message[]): string {
  const firstUserMessage = messages.find((message) => message.role === 'user')
  if (!firstUserMessage) return '新对话'
  return firstUserMessage.content.trim().slice(0, 30) || '新对话'
}

function freezeRunContext(context: Omit<
  RunContext,
  | 'emitToken'
  | 'emitTool'
  | 'setPhase'
  | 'emitSentence'
  | 'waitForSpeech'
  | 'requestWebpageAuthorization'
>): void {
  Object.freeze(context.messageIds)
  Object.freeze(context.history)
  Object.freeze(context.settingsSnapshot)
}

class ConversationRuntimeImpl implements ConversationRuntime {
  private readonly listeners = new Set<(update: ConversationUpdate) => void>()
  private readonly pendingAuthorizations = new Map<string, PendingAuthorization>()
  private commandTail: Promise<void> = Promise.resolve()
  private revision = 0
  private currentSessionId: string
  private currentMessages: Message[] = []
  private currentTitle = '新对话'
  private currentCreatedAt: number
  private activeRun: InternalRun | null = null
  private failure: PublicFailure | null = null
  private publishTimer: ReturnType<typeof setTimeout> | null = null
  private dirtyMessageIds = new Set<string>()
  private audioResetPending = false
  private currentDocumentDirty = false
  private shuttingDown = false

  constructor(private readonly dependencies: ConversationRuntimeDependencies) {
    this.currentSessionId =
      dependencies.initialSessionId ?? dependencies.createId('session')
    this.currentCreatedAt = dependencies.now()

    if (dependencies.initialSessionId) {
      const loaded = dependencies.sessions.load(dependencies.initialSessionId)
      if (!(loaded instanceof Promise) && loaded) {
        this.applySessionDocument(loaded)
      }
    }
  }

  execute(command: ConversationCommand): Promise<ConversationCommandResult> {
    if (this.shuttingDown) {
      return Promise.resolve(this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND))
    }

    return this.enqueue(async () => this.handleCommand(command))
  }

  startTurn(
    request: ConversationTurnRequest,
  ): Promise<ConversationCommandResult> {
    if (this.shuttingDown) {
      return Promise.resolve(this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND))
    }
    return this.enqueue(async () => this.handleStartTurn(request))
  }

  snapshot(): ConversationSnapshot {
    return {
      revision: this.revision,
      sessionId: this.currentSessionId,
      messages: cloneMessages(this.currentMessages),
      run: this.activeRun ? { ...this.activeRun.publicRun } : null,
      failure: this.failure ? { ...this.failure } : null,
      webpageAuthorization: this.currentAuthorizationPrompt(),
    }
  }

  subscribe(listener: (update: ConversationUpdate) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return
    this.shuttingDown = true
    await this.enqueue(async () => {
      await this.cancelActiveRun()
      this.rejectAllAuthorizations(new ConversationCancelledError())
      this.flushUpdate()
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.commandTail.then(operation, operation)
    this.commandTail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private async handleCommand(
    command: ConversationCommand,
  ): Promise<ConversationCommandResult> {
    switch (command.type) {
      case 'send':
        return this.handleSend(command.text)
      case 'cancel': {
        const cancellationFailure = await this.cancelActiveRun()
        return cancellationFailure
          ? this.failedResult(cancellationFailure)
          : this.okResult()
      }
      case 'switchSession':
        return this.switchSession(command.sessionId)
      case 'newSession':
        return this.newSession()
      case 'deleteSession':
        return this.deleteSession(command.sessionId)
      case 'deleteMessage':
        return this.deleteMessage(command.messageId)
      case 'authorizeWebpage':
        return this.resolveWebpageAuthorization(
          command.requestId,
          command.allowed,
        )
      default:
        return this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND)
    }
  }

  private async handleSend(text: string): Promise<ConversationCommandResult> {
    if (typeof text !== 'string') {
      return this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND)
    }
    if (text.length > MAX_MESSAGE_LENGTH) {
      return this.failedResult(PUBLIC_FAILURES.MESSAGE_TOO_LONG)
    }
    if (!text.trim()) {
      return this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND)
    }

    return this.handleStartTurn({
      origin: 'text',
      prompt: text,
      visibleUserText: text,
    })
  }

  private async handleStartTurn(
    request: ConversationTurnRequest,
  ): Promise<ConversationCommandResult> {
    if (
      !request
      || !['text', 'voice', 'proactive'].includes(request.origin)
      || typeof request.prompt !== 'string'
      || !request.prompt.trim()
      || request.prompt.length > MAX_MESSAGE_LENGTH
    ) {
      return this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND)
    }
    const visibleUserText = request.visibleUserText?.trim()
    if (
      request.origin === 'proactive'
        ? visibleUserText !== undefined
        : !visibleUserText
    ) {
      return this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND)
    }
    if (visibleUserText && visibleUserText.length > MAX_MESSAGE_LENGTH) {
      return this.failedResult(PUBLIC_FAILURES.MESSAGE_TOO_LONG)
    }

    if (this.activeRun) {
      const cancellationFailure = await this.cancelActiveRun()
      if (cancellationFailure) {
        return this.failedResult(cancellationFailure)
      }
    }

    this.failure = null
    const previousMessages = cloneMessages(this.currentMessages)
    const runId = this.dependencies.createId('run')
    const userMessageId = visibleUserText
      ? this.dependencies.createId('message')
      : undefined
    const assistantMessageId = this.dependencies.createId('message')
    const startedAt = this.dependencies.now()
    const userMessage: Message | null = userMessageId && visibleUserText
      ? {
          id: userMessageId,
          role: 'user',
          origin: request.origin,
          content: visibleUserText,
          timestamp: startedAt,
          isStreaming: false,
          finishReason: 'completed',
        }
      : null
    const assistantMessage: Message = {
      id: assistantMessageId,
      role: 'assistant',
      origin: request.origin,
      content: '',
      timestamp: this.dependencies.now(),
      isStreaming: true,
    }
    if (userMessage) this.currentMessages.push(userMessage)
    this.currentMessages.push(assistantMessage)
    this.currentTitle = defaultTitle(this.currentMessages)

    const controller = new AbortController()
    const publicRun: ActiveConversationRun = {
      runId,
      sessionId: this.currentSessionId,
      userMessageId,
      assistantMessageId,
      origin: request.origin,
      phase: 'generating',
      startedAt,
    }
    const settingsSnapshot = Object.freeze({
      ...(this.dependencies.settingsSnapshot?.() ?? {}),
    })
    const internalRun: InternalRun = {
      publicRun,
      controller,
      originMessages: this.currentMessages,
      originTitle: this.currentTitle,
      originCreatedAt: this.currentCreatedAt,
      settingsSnapshot,
      generationTask: null,
      speechTasks: new Set(),
      speechTail: Promise.resolve(),
      finalized: false,
    }
    this.activeRun = internalRun
    this.markMessagesDirty(
      ...(userMessageId
        ? [userMessageId, assistantMessageId]
        : [assistantMessageId]),
    )

    try {
      await this.saveRunDocument(internalRun)
    } catch {
      await this.cancelActiveRun()
      return this.failedResult(PUBLIC_FAILURES.STORAGE_FAILED)
    }

    this.publish(true)
    this.startGeneration(
      internalRun,
      request.prompt.trim(),
      previousMessages,
    )
    return this.okResult()
  }

  private startGeneration(
    run: InternalRun,
    text: string,
    history: Message[],
  ): void {
    const contextBase = {
      runId: run.publicRun.runId,
      sessionId: run.publicRun.sessionId,
      userMessageId: run.publicRun.userMessageId,
      assistantMessageId: run.publicRun.assistantMessageId,
      origin: run.publicRun.origin ?? 'text',
      text,
      history: Object.freeze(
        history.map((message) => Object.freeze(cloneMessage(message))),
      ),
      messageIds: {
        user: run.publicRun.userMessageId,
        assistant: run.publicRun.assistantMessageId,
      },
      settingsSnapshot: run.settingsSnapshot,
      rootAbortSignal: run.controller.signal,
    }
    freezeRunContext(contextBase)

    const context: RunContext = Object.freeze({
      ...contextBase,
      emitToken: (token: string) => this.handleToken(run, token),
      emitTool: (update: RuntimeToolUpdate) => this.handleTool(run, update),
      setPhase: (phase: ConversationRunPhase) => this.setRunPhase(run, phase),
      emitSentence: (sentence: string) => this.handleSentence(run, sentence),
      waitForSpeech: () => this.waitForSpeech(run),
      requestWebpageAuthorization: (url: string) =>
        this.requestWebpageAuthorization(run, url),
    })

    let task: Promise<string | void>
    try {
      task = Promise.resolve(this.dependencies.generate(context))
    } catch (error) {
      task = Promise.reject(
        error instanceof Error ? error : new Error('Generation failed'),
      )
    }
    run.generationTask = task

    void task.then(
      (content) => {
        void this.enqueue(async () => {
          await this.completeRun(run, content)
        })
      },
      (error: unknown) => {
        void this.enqueue(async () => {
          await this.failRun(run, error)
        })
      },
    )
  }

  private handleToken(run: InternalRun, token: string): void {
    if (!this.isLive(run) || typeof token !== 'string' || token.length === 0) {
      return
    }
    const assistant = this.findRunAssistant(run)
    if (!assistant) return
    assistant.content += token
    this.markMessagesDirty(assistant.id)
    this.publish()
  }

  private handleTool(run: InternalRun, update: RuntimeToolUpdate): void {
    if (!this.isLive(run)) return
    const assistant = this.findRunAssistant(run)
    if (!assistant) return
    const existingIndex =
      assistant.toolCalls?.findIndex((tool) => tool.id === update.id) ?? -1
    const nextTool = {
      id: update.id,
      name: update.name,
      arguments: update.arguments ?? {},
      result: update.result,
      status: update.status,
    }
    if (!assistant.toolCalls) assistant.toolCalls = []
    if (existingIndex >= 0) assistant.toolCalls[existingIndex] = nextTool
    else assistant.toolCalls.push(nextTool)
    run.publicRun.phase = 'tool'
    this.markMessagesDirty(assistant.id)
    this.publish()
  }

  private setRunPhase(
    run: InternalRun,
    phase: ConversationRunPhase,
  ): void {
    if (!this.isLive(run)) return
    run.publicRun.phase = phase
    this.publish()
  }

  private handleSentence(run: InternalRun, sentence: string): void {
    if (!this.isLive(run) || !sentence.trim()) return
    run.publicRun.phase = 'tts'
    const speechTask = run.speechTail
      .catch((error: unknown) => {
        if (isConversationCancelled(error)) throw error
      })
      .then(async () => {
        if (!this.isLive(run)) throw new ConversationCancelledError()
        await this.dependencies.speak({
          runId: run.publicRun.runId,
          sessionId: run.publicRun.sessionId,
          text: sentence,
          signal: run.controller.signal,
          settingsSnapshot: run.settingsSnapshot,
        })
      })
    run.speechTasks.add(speechTask)
    run.speechTail = speechTask
    void speechTask.then(
      () => run.speechTasks.delete(speechTask),
      () => run.speechTasks.delete(speechTask),
    )
    this.publish()
  }

  private async waitForSpeech(run: InternalRun): Promise<void> {
    if (!this.isLive(run)) throw new ConversationCancelledError()
    try {
      await run.speechTail
      if (!this.isLive(run)) throw new ConversationCancelledError()
    } catch (error) {
      if (
        run.controller.signal.aborted
        || isConversationCancelled(error)
      ) {
        throw new ConversationCancelledError()
      }
      // TTS is optional. A synthesis failure must not discard a text reply.
    }
  }

  private async completeRun(
    run: InternalRun,
    returnedContent: string | void,
  ): Promise<void> {
    if (!this.isLive(run)) return
    const assistant = this.findRunAssistant(run)
    if (!assistant) return
    if (typeof returnedContent === 'string' && returnedContent.length > 0) {
      assistant.content = returnedContent
    }
    assistant.isStreaming = false
    assistant.finishReason = 'completed'
    run.finalized = true
    this.activeRun = null
    this.rejectRunAuthorizations(run.publicRun.runId)
    this.markMessagesDirty(assistant.id)

    try {
      await this.saveRunDocument(run)
    } catch {
      assistant.finishReason = 'failed'
      this.failure = { ...PUBLIC_FAILURES.STORAGE_FAILED }
      if (run.publicRun.sessionId === this.currentSessionId) {
        this.currentDocumentDirty = true
      }
    }
    this.publish(true)
  }

  private async failRun(run: InternalRun, error: unknown): Promise<void> {
    if (!this.isLive(run)) return
    if (isConversationCancelled(error) || run.controller.signal.aborted) {
      await this.finalizeCancelledRun(run)
      return
    }

    const assistant = this.findRunAssistant(run)
    if (!assistant) return
    assistant.isStreaming = false
    assistant.finishReason = 'failed'
    run.finalized = true
    this.activeRun = null
    this.rejectRunAuthorizations(run.publicRun.runId)
    this.failure = { ...PUBLIC_FAILURES.GENERATION_FAILED }
    this.markMessagesDirty(assistant.id)
    try {
      await this.saveRunDocument(run)
    } catch {
      this.failure = { ...PUBLIC_FAILURES.STORAGE_FAILED }
      if (run.publicRun.sessionId === this.currentSessionId) {
        this.currentDocumentDirty = true
      }
    }
    this.publish(true)
  }

  private async cancelActiveRun(): Promise<PublicFailure | null> {
    const run = this.activeRun
    if (!run) return null
    run.publicRun.phase = 'cancelling'
    run.controller.abort(new ConversationCancelledError())
    this.rejectRunAuthorizations(run.publicRun.runId)
    this.dependencies.onAudioReset?.(run.publicRun.runId)
    this.audioResetPending = true
    const persistenceFailure = await this.finalizeCancelledRun(run)

    const generationTask = run.generationTask
    if (generationTask) {
      const timeoutMs = this.dependencies.cancellationTimeoutMs ?? 2_000
      await Promise.race([
        generationTask.catch(() => undefined),
        new Promise<void>((resolve) => {
          setTimeout(resolve, timeoutMs)
        }),
      ])
    }
    return persistenceFailure
  }

  private async finalizeCancelledRun(
    run: InternalRun,
  ): Promise<PublicFailure | null> {
    if (run.finalized) return null
    const assistant = this.findRunAssistant(run)
    if (assistant) {
      assistant.isStreaming = false
      assistant.finishReason = 'cancelled'
      this.markMessagesDirty(assistant.id)
    }
    run.finalized = true
    if (this.activeRun === run) this.activeRun = null
    try {
      await this.saveRunDocument(run)
    } catch {
      this.failure = { ...PUBLIC_FAILURES.STORAGE_FAILED }
      if (run.publicRun.sessionId === this.currentSessionId) {
        this.currentDocumentDirty = true
      }
      this.publish(true)
      return { ...PUBLIC_FAILURES.STORAGE_FAILED }
    }
    this.publish(true)
    return null
  }

  private async switchSession(
    sessionId: string,
  ): Promise<ConversationCommandResult> {
    if (typeof sessionId !== 'string' || !sessionId) {
      return this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND)
    }
    const cancellationFailure = await this.cancelActiveRun()
    if (cancellationFailure) return this.failedResult(cancellationFailure)
    const pendingFailure = await this.persistPendingCurrentDocument()
    if (pendingFailure) return this.failedResult(pendingFailure)
    let document: SessionDocument | null
    try {
      document = await this.dependencies.sessions.load(sessionId)
    } catch {
      return this.failedResult(PUBLIC_FAILURES.STORAGE_FAILED)
    }
    if (!document) {
      return this.failedResult(PUBLIC_FAILURES.SESSION_NOT_FOUND)
    }
    this.currentSessionId = sessionId
    this.applySessionDocument(document)
    this.failure = null
    this.publish(true)
    return this.okResult()
  }

  private async newSession(): Promise<ConversationCommandResult> {
    const cancellationFailure = await this.cancelActiveRun()
    if (cancellationFailure) return this.failedResult(cancellationFailure)
    const pendingFailure = await this.persistPendingCurrentDocument()
    if (pendingFailure) return this.failedResult(pendingFailure)
    this.currentSessionId = this.dependencies.createId('session')
    this.currentMessages = []
    this.currentTitle = '新对话'
    this.currentCreatedAt = this.dependencies.now()
    this.failure = null
    this.publish(true)
    return this.okResult()
  }

  private async deleteSession(
    sessionId: string,
  ): Promise<ConversationCommandResult> {
    if (typeof sessionId !== 'string' || !sessionId) {
      return this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND)
    }
    if (sessionId === this.currentSessionId) {
      const cancellationFailure = await this.cancelActiveRun()
      if (cancellationFailure) return this.failedResult(cancellationFailure)
    }
    try {
      await this.dependencies.sessions.delete(sessionId)
    } catch {
      return this.failedResult(PUBLIC_FAILURES.STORAGE_FAILED)
    }
    if (sessionId === this.currentSessionId) {
      this.currentSessionId = this.dependencies.createId('session')
      this.currentMessages = []
      this.currentTitle = '新对话'
      this.currentCreatedAt = this.dependencies.now()
    }
    this.failure = null
    this.publish(true)
    return this.okResult()
  }

  private async deleteMessage(
    messageId: string,
  ): Promise<ConversationCommandResult> {
    if (typeof messageId !== 'string' || !messageId) {
      return this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND)
    }
    if (
      this.activeRun
      && (
        this.activeRun.publicRun.userMessageId === messageId
        || this.activeRun.publicRun.assistantMessageId === messageId
      )
    ) {
      const cancellationFailure = await this.cancelActiveRun()
      if (cancellationFailure) return this.failedResult(cancellationFailure)
    }
    const messageIndex = this.currentMessages.findIndex(
      (message) => message.id === messageId,
    )
    if (messageIndex >= 0) this.currentMessages.splice(messageIndex, 1)
    this.currentTitle = defaultTitle(this.currentMessages)
    if (this.activeRun) this.activeRun.originTitle = this.currentTitle
    this.currentDocumentDirty = true
    try {
      await this.saveCurrentDocument()
    } catch {
      return this.failedResult(PUBLIC_FAILURES.STORAGE_FAILED)
    }
    this.publish(true)
    return this.okResult()
  }

  private requestWebpageAuthorization(
    run: InternalRun,
    url: string,
  ): Promise<void> {
    if (!this.isLive(run)) {
      return Promise.reject(new ConversationCancelledError())
    }
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      return Promise.reject(new Error('Invalid webpage URL'))
    }

    const requestId = this.dependencies.createId('authorization')
    const timeoutMs = this.dependencies.authorizationTimeoutMs ?? 60_000
    const prompt: WebpageAuthorizationPrompt = {
      requestId,
      runId: run.publicRun.runId,
      url,
      expiresAt: this.dependencies.now() + timeoutMs,
    }

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAuthorizations.delete(requestId)
        reject(new Error(PUBLIC_FAILURES.WEBPAGE_DENIED.message))
        if (this.isLive(run)) {
          run.publicRun.phase = 'tool'
          this.publish(true)
        }
      }, timeoutMs)
      this.pendingAuthorizations.set(requestId, {
        prompt,
        resolve,
        reject,
        timer,
      })
      run.publicRun.phase = 'authorizing'
      this.publish(true)
    })
  }

  private resolveWebpageAuthorization(
    requestId: string,
    allowed: boolean,
  ): ConversationCommandResult {
    const pending = this.pendingAuthorizations.get(requestId)
    if (!pending) {
      return this.failedResult(PUBLIC_FAILURES.INVALID_COMMAND)
    }
    this.pendingAuthorizations.delete(requestId)
    clearTimeout(pending.timer)
    if (allowed) pending.resolve()
    else pending.reject(new Error(PUBLIC_FAILURES.WEBPAGE_DENIED.message))
    if (
      this.activeRun
      && this.activeRun.publicRun.runId === pending.prompt.runId
    ) {
      this.activeRun.publicRun.phase = 'tool'
    }
    this.publish(true)
    return this.okResult()
  }

  private rejectRunAuthorizations(runId: string): void {
    for (const [requestId, pending] of this.pendingAuthorizations) {
      if (pending.prompt.runId !== runId) continue
      clearTimeout(pending.timer)
      pending.reject(new ConversationCancelledError())
      this.pendingAuthorizations.delete(requestId)
    }
  }

  private rejectAllAuthorizations(error: Error): void {
    for (const pending of this.pendingAuthorizations.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pendingAuthorizations.clear()
  }

  private currentAuthorizationPrompt(): WebpageAuthorizationPrompt | null {
    const runId = this.activeRun?.publicRun.runId
    if (!runId) return null
    for (const pending of this.pendingAuthorizations.values()) {
      if (pending.prompt.runId === runId) return { ...pending.prompt }
    }
    return null
  }

  private isLive(run: InternalRun): boolean {
    return (
      !run.finalized
      && this.activeRun === run
      && !run.controller.signal.aborted
    )
  }

  private findRunAssistant(run: InternalRun): Message | undefined {
    return run.originMessages.find(
      (message) => message.id === run.publicRun.assistantMessageId,
    )
  }

  private async saveRunDocument(run: InternalRun): Promise<void> {
    await this.dependencies.sessions.save(run.publicRun.sessionId, {
      title: run.originTitle,
      messages: cloneMessages(run.originMessages),
      createdAt: run.originCreatedAt,
      updatedAt: this.dependencies.now(),
    })
    if (
      run.publicRun.sessionId === this.currentSessionId
      && run.originMessages === this.currentMessages
    ) {
      this.currentDocumentDirty = false
    }
  }

  private async saveCurrentDocument(): Promise<void> {
    await this.dependencies.sessions.save(this.currentSessionId, {
      title: this.currentTitle,
      messages: cloneMessages(this.currentMessages),
      createdAt: this.currentCreatedAt,
      updatedAt: this.dependencies.now(),
    })
    this.currentDocumentDirty = false
  }

  private async persistPendingCurrentDocument(): Promise<PublicFailure | null> {
    if (!this.currentDocumentDirty) return null
    try {
      await this.saveCurrentDocument()
      return null
    } catch {
      this.failure = { ...PUBLIC_FAILURES.STORAGE_FAILED }
      return { ...PUBLIC_FAILURES.STORAGE_FAILED }
    }
  }

  private applySessionDocument(document: SessionDocument): void {
    this.currentMessages = cloneMessages(document.messages).map((message) => {
      if (!message.isStreaming) return message
      return {
        ...message,
        isStreaming: false,
        finishReason: message.finishReason ?? 'cancelled',
      }
    })
    this.currentTitle = document.title || defaultTitle(this.currentMessages)
    this.currentCreatedAt = document.createdAt || this.dependencies.now()
  }

  private markMessagesDirty(...messageIds: string[]): void {
    for (const messageId of messageIds) this.dirtyMessageIds.add(messageId)
  }

  private publish(immediate = false): void {
    this.revision += 1
    if (immediate) {
      this.flushUpdate()
      return
    }
    if (this.publishTimer) return
    this.publishTimer = setTimeout(
      () => this.flushUpdate(),
      this.dependencies.updateIntervalMs ?? 33,
    )
  }

  private flushUpdate(): void {
    if (this.publishTimer) {
      clearTimeout(this.publishTimer)
      this.publishTimer = null
    }
    if (this.listeners.size === 0) {
      this.dirtyMessageIds.clear()
      this.audioResetPending = false
      return
    }
    const snapshot = this.snapshot()
    const dirty = this.dirtyMessageIds
    const messageUpserts = snapshot.messages.filter((message) =>
      dirty.has(message.id),
    )
    const update: ConversationUpdate = {
      revision: snapshot.revision,
      runId: snapshot.run?.runId ?? null,
      sessionId: snapshot.sessionId,
      phase: snapshot.run?.phase ?? 'idle',
      snapshot,
      messageUpserts,
      terminal: snapshot.run === null,
      ...(this.audioResetPending ? { audioReset: true } : {}),
    }
    this.dirtyMessageIds.clear()
    this.audioResetPending = false
    for (const listener of this.listeners) listener(update)
  }

  private okResult(): ConversationCommandResult {
    return {
      ok: true,
      snapshot: this.snapshot(),
    }
  }

  private failedResult(failure: PublicFailure): ConversationCommandResult {
    this.failure = { ...failure }
    this.publish(true)
    return {
      ok: false,
      snapshot: this.snapshot(),
      failure: { ...failure },
    }
  }
}

export function createConversationRuntime(
  dependencies: ConversationRuntimeDependencies,
): ConversationRuntime {
  return new ConversationRuntimeImpl(dependencies)
}
