/** Unit tests for {@link ReplyStreams} and {@link replyFromAssistantMessage}. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReplyStreams, replyFromAssistantMessage } from '../src/reply-stream.ts'
import type { ScreenBarReply } from '../src/types.ts'

afterEach(() => {
  vi.useRealTimers()
})

function textDelta(text: string, index?: number): Record<string, unknown> {
  return {
    type: 'chunk',
    chunk: {
      type: 'text-delta',
      text,
      ...(index === undefined ? {} : { index }),
    },
  }
}

describe('ReplyStreams', () => {
  it('joins deltas across multiple text blocks and throttles updates to at most once per interval', () => {
    vi.useFakeTimers()
    const sent: Array<{ readonly sessionId: string; readonly reply: ScreenBarReply }> = []
    const streams = new ReplyStreams({
      maxChars: 200,
      intervalMs: 80,
      send: (sessionId, reply) => { sent.push({ sessionId, reply }) },
    })

    streams.accept('sess-1', { type: 'start' })
    streams.accept('sess-1', textDelta('First ', 0))
    streams.accept('sess-1', textDelta('paragraph.', 0))
    streams.accept('sess-1', textDelta('Second paragraph.', 1))

    expect(sent).toEqual([])
    vi.advanceTimersByTime(79)
    expect(sent).toEqual([])

    vi.advanceTimersByTime(1)
    expect(sent).toEqual([
      {
        sessionId: 'sess-1',
        reply: { text: 'First paragraph.\n\nSecond paragraph.', streaming: true },
      },
    ])

    streams.accept('sess-1', textDelta(' More', 1))
    streams.accept('sess-1', textDelta(' words.', 1))
    vi.advanceTimersByTime(79)
    expect(sent).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual({
      sessionId: 'sess-1',
      reply: { text: 'First paragraph.\n\nSecond paragraph. More words.', streaming: true },
    })

    streams.accept('sess-1', { type: 'end' })
    expect(sent[2]).toEqual({
      sessionId: 'sess-1',
      reply: { text: 'First paragraph.\n\nSecond paragraph. More words.', streaming: false },
    })
  })

  it('settles immediately on finishMessage and lets the finished message win over pending streamed deltas', () => {
    vi.useFakeTimers()
    const sent: Array<{ readonly sessionId: string; readonly reply: ScreenBarReply }> = []
    const streams = new ReplyStreams({
      maxChars: 200,
      intervalMs: 80,
      send: (sessionId, reply) => { sent.push({ sessionId, reply }) },
    })

    streams.accept('sess-1', textDelta('Draft that gets corrected'))
    expect(sent).toEqual([])

    streams.finishMessage('sess-1', {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'internal check' },
        { type: 'text', text: 'Authoritative first block.' },
        { type: 'text', text: 'Authoritative second block.' },
      ],
    })
    expect(sent).toEqual([
      {
        sessionId: 'sess-1',
        reply: {
          text: 'Authoritative first block.\n\nAuthoritative second block.',
          streaming: false,
        },
      },
    ])

    // Cancelled stream timer must not overwrite the settled message afterwards.
    vi.advanceTimersByTime(200)
    expect(sent).toHaveLength(1)

    // Repeating the identical settled message does not emit a duplicate update.
    streams.finishMessage('sess-1', {
      content: 'Authoritative first block.\n\nAuthoritative second block.',
    })
    expect(sent).toHaveLength(1)
  })

  it('keeps the first message on screen until the first words of a second message arrive', () => {
    vi.useFakeTimers()
    const sent: Array<{ readonly sessionId: string; readonly reply: ScreenBarReply }> = []
    const streams = new ReplyStreams({
      maxChars: 200,
      intervalMs: 50,
      send: (sessionId, reply) => { sent.push({ sessionId, reply }) },
    })

    streams.finishMessage('sess-1', { content: 'Checking the open window.' })
    expect(sent).toHaveLength(1)

    // Opening a second message and emitting non-text chunks leaves the first message untouched.
    streams.accept('sess-1', { type: 'start' })
    streams.accept('sess-1', { type: 'chunk', chunk: { type: 'reasoning', text: 'looking at button' } })
    streams.accept('sess-1', { type: 'chunk', chunk: { type: 'tool-call', name: 'cua' } })
    vi.advanceTimersByTime(100)
    expect(sent).toHaveLength(1)

    // First text delta of the new message replaces the prior text rather than appending to it.
    streams.accept('sess-1', textDelta('Exported the PDF.'))
    vi.advanceTimersByTime(50)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual({
      sessionId: 'sess-1',
      reply: { text: 'Exported the PDF.', streaming: true },
    })
  })

  it('clears the previous reply with empty text on startTurn and ignores unknown sessions', () => {
    vi.useFakeTimers()
    const sent: Array<{ readonly sessionId: string; readonly reply: ScreenBarReply }> = []
    const streams = new ReplyStreams({
      maxChars: 200,
      intervalMs: 50,
      send: (sessionId, reply) => { sent.push({ sessionId, reply }) },
    })

    streams.startTurn('never-seen')
    expect(sent).toEqual([])

    streams.accept('sess-1', textDelta('Pending words'))
    streams.startTurn('sess-1')
    expect(sent).toEqual([
      { sessionId: 'sess-1', reply: { text: '', streaming: false } },
    ])

    vi.advanceTimersByTime(100)
    expect(sent).toHaveLength(1)

    streams.startTurn('sess-1')
    expect(sent).toHaveLength(1)
  })

  it('clips text past maxChars and marks truncated only when over the limit', () => {
    vi.useFakeTimers()
    const sent: ScreenBarReply[] = []
    const streams = new ReplyStreams({
      maxChars: 10,
      intervalMs: 40,
      send: (_sessionId, reply) => { sent.push(reply) },
    })

    streams.accept('sess-1', textDelta('0123456789'))
    vi.advanceTimersByTime(40)
    expect(sent[0]).toEqual({ text: '0123456789', streaming: true })
    expect('truncated' in sent[0]!).toBe(false)

    streams.accept('sess-1', textDelta('abcdef'))
    vi.advanceTimersByTime(40)
    expect(sent[1]).toEqual({ text: '0123456789', streaming: true, truncated: true })

    streams.finishMessage('sess-1', { content: '0123456789abcdef' })
    expect(sent[2]).toEqual({ text: '0123456789', streaming: false, truncated: true })
  })

  it('ignores tool-call chunks, reasoning chunks, and malformed frames or messages', () => {
    vi.useFakeTimers()
    const send = vi.fn()
    const streams = new ReplyStreams({ maxChars: 100, intervalMs: 30, send })

    for (const ignored of [
      null,
      undefined,
      'frame',
      42,
      {},
      { type: 'end' },
      { type: 'chunk' },
      { type: 'chunk', chunk: null },
      { type: 'chunk', chunk: { type: 'tool-call', callId: 'c1', name: 'bash' } },
      { type: 'chunk', chunk: { type: 'tool-call-delta', argsTextDelta: '{}' } },
      { type: 'chunk', chunk: { type: 'reasoning', text: 'hidden reasoning' } },
      { type: 'chunk', chunk: { type: 'reasoning-delta', text: 'hidden delta' } },
      { type: 'chunk', chunk: { type: 'text-delta', text: '' } },
      { type: 'chunk', chunk: { type: 'text-delta', text: 99 } },
      { type: 'chunk', chunk: { type: 'text-delta', text: '   \n  ' } },
    ]) {
      streams.accept('sess-1', ignored)
    }

    for (const emptyMessage of [
      null,
      'not-a-record',
      { content: '   ' },
      { content: [{ type: 'tool-call', name: 'bash' }, { type: 'reasoning', text: 'thought' }] },
      { content: 123 },
    ]) {
      expect(replyFromAssistantMessage(emptyMessage)).toBeUndefined()
      streams.finishMessage('sess-1', emptyMessage)
    }

    vi.advanceTimersByTime(200)
    expect(send).not.toHaveBeenCalled()
  })

  it('cancels pending timer publications on delete and dispose', () => {
    vi.useFakeTimers()
    const send = vi.fn()
    const streams = new ReplyStreams({ maxChars: 100, intervalMs: 60, send })

    streams.accept('sess-1', textDelta('Cancelled single'))
    streams.delete('sess-1')
    vi.advanceTimersByTime(100)
    expect(send).not.toHaveBeenCalled()

    streams.accept('sess-2', textDelta('Cancelled first'))
    streams.accept('sess-3', textDelta('Cancelled second'))
    streams.dispose()
    vi.advanceTimersByTime(100)
    expect(send).not.toHaveBeenCalled()
  })
})
