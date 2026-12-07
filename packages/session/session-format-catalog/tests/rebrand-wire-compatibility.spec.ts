/** Package branding does not change released Session event identifiers or their validation. */
import { expect, it } from 'vitest'
import type { SessionFormatEvent } from '@moonweaveai/orsus-session-format'
import { createSessionFormatCatalogWithChildren } from '../src/index.ts'

const id = 'released-provider-events'
const search = { endpoint: 'https://example.test/messages', apiVersion: '2023-06-01', body: {
  model: 'historical-model', max_tokens: 100, messages: [{ role: 'user', content: [{ type: 'text', text: 'search' }] }],
  tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }],
} }

function restore(version: number, events: readonly SessionFormatEvent[]) {
  const reader = createSessionFormatCatalogWithChildren([]).createRestore({ type: 'session', version, id, createdAt: 1,
    delegationDepth: 0, ...(version >= 2 ? { isSeeded: false } : {}) }, { recovery: 'strict', validation: 'current' })
  for (const event of events) reader.decodeRow(event)
  return reader.finish()
}

it.each([0, 1, 2, 3, 4])('preserves released provider event tags and payloads when reading format v%i', (version) => {
  const events: SessionFormatEvent[] = [
    { type: 'web/deepseek-search-llm-request', seq: 0, time: 1, data: search },
    { type: 'session-log-deepseek/delivery-accepted', seq: 1, time: 2,
      data: { sessionId: id, throughSeq: 0, ...(version === 0 ? {} : { sessionFormatVersion: version }) } },
  ]
  const before = structuredClone(events)
  const result = restore(version, events)
  expect(result.header.version).toBe(4)
  expect(result.events).toEqual(before)
  expect(events).toEqual(before)
})

it('accepts old and new provider event tags together in current format without renaming either', () => {
  const events: SessionFormatEvent[] = [
    { type: 'web/deepseek-search-llm-request', seq: 0, time: 1, data: search },
    { type: 'session-log-deepseek/delivery-accepted', seq: 1, time: 2,
      data: { sessionId: id, throughSeq: 0, sessionFormatVersion: 4 } },
    { type: 'web/cantilune-search-llm-request', seq: 2, time: 3, data: search },
    { type: 'session-log-cantilune/delivery-accepted', seq: 3, time: 4,
      data: { sessionId: id, throughSeq: 2, sessionFormatVersion: 4 } },
  ]
  expect(restore(4, events).events).toEqual(events)
})

it.each([
  '@deepseek-ai/dsh-system-prompt',
  '@moonweaveai/dsh-system-prompt',
  '@moonweaveai/cantilune-system-prompt',
  '@moonweaveai/orsus-system-prompt',
])('converts released system-prompt producer %s to its native kind after package rescoping', (plugin) => {
  const events: SessionFormatEvent[] = [
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'step/start', seq: 1, time: 2, data: { turn: 1, step: 1 } },
    { type: 'system/message', seq: 2, time: 3, surfaceOp: 'append', data: { turn: 1, step: 1,
      message: { id: 'released-system', role: 'system', source: { kind: 'plugin', plugin },
        content: [{ type: 'text', text: 'Historical system prompt' }] } } },
    { type: 'step/end', seq: 3, time: 4, data: { turn: 1, step: 1 } },
    { type: 'turn/end', seq: 4, time: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  expect(restore(3, events).events[2]).toMatchObject({ type: 'system/message',
    data: { message: { source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'Historical system prompt' }] } } })
})

it.each(['session-log-deepseek/delivery-accepted', 'session-log-cantilune/delivery-accepted'])(
  'validates active delivery ownership for %s', (type) => {
    const events: SessionFormatEvent[] = [
      { type: 'web/deepseek-search-llm-request', seq: 0, time: 1, data: search },
      { type, seq: 1, time: 2, data: { sessionId: 'another-session', throughSeq: 0, sessionFormatVersion: 4 } },
    ]
    expect(() => restore(4, events)).toThrow('wrong Session')
  },
)
