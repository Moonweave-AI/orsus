import { describe, expect, it } from 'vitest'
import { SessionSeq, type SessionEvent, type SessionEventMap, type SessionEventType } from '@moonweaveai/dsh-session'
import { channelReply } from '../src/chat/run-reply.ts'

const run = { channelId: 'channel-x', messageId: 'msg-one', sessionId: 'resident-session' }
const resident = 'resident-id'
const source = { kind: 'duty-trigger', source: 'space-chat', ref: run.channelId, eventId: `chat:${run.messageId}:${resident}` }

function event<T extends SessionEventType>(type: T, data: SessionEventMap[T]): SessionEvent<T> {
  return { type, data, seq: SessionSeq(0), time: 0 } as SessionEvent<T>
}

function user(source: object) {
  type Message = SessionEventMap['user/message']
  return event('user/message', { role: 'user', id: 'fixture' as Message['id'], source: source as Message['source'], content: [] })
}

const first = event('turn/start', { turn: 1 })
const step = event('step/start', { turn: 1, step: 1 })
type AssistantMessage = SessionEventMap['assistant/message']['message']
const assistant = event('assistant/message', { turn: 1, step: 1, stream: [], message: {
  id: 'assistant-fixture' as AssistantMessage['id'], role: 'assistant', source: { kind: 'model', provider: 'qa', model: 'model' },
  content: [{ type: 'text', text: 'Visible answer' }, { type: 'reasoning', text: 'Internal reasoning' }],
} })
const completed = event('turn/end', { turn: 1, reason: { kind: 'completed' } })

describe('channel replies', () => {
  it('only returns settled assistant text from the exact first channel input', () => {
    const events = [first, step, user(source), user({ kind: 'runtime-context', form: 'snapshot' }),
      user({ kind: 'time-context', form: 'snapshot' }), assistant]
    expect(channelReply(events, run, resident)).toEqual({ status: 'pending' })
    expect(channelReply([...events, completed], run, resident)).toEqual({ status: 'ready', markdown: 'Visible answer' })
  })

  it('withholds a turn containing another channel or human input', () => {
    for (const other of [{ ...source, ref: 'other-channel' }, { kind: 'user' }]) {
      expect(channelReply([first, step, user(source), assistant, user(other), completed], run, resident)).toEqual({ status: 'unavailable' })
    }
    expect(channelReply([first, step, user({ ...source, eventId: 'chat:msg-one:another-resident' }), assistant, completed], run, resident))
      .toEqual({ status: 'pending' })
  })

  it('ignores Session events that do not change the reply', () => {
    const other = event('step/end', { turn: 1, step: 1 })
    expect(channelReply([first, step, user(source), other, assistant, other, completed], run, resident))
      .toEqual({ status: 'ready', markdown: 'Visible answer' })
  })
})
