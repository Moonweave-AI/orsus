import { describe, expect, it } from 'vitest'
import { SignalsInvalid, SignalsPayloadTooLarge } from '../src/errors.ts'
import {
  adaptA2a, adaptFeed, adaptMessage, adaptSpace, adaptWebhook, epochOf, messageAllowed,
} from '../src/adapt.ts'
import type { NormalizeLimits } from '../src/normalize.ts'
import { resident } from './harness.ts'

const limits: NormalizeLimits = {
  maxBodyChars: 20,
  maxTitleChars: 12,
  maxSignalChars: 80,
  maxUrlChars: 40,
  maxDedupeChars: 64,
  maxEntities: 4,
  maxSourceChars: 20,
  embeddingDimensions: 8,
}
const now = 1_700_000_000_000

describe('message access', () => {
  const input = { accountId: 'acct', conversationId: 'conv' }

  it('allows a live grant on the account or the conversation', () => {
    const grant = (id: string, access: 'read' | 'write') => ({
      scope: { kind: 'space-page' as const, id },
      access,
    })
    expect(messageAllowed(input, [])).toBe(false)
    expect(messageAllowed(input, [
      resident({ id: 'old', state: 'archived', scopes: [grant('acct', 'read')] }),
    ])).toBe(false)
    expect(messageAllowed(input, [
      resident({ id: 'ada', scopes: [grant('other', 'read')] }),
    ])).toBe(false)
    expect(messageAllowed(input, [
      resident({ id: 'ada', scopes: [grant('acct', 'write')] }),
    ])).toBe(true)
    expect(messageAllowed(input, [
      resident({ id: 'ada', scopes: [grant('conv', 'read')] }),
    ])).toBe(true)
  })
})

describe('feed adapter', () => {
  it('flattens a feed item and hashes a dedupe key that does not fit', () => {
    const sourceId = 's'.repeat(20)
    const draft = adaptFeed({
      sourceId,
      id: 'i'.repeat(40),
      title: '<b>Hi</b>',
      summary: 'body #Acme',
      contentText: 'extra',
      url: 'https://example.com/a',
      publishedAt: '2026-11-13T00:00:00.000Z',
      trust: 'verified',
      entities: ['Beta', 'gamma', 'delta', 'epsilon', 'zeta'],
    }, limits, now)
    expect(draft.source).toBe(`feed:${sourceId}`)
    expect(draft.title).toBe('Hi')
    expect(draft.body).toBe('body #Acme extra')
    expect(draft.url).toBe('https://example.com/a')
    expect(draft.trust).toBe('verified')
    expect(draft.publishedAt).toBe(Date.parse('2026-11-13T00:00:00.000Z'))
    expect(draft.dedupeKey).toMatch(/^[0-9a-f]{64}$/)
    expect(draft.entities).toEqual(['acme', 'beta', 'delta', 'epsilon'])
    expect(draft.embedding).toHaveLength(8)
  })

  it('uses the clock, a numeric time, and the body when the title is empty', () => {
    const draft = adaptFeed({
      sourceId: 'alpha', id: '1', title: '   ', summary: 'hello there', publishedAt: 50,
    }, limits, now)
    expect(draft.publishedAt).toBe(50)
    expect(draft.title).toBe('hello there')
    expect(draft.trust).toBe('untrusted')
    expect(draft).not.toHaveProperty('url')
    const omitted = adaptFeed({ sourceId: 'alpha', id: '2', title: 'Title' }, limits, now)
    expect(omitted.publishedAt).toBe(now)
    expect(omitted.body).toBe('')
  })

  it('rejects blank, oversized, control-bearing, and empty items', () => {
    expect(() => adaptFeed({ sourceId: ' ', id: '1', title: 'Title' }, limits, now)).toThrow(/blank/)
    expect(() => adaptFeed({
      sourceId: 's'.repeat(21), id: '1', title: 'Title',
    }, limits, now)).toThrow(/exceeds 20/)
    expect(() => adaptFeed({ sourceId: 'bad\n', id: '1', title: 'Title' }, limits, now)).toThrow(/control/)
    expect(() => adaptFeed({
      sourceId: 'alpha', id: '1', title: 'Title', url: 'https://example.com/a b',
    }, limits, now)).toThrow(/whitespace/)
    expect(() => adaptFeed({ sourceId: 'alpha', id: '1', title: ' ', summary: ' ' }, limits, now))
      .toThrow(SignalsInvalid)
    expect(() => adaptFeed({
      sourceId: 'alpha', id: '1', title: 'x'.repeat(50), contentText: 'y'.repeat(40),
    }, limits, now)).toThrow(SignalsPayloadTooLarge)
    expect(() => epochOf(-1, now)).toThrow(/non-negative integer/)
    expect(() => epochOf(1.5, now)).toThrow(/non-negative integer/)
    expect(() => epochOf('not-a-time', now)).toThrow(/not a valid time/)
    expect(() => epochOf('1969-12-31T00:00:00.000Z', now)).toThrow(/not a valid time/)
    expect(epochOf(undefined, now)).toBe(now)
  })
})

