import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TriggerEvent } from '@moonweaveai/dsh-experimental-duty'
import { cosine, embed } from '../src/normalize.ts'
import {
  SignalId, SignalsAttachFailed, SignalsClosed, SignalsNotFound, SignalsNotPermitted, StoryId,
} from '../src/index.ts'
import type { IngestResult } from '../src/types.ts'
import {
  START, boot, contexts, feed, movableClock, openDomain, resident, scriptedIds, watchDuty,
} from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const HOUR = 3_600_000
const phrase = 'Acme storage release Acme shipped the storage release #acme #storage'

function textOf(event: TriggerEvent | undefined): string {
  const block = event?.payload[0]
  if (block === undefined || block.type !== 'text') throw new Error('expected a text block')
  return block.text
}

function signalId(result: IngestResult): SignalId {
  if (result.signal === undefined) throw new Error('expected a stored signal')
  return result.signal.id
}

function distinctTitle(base: string): string {
  const vector = embed(base, 64)
  for (let i = 0; i < 8000; i += 1) {
    const title = `topic${i}`
    if (cosine(vector, embed(`${title} ${title}`, 64)) < 1) return title
  }
  throw new Error('no distinct title')
}

describe('ingest', () => {
  it('stores a feed item, sorts by time, and treats a repeated dedupe key as a duplicate', async () => {
    const h = await boot({ start: new Date(200 + 72 * HOUR + 1), config: { embeddingSimilarityMin: 1 } })
    const created = await h.signals.ingestFeed(feed('a', { publishedAt: 201 }))
    expect(created.disposition).toBe('created')
    expect(created.score.credibility).toBe(0.4)
    expect(created.score.novelty).toBe(1)
    expect(created.score.relevance).toBe(0)
    expect(h.signals.signal(signalId(created))?.source).toBe('feed:alpha')
    expect(h.signals.signal(SignalId('missing'))).toBeUndefined()
    expect(h.signals.story(StoryId('missing'))).toBeUndefined()
    const duplicate = await h.signals.ingestFeed(feed('a', { publishedAt: 201 }))
    expect(duplicate.disposition).toBe('duplicate')
    expect(duplicate.signal?.id).toBe(signalId(created))
    const other = distinctTitle(phrase)
    await h.signals.ingestFeed(feed('b', {
      title: other, summary: other, entities: ['beta'], publishedAt: 201,
    }))
    await h.signals.ingestFeed(feed('c', { publishedAt: 200 + 72 * HOUR + 1 }))
    const signals = h.signals.signals()
    expect(signals.map(item => item.publishedAt)).toEqual([201, 201, 200 + 72 * HOUR + 1])
    expect(signals[0]?.id.localeCompare(signals[1]?.id ?? '')).toBeLessThanOrEqual(0)
    const stories = h.signals.stories()
    expect(stories).toHaveLength(2)
    expect(stories[0]?.firstSeen).toBe(stories[1]?.firstSeen)
    expect(stories[1]?.firstSeen).toBe(201)
    expect(await h.signals.recover()).toBe(0)
    await expect(h.signals.route(StoryId('missing'))).rejects.toBeInstanceOf(SignalsNotFound)
  })

  it('joins inside the window and leaves a later item in a new story', async () => {
    const clock = movableClock(300_000_000)
    const h = await boot({ clock })
    const start = 300_000_000 - 72 * HOUR
    await h.signals.ingestFeed(feed('a', { publishedAt: start }))
    const joined = await h.signals.ingestFeed(feed('b', { publishedAt: start + 72 * HOUR }))
    expect(joined.disposition).toBe('clustered')
    expect(joined.story.signals).toHaveLength(2)
    expect(joined.story.embeddingCount).toBe(2)
    clock.set(300_000_001)
    await h.signals.ingestFeed(feed('c', { publishedAt: start + 72 * HOUR + 1 }))
    expect(h.signals.stories()).toHaveLength(2)
    expect(h.signals.signals()).toHaveLength(3)
  })

  it('keeps identical text separate when it has no body tags', async () => {
    const h = await boot()
    await h.signals.ingestFeed(feed('a', { entities: [], title: 'quartz', summary: 'quartz' }))
    const joined = await h.signals.ingestFeed(feed('b', { entities: [], title: 'quartz', summary: 'quartz' }))
    expect(joined.disposition).toBe('created')
    expect(h.signals.stories()).toHaveLength(2)
  })

  it('keeps primary credibility and untrusted feed status', async () => {
    const h = await boot({
      start: new Date(1000),
      config: {
        relevanceThreshold: 1,
        sourceCredibility: [
          { source: 'feed:alpha', weight: 0.2 },
          { source: 'feed:beta', weight: 0.9 },
        ],
      },
    })
    await h.signals.ingestFeed(feed('a', { publishedAt: 1_000, trust: 'verified' }))
    const joined = await h.signals.ingestFeed(feed('b', {
      sourceId: 'beta', publishedAt: 500, trust: 'untrusted', entities: ['acme', 'beta'],
    }))
    const again = await h.signals.ingestFeed(feed('c', { publishedAt: 800, trust: 'verified' }))
    expect(again.disposition).toBe('clustered')
    expect(again.story.firstSeen).toBe(500)
    expect(again.story.lastSeen).toBe(1_000)
    expect(again.story.anchorEntities).toEqual(['acme', 'storage'])
    expect(again.story.entities).toEqual(['acme', 'storage'])
    expect(again.story.sources).toEqual(['feed:alpha', 'feed:beta'])
    expect(again.story.trust).toBe('untrusted')
    expect(again.story.embeddingCount).toBe(3)
    expect(again.story.score.credibility).toBe(0.2)
    expect(again.story.score.credibilitySource).toBe('feed:alpha')
    expect(joined.story.id).toBe(again.story.id)
  })

  it('counts overflow and stores nothing once a story is full', async () => {
    const h = await boot({ config: { maxSignalsPerStory: 1 } })
    await h.signals.ingestFeed(feed('a'))
    const suppressed = await h.signals.ingestFeed(feed('b'))
    expect(suppressed.disposition).toBe('suppressed')
    expect(suppressed.signal).toBeUndefined()
    expect(suppressed.story.overflow).toBe(1)
    expect(h.signals.signals()).toHaveLength(1)
  })

  it('ingests a message only when a live charter grant matches', async () => {
    const denied = await boot()
    const message = {
      platform: 'slack', accountId: 'acct', conversationId: 'conv', nativeId: 'n1', senderId: 'sam',
      occurredAt: '2026-11-13T00:00:00.000Z', content: 'hello from the bridge', sourceEventKey: 'evt-1',
    }
    await expect(denied.signals.ingestMessage(message)).rejects.toBeInstanceOf(SignalsNotPermitted)
    expect(denied.signals.signals()).toHaveLength(0)
    const archived = await boot({
      residents: [resident({
        id: 'old',
        state: 'archived',
        scopes: [{ scope: { kind: 'space-page', id: 'acct' }, access: 'read' }],
      })],
    })
    await expect(archived.signals.ingestMessage(message)).rejects.toBeInstanceOf(SignalsNotPermitted)
    const allowed = await boot({
      residents: [resident({
        id: 'ada',
        scopes: [{ scope: { kind: 'project-object', id: 'conv' }, access: 'write' }],
      })],
    })
    const stored = await allowed.signals.ingestMessage(message)
    expect(stored.signal?.source).toBe('messages:slack:acct')
    expect(stored.signal?.trust).toBe('untrusted')
    expect(stored.signal?.entities).not.toContain('conv')
  })

  it('ingests webhook, Space, and A2A records', async () => {
    const h = await boot({
      config: { relevanceThreshold: 0 },
      residents: [resident({ id: 'ada', duties: [watchDuty('w', { entities: ['space'] })] })],
    })
    const hook = await h.signals.ingestWebhook({
      kind: 'github', source: 'repo', deliveryId: 'd1', event: { title: 'Opened' }, receivedAt: START.getTime(),
    })
    expect(hook.signal?.source).toBe('webhook:github:repo')
    expect(hook.signal?.trust).toBe('untrusted')
    const task = await h.signals.ingestA2a({ taskId: 't1', title: 'Task', body: 'do the work' })
    expect(task.signal?.source).toBe('a2a')
    expect(task.signal?.trust).toBe('untrusted')
    const space = await h.signals.ingestSpace({
      spaceId: 'sp', reason: 'edit', title: 'Page', body: 'note #space', entities: ['space'], eventId: 'e1',
    })
    expect(space.signal?.trust).toBe('internal')
    expect(space.story.trust).toBe('internal')
    expect(textOf(h.events[0]).startsWith('Source text follows.')).toBe(true)
    expect(h.events[0]?.origin).toEqual({ source: 'signals', ref: space.story.id })
    expect(h.events[0]?.kind).toBe('signal')
  })
})

