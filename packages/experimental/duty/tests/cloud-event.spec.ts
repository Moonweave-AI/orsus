import { describe, expect, it } from 'vitest'
import {
  CloudEventError,
  canonicalizeSubject,
  clusterKeyOf,
  cloudEventSourceUri,
  createCloudEventParser,
  dedupKeyOf,
  type CloudEventParser,
  type CloudEventSourceKind,
  type NormalizedTrigger,
} from '../src/index.ts'

const parser = createCloudEventParser({ maxDataBytes: 1_000 })
const at = Date.UTC(2026, 11, 3, 8, 30, 15, 250)

interface AdapterFixture {
  readonly kind: CloudEventSourceKind
  readonly source: string
  readonly id: string
  readonly type: string
  readonly subject: string
  readonly data: { readonly [key: string]: string }
  normalize(p: CloudEventParser): NormalizedTrigger
}

const fixtures: readonly AdapterFixture[] = [
  {
    kind: 'webhook',
    source: 'primary-github',
    id: 'delivery-1',
    type: 'ai.moonweave.cantilune.webhook.github',
    subject: 'https://github.com/o/r/issues/1',
    data: { action: 'opened' },
    normalize: p => p.webhook({
      kind: 'github', source: 'primary-github', deliveryId: 'delivery-1',
      subject: 'https://github.com/o/r/issues/1', event: { action: 'opened' }, receivedAt: at,
    }),
  },
  {
    kind: 'channel',
    source: 'team-chat',
    id: 'msg-9',
    type: 'ai.moonweave.cantilune.channel.message',
    subject: 'thread-42',
    data: { text: 'ship it' },
    normalize: p => p.channel({
      source: 'team-chat', messageId: 'msg-9', conversationId: 'thread-42', content: { text: 'ship it' }, sentAt: at,
    }),
  },
  {
    kind: 'connector',
    source: 'tracker',
    id: 'push-3',
    type: 'ai.moonweave.cantilune.connector.issue.opened',
    subject: 'https://github.com/o/r/issues/1',
    data: { title: 'bug' },
    normalize: p => p.connector({
      source: 'tracker', name: 'issue.opened', pushId: 'push-3', resource: 'https://github.com/o/r/issues/1',
      data: { title: 'bug' }, occurredAt: at,
    }),
  },
  {
    kind: 'feed',
    source: 'news',
    id: 'guid-7',
    type: 'ai.moonweave.cantilune.feed.item',
    subject: 'https://example.com/post',
    data: { title: 'Post' },
    normalize: p => p.feed({
      source: 'news', itemId: 'guid-7', url: 'https://example.com/post', data: { title: 'Post' }, publishedAt: at,
    }),
  },
  {
    kind: 'page',
    source: 'pages',
    id: 'docs:abc123',
    type: 'ai.moonweave.cantilune.page.changed',
    subject: 'https://example.com/pricing',
    data: { added: ['Pro 12 USD'] },
    normalize: p => p.page({
      source: 'pages', changeId: 'docs:abc123', url: 'https://example.com/pricing', data: { added: ['Pro 12 USD'] }, observedAt: at,
    }),
  },
]

function refusal(run: () => unknown): CloudEventError {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(CloudEventError)
    return error as CloudEventError
  }
  throw new Error('expected a CloudEventError')
}

function envelope(fixture: AdapterFixture, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    specversion: '1.0',
    id: fixture.id,
    source: cloudEventSourceUri(fixture.kind, fixture.source),
    type: fixture.type,
    subject: fixture.subject,
    time: '2026-12-03T08:30:15.250Z',
    datacontenttype: 'application/json',
    data: fixture.data,
    ...overrides,
  }
}

