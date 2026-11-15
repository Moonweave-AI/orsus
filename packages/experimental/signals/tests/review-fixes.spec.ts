import { afterEach, expect, it, vi } from 'vitest'
import { SessionId } from '@moonweaveai/dsh-session'
import { DutyId, TopicKey } from '@moonweaveai/dsh-experimental-resident/types'
import { adaptWebhook } from '../src/adapt.ts'
import { boundedKey, frameUntrusted, normalizeEntities } from '../src/normalize.ts'
import { signalSchema } from '../src/schema.ts'
import { START, boot, contexts, feed, movableClock, openDomain, resident, watchDuty } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

it('checks each recipient against every private message scope and keeps public stories separate', async () => {
  const watch = watchDuty('watch', { entities: ['acme', 'conv'] })
  const ada = resident({
    id: 'ada', duties: [watch], scopes: [{ scope: { kind: 'project-object', id: 'conv' }, access: 'read' }],
  })
  const bea = resident({ id: 'bea', duties: [watch] })
  const h = await boot({ config: { relevanceThreshold: 0 }, residents: [ada, bea] })
  const message = {
    platform: 'slack', accountId: 'acct', conversationId: 'conv', nativeId: 'n1', senderId: 'sam',
    occurredAt: START.toISOString(), content: 'secret #acme #storage', sourceEventKey: 'private-1',
  }
  const first = await h.signals.ingestMessage(message)
  expect(h.events.map(event => event.targets)).toEqual([[ada.id]])
  expect(first.signal?.entities).not.toContain('conv')
  expect(signalSchema.parse(first.signal).messageScope).toEqual({ accountId: 'acct', conversationId: 'conv' })
  await h.signals.ingestFeed(feed('public', { title: '', summary: message.content }))
  expect(h.signals.stories()).toHaveLength(2)
  await expect(h.signals.ingestMessage({
    ...message, sourceEventKey: 'private-2', conversationId: 'other',
  })).rejects.toMatchObject({ code: 'not-permitted' })
  h.residents.splice(0, 1, resident({ id: 'ada', duties: [watch] }))
  const denied = await h.signals.route(first.story.id)
  expect(denied.routed).toEqual([])
  const table = openDomain(h.ctx, 'signal').table('records')
  const { messageScope, ...legacy } = first.signal!
  expect(messageScope).toBeDefined()
  await table.put(legacy.id, legacy)
  expect((await h.signals.route(first.story.id)).routed).toEqual([])
})

it('requires two shared body tags and similarity; caller tags cannot join stories', async () => {
  const h = await boot()
  const first = await h.signals.ingestFeed(feed('anchor'))
  for (const item of [
    feed('one-tag', { summary: 'Acme shipped the storage release #acme' }),
    feed('caller', { summary: 'Acme shipped the storage release', entities: ['acme', 'storage'] }),
    feed('unrelated', { title: 'quartz', summary: 'zzzz zzzz zzzz zzzz zzzz #acme #storage' }),
  ]) {
    expect((await h.signals.ingestFeed(item)).story.id).not.toBe(first.story.id)
  }
})

it('caps each source and total stories, expires dedupe rows, and clamps timestamps', async () => {
  const clock = movableClock(START.getTime())
  const h = await boot({ clock, config: { maxSignalsPerSource: 1, maxStories: 2 } })
  const first = await h.signals.ingestFeed(feed('one', { publishedAt: Number.MAX_SAFE_INTEGER }))
  expect(first.signal?.publishedAt).toBe(START.getTime())
  expect((await h.signals.ingestFeed(feed('two'))).disposition).toBe('suppressed')
  await h.signals.ingestA2a({ taskId: 'other', title: 'Other', body: 'separate story' })
  await h.signals.ingestA2a({ taskId: 'third', title: 'Third', body: 'third story' })
  expect(h.signals.stories()).toHaveLength(2)
  expect(h.signals.signal(first.signal!.id)).toBeUndefined()
  expect(openDomain(h.ctx, 'signal').table('dedupe').get(first.signal!.dedupeKey)).toBeUndefined()
  clock.set(START.getTime() + 31 * 86_400_000)
  await h.signals.recover()
  expect(h.signals.stories()).toEqual([])
  expect(h.signals.signals()).toEqual([])
  expect((await h.signals.ingestFeed(feed('one', { publishedAt: 0 }))).signal?.publishedAt)
    .toBe(clock.now().getTime() - 72 * 3_600_000)
})

