/** Host tests for the signal radar controller: authorization, visibility, ordering, proposals, limits, and cancellation. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { InboxItemId, type HumanInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { SignalId, StoryId, type SignalRecord, type SignalStory } from '@moonweaveai/dsh-experimental-signals'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import * as plugin from '../src/index.ts'
import SignalsControllerDefault, { Config, SignalsController } from '../src/signals/controller.ts'

vi.mock('@moonweaveai/dsh-experimental-space-peer-auth', () => ({ verifiedSpaceMember: vi.fn() }))

const SPACE = 'space-1'
const ME = 'principal-me'
const NOW = 1_800_000_000_000
const DAY = 86_400_000
const roots: Context[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
})

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.mocked(peerAuth.verifiedSpaceMember).mockReset()
})

function resident(id: string, patch: { spaceId?: string; name?: string } = {}): ResidentView {
  return {
    id, name: patch.name ?? `Resident ${id}`,
    charter: { personaPage: { spaceId: patch.spaceId ?? SPACE, pageId: `persona-${id}` } },
  } as never
}

function record(id: string, patch: Partial<SignalRecord> = {}): SignalRecord {
  return {
    id: SignalId(id), source: 'feed:news', title: `Signal ${id}`, body: 'body', publishedAt: 5, trust: 'verified',
    dedupeKey: id, entities: [], embedding: [], receivedAt: 6, ...patch,
  } as never
}

function story(id: string, patch: Partial<SignalStory> = {}): SignalStory {
  return {
    id: StoryId(id), title: `Story ${id}`, signals: [SignalId(`${id}-a`)], firstSeen: NOW - DAY, lastSeen: NOW - 1000,
    anchorEntities: [], entities: [], embedding: [], embeddingCount: 1, overflow: 0, trust: 'verified',
    sources: ['feed:news'],
    score: { relevance: 0.5, cosine: 0.8, credibility: 0.9, novelty: 0.7, credibilitySource: 'feed:news', matchedDescriptionIds: ['obj-1'], scoredAt: NOW },
    routedDuties: [], ...patch,
  } as never
}

function item(id: string, trigger: string | undefined, patch: Partial<HumanInboxItem> = {}): HumanInboxItem {
  return {
    id: InboxItemId(id), kind: 'proposal', to: [ME], from: { kind: 'human', principal: 'x' }, title: `Title ${id}`, body: 'b',
    basis: trigger === undefined ? {} : { trigger }, section: 'proposal', state: 'open', createdAt: 1, ...patch,
  } as never
}

interface Options {
  readonly stories?: readonly SignalStory[]
  readonly signals?: readonly SignalRecord[]
  readonly items?: readonly HumanInboxItem[]
  readonly residents?: readonly ResidentView[]
  readonly config?: Record<string, number | string>
  readonly invocation?: object | undefined
  readonly inactive?: boolean
  readonly media?: MemoryStorageMedia
  readonly role?: 'member' | 'guest'
  readonly principalKind?: string | undefined
  readonly deniedPersona?: readonly string[]
  readonly brokenPersona?: boolean
}

async function fixture(options: Options = {}) {
  const ctx = new Context()
  roots.push(ctx)
  await mountMemoryStorageDomain(ctx, { media: options.media ?? new MemoryStorageMedia() })
  const invocation = 'invocation' in options ? options.invocation : { peer: {} }
  ctx.root.accessor('invocation', { get: () => invocation })
  const stories = options.stories ?? []
  const signals = options.signals ?? stories.flatMap(row => row.signals.map(id => record(id)))
  const signalsService = {
    stories: vi.fn(() => stories),
    story: vi.fn((id: string) => stories.find(value => value.id === id)),
    signal: vi.fn((id: string) => signals.find(row => row.id === id)),
  }
  ctx.provide('signals', signalsService as never)
  const items = options.items ?? []
  const inbox = {
    list: vi.fn((_principal: string, _section: unknown, page: { states: readonly string[]; limit: number }) => ({
      items: items.filter(row => page.states.includes(row.state)).slice(0, page.limit), total: items.length,
    })),
  }
  ctx.provide('humanInbox', inbox as never)
  const residents = options.residents ?? []
  ctx.provide('residents', { get: (id: string) => residents.find(row => row.id === id) } as never)
  ctx.provide('spaceRegistry', {
    listTeamDispatches: () => [],
    listMembers: () => options.inactive === true ? [] : [{ principalId: ME, status: 'active', role: options.role ?? 'member' }, { principalId: 'gone', status: 'removed' }],
    getPrincipal: (id: string) => id === ME && options.principalKind !== 'none'
      ? { kind: options.principalKind ?? 'local-user', displayName: 'Me' }
      : undefined,
    assertPageAction: (pageId: string) => {
      if (options.brokenPersona === true) throw new Error('registry offline')
      if (options.deniedPersona?.some(id => pageId === `persona-${id}`) === true) throw new SpaceStateError('page/forbidden', 'denied')
    },
  } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  const controller = new SignalsController(ctx, Config({ signals: { spaceId: SPACE, ...options.config } }))
  for await (const dispose of controller[Service.init]()) ctx.effect(() => dispose)
  return { controller, signalsService, inbox, ctx }
}

const signal = () => new AbortController().signal
const aborted = () => { const controller = new AbortController(); controller.abort(); return controller.signal }

describe('configuration and plugin entry', () => {
  it('exposes the host plugin, the default export, and validated defaults', () => {
    expect(SignalsControllerDefault).toBe(SignalsController)
    expect(plugin.SignalsController).toBe(SignalsController)
    expect(plugin.Config({ spaceId: SPACE, signals: { spaceId: SPACE } })).toMatchObject({
      spaceId: SPACE,
      signals: { spaceId: SPACE, windowDays: 7, storyLimit: 100, signalPreviewLimit: 3, inboxScanLimit: 500 },
    })
    expect(plugin.name).toBe('client-ui-goals-dashboards')
    expect(plugin.inject).toEqual(expect.arrayContaining(SignalsController.inject))
    expect(SignalsController.inject).toContain('signals')
  })

  it.each([
    {},
    { signals: {} },
    { signals: { spaceId: '' } },
    { signals: { spaceId: ' padded ' } },
    { signals: { spaceId: SPACE, windowDays: 0 } },
    { signals: { spaceId: SPACE, storyLimit: 1001 } },
    { signals: { spaceId: SPACE, signalPreviewLimit: -1 } },
    { signals: { spaceId: SPACE, inboxScanLimit: 0 } },
    { signals: { spaceId: SPACE, windowDays: 1.5 } },
  ])('fails loudly at load for %j', (input) => {
    expect(() => Config(input as never)).toThrow()
  })

  it('mounts the controller on the signalsPage namespace', async () => {
    const ctx = new Context()
    roots.push(ctx)
    const spy = vi.spyOn(ctx, 'plugin').mockReturnValue({ await: () => Promise.resolve() } as never)
    const config = plugin.Config({ spaceId: SPACE, signals: { spaceId: SPACE } })
    await plugin.apply(ctx, config)
    expect(spy).toHaveBeenCalledWith(SignalsController, config)
  })
})

describe('authorization', () => {
  it('refuses a call outside a Remote invocation', async () => {
    const { controller, signalsService } = await fixture({ invocation: undefined })
    await expect(controller.listStories({}, signal())).rejects.toMatchObject({ code: 'signalsPage/unauthenticated' })
    expect(signalsService.stories).not.toHaveBeenCalled()
  })

  it('refuses a Peer without a verified Space member', async () => {
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    const { controller } = await fixture()
    const failure = await controller.listStories({}, signal()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RemoteError)
    expect(failure).toMatchObject({ code: 'signalsPage/unauthenticated', details: { reason: 'authenticated Space member peer is required' } })
  })

  it('refuses a member of another Space before reading any story', async () => {
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: 'other', principalId: ME } as never)
    const { controller, signalsService, inbox } = await fixture({ stories: [story('s1')] })
    await expect(controller.listStories({}, signal())).rejects.toMatchObject({ code: 'signalsPage/forbidden' })
    expect(signalsService.stories).not.toHaveBeenCalled()
    expect(inbox.list).not.toHaveBeenCalled()
  })

  it('refuses a member that is no longer active', async () => {
    const { controller } = await fixture({ inactive: true })
    await expect(controller.listStories({}, signal())).rejects.toMatchObject({ code: 'signalsPage/forbidden' })
  })

  it.each(['none', 'agent'])('refuses a missing or non-human principal (%s)', async (kind) => {
    const { controller } = await fixture({ principalKind: kind })
    await expect(controller.listStories({}, signal())).rejects.toMatchObject({ code: 'signalsPage/forbidden' })
  })

  it('stops an aborted call before any work', async () => {
    const { controller, signalsService } = await fixture()
    await expect(controller.listStories({}, aborted())).rejects.toBeDefined()
    expect(signalsService.stories).not.toHaveBeenCalled()
  })

  it('stops when cancelled while walking stories', async () => {
    const active = new AbortController()
    const { controller, signalsService } = await fixture({ stories: [story('s1')] })
    signalsService.signal.mockImplementation(() => { active.abort(); return record('s1-a') })
    signalsService.stories.mockImplementation(() => { return [story('s1'), story('s2')] })
    const call = controller.listStories({}, active.signal)
    active.abort()
    await expect(call).rejects.toBeDefined()
  })
})

describe('stories', () => {
  it('counts only visible stories first seen today before truncating the radar rows', async () => {
    const firstSeen = new Date(NOW).setHours(0, 0, 0, 0)
    const { controller } = await fixture({
      config: { storyLimit: 1 },
      stories: [
        story('new-a', { firstSeen, lastSeen: NOW }),
        story('new-b', { firstSeen, lastSeen: NOW }),
        story('old', { firstSeen: firstSeen - 1, lastSeen: NOW }),
        story('withheld', { firstSeen, lastSeen: NOW }),
      ],
      signals: [record('new-a-a'), record('new-b-a'), record('old-a')],
    })
    await expect(controller.listStories({}, signal())).resolves.toMatchObject({
      newToday: 2, withheld: 1, truncated: true,
      stories: [expect.objectContaining({ id: 'new-a' })],
    })
  })

  it('projects score components, sources, preview signals, and the window start', async () => {
    const { controller } = await fixture({ stories: [story('s1', { overflow: 2, signals: [SignalId('s1-a'), SignalId('s1-b')] })] })
    const view = await controller.listStories({}, signal())
    expect(view).toMatchObject({ withheld: 0, truncated: false, since: NOW - 7 * DAY })
    expect(view.stories).toEqual([{
      id: 's1', title: 'Story s1', firstSeen: NOW - DAY, lastSeen: NOW - 1000, signalCount: 4, sources: ['feed:news'], trust: 'verified',
      score: { relevance: 0.5, cosine: 0.8, credibility: 0.9, novelty: 0.7, scoredAt: NOW },
      matched: ['obj-1'], routes: [], proposal: { state: 'none' },
      signals: [
        { source: 'feed:news', title: 'Signal s1-a', publishedAt: 5 },
        { source: 'feed:news', title: 'Signal s1-b', publishedAt: 5 },
      ],
    }])
    expect(view.stories[0]).not.toHaveProperty('embedding')
    expect(view.stories[0]).not.toHaveProperty('routedDuties')
  })

  it('limits previews to signalPreviewLimit', async () => {
    const { controller } = await fixture({
      stories: [story('s1', { signals: [SignalId('s1-a'), SignalId('s1-b')] })], config: { signalPreviewLimit: 1 },
    })
    expect((await controller.listStories({}, signal())).stories[0]?.signals).toHaveLength(1)
  })

  it('leaves out stories whose last activity is before the window', async () => {
    const { controller } = await fixture({
      stories: [story('new'), story('old', { lastSeen: NOW - 8 * DAY }), story('edge', { lastSeen: NOW - 7 * DAY })],
    })
    expect((await controller.listStories({}, signal())).stories.map(row => row.id).sort()).toEqual(['edge', 'new'])
  })

  it('orders by relevance, then recency, then id', async () => {
    const score = (relevance: number) => ({ relevance, cosine: 1, credibility: 1, novelty: 1, credibilitySource: 's', matchedDescriptionIds: [], scoredAt: 1 })
    const { controller } = await fixture({
      stories: [
        story('b', { score: score(0.4) }), story('a', { score: score(0.4) }), story('top', { score: score(0.9) }),
        story('recent', { score: score(0.4), lastSeen: NOW }), story('c', { score: score(0.4), lastSeen: NOW - 5000 }),
      ],
    })
    expect((await controller.listStories({}, signal())).stories.map(row => row.id)).toEqual(['top', 'recent', 'a', 'b', 'c'])
  })

  it('filters by minimum relevance, inclusive', async () => {
    const score = (relevance: number) => ({ relevance, cosine: 1, credibility: 1, novelty: 1, credibilitySource: 's', matchedDescriptionIds: [], scoredAt: 1 })
    const { controller } = await fixture({ stories: [story('low', { score: score(0.2) }), story('mid', { score: score(0.5) })] })
    expect((await controller.listStories({ minRelevance: 0.5 }, signal())).stories.map(row => row.id)).toEqual(['mid'])
    expect((await controller.listStories({ minRelevance: 0 }, signal())).stories).toHaveLength(2)
  })

  it.each([-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, '0.5'])('rejects an invalid relevance floor %s', async (value) => {
    const { controller, signalsService } = await fixture()
    const failure = await controller.listStories({ minRelevance: value as never }, signal()).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'gateway/bad-request' })
    expect(signalsService.stories).not.toHaveBeenCalled()
  })

  it('cuts the list to storyLimit and reports truncation', async () => {
    const { controller } = await fixture({ stories: [story('a'), story('b'), story('c')], config: { storyLimit: 2 } })
    const view = await controller.listStories({}, signal())
    expect(view.stories).toHaveLength(2)
    expect(view.truncated).toBe(true)
  })

  it('honors windowDays', async () => {
    const { controller } = await fixture({ stories: [story('s', { lastSeen: NOW - 2 * DAY })], config: { windowDays: 1 } })
    expect((await controller.listStories({}, signal())).stories).toEqual([])
  })
})

describe('withheld stories', () => {
  it('withholds message-derived stories and stories with an unreadable signal, and counts them', async () => {
    const { controller } = await fixture({
      stories: [
        story('plain'),
        story('message', { signals: [SignalId('m-1')] }),
        story('mixed', { signals: [SignalId('mixed-a'), SignalId('m-2')] }),
        story('gone', { signals: [SignalId('missing')] }),
      ],
      signals: [
        record('plain-a'), record('mixed-a'),
        record('m-1', { messageScope: { accountId: 'a', conversationId: 'c' } }),
        record('m-2', { messageScope: { accountId: 'a', conversationId: 'c' } }),
      ],
    })
    const view = await controller.listStories({}, signal())
    expect(view.stories.map(row => row.id)).toEqual(['plain'])
    expect(view.withheld).toBe(3)
    expect(JSON.stringify(view)).not.toContain('m-1')
  })

  it('counts a withheld story even below the relevance floor, but not one outside the window', async () => {
    const { controller } = await fixture({
      stories: [
        story('message', { signals: [SignalId('m-1')] }),
        story('stale-message', { signals: [SignalId('m-1')], lastSeen: NOW - 30 * DAY }),
      ],
      signals: [record('m-1', { messageScope: { accountId: 'a', conversationId: 'c' } })],
    })
    expect((await controller.listStories({ minRelevance: 1 }, signal())).withheld).toBe(1)
  })
})

describe('routes', () => {
  it('names the visible residents with their duties and leaves out the rest', async () => {
    const key = (resident: string, duty: string) => `${resident}\u001f${duty}`
    const { controller } = await fixture({
      stories: [story('s1', {
        routedDuties: [key('r1', 'd1'), key('r2', 'd9'), key('r1', 'd2'), key('r3', 'd1'), key('r4', 'd1'), key('ghost', 'd1')],
      })],
      residents: [resident('r1', { name: 'Ada' }), resident('r2'), resident('r3', { spaceId: 'other' }), resident('r4')],
      deniedPersona: ['r2'],
    })
    const routes = (await controller.listStories({}, signal())).stories[0]?.routes
    expect(routes?.map(row => row.residentId)).toContain('r1')
    expect(routes).toEqual([
      { residentId: 'r1', residentName: 'Ada', dutyIds: ['d1', 'd2'] },
      { residentId: 'r4', residentName: 'Resident r4', dutyIds: ['d1'] },
    ])
  })

  it('does not hide an unexpected registry failure as an unreadable resident', async () => {
    const { controller } = await fixture({
      stories: [story('s1', { routedDuties: ['r1\u001fd1'] })], residents: [resident('r1')], brokenPersona: true,
    })
    await expect(controller.listStories({}, signal())).rejects.toThrow('registry offline')
  })
})

describe('proposals', () => {
  it('maps the newest proposal item for each story to its state', async () => {
    const { controller, inbox } = await fixture({
      stories: [story('s1'), story('s2'), story('s3'), story('s4'), story('s5')],
      items: [
        item('i1', 'signal:s1', { state: 'approved' }),
        item('i1-old', 'signal:s1', { state: 'rejected' }),
        item('i2', 'signal:s2', { state: 'rejected' }),
        item('i3', 'signal:s3', { state: 'expired' }),
        item('i4', 'signal:s4'),
      ],
    })
    const view = await controller.listStories({}, signal())
    const byId = Object.fromEntries(view.stories.map(row => [row.id, row.proposal]))
    expect(byId).toEqual({
      s1: { state: 'accepted', inboxItemId: 'i1', title: 'Title i1' },
      s2: { state: 'declined', inboxItemId: 'i2', title: 'Title i2' },
      s3: { state: 'expired', inboxItemId: 'i3', title: 'Title i3' },
      s4: { state: 'pending', inboxItemId: 'i4', title: 'Title i4' },
      s5: { state: 'none' },
    })
    expect(inbox.list).toHaveBeenCalledWith(ME, undefined, { limit: 500, states: ['open', 'approved', 'rejected', 'expired'] })
  })

  it('ignores items of other kinds, other triggers, no trigger, and finished work items', async () => {
    const { controller } = await fixture({
      stories: [story('s1')],
      items: [
        item('approval', 'signal:s1', { kind: 'approval' }),
        item('other', 'workforce:offboarding:s1'),
        item('bare', undefined),
        item('done', 'signal:s1', { state: 'done' }),
      ],
    })
    expect((await controller.listStories({}, signal())).stories[0]?.proposal).toEqual({ state: 'none' })
  })

  it('scans at most inboxScanLimit items', async () => {
    const { controller } = await fixture({
      stories: [story('s1'), story('s2')], items: [item('i1', 'signal:s1'), item('i2', 'signal:s2')], config: { inboxScanLimit: 1 },
    })
    const view = await controller.listStories({}, signal())
    expect(view.stories.map(row => row.proposal.state).sort()).toEqual(['none', 'pending'])
  })
})

describe('signal sources management', () => {
  it('lists discovered and custom sources, mutes/unmutes sources, and filters muted stories', async () => {
    const { controller } = await fixture({
      stories: [
        story('s1', { signals: [SignalId('sig-rss')] }),
        story('s2', { signals: [SignalId('sig-gh')] }),
      ],
      signals: [
        record('sig-rss', { source: 'rss:tech' }),
        record('sig-gh', { source: 'github:org' }),
      ],
    })
    const initial = await controller.listSources(signal())
    expect(initial).toEqual([
      { id: 'github:org', muted: false, custom: false },
      { id: 'rss:tech', muted: false, custom: false },
    ])

    const added = await controller.addSource({ sourceId: 'webhook:alerts' }, signal())
    expect(added).toEqual({ id: 'webhook:alerts', muted: false, custom: true })

    const muted = await controller.setSourceMuted({ sourceId: 'rss:tech', muted: true }, signal())
    expect(muted).toEqual({ id: 'rss:tech', muted: true, custom: false })

    const filtered = await controller.listStories({}, signal())
    expect(filtered.stories.map(row => row.id)).toEqual(['s2'])

    await controller.setSourceMuted({ sourceId: 'rss:tech', muted: false }, signal())
    expect((await controller.listStories({}, signal())).stories.map(row => row.id).sort()).toEqual(['s1', 's2'])

    const removed = await controller.removeSource({ sourceId: 'webhook:alerts' }, signal())
    expect(removed).toEqual({ id: 'webhook:alerts' })
    expect((await controller.listSources(signal())).map(s => s.id)).toEqual(['github:org', 'rss:tech'])
  })

  it('rejects invalid source ids', async () => {
    const { controller } = await fixture()
    await expect(controller.addSource({ sourceId: '   ' }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(controller.setSourceMuted({ sourceId: '', muted: true }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(controller.removeSource({ sourceId: ' ' }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
  })
})

describe('durable radar preferences', () => {
  it('retains source policy and viewer dismissals after the storage and controller reopen', async () => {
    const media = new MemoryStorageMedia()
    const options = { media, stories: [story('s1'), story('s2')] }
    const first = await fixture(options)
    await first.controller.addSource({ sourceId: 'feed:future' }, signal())
    await first.controller.setSourceMuted({ sourceId: 'feed:news', muted: true }, signal())
    await first.controller.triage({ storyId: 's1', kind: 'ignore' }, signal())
    await first.controller.triage({ storyId: 's2', kind: 'save', saved: true }, signal())
    await first.ctx.fiber.dispose()
    roots.splice(roots.indexOf(first.ctx), 1)

    const { controller } = await fixture(options)
    await expect(controller.listSources(signal())).resolves.toEqual([
      { id: 'feed:future', custom: true, muted: false }, { id: 'feed:news', custom: false, muted: true },
    ])
    await controller.setSourceMuted({ sourceId: 'feed:news', muted: false }, signal())
    expect((await controller.listStories({}, signal())).stories.map(({ id, saved }) => [id, saved])).toEqual([['s2', true]])
    await controller.removeSource({ sourceId: 'feed:future' }, signal())
    expect((await controller.listSources(signal())).map(row => row.id)).toEqual(['feed:news'])
  })

  it('stores the selected owner and logical project on the created task before queuing it', async () => {
    const { controller, ctx } = await fixture({ stories: [story('s1')] })
    const project = { id: 'project', spaceId: SPACE, status: 'active' }
    const task = { id: 'task', spaceId: SPACE, status: 'draft', lifecycle: 'active' }
    const createPage = vi.fn(async (_input: unknown, authorize: () => void) => { authorize(); return { page: task } })
    const saveTask = vi.fn(async (_id: string, _revision: number, _patch: unknown, authorize: () => void) => { authorize() })
    const relateTask = vi.fn(async (_input: unknown, authorize: () => void) => { authorize() })
    const transitionTask = vi.fn(async (_id: string, status: string, _actor: string, options: { authorize: () => void }) => {
      options.authorize()
      task.status = status
    })
    Object.assign(ctx.spaceRegistry, {
      getPage: (id: string) => id === project.id ? project : id === task.id ? task : undefined,
      listProjects: () => [{ projectId: project.id, status: 'active' }],
      createPage, saveTask, relateTask, transitionTask, snapshot: () => ({ taskMeta: [] }),
    })

    await expect(controller.triage({ kind: 'task', storyId: 's1', projectId: project.id, ownerId: ME }, signal()))
      .resolves.toEqual({ taskId: task.id })
    expect(createPage).toHaveBeenCalledWith(expect.objectContaining({ parentId: project.id, status: 'draft' }), expect.any(Function))
    expect(saveTask).toHaveBeenCalledWith(task.id, 1, { objective: 'Story s1', ownerPrincipalId: ME }, expect.any(Function))
    expect(relateTask).toHaveBeenCalledWith(expect.objectContaining({
      taskPageId: task.id, primaryProjectId: project.id, projectIds: [project.id],
    }), expect.any(Function))
    expect(task.status).toBe('queued')
    expect((await controller.listStories({}, signal())).stories[0]?.task).toEqual({ spaceId: task.spaceId, pageId: task.id })
  })

  it('lets a guest inspect sources without changing shared policy', async () => {
    const { controller } = await fixture({ role: 'guest', stories: [story('s1')] })
    await expect(controller.listSources(signal())).resolves.toHaveLength(1)
    await expect(controller.setSourceMuted({ sourceId: 'feed:news', muted: true }, signal()))
      .rejects.toMatchObject({ code: 'signalsPage/forbidden' })
  })

  it('reads a previous dispatch separately from its failed execution and reuses it after refresh', async () => {
    const { controller, ctx } = await fixture({ stories: [story('s1'), story('s2')] })
    const receipt = {
      id: 'receipt-1', requestId: '["signal","s1","legacy-uuid"]', targetPrincipalId: 'agent-1', state: 'sent',
      taskPageId: 'task-1', runId: 'run-1', updatedAt: '2026-11-23T03:13:23.256Z',
    }
    const listTeamDispatches = vi.fn(() => [receipt, { ...receipt, requestId: 'unrelated-composer-request' }])
    Object.assign(ctx.spaceRegistry, {
      listTeamDispatches,
      getAgent: (id: string) => ({ id, spaceId: SPACE, pageId: 'persona-1', name: 'Planner' }),
      snapshot: () => ({ runs: [{ id: 'run-1', taskPageId: 'task-1', phase: 'failed', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } }] }),
    })
    const dispatch = vi.fn()
    ctx.provide('teamController', { dispatch } as never)
    const result = await controller.listStories({}, signal())
    expect(result.stories.find(row => row.id === 's1')?.dispatches).toEqual([{
      id: receipt.id, agentId: 'agent-1', agentLabel: 'Planner', state: 'sent',
      task: { spaceId: SPACE, pageId: 'task-1' }, execution: { phase: 'failed', failureCode: 'CONTEXT_WINDOW_EXCEEDED' },
    }])
    expect(result.stories.find(row => row.id === 's2')?.dispatches).toBeUndefined()
    expect(listTeamDispatches).toHaveBeenCalledExactlyOnceWith(SPACE, ME)
    await expect(controller.triage({ kind: 'agent', storyId: 's1', agentId: 'agent-1' }, signal())).resolves.toEqual({ taskId: 'task-1' })
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('uses the same native operation identity on repeated sends, independently for each recipient', async () => {
    const { controller, ctx } = await fixture({ stories: [story('s1')] })
    Object.assign(ctx.spaceRegistry, { getAgent: () => ({ spaceId: SPACE }) })
    const dispatch = vi.fn(async () => ({ state: 'sent', taskPageId: 'assigned-page' }))
    ctx.provide('teamController', { dispatch } as never)
    for (const agentId of ['agent-1', 'agent-2', 'agent-1']) {
      await controller.triage({ kind: 'agent', storyId: 's1', agentId }, signal())
    }
    expect(dispatch.mock.calls).toEqual(['agent-1', 'agent-2', 'agent-1'].map(targetPrincipalId => [{
      requestId: JSON.stringify(['signal', 's1', targetPrincipalId]), spaceId: SPACE,
      actorId: ME, targetPrincipalId, text: 'Story s1',
    }]))
  })
})