describe.each(fixtures)('CloudEvents adapter: $kind', (fixture) => {
  const binding = { kind: fixture.kind, source: fixture.source }

  it('normalizes into a CloudEvents 1.0 envelope and an untrusted trigger event', () => {
    const { cloudEvent, trigger } = fixture.normalize(parser)
    expect(cloudEvent).toEqual({
      specversion: '1.0',
      id: fixture.id,
      source: `cantilune:${fixture.kind}/${fixture.source}`,
      type: fixture.type,
      subject: fixture.subject,
      time: '2026-12-03T08:30:15.250Z',
      datacontenttype: 'application/json',
      data: fixture.data,
      trust: 'untrusted',
      dedupkey: JSON.stringify([fixture.type, `cantilune:${fixture.kind}/${fixture.source}`, fixture.id]),
      clusterkey: clusterKeyOf(fixture.subject),
    })
    expect(trigger).toMatchObject({
      kind: fixture.kind,
      origin: { source: fixture.source, ref: fixture.id },
      trust: 'untrusted',
      dedupeKey: cloudEvent.dedupkey,
      occurredAt: new Date(at),
      payload: [{ type: 'text', text: JSON.stringify(cloudEvent) }],
    })
  })

  it('keeps dedupkey and clusterkey stable across redelivery and distinct for another id', () => {
    const first = fixture.normalize(parser)
    const again = fixture.normalize(parser)
    expect(again.cloudEvent).toEqual(first.cloudEvent)
    expect(again.trigger.id).not.toBe(first.trigger.id)
    const other = parser.parse(envelope(fixture, { id: 'other-id' }), binding)
    expect(other.cloudEvent.dedupkey).not.toBe(first.cloudEvent.dedupkey)
    expect(other.cloudEvent.clusterkey).toBe(first.cloudEvent.clusterkey)
  })

  it('accepts its own envelope as a raw CloudEvent and reproduces the normalized event', () => {
    const { cloudEvent } = fixture.normalize(parser)
    expect(parser.parse(envelope(fixture), binding).cloudEvent).toEqual(cloudEvent)
  })

  it('never raises trust from envelope content', () => {
    for (const claim of ['verified', 'internal', 'untrusted']) {
      const parsed = parser.parse(envelope(fixture, { trust: claim }), binding)
      expect(parsed.cloudEvent.trust).toBe('untrusted')
      expect(parsed.trigger.trust).toBe('untrusted')
    }
  })

  it('discards claimed dedupkey and clusterkey and recomputes them', () => {
    const { cloudEvent } = fixture.normalize(parser)
    const parsed = parser.parse(envelope(fixture, { dedupkey: 'forged', clusterkey: 'forged', other: 'x' }), binding)
    expect(parsed.cloudEvent.dedupkey).toBe(cloudEvent.dedupkey)
    expect(parsed.cloudEvent.clusterkey).toBe(cloudEvent.clusterkey)
    expect(parsed.cloudEvent).not.toHaveProperty('other')
  })

  it('refuses an envelope bound to another adapter instance', () => {
    const error = refusal(() => parser.parse(envelope(fixture, { source: cloudEventSourceUri(fixture.kind, 'other') }), binding))
    expect(error.code).toBe('CLOUDEVENT_SOURCE_MISMATCH')
    expect(error.attribute).toBe('source')
  })

  it('refuses data over the limit with its size and limit', () => {
    const small = createCloudEventParser({ maxDataBytes: 5 })
    const error = refusal(() => small.parse(envelope(fixture), binding))
    expect(error).toMatchObject({ code: 'CLOUDEVENT_TOO_LARGE', attribute: 'data', limit: 5 })
    expect(error.bytes).toBe(Buffer.byteLength(JSON.stringify(fixture.data)))
  })
})