it('retries unresolved delivery on recover and marks only an exact accepted duty', async () => {
  const h = await boot({
    config: { relevanceThreshold: 0.1 },
    residents: [resident({ id: 'ada', duties: [watchDuty('watch', { entities: ['acme'] })] })],
  })
  h.decide = event => ({ decision: 'dropped', eventId: event.id, reason: 'paused' })
  const result = await h.signals.ingestFeed(feed('one'), {
    descriptions: [{ id: 'goal', kind: 'objective', text: 'Acme storage release Acme shipped the storage release #acme #storage' }],
  })
  expect(result.story.routedDuties).toEqual([])
  h.decide = event => ({
    decision: 'activated', eventId: event.id, residentId: h.residents[0]!.id,
    dutyId: DutyId('wrong'), topicKey: TopicKey('t'), sessionId: SessionId('s'),
  })
  await h.signals.recover()
  expect(h.signals.story(result.story.id)?.routedDuties).toEqual([])
  h.decide = event => ({
    decision: 'coalesced', eventId: event.id, residentId: h.residents[0]!.id,
    dutyId: DutyId('watch'), topicKey: TopicKey('t'), sessionId: SessionId('s'),
  })
  await h.signals.recover()
  expect(h.signals.story(result.story.id)?.routedDuties).toHaveLength(1)
  expect(h.events).toHaveLength(3)
  await h.signals.recover()
  expect(h.events).toHaveLength(3)
})

it('bounds text, entity, and incremental webhook allocation and strips bidi metadata', async () => {
  const h = await boot({ config: { maxSignalChars: 80, maxEntities: 2 } })
  await expect(h.signals.ingestFeed(feed('large', { contentText: 'x'.repeat(1000) }))).rejects.toThrow(/limit/)
  await expect(h.signals.ingestFeed(feed('entity', { entities: ['x'.repeat(1000)] }))).rejects.toThrow(/entity/)
  await expect(h.signals.ingestFeed(feed('count', { entities: ['aa', 'bb', 'cc'] }))).rejects.toThrow(/entities/)
  for (const sourceId of ['alpha\u202E', 'alpha\u061C']) {
    await expect(h.signals.ingestFeed(feed('bidi', { sourceId }))).rejects.toThrow(/control/)
  }
  await expect(h.signals.ingestWebhook({
    kind: 'hook', source: 'repo', deliveryId: 'big', receivedAt: 0, event: { body: 'x'.repeat(1000) },
  })).rejects.toThrow(/limit/)
  await expect(h.signals.ingestWebhook({
    kind: 'hook', source: 'repo', deliveryId: 'wide', receivedAt: 0, event: Array.from({ length: 100 }, () => 1),
  })).rejects.toThrow(/limit/)
  const limits = {
    maxBodyChars: 1000, maxTitleChars: 100, maxSignalChars: 1000, maxUrlChars: 100,
    maxDedupeChars: 100, maxEntities: 4, maxSourceChars: 100, embeddingDimensions: 8,
  }
  expect(adaptWebhook({
    kind: 'hook', source: 'repo', deliveryId: 'ok', receivedAt: 0,
    event: { values: ['one', false, null], nested: { title: 'two' } },
  }, limits, 0).body).toContain('one')
  expect(frameUntrusted({ source: 'a\u202Eb', trust: 'untrusted', id: 'id' }, '', 'text', 30)).toContain('source="ab"')
  expect(() => normalizeEntities(['a'.repeat(129)], 2)).toThrow(/entity/)
  const long = 'x'.repeat(100)
  const hash = boundedKey(long, 71)
  expect(boundedKey(hash, 100)).not.toBe(hash)
})