describe('message, webhook, space, and A2A adapters', () => {
  it('normalizes a message into an untrusted draft', () => {
    const draft = adaptMessage({
      platform: 'slack',
      accountId: 'acct',
      conversationId: 'conv',
      nativeId: 'n1',
      senderId: 'sam',
      occurredAt: '2026-11-13T00:00:00.000Z',
      content: 'hello from bridge',
      sourceEventKey: 'evt-1',
      entities: ['Tag'],
    }, limits, now)
    expect(draft.source).toBe('messages:slack:acct')
    expect(draft.title).toBe('hello from b')
    expect(draft.body).toBe('hello from bridge')
    expect(draft.trust).toBe('untrusted')
    expect(draft.entities).toEqual(['conv', 'tag'])
    expect(draft.dedupeKey).toBe('evt-1')
    const plain = adaptMessage({
      platform: 'slack', accountId: 'acct', conversationId: 'conv', nativeId: 'n2',
      senderId: 'sam', occurredAt: '2026-11-13T00:00:00.000Z', content: 'hello', sourceEventKey: 'evt-2',
    }, limits, now)
    expect(plain.entities).toEqual(['conv'])
  })

  it('reads a webhook title from title, subject, action, or nothing', () => {
    const base = { kind: 'github', source: 'repo', deliveryId: 'd1', receivedAt: 40 }
    expect(adaptWebhook({ ...base, event: { title: 'Opened' } }, limits, now).title).toBe('Opened')
    expect(adaptWebhook({ ...base, event: { subject: 'Sub' } }, limits, now).title).toBe('Sub')
    expect(adaptWebhook({ ...base, event: { action: 'Act' } }, limits, now).title).toBe('Act')
    expect(adaptWebhook({ ...base, event: { other: 1 } }, limits, now).title).toBe('{"other":1}')
    expect(adaptWebhook({ ...base, event: [] }, limits, now).title).toBe('[]')
    expect(adaptWebhook({ ...base, event: null }, limits, now).title).toBe('null')
    expect(adaptWebhook({ ...base, event: 'hi' }, limits, now).title).toBe('"hi"')
    const numbered = adaptWebhook({ ...base, event: 3, entities: ['Hook'] }, limits, now)
    expect(numbered.entities).toEqual(['hook'])
    expect(numbered.title).toBe('3')
    expect(numbered.source).toBe('webhook:github:repo')
    expect(numbered.trust).toBe('untrusted')
    expect(numbered.publishedAt).toBe(40)
  })

  it('treats Space text as internal and A2A text as untrusted', () => {
    const derived = adaptSpace({
      spaceId: 'sp', reason: 'edit', title: 'Page', body: 'note', pageId: 'p1',
    }, limits, now)
    expect(derived.source).toBe('space:sp')
    expect(derived.trust).toBe('internal')
    expect(derived.dedupeKey).toBe(`space:sp:edit:p1:${now}`)
    expect(derived.publishedAt).toBe(now)
    const identified = adaptSpace({
      spaceId: 'sp', reason: 'edit', title: 'Page', body: 'note', eventId: 'e1', publishedAt: 7,
      entities: ['Page'],
    }, limits, now)
    expect(identified.entities).toEqual(['page'])
    expect(identified.dedupeKey).toBe('space:e1')
    expect(identified.publishedAt).toBe(7)
    const task = adaptA2a({
      taskId: 't1', title: 'Task', body: 'do it', url: 'https://example.com/t', publishedAt: 9,
      entities: ['Task'],
    }, limits, now)
    expect(task.entities).toEqual(['task'])
    expect(task.source).toBe('a2a')
    expect(task.trust).toBe('untrusted')
    expect(task.url).toBe('https://example.com/t')
    expect(task.dedupeKey).toBe('a2a:t1')
    expect(task.publishedAt).toBe(9)
    const bare = adaptA2a({ taskId: 't2', title: 'Task', body: 'do it' }, limits, now)
    expect(bare.entities).toEqual([])
    expect(bare).not.toHaveProperty('url')
  })
})