describe('CloudEvents malformed envelopes', () => {
  const [fixture] = fixtures
  if (fixture === undefined) throw new Error('fixtures are empty')
  const binding = { kind: fixture.kind, source: fixture.source }
  const secret = 'sk-live-0123456789'

  it.each([null, 7, 'text', [], undefined])('refuses a non-object envelope %j', (raw) => {
    expect(refusal(() => parser.parse(raw, binding)).code).toBe('CLOUDEVENT_NOT_OBJECT')
  })

  it.each([undefined, '0.3', 1])('refuses specversion %j', (specversion) => {
    const error = refusal(() => parser.parse(envelope(fixture, { specversion }), binding))
    expect(error).toMatchObject({ code: 'CLOUDEVENT_SPECVERSION', attribute: 'specversion' })
  })

  it.each(['id', 'source', 'type', 'subject', 'time'])('refuses a missing or blank %s', (attribute) => {
    for (const value of [undefined, '', '  ', 5]) {
      const error = refusal(() => parser.parse(envelope(fixture, { [attribute]: value }), binding))
      expect(error).toMatchObject({ code: 'CLOUDEVENT_ATTRIBUTE', attribute })
    }
  })

  it.each(['yesterday', '2026-12-03', '2026-12-03 08:30:15Z', '2026-13-45T00:00:00Z'])('refuses time %s', (time) => {
    expect(refusal(() => parser.parse(envelope(fixture, { time }), binding)).attribute).toBe('time')
  })

  it('normalizes an offset time to UTC', () => {
    const parsed = parser.parse(envelope(fixture, { time: '2026-12-03T10:30:15.250+02:00' }), binding)
    expect(parsed.cloudEvent.time).toBe('2026-12-03T08:30:15.250Z')
  })

  it('refuses non-JSON content types, binary data, and values that are not JSON', () => {
    expect(refusal(() => parser.parse(envelope(fixture, { datacontenttype: 'text/plain' }), binding)))
      .toMatchObject({ code: 'CLOUDEVENT_DATA', attribute: 'datacontenttype' })
    expect(refusal(() => parser.parse(envelope(fixture, { datacontenttype: 3 }), binding)).code).toBe('CLOUDEVENT_DATA')
    expect(refusal(() => parser.parse(envelope(fixture, { data_base64: 'AAAA' }), binding)))
      .toMatchObject({ code: 'CLOUDEVENT_DATA', attribute: 'data_base64' })
    expect(refusal(() => parser.parse(envelope(fixture, { data: { when: new Date(0) } }), binding)))
      .toMatchObject({ code: 'CLOUDEVENT_DATA', attribute: 'data' })
  })

  it('accepts +json content types and missing data as null', () => {
    const parsed = parser.parse(envelope(fixture, { datacontenttype: 'application/cloudevents+json; charset=utf-8', data: undefined }), binding)
    expect(parsed.cloudEvent.data).toBeNull()
  })

  it.each(['Upper', 'with_underscore', 'with-dash', 'dot.ted', ''])('refuses extension name %j', (name) => {
    expect(refusal(() => parser.parse(envelope(fixture, { [name]: 'x' }), binding)).code).toBe('CLOUDEVENT_EXTENSION')
  })

  it.each([{ nested: 1 }, 1.5, null, [1]])('refuses extension value %j', (value) => {
    expect(refusal(() => parser.parse(envelope(fixture, { ext: value }), binding)).code).toBe('CLOUDEVENT_EXTENSION')
  })

  it('refuses a trust claim that is not a trust level', () => {
    expect(refusal(() => parser.parse(envelope(fixture, { trust: 'owner' }), binding)))
      .toMatchObject({ code: 'CLOUDEVENT_EXTENSION', attribute: 'trust' })
  })

  it('never copies producer values into error messages', () => {
    const errors = [
      refusal(() => parser.parse(envelope(fixture, { id: 5, subject: secret }), binding)),
      refusal(() => parser.parse(envelope(fixture, { [`Bad${secret}`]: secret }), binding)),
      refusal(() => parser.parse(envelope(fixture, { trust: secret }), binding)),
      refusal(() => parser.parse(envelope(fixture, { time: secret }), binding)),
      refusal(() => parser.parse(envelope(fixture, { source: secret }), binding)),
    ]
    for (const error of errors) expect(error.message).not.toContain(secret)
  })
})