it.each([
  { maxSignalsPerStory: 1, maxSignalsPerSource: 20 },
  { maxSignalsPerStory: 20, maxSignalsPerSource: 1 },
  { maxSignalsPerStory: 20, maxSignalsPerSource: 20 },
])('applies story and source caps to recovered orphan records: %j', async (config) => {
  const h = await boot({ config })
  const first = await h.signals.ingestFeed(feed('first'))
  const signal = first.signal!
  await openDomain(h.ctx, 'signal').transaction((tx) => {
    tx.table('records').put('orphan', { ...signal, id: 'orphan', dedupeKey: 'orphan' })
    tx.table('dedupe').put('orphan', { signalId: 'orphan' })
  })
  expect(await h.signals.recover()).toBe(1)
  const suppressed = config.maxSignalsPerStory === 1 || config.maxSignalsPerSource === 1
  expect(h.signals.stories()[0]?.signals).toHaveLength(suppressed ? 1 : 2)
  expect(h.signals.signals()).toHaveLength(suppressed ? 1 : 2)
})

it('bounds failed-attachment orphans and removes expired ones without deleting retained story members', async () => {
  const clock = movableClock(START.getTime())
  const h = await boot({ clock, config: { maxStories: 1 } })
  const first = await h.signals.ingestFeed(feed('first'))
  await h.signals.ingestA2a({ taskId: 'next', title: 'Other', body: 'other' })
  expect(h.signals.signal(first.signal!.id)).toBeUndefined()
  const signal = h.signals.signals()[0]!
  const domain = openDomain(h.ctx, 'signal')
  for (let i = 0; i < 3; i++) {
    await domain.table('records').put(`orphan-${i}`, {
      ...signal, id: `orphan-${i}`, dedupeKey: `orphan-${i}`, receivedAt: i === 2 ? 0 : START.getTime(),
    })
  }
  await h.signals.recover()
  expect(h.signals.signals()).toHaveLength(1)
  expect(h.signals.stories()).toHaveLength(1)
  expect(h.signals.stories()[0]?.signals).toEqual([signal.id])
})

it('rejects excessive JSON nesting and bounds key serialization', async () => {
  const limits = {
    maxBodyChars: 1000, maxTitleChars: 100, maxSignalChars: 1000, maxUrlChars: 100,
    maxDedupeChars: 100, maxEntities: 4, maxSourceChars: 100, embeddingDimensions: 8,
  }
  const input = { kind: 'hook', source: 'repo', deliveryId: 'id', receivedAt: 0 }
  let nested: import('@moonweaveai/dsh-util-values').JsonValue = null
  for (let i = 0; i < 66; i++) nested = { child: nested }
  expect(() => adaptWebhook({ ...input, event: nested }, limits, 0)).toThrow(/nesting/)
  expect(() => adaptWebhook({ ...input, event: { ['k'.repeat(1001)]: 1 } }, limits, 0)).toThrow(/limit/)
  const inherited: { own: string } = { own: 'body' }
  Object.setPrototypeOf(inherited, { ignored: 1 })
  expect(adaptWebhook({ ...input, event: inherited }, limits, 0).body).toBe('{"own":"body"}')
})

it('denies a private story with a missing secondary member', async () => {
  const h = await boot({
    config: { relevanceThreshold: 0 },
    residents: [resident({ id: 'ada', duties: [watchDuty('watch', { entities: ['acme'] })] })],
  })
  const first = await h.signals.ingestFeed(feed('first'))
  await openDomain(h.ctx, 'signal_story').table('records').put(first.story.id, {
    ...first.story, signals: [...first.story.signals, 'missing'], routedDuties: [],
  })
  expect((await h.signals.route(first.story.id)).routed).toEqual([])
})

it('evicts whole stories to bound total signals even when the story-count cap has room', async () => {
  const h = await boot({ config: { maxStories: 3, maxSignals: 2 } })
  const first = await h.signals.ingestFeed(feed('first'))
  await h.signals.ingestFeed(feed('second'))
  expect(h.signals.signals()).toHaveLength(2)
  expect(h.signals.stories()).toHaveLength(1)
  await h.signals.ingestA2a({ taskId: 'third', title: 'Other', body: 'another subject' })
  expect(h.signals.signals()).toHaveLength(1)
  expect(h.signals.stories()).toHaveLength(1)
  expect(h.signals.story(first.story.id)).toBeUndefined()
})