describe('routing', () => {
  it('delivers one framed brief to each matching watch duty and does not repeat it', async () => {
    const h = await boot({
      config: { relevanceThreshold: 0 },
      residents: [
        resident({
          id: 'ada',
          duties: [
            watchDuty('watch', { entities: ['acme'] }),
            watchDuty('patrol', { entities: ['acme'] }, 'patrol'),
          ],
        }),
        resident({ id: 'bea', duties: [watchDuty('goal', { objectives: ['goal'] })] }),
        resident({ id: 'cara', duties: [watchDuty('other', { entities: ['nope'] })] }),
        resident({
          id: 'old',
          state: 'archived',
          duties: [watchDuty('old', { entities: ['acme'] })],
        }),
      ],
    })
    const created = await h.signals.ingestFeed(feed('a'), {
      descriptions: [{ id: 'goal', kind: 'objective', text: phrase }],
    })
    expect(created.score.cosine).toBe(1)
    expect(created.score.matchedDescriptionIds).toEqual(['goal'])
    expect(created.routed.map(item => item.residentId)).toEqual([
      h.residents[0]?.id, h.residents[1]?.id,
    ])
    expect(created.routed[0]?.decision).toBe('activated')
    expect(h.events).toHaveLength(2)
    expect(h.events[0]?.targets).toEqual([h.residents[0]?.id])
    expect(h.events[0]?.trust).toBe('untrusted')
    expect(textOf(h.events[0])).toContain('entities: acme')
    const again = await h.signals.ingestFeed(feed('b'))
    expect(again.disposition).toBe('clustered')
    expect(again.routed).toEqual([])
    expect(h.events).toHaveLength(2)
    h.residents.push(resident({ id: 'dora', duties: [watchDuty('late', { entities: ['acme'] })] }))
    const routed = await h.signals.route(created.story.id)
    expect(routed.routed).toHaveLength(1)
    expect(h.events).toHaveLength(3)
    const duplicate = await h.signals.ingestFeed(feed('a'))
    expect(duplicate.disposition).toBe('duplicate')
    expect(h.events).toHaveLength(3)
  })

  it('reports a bad subscription and skips a story under the threshold', async () => {
    const h = await boot({
      config: { relevanceThreshold: 0.99 },
      residents: [
        resident({ id: 'ada', duties: [watchDuty('bad', { extra: true })] }),
        resident({ id: 'bea', duties: [watchDuty('watch', { entities: ['acme'] })] }),
      ],
    })
    const created = await h.signals.ingestFeed(feed('a'), {
      descriptions: [{ id: 'goal', kind: 'objective', text: phrase }],
    })
    expect(created.routed).toEqual([])
    expect(h.events).toHaveLength(0)
    expect(created.score.relevance).toBeLessThan(0.99)
    const reported = h.reported[0]
    if (!(reported instanceof Error)) throw new Error('expected a warning')
    expect(reported.message).toContain('was ignored')
  })

  it('reserves uncertain deliveries and suppresses automatic retries', async () => {
    const h = await boot({
      config: { relevanceThreshold: 0 },
      residents: [
        resident({ id: 'ada', duties: [watchDuty('a', { entities: ['acme'] })] }),
        resident({ id: 'bea', duties: [watchDuty('b', { entities: ['acme'] })] }),
      ],
    })
    h.decide = (event) => {
      expect(h.signals.stories()[0]?.routedDuties.length).toBeGreaterThan(0)
      if (event.targets?.[0] === h.residents[0]?.id) throw new Error('down')
      throw 'nope'
    }
    const created = await h.signals.ingestFeed(feed('a'))
    expect(created.routed).toEqual([])
    expect(created.routeFailures.map(failure => failure.message)).toEqual([
      'Delivery outcome unknown; automatic retry suppressed: down',
      'Delivery outcome unknown; automatic retry suppressed: story write failed',
    ])
    expect(created.story.routedDuties).toHaveLength(2)
    const again = await h.signals.ingestFeed(feed('b'))
    expect(again.routeFailures).toHaveLength(0)
    expect(h.events).toHaveLength(2)
  })
})