describe('CloudEvents adapter input validation', () => {
  it('refuses blank ids, types, subjects, sources, and invalid times from adapter entry points', () => {
    expect(refusal(() => parser.channel({ source: 's', messageId: ' ', conversationId: 'c', content: null, sentAt: at })).attribute).toBe('id')
    expect(refusal(() => parser.channel({ source: 's', messageId: 'm', conversationId: '', content: null, sentAt: at })).attribute).toBe('subject')
    expect(refusal(() => parser.channel({ source: ' ', messageId: 'm', conversationId: 'c', content: null, sentAt: at })).attribute).toBe('source')
    expect(refusal(() => parser.channel({ source: 's', messageId: 'm', conversationId: 'c', content: null, sentAt: Number.NaN })).attribute).toBe('time')
    expect(refusal(() => parser.channel({ source: 's', messageId: 'm', conversationId: 'c', content: null, sentAt: 8.64e15 + 1 })).attribute).toBe('time')
    expect(refusal(() => parser.webhook({ kind: 'Git Hub', source: 's', deliveryId: 'd', event: null, receivedAt: at })).attribute).toBe('type')
    expect(refusal(() => parser.connector({ source: 's', name: 'a..b', pushId: 'p', resource: 'r', data: null, occurredAt: at })).attribute).toBe('type')
    expect(refusal(() => parser.webhook({ kind: 'k', source: 's', deliveryId: 'd', subject: '', event: null, receivedAt: at })).attribute).toBe('subject')
  })

  it('gives a webhook delivery without a subject a cluster of its own', () => {
    const a = parser.webhook({ kind: 'k', source: 's', deliveryId: 'd1', event: null, receivedAt: at })
    const b = parser.webhook({ kind: 'k', source: 's', deliveryId: 'd2', event: null, receivedAt: at })
    expect(a.cloudEvent.subject).toBe('d1')
    expect(a.cloudEvent.clusterkey).not.toBe(b.cloudEvent.clusterkey)
  })

  it('rejects a non-positive data limit at construction', () => {
    for (const maxDataBytes of [0, -1, 1.5, Number.NaN]) {
      expect(() => createCloudEventParser({ maxDataBytes })).toThrow(TypeError)
    }
  })

  it('percent-encodes the adapter instance in the source URI', () => {
    expect(cloudEventSourceUri('feed', 'a b/c')).toBe('cantilune:feed/a%20b%2Fc')
  })
})

describe('CloudEvents keys', () => {
  it('groups one subject named by different sources', () => {
    const forms = [
      'https://Example.com/post/?utm_source=x&b=2&a=1#top',
      'https://example.com:443/post?a=1&b=2',
      'https://example.com/post?b=2&a=1&fbclid=z',
    ]
    expect(new Set(forms.map(clusterKeyOf)).size).toBe(1)
    expect(clusterKeyOf('https://example.com/post?a=1')).not.toBe(clusterKeyOf('https://example.com/post?a=2'))
    expect(clusterKeyOf('https://example.com/post?a=1&a=1')).toBe(clusterKeyOf('https://example.com/post?a=1&a=1'))
    expect(clusterKeyOf('https://example.com/post?a=2&a=1')).not.toBe(clusterKeyOf('https://example.com/post?a=1'))
  })

  it('canonicalizes root paths and plain subjects', () => {
    expect(canonicalizeSubject('https://example.com/')).toBe('https://example.com/')
    expect(canonicalizeSubject('  Thread   42 ')).toBe('thread 42')
    expect(canonicalizeSubject('ftp://Host/Path')).toBe('ftp://host/path')
    expect(clusterKeyOf('Ｔhread 42')).toBe(clusterKeyOf('thread 42'))
    expect(clusterKeyOf('a')).toMatch(/^[0-9a-f]{32}$/)
  })

  it('derives the dedup key from type, source, and id', () => {
    expect(dedupKeyOf('t', 's', 'i')).toBe('["t","s","i"]')
    expect(dedupKeyOf('t', 's', 'i')).not.toBe(dedupKeyOf('t', 's', 'j'))
    expect(dedupKeyOf('t', 's,"', 'i')).not.toBe(dedupKeyOf('t', 's', ',"i'))
  })
})