it('keeps the earliest retry, contains retry failures, and never retries an uncertain delivery', async () => {
  const { createFakeClock } = await import('@moonweaveai/dsh-agent-loop-testkit')
  const clock = createFakeClock(START)
  const h = await boot({
    clock, config: { relevanceThreshold: 0 },
    residents: [resident({ id: 'ada', duties: [watchDuty('watch', { entities: ['acme'] })] })],
  })
  let delay = 2000
  h.decide = event => ({
    decision: 'deferred', eventId: event.id, residentId: h.residents[0]!.id, dutyId: DutyId('watch'),
    until: new Date(clock.now().getTime() + delay), reason: 'quiet-hours',
  })
  const first = await h.signals.ingestFeed(feed('retry'))
  delay = 1000
  await h.signals.route(first.story.id)
  delay = 3000
  await h.signals.route(first.story.id)
  expect(h.events).toHaveLength(3)
  h.decide = () => { throw new Error('transport lost after dispatch') }
  await clock.advance(1000)
  await h.signals.recover()
  expect(h.events).toHaveLength(4)
  expect(h.reported).toHaveLength(1)
  const failure = h.reported[0]
  expect(failure).toBeInstanceOf(Error)
  if (!(failure instanceof Error)) throw new Error('Expected a reported failure')
  expect(failure.message).toContain('automatic retry suppressed')
  await clock.advance(3000)
  await h.signals.ingestFeed(feed('retry'))
  expect(h.events).toHaveLength(4)
})

it.each(['removed', 'broken'])('contains a deferred retry whose story is %s', async (state) => {
  const { createFakeClock } = await import('@moonweaveai/dsh-agent-loop-testkit')
  const clock = createFakeClock(START)
  const h = await boot({
    clock, config: { relevanceThreshold: 0 },
    residents: [resident({ id: 'ada', duties: [watchDuty('watch', { entities: ['acme'] })] })],
  })
  h.decide = event => ({
    decision: 'deferred', eventId: event.id, residentId: h.residents[0]!.id, dutyId: DutyId('watch'),
    until: new Date(clock.now().getTime() + 1000), reason: 'quiet-hours',
  })
  const first = await h.signals.ingestFeed(feed('retry'))
  const table = openDomain(h.ctx, 'signal_story').table('records')
  if (state === 'removed') await table.delete(first.story.id)
  else await table.put(first.story.id, { ...first.story, signals: [] })
  await clock.advance(1000)
  await expect.poll(() => state === 'removed' || h.reported.length === 1).toBe(true)
  expect(h.events).toHaveLength(1)
  if (state === 'broken') {
    const failure = h.reported[0]
    expect(failure).toBeInstanceOf(Error)
    if (!(failure instanceof Error)) throw new Error('Expected a reported failure')
    expect(failure.message).toContain('no signals')
  }
})

it('does not arm a retry when shutdown starts during admission', async () => {
  const { createFakeClock } = await import('@moonweaveai/dsh-agent-loop-testkit')
  const clock = createFakeClock(START)
  const h = await boot({
    clock, config: { relevanceThreshold: 0 },
    residents: [resident({ id: 'ada', duties: [watchDuty('watch', { entities: ['acme'] })] })],
  })
  let closing: Promise<void> | undefined
  h.decide = (event) => {
    closing = h.signals.close()
    return {
      decision: 'deferred', eventId: event.id, residentId: h.residents[0]!.id, dutyId: DutyId('watch'),
      until: new Date(clock.now().getTime() + 1000), reason: 'quiet-hours',
    }
  }
  await h.signals.ingestFeed(feed('closing'))
  await closing
  await clock.advance(1000)
  expect(h.events).toHaveLength(1)
  expect(h.reported).toEqual([])
})

it('cancels a pending deferred retry when the service closes', async () => {
  const { createFakeClock } = await import('@moonweaveai/dsh-agent-loop-testkit')
  const clock = createFakeClock(START)
  const h = await boot({
    clock, config: { relevanceThreshold: 0 },
    residents: [resident({ id: 'ada', duties: [watchDuty('watch', { entities: ['acme'] })] })],
  })
  h.decide = event => ({
    decision: 'deferred', eventId: event.id, residentId: h.residents[0]!.id, dutyId: DutyId('watch'),
    until: new Date(clock.now().getTime() + 1000), reason: 'quiet-hours',
  })
  await h.signals.ingestFeed(feed('pending'))
  expect(h.events).toHaveLength(1)
  await h.signals.close()
  await clock.advance(1000)
  expect(h.events).toHaveLength(1)
  expect(h.reported).toEqual([])
})