describe('failures', () => {
  it('rejects a blank description, a bad clock, and a blank id before writing', async () => {
    const h = await boot({ ids: scriptedIds(['  ', 's1', 't1']), config: { relevanceThreshold: 1 } })
    await expect(h.signals.ingestFeed(feed('a'), {
      descriptions: [{ id: ' ', kind: 'objective', text: 'text' }],
    })).rejects.toThrow(/id is blank/)
    await expect(h.signals.ingestFeed(feed('a'), {
      descriptions: [{ id: 'goal', kind: 'key-result', text: '  ' }],
    })).rejects.toThrow(/text is blank/)
    expect(h.signals.signals()).toHaveLength(0)
    await expect(h.signals.ingestFeed(feed('a'))).rejects.toThrow(/blank id/)
    const created = await h.signals.ingestFeed(feed('a'))
    expect(created.disposition).toBe('created')
    const clock = movableClock(START.getTime())
    const moved = await boot({ clock })
    clock.set(Number.NaN)
    await expect(moved.signals.ingestFeed(feed('a'))).rejects.toThrow(/clock returned/)
    clock.set(-1)
    await expect(moved.signals.ingestFeed(feed('a'))).rejects.toThrow(/clock returned/)
    expect(moved.signals.signals()).toHaveLength(0)
  })

  it('rejects a repeated signal id and a repeated story id', async () => {
    const repeated = await boot({ ids: () => 'x', config: { relevanceThreshold: 1 } })
    await repeated.signals.ingestFeed(feed('a'))
    await expect(repeated.signals.ingestFeed(feed('b'))).rejects.toThrow(/already a signal/)
    expect(repeated.signals.signals()).toHaveLength(1)
    const other = distinctTitle(`${'alphaalpha'} ${'alphaalpha'}`)
    const stories = await boot({
      ids: scriptedIds(['s1', 'dup', 's2', 'dup']),
      config: { relevanceThreshold: 1, embeddingSimilarityMin: 1, entityOverlapMin: 1 },
    })
    await stories.signals.ingestFeed(feed('a', {
      title: 'alphaalpha', summary: 'alphaalpha', entities: ['acme'],
    }))
    await expect(stories.signals.ingestFeed(feed('b', {
      title: other, summary: other, entities: ['beta'],
    }))).rejects.toThrow(/already a story/)
    expect(stories.signals.signals()).toHaveLength(1)
    expect(stories.signals.stories()).toHaveLength(1)
  })

  it('keeps the signal when the story write fails and recover attaches it', async () => {
    const h = await boot({ config: { relevanceThreshold: 1 } })
    const stories = openDomain(h.ctx, 'signal_story')
    const spy = vi.spyOn(stories, 'transaction').mockRejectedValueOnce(new Error('disk'))
    const failed = await h.signals.ingestFeed(feed('a')).catch((error: unknown) => error)
    spy.mockRestore()
    expect(failed).toBeInstanceOf(SignalsAttachFailed)
    if (!(failed instanceof SignalsAttachFailed)) throw new Error('expected attach failure')
    expect(failed.detail).toBe('disk')
    expect(failed.cause).toBeInstanceOf(Error)
    expect(h.signals.signals()).toHaveLength(1)
    expect(h.signals.stories()).toHaveLength(0)
    expect(await h.signals.recover()).toBe(1)
    expect(h.signals.stories()).toHaveLength(1)
    expect(await h.signals.recover()).toBe(0)
  })

  it('attaches an orphan when the same dedupe key is submitted again', async () => {
    const h = await boot({ config: { relevanceThreshold: 1 } })
    const stories = openDomain(h.ctx, 'signal_story')
    const spy = vi.spyOn(stories, 'transaction').mockImplementationOnce(() => Promise.reject('disk'))
    try {
      await expect(h.signals.ingestFeed(feed('a'))).rejects.toBeInstanceOf(SignalsAttachFailed)
    } finally {
      spy.mockRestore()
    }
    const again = await h.signals.ingestFeed(feed('a'))
    expect(again.disposition).toBe('clustered')
    expect(again.story.signals).toHaveLength(1)
  })

  it('rejects a dedupe row whose signal was removed', async () => {
    const h = await boot()
    const created = await h.signals.ingestFeed(feed('a'))
    await openDomain(h.ctx, 'signal').table('records').delete(signalId(created))
    await expect(h.signals.ingestFeed(feed('a'))).rejects.toThrow(/has no signal/)
  })

  it('starts a new story when centroid width no longer matches', async () => {
    const h = await boot()
    const created = await h.signals.ingestFeed(feed('a'))
    await openDomain(h.ctx, 'signal_story').table('records').put(created.story.id, {
      ...created.story, embedding: [1, 0], embeddingCount: 4,
    })
    const joined = await h.signals.ingestFeed(feed('b'))
    expect(joined.story.embedding).toHaveLength(64)
    expect(joined.story.embeddingCount).toBe(1)
  })

  it('refuses to brief a story that has lost its signals', async () => {
    const h = await boot({ config: { relevanceThreshold: 0 } })
    const created = await h.signals.ingestFeed(feed('a'))
    h.residents.push(resident({ id: 'ada', duties: [watchDuty('w', { entities: ['acme'] })] }))
    await openDomain(h.ctx, 'signal_story').table('records').put(created.story.id, {
      ...created.story, signals: [],
    })
    await expect(h.signals.route(created.story.id)).rejects.toThrow(/no signals/)
    expect(h.signals.story(created.story.id)?.routedDuties).toEqual([])
    await openDomain(h.ctx, 'signal_story').table('records').put(created.story.id, created.story)
    await openDomain(h.ctx, 'signal').table('records').delete(signalId(created))
    await expect(h.signals.route(created.story.id)).rejects.toThrow(/missing signal/)
    expect(h.events).toHaveLength(0)
  })

  it('rejects work after close', async () => {
    const h = await boot()
    await h.signals.close()
    await h.signals.close()
    await expect(h.signals.ingestFeed(feed('a'))).rejects.toBeInstanceOf(SignalsClosed)
    expect(() => h.signals.signals()).toThrow(SignalsClosed)
    expect(() => h.signals.story(StoryId('x'))).toThrow(SignalsClosed)
  })
})
