/** Attached files and latest command output read from one event window. */
import { describe, expect, it, vi } from 'vitest'
import type { SessionEventLikeEntry, SessionEventSource, SessionEventWindow } from '@moonweaveai/orsus-api-session-controller/client'
import { EMPTY_FACTS, latestExchangeSource, latestQuestionSource, summaryFacts, summaryFactsSource } from '../src/client/summary-facts.ts'

const entry = (type: string, data: unknown, time = 0): SessionEventLikeEntry =>
  ({ type: 'event', event: { type, data, time, seq: 0 } }) as never

const call = (callId: string, args: string, time: number): SessionEventLikeEntry =>
  entry('tool/call', { callId, name: 'bash', arguments: args }, time)

const result = (toolCallId: string, text: string, time: number, isError = false): SessionEventLikeEntry =>
  entry('tool/result', { effectKind: 'run', message: { toolCallId, isError, content: [{ type: 'text', text }] } }, time)

const message = (...names: string[]): SessionEventLikeEntry =>
  entry('user/message', { content: names.map(name => ({ type: 'file', attachment: { name } })) })

describe('summaryFacts', () => {
  it('is empty for an empty window', () => {
    expect(summaryFacts([])).toEqual(EMPTY_FACTS)
  })

  it('lists each attached file once and keeps the latest command with its tool name, description and outcome', () => {
    const facts = summaryFacts([
      message('a.txt', 'b.txt'),
      message('a.txt'),
      call('1', '{"command":"pnpm test","description":"Run unit tests"}', 100),
      result('1', ' ok ', 250),
      call('2', '{"command":', 300),
      result('2', 'boom', 400, true),
    ])
    expect(facts.attachments).toEqual(['a.txt', 'b.txt'])
    expect(facts.output).toEqual({ toolName: 'bash', command: 'bash', text: 'boom', failed: true, durationMs: 100 })
    const described = summaryFacts([
      call('1', '{"command":"pnpm test","description":"  Run unit tests  "}', 100),
      result('1', 'ok', 250),
    ])
    expect(described.output).toEqual({
      toolName: 'bash', command: 'pnpm test', description: 'Run unit tests', text: 'ok', failed: false, durationMs: 150,
    })
  })

  it('reports no duration when the call left the loaded window', () => {
    expect(summaryFacts([result('gone', 'x', 5)]).output).toEqual({ toolName: '', command: '', text: 'x', failed: false, durationMs: undefined })
  })
})

describe('summaryFactsSource', () => {
  it('keeps the previous value across appends that cannot change the facts', () => {
    let window: SessionEventWindow = { entries: [message('a.txt')], hasMore: false, revision: 1, change: { kind: 'replace', entries: [] } }
    const stop = vi.fn()
    const source: SessionEventSource = { getSnapshot: () => window, subscribe: () => stop }
    const facts = summaryFactsSource(source)
    const first = facts.getSnapshot()
    expect(facts.subscribe(() => undefined)).toBe(stop)
    const text = entry('assistant/message', {})
    window = { ...window, entries: [...window.entries, text], revision: 2, change: { kind: 'append', entries: [text] } }
    expect(facts.getSnapshot()).toBe(first)
    const attached = message('b.txt')
    window = { ...window, entries: [...window.entries, attached], revision: 3, change: { kind: 'append', entries: [attached] } }
    expect(facts.getSnapshot().attachments).toEqual(['a.txt', 'b.txt'])
  })
})

describe('summaryFacts content that is not a file or text', () => {
  it('takes only file names from a message and only text from a result', () => {
    const facts = summaryFacts([
      entry('user/message', { content: [{ type: 'text', text: 'see' }] }),
      entry('tool/result', { effectKind: 'run', message: { toolCallId: 'x', content: [{ type: 'image' }, { type: 'text', text: 'ok' }] } }),
    ])
    expect(facts).toEqual({ attachments: [], output: { toolName: '', command: '', text: 'ok', failed: false, durationMs: undefined } })
  })

  it('reads an unchanged window once', () => {
    const window: SessionEventWindow = { entries: [message('a.txt')], hasMore: false, revision: 1, change: { kind: 'replace', entries: [] } }
    const facts = summaryFactsSource({ getSnapshot: () => window, subscribe: () => () => undefined })
    expect(facts.getSnapshot()).toBe(facts.getSnapshot())
  })
})

describe('latestQuestionSource', () => {
  it('follows the latest message a person sent with text', () => {
    const said = (...content: unknown[]): SessionEventLikeEntry => entry('user/message', { content })
    let entries: SessionEventLikeEntry[] = [said({ type: 'file', attachment: { name: 'a' } })]
    const stop = vi.fn()
    const source = latestQuestionSource({
      getSnapshot: () => ({ entries, hasMore: false, revision: 1, change: { kind: 'replace', entries: [] } }),
      subscribe: () => stop,
    })
    expect(source.subscribe(() => undefined)).toBe(stop)
    expect(source.getSnapshot()).toBeUndefined()
    entries = [
      said({ type: 'text', text: 'first' }), said({ type: 'text', text: ' why? ' }, { type: 'image' }),
      said({ type: 'text', text: '  ' }), entry('assistant/message', {}),
    ]
    expect(source.getSnapshot()).toBe('why?')
  })
})

describe('latestExchangeSource', () => {
  const user = { event: { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Why?' }] } } }
  const answer = { event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Because.' }] } } } }
  const read = (entries: readonly object[]) => latestExchangeSource({
    subscribe: () => () => {}, getSnapshot: () => ({ entries }),
  } as never).getSnapshot()

  it('hands over the latest question with its answer once there is one', () => {
    expect(read([])).toBeUndefined()
    expect(read([answer, user])).toBe('Why?')
    expect(read([user, answer])).toBe('Why?\n\nBecause.')
  })
})
