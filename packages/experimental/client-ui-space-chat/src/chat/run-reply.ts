/** Read only assistant output attributable to the channel message that opened a settled turn. */
import type { SessionEvent } from '@moonweaveai/dsh-session'
import type { ChatRunReply, ChatRunReplyRequest } from './types.ts'

function admits(source: object, target: ChatRunReplyRequest, resident: string): boolean {
  const fields = source as Readonly<Record<string, unknown>>
  if (fields['kind'] === 'chat') return fields['channelId'] === target.channelId && fields['messageId'] === target.messageId
  return fields['kind'] === 'duty-trigger' && fields['source'] === 'space-chat' && fields['ref'] === target.channelId
    && fields['eventId'] === `chat:${target.messageId}:${resident}`
}

function isModelContext(source: object): boolean {
  const fields = source as Readonly<Record<string, unknown>>
  return fields['form'] === 'snapshot' && (fields['kind'] === 'runtime-context' || fields['kind'] === 'time-context')
}

/**
 * Project completed assistant text from a turn opened by one exact channel message.
 * @param events - the durable Session log.
 * @param target - the authorized channel message and its Session.
 * @param resident - resident identity bound to that Session and message.
 * @returns pending status, completed Markdown, or unavailable for an interrupted or mixed-input turn.
 */
export function channelReply(events: readonly SessionEvent[], target: ChatRunReplyRequest, resident: string): ChatRunReply {
  let opensTurn = false
  let mixed = false
  let step = 0
  let text: string[] = []
  let reply: ChatRunReply = { status: 'pending' }
  for (const event of events) {
    switch (event.type) {
      case 'turn/start':
        opensTurn = false
        mixed = false
        step = 0
        text = []
        break
      case 'step/start':
        step = event.data.step
        break
      case 'user/message':
        if (admits(event.data.source, target, resident)) opensTurn ||= step === 1
        else if (!isModelContext(event.data.source)) mixed = true
        break
      case 'assistant/message':
        if (!opensTurn || mixed || event.data.interrupted) break
        for (const block of event.data.message.content) {
          if (block.type === 'text') text.push(block.text)
        }
        break
      case 'turn/end':
        if (opensTurn) reply = mixed || text.length === 0 || event.data.reason.kind !== 'completed'
          ? { status: 'unavailable' }
          : { status: 'ready', markdown: text.join('\n\n') }
        break
      default:
        // Other Session events, including ones merged in by plugins, do not change the reply.
        break
    }
  }
  return reply
}
