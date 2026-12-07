import type { AgentSession, SessionEntry } from '@earendil-works/pi-coding-agent'
import type { Message, ToolCall } from '../../shared/types'

type NativeMessage = AgentSession['messages'][number]

export function projectSession(
  entries: SessionEntry[], live?: NativeMessage, running = false,
  toolUpdates: ReadonlyMap<string, Partial<ToolCall>> = new Map(),
): Message[] {
  const messages: Message[] = []
  const tools = new Map<string, ToolCall>()
  const seenIds = new Map<string, number>()
  let origin: Message['origin'] = 'text'
  let visibleUserText: string | undefined
  const native = entries.flatMap(entry => {
    if (entry.type === 'custom' && entry.customType === 'furina-turn') {
      const data = entry.data as { origin?: Message['origin']; visibleUserText?: string }
      origin = data.origin ?? 'text'
      visibleUserText = data.visibleUserText
    }
    return entry.type === 'message' ? [{ message: entry.message, origin, visibleUserText }] : []
  })
  if (live && !native.some(item => item.message === live)) native.push({ message: live, origin, visibleUserText })
  for (const item of native) {
    const message = item.message
    if (message.role === 'toolResult') {
      const tool = tools.get(message.toolCallId)
      if (tool) {
        tool.result = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').slice(0, 50_000)
        tool.status = message.isError ? 'error' : 'done'
        const details = message.details as Record<string, unknown> | undefined
        if (typeof details?.diff === 'string') tool.diff = details.diff.slice(0, 32_000)
        if (typeof details?.exitCode === 'number') tool.exitCode = details.exitCode
        if (typeof details?.durationMs === 'number') tool.durationMs = details.durationMs
      }
      continue
    }
    if (message.role !== 'user' && message.role !== 'assistant') continue
    if (message.role === 'user' && item.origin === 'proactive') continue
    const content = typeof message.content === 'string' ? message.content
      : message.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const baseId = `msg_${message.role}_${message.timestamp}`
    const occurrence = (seenIds.get(baseId) ?? 0) + 1
    seenIds.set(baseId, occurrence)
    const display: Message = {
      id: occurrence === 1 ? baseId : `${baseId}_${occurrence}`, role: message.role,
      timestamp: message.timestamp, origin: item.origin,
      content: message.role === 'user' ? item.visibleUserText ?? content : content,
    }
    if (message.role === 'assistant') {
      const isStreaming = running && message === live
      display.isStreaming = isStreaming
      if (!isStreaming) {
        display.finishReason = message.stopReason === 'aborted' ? 'cancelled' : message.stopReason === 'error' ? 'failed' : 'completed'
      }
      display.toolCalls = message.content.filter(block => block.type === 'toolCall').map(block => {
        const tool: ToolCall = {
          id: block.id, name: block.name, arguments: block.arguments,
          status: running ? 'pending' : 'error',
          ...toolUpdates.get(block.id),
        }
        tools.set(tool.id, tool)
        return tool
      })
    }
    messages.push(display)
  }
  return messages
}
