/** OneBot v11 message payload normalization into `chat.message` automation events. */
import { describe, expect, it } from 'vitest'
import { parseOneBotMessageEvent } from '../src/index.ts'

const parse = (payload: Record<string, unknown>) => parseOneBotMessageEvent({ post_type: 'message', ...payload }, 'fallback-id', 1000)

describe('parseOneBotMessageEvent', () => {
  it('ignores events that are not messages', () => {
    expect(parseOneBotMessageEvent({ post_type: 'meta_event' }, 'fallback-id', 1000)).toBeUndefined()
  })

  it('names a group message by its group, sender card, and message id', () => {
    expect(parse({
      message_type: 'group', group_id: 42n, user_id: true, message_id: 7, raw_message: 'hi', sender: { card: '  Boss  ', nickname: 'Alice' },
    })).toMatchObject({
      id: 'onebot:7', kind: 'chat.message', at: 1000, trust: 'untrusted', data: { channel: 'qq:group:42', text: 'hi', sender: 'Boss' },
    })
  })

  it('falls back from a blank card to the nickname, then the user id, then a placeholder', () => {
    expect(parse({ user_id: 5, sender: { card: ' ', nickname: ' Nick ' } })?.data).toMatchObject({ sender: 'Nick' })
    expect(parse({ user_id: 5, sender: { card: 3, nickname: ' ' } })?.data).toMatchObject({ sender: '5' })
    expect(parse({ sender: null })?.data).toMatchObject({ sender: 'qq-user', channel: 'qq:private:unknown' })
    expect(parse({ user_id: {}, message_type: 'group' })?.data).toMatchObject({ channel: 'qq:private:unknown' })
  })

  it('reads the text of a string message, of a segment array, or of neither', () => {
    expect(parse({ message: 'plain' })?.data).toMatchObject({ text: 'plain' })
    expect(parse({
      message: [
        { type: 'text', data: { text: 'a' } },
        { type: 'image', data: { file: 'x.png' } },
        { type: 'text', data: { text: 7 } },
        { type: 'text', data: { text: {} } },
        { type: 'text', data: null },
        { type: 'text' },
        'stray',
        null,
      ],
    })?.data).toMatchObject({ text: 'a7' })
    expect(parse({ message: 12 })?.data).toMatchObject({ text: '' })
    expect(parse({})?.id).toBe('fallback-id')
  })

  it('carries a non-blank scope page and drops a blank one', () => {
    expect(parse({ scopePage: ' page-1 ' })).toMatchObject({ scopePage: 'page-1' })
    expect(parse({ scopePage: '  ' })).not.toHaveProperty('scopePage')
  })
})
