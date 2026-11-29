/** Host tests for the Home controller: authorization, data assembly from live services, and filtering. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { Context } from '@moonweaveai/cordis'
import type { HumanInboxItem, InboxPage, InboxPageResult } from '@moonweaveai/dsh-experimental-human-inbox/types'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import * as plugin from '../src/index.ts'
import { InboxController } from '../src/inbox/controller.ts'
import { plannerBlockDomain } from '../src/planner/block-storage.ts'
import { apply as mountPreferences } from '@moonweaveai/dsh-member-preferences'
import { Config, HomeController, type HomeControllerConfigInput } from '../src/home/controller.ts'

vi.mock('@moonweaveai/dsh-experimental-space-peer-auth', () => ({ verifiedSpaceMember: vi.fn() }))

const NOW = new Date('2026-11-12T15:00:00.000Z')
const SPACE = 'space-1'
const ME = 'principal-me'
const OTHER = 'principal-other'
const roots: Context[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
})

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.mocked(peerAuth.verifiedSpaceMember).mockReset()
})

interface TaskInput {
  readonly id: string
  readonly dueAt: string | null
  readonly assignee?: string
  readonly status?: string
  readonly agent?: string | null
  readonly acceptanceReason?: string
  readonly verificationFor?: string
  readonly recheck?: boolean
  readonly omitMeta?: boolean
  readonly owner?: string
  readonly lifecycle?: string
}

function snapshotOf(tasks: readonly TaskInput[], extra: Pick<Options, 'runs' | 'principalKinds' | 'setupState' | 'agents' | 'directoryAgents' | 'updated'> = {}) {
  const kinds = extra.principalKinds ?? { [ME]: 'local-user', [OTHER]: 'local-user' }
  return {
    space: { title: 'Space One' },
    pages: tasks.map(task => ({
      id: task.id, kind: 'task', lifecycle: task.lifecycle ?? 'active', status: task.status ?? 'queued', title: `Task ${task.id}`,
      assigneeAgentId: task.agent ?? null, dueAt: task.dueAt, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: extra.updated?.[task.id] ?? '2026-11-01T00:00:00.000Z',
    })),
    taskMeta: tasks.filter(task => task.omitMeta !== true).map(task => ({
      pageId: task.id,
      ownerPrincipalId: task.owner ?? task.assignee ?? ME,
      ...(task.acceptanceReason === undefined ? {} : { currentAcceptance: { reason: task.acceptanceReason } }),
      ...(task.verificationFor === undefined ? {} : { verificationFor: task.verificationFor }),
      ...(task.recheck === true ? { recheckRequired: true } : {}),
    })),
    runs: extra.runs ?? [],
    members: extra.setupState?.members ?? [],
    mounts: extra.setupState?.mounts ?? [],
    projects: extra.setupState?.projects ?? [],
    principals: Object.entries(kinds).map(([id, kind]) => ({ id, kind, displayName: id === ME ? 'Me' : 'Other Person' })),
    agents: extra.agents ?? [],
    ...(extra.directoryAgents === undefined ? {} : { directoryAgents: extra.directoryAgents }),
  }
}

function item(id: string, patch: Partial<HumanInboxItem> = {}): HumanInboxItem {
  return {
    id, kind: 'approval', to: [ME], from: { kind: 'agent', resident: 'res-1' }, title: `Item ${id}`, body: `Body ${id}`,
    basis: {}, section: 'approval', state: 'open', createdAt: NOW.getTime() - 1000, ...patch,
  } as HumanInboxItem
}

function resident(id: string, patch: { state?: ResidentView['state']; spaceId?: string; budget?: ResidentView['charter']['budget'] } = {}): ResidentView {
  return {
    id, name: `Resident ${id}`, state: patch.state ?? 'active', charterRevision: 1, createdAt: 0,
    charter: {
      residentId: id, revision: 1, role: { title: 'Analyst' }, purpose: '', domains: [], accountabilities: [], duties: [],
      autonomy: {}, budget: patch.budget ?? {}, scopes: [], escalation: [], quietHours: [], presetId: 'p',
      personaPage: { spaceId: patch.spaceId ?? SPACE, pageId: `persona-${id}` }, kpis: [],
    },
  } as never
}

interface LedgerInput {
  readonly cost?: number
  readonly decision: string
  readonly occurredAt?: number
}

interface Options {
  readonly tasks?: readonly TaskInput[]
  readonly items?: readonly HumanInboxItem[]
  readonly residents?: readonly ResidentView[]
  readonly config?: HomeControllerConfigInput
  readonly paused?: readonly string[]
  readonly running?: readonly string[]
  readonly threads?: Record<string, readonly { sessionId: string; lastActivityAt: number }[]>
  readonly ledger?: Record<string, readonly LedgerInput[]>
  readonly budget?: Readonly<Record<string, readonly { readonly at: number; readonly costMicros: number; readonly reason: string }[]>>
  readonly runs?: readonly {
    readonly id?: string
    readonly taskPageId: string
    readonly phase?: string
    readonly endedAt?: string | null
  }[]
  /** Manual steps the Space offers the viewer, by task id. */
  readonly humanActions?: Readonly<Record<string, readonly string[]>>
  /** Mount the member preferences service. */
  readonly preferences?: boolean
  /** Registry methods the page edits call. */
  readonly registry?: object
  readonly principalKinds?: Readonly<Record<string, string>>
  readonly agents?: readonly { readonly id: string; readonly name: string; readonly status: string; readonly mayOwnTasks: boolean }[]
  readonly directoryAgents?: readonly { readonly id: string; readonly name: string; readonly status: string }[]
  readonly updated?: Readonly<Record<string, string>>
  readonly setupState?: {
    readonly members: readonly { readonly status: string; readonly principalId: string; readonly role?: string }[]
    readonly mounts: readonly { readonly status: string }[]
    readonly projects: readonly { readonly status: string; readonly projectId?: string; readonly title?: string }[]
  }
  readonly invocation?: object | undefined
  readonly deniedPersona?: readonly string[]
  readonly missingPersona?: readonly string[]
  readonly brokenPersona?: boolean
}

async function fixture(options: Options = {}, media?: MemoryStorageMedia) {
  const ctx = new Context()
  roots.push(ctx)
  const invocation = 'invocation' in options ? options.invocation : { peer: {} }
  ctx.root.accessor('invocation', { get: () => invocation })
  const principals: Record<string, { displayName: string }> = { [ME]: { displayName: 'Me' }, [OTHER]: { displayName: 'Other Person' } }
  const assertPageAction = vi.fn((pageId: string) => {
    if (options.brokenPersona === true) throw new Error('registry offline')
    if (options.deniedPersona?.some(id => pageId === `persona-${id}`) === true) throw new SpaceStateError('page/forbidden', 'denied')
    if (options.missingPersona?.some(id => pageId === `persona-${id}`) === true) throw new SpaceStateError('page/not-found', 'missing')
  })
  const snapshot = vi.fn(() => snapshotOf(options.tasks ?? [], options))
  const getPrincipal = (id: string) => principals[id]
  ctx.provide('spaceRegistry', {
    snapshot, assertPageAction, getPrincipal, listMembers: () => [],
    humanTaskActions: (id: string) => options.humanActions?.[id] ?? [], ...options.registry,
  } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  const residents = options.residents ?? []
  ctx.provide('residents', {
    list: () => residents,
    get: (id: string) => residents.find(candidate => candidate.id === id),
    threads: (id: string) => (options.threads?.[id] ?? []).map(thread => ({ residentId: id, ...thread })),
  } as never)
  const list = vi.fn((principal: string, _section: string | undefined, page: InboxPage): InboxPageResult => {
    const matching = (options.items ?? []).filter(candidate => candidate.to.includes(principal)
      && (page.states === undefined || page.states.includes(candidate.state)))
      .toSorted((a, b) => b.createdAt - a.createdAt)
    return { items: matching.slice(page.offset ?? 0, (page.offset ?? 0) + page.limit), total: matching.length }
  })
  ctx.provide('humanInbox', { list } as never)
  type Range = { readonly since: Date; readonly limit: number; readonly directMessages?: boolean }
  const ledger = vi.fn((id: string, _range?: Range) => Promise.resolve(
    (options.ledger?.[id] ?? []).map(record => ({
      cost: record.cost, occurredAt: record.occurredAt ?? NOW.getTime(), decision: { decision: record.decision },
    })),
  ))
  ctx.provide('duties', { ledger, isPaused: (id: string) => options.paused?.includes(id) ?? false } as never)
  if (options.budget !== undefined) {
    const accounts = options.budget
    ctx.provide('budget', {
      accountFor: ({ ref }: { readonly ref: string }) => ref in accounts ? { id: ref } : undefined,
      entries: (id: string) => accounts[id] ?? [],
    } as never)
  }
  ctx.provide('agents', { get: (sessionId: string) => ({ status: options.running?.includes(sessionId) === true ? 'running' : 'idle' }) } as never)
  await mountMemoryStorageDomain(ctx, media === undefined ? {} : { media })
  if (options.preferences === true) await mountPreferences(ctx)
  const blocks = await ctx.storageDomain.open(plannerBlockDomain)
  const controller = new HomeController(ctx, { ...Config({ ...options.config }), blocks })
  return { controller, ctx, list, ledger, snapshot, assertPageAction }
}

const signal = () => new AbortController().signal
const hour = 3_600_000

describe('authorization', () => {
  it('refuses a call outside a Remote invocation', async () => {
    const { controller } = await fixture({ invocation: undefined })
    await expect(controller.getToday(signal())).rejects.toMatchObject({ code: 'home/unauthenticated' })
  })

  it('refuses a Peer without a verified Space member', async () => {
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    const { controller } = await fixture()
    const failure = await controller.getToday(signal()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RemoteError)
    expect(failure).toMatchObject({ code: 'home/unauthenticated', details: { reason: 'authenticated Space member peer is required' } })
  })

  it('stops for an aborted request before and after reading residents', async () => {
    const { controller } = await fixture()
    const aborted = new AbortController()
    aborted.abort()
    await expect(controller.getToday(aborted.signal)).rejects.toBeDefined()
    const late = new AbortController()
    const { controller: second, ledger } = await fixture({ residents: [resident('a')] })
    ledger.mockImplementation(() => { late.abort(); return Promise.resolve([]) })
    await expect(second.getToday(late.signal)).rejects.toBeDefined()
  })
})

describe('due tasks', () => {
  it('offers every open dated task and marks the viewer\'s human tasks', async () => {
    const at = (offsetHours: number) => new Date(NOW.getTime() + offsetHours * hour).toISOString()
    const { controller, snapshot } = await fixture({
      tasks: [
        { id: 'soon', dueAt: at(5) },
        { id: 'overdue', dueAt: at(-3) },
        { id: 'later', dueAt: at(30) },
        { id: 'edge', dueAt: at(24) },
        { id: 'undated', dueAt: null },
        { id: 'done', dueAt: at(1), status: 'done' },
        { id: 'unaccepted', dueAt: at(2), status: 'done', acceptanceReason: 'evidence_missing' },
        { id: 'verification', dueAt: at(1), verificationFor: 'other-task' },
        { id: 'cancelled', dueAt: at(1), status: 'cancelled' },
        { id: 'draft', dueAt: at(1), status: 'draft' },
        { id: 'theirs', dueAt: at(1), assignee: OTHER },
        { id: 'agent', dueAt: at(1), agent: 'agent-1' },
        { id: 'garbled', dueAt: 'not a date' },
      ],
    })
    const view = await controller.getToday(signal())
    expect(snapshot).toHaveBeenCalledWith(SPACE, ME)
    expect(view.due.candidates.map(task => [task.id, task.mine])).toEqual([
      ['soon', true], ['overdue', true], ['later', true], ['edge', true], ['unaccepted', true],
      ['draft', true], ['theirs', false], ['agent', false],
    ])
    expect(view.due.candidates[1]).toEqual({ id: 'overdue', title: 'Task overdue', due: at(-3), mine: true })
    expect(view.generatedAt).toBe(NOW.getTime())
  })

  it('keeps a recheck as the account owner\'s work and leaves an agent owner, a running task, and a missing principal unlisted', async () => {
    const due = new Date(NOW.getTime() + hour).toISOString()
    const kept = await fixture({
      tasks: [
        { id: 'recheck', dueAt: due, status: 'done', recheck: true },
        { id: 'nometa', dueAt: due, status: 'done', omitMeta: true },
        { id: 'bot', dueAt: due, owner: 'bot' },
        { id: 'busy', dueAt: due },
      ],
      runs: [{ taskPageId: 'busy' }],
      principalKinds: { [ME]: 'account', bot: 'agent' },
    })
    expect((await kept.controller.getToday(signal())).due.candidates.map(entry => [entry.id, entry.mine]))
      .toEqual([['recheck', true], ['nometa', false], ['bot', false], ['busy', false]])
    const missing = await fixture({
      tasks: [{ id: 'ghost', dueAt: due }],
      principalKinds: { stranger: 'local-user' },
    })
    expect((await missing.controller.getToday(signal())).due.candidates.map(entry => [entry.id, entry.mine]))
      .toEqual([['ghost', false]])
  })

  it('lists candidates through the end of the viewer\'s day plus a day of slack, and applies the list limit', async () => {
    const at = (offsetHours: number) => new Date(NOW.getTime() + offsetHours * hour).toISOString()
    const { controller } = await fixture({
      config: { home: { dueTaskLimit: 1 } },
      tasks: [{ id: 'a', dueAt: at(1) }, { id: 'b', dueAt: at(2) }, { id: 'past', dueAt: at(-240) }, { id: 'far', dueAt: at(240) }],
    })
    const home = await controller.getToday(signal())
    expect(home.due.limit).toBe(1)
    expect(home.due.candidates.map(task => task.id)).toEqual(['a', 'b', 'past'])
  })

})

describe('inbox', () => {
  it('lists open decision items for the viewer and the newest brief', async () => {
    const { controller } = await fixture({
      items: [
        item('a1', { kind: 'draft', from: { kind: 'human', principal: OTHER }, createdAt: NOW.getTime() - 10 }),
        item('a2', { kind: 'proposal', from: { kind: 'human', principal: 'unknown-person' } }),
        item('a3', { kind: 'requisition', from: { kind: 'agent', resident: ResidentId('ghost') } }),
        item('m1', { kind: 'mention' }),
        item('d1', { state: 'approved' }),
        item('x1', { to: [OTHER] }),
        item('b1', { kind: 'brief', state: 'done', title: 'Old brief', createdAt: NOW.getTime() - 5_000 }),
        item('b2', { kind: 'brief', title: 'New brief', body: 'Line one', createdAt: NOW.getTime() - 1_000 }),
      ],
      residents: [resident('res-1')],
    })
    const view = await controller.getToday(signal())
    expect(view.awaiting.map(entry => [entry.id, entry.kind, entry.from, entry.fromAgent])).toEqual([
      ['a1', 'draft', 'Other Person', false],
      ['a2', 'proposal', 'unknown-person', false],
      ['a3', 'requisition', 'ghost', true],
    ])
    expect(view.awaitingTotal).toBe(3)
    expect(view.brief).toEqual({ id: 'b2', title: 'New brief', body: 'Line one', createdAt: NOW.getTime() - 1000, unread: true })
  })

  it('names an agent poster by its resident name', async () => {
    const { controller } = await fixture({ items: [item('a1')], residents: [resident('res-1')] })
    expect((await controller.getToday(signal())).awaiting[0]).toMatchObject({ from: 'Resident res-1', fromAgent: true })
  })

  it('marks an item that would run a tool, and omits a viewer name the registry does not hold', async () => {
    const { controller, ctx } = await fixture({
      items: [item('a1', { toolCall: { sessionId: 's', toolName: 'shell' } } as Partial<HumanInboxItem>)],
    })
    const registry = ctx.get('spaceRegistry') as { getPrincipal: (id: string) => unknown }
    registry.getPrincipal = () => undefined
    const view = await controller.getToday(signal())
    expect(view.awaiting).toMatchObject([{ id: 'a1', runsToolCall: true }])
    expect('viewerName' in view).toBe(false)
  })

  it('reports a read brief as not unread and omits the brief when none exists', async () => {
    const read = await fixture({ items: [item('b1', { kind: 'brief', state: 'done' })] })
    expect((await read.controller.getToday(signal())).brief).toMatchObject({ id: 'b1', unread: false })
    const none = await fixture({ items: [item('a1')] })
    expect('brief' in await none.controller.getToday(signal())).toBe(false)
  })

  it('limits the listed items but counts all of them', async () => {
    const items = Array.from({ length: 4 }, (_unused, index) => item(`a${index}`))
    const { controller } = await fixture({ items, config: { home: { awaitingLimit: 2 } } })
    const view = await controller.getToday(signal())
    expect(view.awaiting).toHaveLength(2)
    expect(view.awaitingTotal).toBe(4)
  })

  it('reads the inbox page by page and stops at the scan limit', async () => {
    const items = Array.from({ length: 250 }, (_unused, index) => item(`a${index}`))
    const full = await fixture({ items })
    expect((await full.controller.getToday(signal())).awaitingTotal).toBe(250)
    expect(full.list.mock.calls.filter(call => call[2].states !== undefined).map(call => [call[2].offset, call[2].limit]))
      .toEqual([[0, 100], [100, 100], [200, 100]])
    const capped = await fixture({ items, config: { home: { inboxScanLimit: 150 } } })
    // Open decisions are never cut by recency; the scan limit bounds only the brief lookup.
    expect((await capped.controller.getToday(signal())).awaitingTotal).toBe(250)
  })

  it('stops reading once the last page is short', async () => {
    const { controller, list } = await fixture({ items: [item('a1')] })
    await controller.getToday(signal())
    expect(list).toHaveBeenCalledTimes(2)
  })
})

describe('residents', () => {
  it('shows an empty role for a resident whose charter names none', async () => {
    const base = resident('roleless')
    const { role: _role, ...charter } = base.charter
    const { controller } = await fixture({ residents: [{ ...base, charter }] })
    expect((await controller.getToday(signal())).residents).toMatchObject([{ id: 'roleless', role: '' }])
  })

  it('lists only non-archived residents of the viewer\'s Space whose persona page the viewer may read', async () => {
    const { controller } = await fixture({
      residents: [
        resident('ok'),
        resident('archived', { state: 'archived' }),
        resident('elsewhere', { spaceId: 'space-2' }),
        resident('denied'),
        resident('missing'),
        resident('dormant', { state: 'dormant' }),
      ],
      deniedPersona: ['denied'],
      missingPersona: ['missing'],
    })
    const view = await controller.getToday(signal())
    expect(view.residents.map(row => [row.id, row.state])).toEqual([['ok', 'active'], ['dormant', 'dormant']])
    expect(view.residents[0]).toMatchObject({ name: 'Resident ok', role: 'Analyst', activationsToday: 0 })
  })

  it('checks current persona access after a delayed ledger read', async () => {
    const { controller, ledger, assertPageAction } = await fixture({ residents: [resident('visible')] })
    const read = Promise.withResolvers<Awaited<ReturnType<typeof ledger>>>()
    ledger.mockReturnValueOnce(read.promise)
    const pending = controller.getToday(signal())
    expect(ledger).toHaveBeenCalledTimes(1)
    assertPageAction.mockImplementation(() => { throw new SpaceStateError('page/forbidden', 'withdrawn') })
    read.resolve([])
    expect((await pending).residents).toEqual([])
  })

  it('does not hide a failure other than a refused persona read', async () => {
    const { controller } = await fixture({ residents: [resident('ok')], brokenPersona: true })
    await expect(controller.getToday(signal())).rejects.toThrow('registry offline')
  })

  it('derives running and idle from live Agents and the last activity from the threads', async () => {
    const { controller } = await fixture({
      residents: [resident('busy'), resident('quiet'), resident('empty')],
      threads: {
        busy: [{ sessionId: 's1', lastActivityAt: 100 }, { sessionId: 's2', lastActivityAt: 300 }, { sessionId: 's0', lastActivityAt: 50 }],
        quiet: [{ sessionId: 's3', lastActivityAt: 50 }],
      },
      running: ['s2'],
    })
    const rows = (await controller.getToday(signal())).residents
    expect(rows.map(row => [row.id, row.heartbeat, row.lastActivityAt])).toEqual([
      ['busy', 'running', 300], ['quiet', 'idle', 50], ['empty', 'idle', undefined],
    ])
    expect('lastActivityAt' in (rows[2] ?? {})).toBe(false)
    expect(rows.every(row => row.warning === undefined)).toBe(true)
  })

  it('reads the bounded seven-day ledger and sums today from the start of the Host day', async () => {
    const { controller, ledger } = await fixture({
      residents: [resident('a', { budget: { dailyCostLimitUsd: 10 } })],
      ledger: { a: [
        { cost: 1.5, decision: 'activated' },
        { cost: 0.5, decision: 'activated' },
        { decision: 'dropped' },
        { decision: 'coalesced' },
      ] },
      config: { home: { ledgerReadLimit: 50 } },
    })
    const [row] = (await controller.getToday(signal())).residents
    expect(row).toMatchObject({ activationsToday: 2, budget: { limitUsd: 10, spentUsd: 2 }, heartbeat: 'idle' })
    const range = ledger.mock.calls[0]?.[1]
    expect(range?.limit).toBe(51)
    expect(range).toMatchObject({ directMessages: true })
    expect(range?.since.getHours()).toBe(0)
    expect(NOW.getTime() - (range?.since.getTime() ?? 0)).toBeGreaterThanOrEqual(6 * 24 * hour)
    expect(NOW.getTime() - (range?.since.getTime() ?? 0)).toBeLessThan(7 * 24 * hour)
  })

  it('uses the authenticated Space title and only plots recorded charges for visible residents', async () => {
    const yesterday = new Date(NOW)
    yesterday.setDate(yesterday.getDate() - 1)
    const { controller } = await fixture({
      residents: [resident('visible'), resident('denied')],
      deniedPersona: ['denied'],
      ledger: { visible: [{ decision: 'activated' }, { decision: 'activated', occurredAt: yesterday.getTime() }] },
      budget: {
        visible: [
          { at: yesterday.getTime(), costMicros: 1_500_000, reason: 'model-usage' },
          { at: NOW.getTime(), costMicros: 200_000, reason: 'model-usage' },
          { at: NOW.getTime(), costMicros: 9_000_000, reason: 'human-reset' },
        ],
        denied: [{ at: NOW.getTime(), costMicros: 9_000_000, reason: 'model-usage' }],
      },
    })
    const view = await controller.getToday(signal())
    expect(view).toMatchObject({ spaceName: 'Space One', viewerName: 'Me', activityTrend: { truncated: false } })
    expect(view.activityTrend?.days.slice(-2)).toEqual([
      expect.objectContaining({ activations: 1, recordedSpendUsd: 1.5 }),
      expect.objectContaining({ activations: 1, recordedSpendUsd: 0.2 }),
    ])
    expect(view.residents[0]?.budget.spentUsd).toBe(0.2)
  })

  it.each([
    { name: 'paused', paused: ['a'], spent: 0, expected: 'paused' },
    { name: 'budget used up', paused: [], spent: 10, expected: 'budget-exceeded' },
    { name: 'close to the budget', paused: [], spent: 9, expected: 'budget-near' },
    { name: 'within the budget', paused: [], spent: 8.9, expected: undefined },
  ])('marks a resident $name', async ({ paused, spent, expected }) => {
    const { controller } = await fixture({
      residents: [resident('a', { budget: { dailyCostLimitUsd: 10 } })],
      paused,
      ledger: { a: [{ cost: spent, decision: 'activated' }] },
      running: ['s1'],
      threads: { a: [{ sessionId: 's1', lastActivityAt: 1 }] },
    })
    const [row] = (await controller.getToday(signal())).residents
    expect(row?.warning).toBe(expected)
    expect(row?.heartbeat).toBe(expected === undefined ? 'running' : 'warning')
  })

  it('applies the configured near-budget percentage', async () => {
    const { controller } = await fixture({
      residents: [resident('a', { budget: { dailyCostLimitUsd: 10 } })],
      ledger: { a: [{ cost: 5, decision: 'activated' }] },
      config: { home: { budgetNearPercent: 50 } },
    })
    expect((await controller.getToday(signal())).residents[0]?.warning).toBe('budget-near')
  })

  it('never warns about a missing or zero cost limit and reports a token limit without usage', async () => {
    const { controller } = await fixture({
      residents: [
        resident('none'),
        resident('zero', { budget: { dailyCostLimitUsd: 0 } }),
        resident('tokens', { budget: { dailyTokenLimit: 5000 } }),
      ],
      ledger: { none: [{ cost: 99, decision: 'activated' }], zero: [{ cost: 99, decision: 'activated' }] },
    })
    const rows = (await controller.getToday(signal())).residents
    expect(rows.map(row => row.warning)).toEqual([undefined, undefined, undefined])
    expect(rows.map(row => row.budget)).toEqual([
      { spentUsd: 99 }, { limitUsd: 0, spentUsd: 99 }, { limitTokens: 5000, spentUsd: 0 },
    ])
  })
})

it('derives checklist progress from active Space records and excludes verification tasks', async () => {
  const configured = await fixture({
    tasks: [{ id: 'verify', dueAt: null, verificationFor: 'delivery' }],
    residents: [resident('setup-agent')],
    setupState: {
      members: [{ status: 'active', principalId: ME }, { status: 'active', principalId: OTHER }],
      mounts: [{ status: 'active' }],
      projects: [{ status: 'archived' }],
    },
  })
  expect((await configured.controller.getToday(signal())).setup).toEqual({
    invite: true, folder: true, project: false, agent: true, task: false,
  })
  const started = await fixture({ tasks: [{ id: 'first-task', dueAt: null, status: 'draft' }], setupState: { members: [], mounts: [], projects: [{ status: 'active' }] } })
  expect((await started.controller.getToday(signal())).setup).toEqual({
    invite: false, folder: false, project: true, agent: false, task: true,
  })
})

describe('what needs the member', () => {
  const task = (id: string, status: string, patch: Partial<TaskInput> = {}): TaskInput => ({ id, dueAt: null, status, ...patch })

  it('lists the own-task review, waiting and failed tasks, newest update first, and skips the rest', async () => {
    const started = await fixture({
      tasks: [
        task('old-review', 'review'), task('new-failed', 'failed'), task('blocked', 'waiting'),
        task('someone-else', 'review', { owner: OTHER }), task('running', 'running'), task('check', 'review', { verificationFor: 'x' }),
        task('no-meta', 'review', { omitMeta: true }), task('trashed', 'review', { lifecycle: 'trashed' }),
      ],
      updated: { 'new-failed': '2026-11-10T00:00:00.000Z', blocked: '2026-11-05T00:00:00.000Z' },
    })
    const today = await started.controller.getToday(signal())
    expect(today.attention).toEqual([
      { id: 'new-failed', title: 'Task new-failed', reason: 'failed' },
      { id: 'blocked', title: 'Task blocked', reason: 'blocked' },
      { id: 'old-review', title: 'Task old-review', reason: 'review' },
    ])
    expect(today.attentionTotal).toBe(3)
  })

  it('offers the active projects, human members and agents that capture can name, the viewer first', async () => {
    const started = await fixture({
      setupState: {
        members: [
          { status: 'active', principalId: OTHER, role: 'member' }, { status: 'active', principalId: ME, role: 'owner' },
          { status: 'active', principalId: 'guest', role: 'guest' }, { status: 'invited', principalId: 'later', role: 'member' },
          { status: 'active', principalId: 'bot', role: 'member' },
        ],
        mounts: [],
        projects: [{ status: 'active', projectId: 'p1', title: 'Launch' }, { status: 'archived', projectId: 'p2', title: 'Old' }],
      },
      principalKinds: { [ME]: 'local-user', [OTHER]: 'account', guest: 'account', later: 'account', bot: 'agent' },
      agents: [{ id: 'a1', name: 'Writer', status: 'active', mayOwnTasks: true }, { id: 'a2', name: 'Idle', status: 'paused', mayOwnTasks: true }, { id: 'a3', name: 'Viewer', status: 'active', mayOwnTasks: false }],
      directoryAgents: [{ id: 'd1', name: 'Shared', status: 'active' }, { id: 'd2', name: 'Gone', status: 'archived' }],
    })
    expect((await started.controller.getToday(signal())).captureChoices).toEqual({
      projects: [{ id: 'p1', title: 'Launch' }],
      people: [{ id: ME, name: 'Me' }, { id: OTHER, name: 'Other Person' }],
      agents: [{ id: 'd1', name: 'Shared' }, { id: 'a1', name: 'Writer' }],
    })
  })

  it('names the charter role of an agent that is also a resident, and omits it for an agent without one', async () => {
    const started = await fixture({
      agents: [{ id: 'res-1', name: 'Analyst', status: 'active', mayOwnTasks: true }, { id: 'plain', name: 'Plain', status: 'active', mayOwnTasks: true }],
      residents: [resident('res-1')],
    })
    expect((await started.controller.getToday(signal())).captureChoices.agents)
      .toEqual([{ id: 'res-1', name: 'Analyst', role: 'Analyst' }, { id: 'plain', name: 'Plain' }])
  })

  it('rates every waiting decision with the Inbox risk class', async () => {
    const { controller } = await fixture({
      items: [
        item('a1', { toolCall: { sessionId: 's', toolName: 'bash' } } as Partial<HumanInboxItem>),
        item('a2', { toolCall: { sessionId: 's', toolName: 'grep' } } as Partial<HumanInboxItem>),
      ],
    })
    expect((await controller.getToday(signal())).awaiting.map(entry => [entry.id, entry.risk])).toEqual([['a1', 'high'], ['a2', 'low']])
  })

  it('takes due tasks from the shared work metrics service when it is mounted', async () => {
    const started = await fixture({ tasks: [{ id: 'own-copy', dueAt: NOW.toISOString() }] })
    const dueTasks = vi.fn(() => [{ id: 'shared', title: 'Shared task', due: NOW.toISOString(), mine: true, extra: 1 }])
    started.ctx.provide('workMetrics', { dueTasks } as never)
    const today = await started.controller.getToday(signal())
    expect(today.due.candidates).toEqual([{ id: 'shared', title: 'Shared task', due: NOW.toISOString(), mine: true }])
    expect(dueTasks).toHaveBeenCalledWith(expect.objectContaining({ principalId: ME }))
  })

  it('attaches the manual steps the Space offers to the viewer\'s own tasks only', async () => {
    const at = new Date(NOW.getTime() + hour).toISOString()
    const { controller } = await fixture({
      tasks: [{ id: 'mine', dueAt: at }, { id: 'theirs', dueAt: at, assignee: OTHER }],
      humanActions: { mine: ['start'], theirs: ['start'] },
    })
    const view = await controller.getToday(signal())
    expect(view.due.candidates.map(task => [task.id, task.actions])).toEqual([['mine', ['start']], ['theirs', undefined]])
  })

  it('attaches the same steps to tasks the shared work metrics list', async () => {
    const started = await fixture({ humanActions: { shared: ['submit'] } })
    started.ctx.provide('workMetrics', { dueTasks: () => [{ id: 'shared', title: 'Shared task', due: NOW.toISOString(), mine: true }] } as never)
    expect((await started.controller.getToday(signal())).due.candidates[0]?.actions).toEqual(['submit'])
  })
})

it('persists checklist dismissal for the member across restart and supports undo', async () => {
  const media = new MemoryStorageMedia()
  const first = await fixture({}, media)
  await first.controller.setChecklistDismissed(true, signal())
  await first.ctx.fiber.dispose()

  const reopened = await fixture({}, media)
  expect((await reopened.controller.getToday(signal())).checklistDismissed).toBe(true)
  vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: OTHER } as never)
  expect((await reopened.controller.getToday(signal())).checklistDismissed).toBe(false)
  vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
  await reopened.controller.setChecklistDismissed(false, signal())
  expect((await reopened.controller.getToday(signal())).checklistDismissed).toBe(false)
})

describe('plugin', () => {
  it('declares the services it reads and defaults every tunable', () => {
    expect(plugin.inject).toEqual(['spaceRegistry', 'residents', 'humanInbox', 'duties', 'agents', 'verifiedSpaceMember', 'storageDomain'])
    expect(plugin.name).toBe('client-ui-home-inbox')
    expect(Config({})).toEqual({
      home: {
        dueTaskLimit: 20, awaitingLimit: 10, inboxScanLimit: 500, ledgerReadLimit: 1000,
        budgetNearPercent: 90, urgentWithinMinutes: 60, awayRunLimit: 5, inboxSearchLimit: 5000,
      },
    })
  })

  it('rejects a near-budget percentage above 100', () => {
    expect(() => Config({ home: { budgetNearPercent: 101 } })).toThrow()
  })

  it('mounts the controller under the home namespace', async () => {
    const root = new Context()
    roots.push(root)
    const mounted = await fixture()
    for (const key of HomeController.inject) root.provide(key, mounted.ctx.get(key) as never)
    root.accessor('invocation', { get: () => undefined })
    await mountMemoryStorageDomain(root)
    await root.plugin(plugin, Config({}))
    expect(root.get('home')).toBeInstanceOf(HomeController)
    expect(root.get('inbox')).toBeInstanceOf(InboxController)
  })
})

describe('Home layout and visits', () => {
  it('reports a default layout that cannot be saved while no member preferences are mounted', async () => {
    const { controller } = await fixture()
    expect((await controller.getToday(signal())).sections).toEqual({
      order: ['away', 'setup', 'needs', 'today'], hidden: [], customizable: false,
    })
    await expect(controller.setSections({ order: ['away', 'setup', 'needs', 'today'], hidden: [] }, signal()))
      .rejects.toMatchObject({ code: 'home/preferences-unavailable' })
    await expect(controller.markVisit(signal())).rejects.toMatchObject({ code: 'home/preferences-unavailable' })
  })

  it('stores each member\'s section order and hidden sections', async () => {
    const { controller } = await fixture({ preferences: true })
    expect(await controller.setSections({ order: ['today', 'needs', 'away', 'setup'], hidden: ['away'] }, signal()))
      .toEqual({ order: ['today', 'needs', 'away', 'setup'], hidden: ['away'] })
    expect((await controller.getToday(signal())).sections).toEqual({
      order: ['today', 'needs', 'away', 'setup'], hidden: ['away'], customizable: true,
    })
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: OTHER } as never)
    expect((await controller.getToday(signal())).sections.order).toEqual(['away', 'setup', 'needs', 'today'])
  })

  it('stores the default order as empty lists and ignores ids the page no longer has', async () => {
    const { controller, ctx } = await fixture({ preferences: true })
    await controller.setSections({ order: ['away', 'setup', 'needs', 'today'], hidden: ['today'] }, signal())
    expect(ctx.memberPreferences.get(ME).home).toEqual({ sectionOrder: [], hiddenSections: ['today'] })
    await ctx.memberPreferences.update(ME, { home: { sectionOrder: ['retired', 'today'], hiddenSections: ['retired'] } })
    expect((await controller.getToday(signal())).sections).toMatchObject({ order: ['today', 'away', 'setup', 'needs'], hidden: [] })
  })

  it('refuses a layout that omits, repeats, or invents a section', async () => {
    const { controller } = await fixture({ preferences: true })
    const bad = [
      { order: ['away', 'setup', 'needs'], hidden: [] },
      { order: ['away', 'setup', 'needs', 'needs'], hidden: [] },
      { order: ['away', 'setup', 'needs', 'today'], hidden: ['nope'] },
      { order: ['away', 'setup', 'needs', 'today'], hidden: ['away', 'away'] },
    ] as never[]
    for (const request of bad) await expect(controller.setSections(request, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
  })

  it('summarizes runs that ended after the last visit and lists the newest few', async () => {
    const { controller } = await fixture({
      preferences: true, config: { home: { awayRunLimit: 2 } },
      tasks: [{ id: 'a', dueAt: null }, { id: 'b', dueAt: null }],
      runs: [
        { id: 'r1', taskPageId: 'a', phase: 'submitted', endedAt: new Date(NOW.getTime() + hour).toISOString() },
        { id: 'r2', taskPageId: 'b', phase: 'failed', endedAt: new Date(NOW.getTime() + 2 * hour).toISOString() },
        { id: 'r3', taskPageId: 'a', phase: 'submitted', endedAt: new Date(NOW.getTime() + 3 * hour).toISOString() },
        { id: 'r4', taskPageId: 'a', phase: 'running', endedAt: null },
        { id: 'r5', taskPageId: 'a', phase: 'submitted', endedAt: new Date(NOW.getTime() - hour).toISOString() },
        { id: 'r6', taskPageId: 'gone', phase: 'failed', endedAt: new Date(NOW.getTime() + hour).toISOString() },
      ],
    })
    expect((await controller.getToday(signal())).away).toBeUndefined()
    expect(await controller.markVisit(signal())).toEqual({ at: NOW.getTime() })
    vi.setSystemTime(new Date(NOW.getTime() + 4 * hour))
    const view = await controller.getToday(signal())
    expect(view.lastVisitAt).toBe(NOW.getTime())
    expect(view.away).toEqual({
      since: NOW.getTime(), finished: 2, failed: 1,
      items: [
        { id: 'r3', taskId: 'a', title: 'Task a', outcome: 'finished', endedAt: NOW.getTime() + 3 * hour },
        { id: 'r2', taskId: 'b', title: 'Task b', outcome: 'failed', endedAt: NOW.getTime() + 2 * hour },
      ],
    })
  })
})

describe('duplicate check', () => {
  it('finds an open task with the same title, ignoring case and spacing', async () => {
    const { controller } = await fixture({
      tasks: [{ id: 'x', dueAt: null }, { id: 'finished', dueAt: null, status: 'done' }, { id: 'check', dueAt: null, verificationFor: 'x' }],
    })
    expect(await controller.findDuplicate({ title: '  task X ' }, signal())).toEqual({ match: { id: 'x', title: 'Task x' } })
    expect(await controller.findDuplicate({ title: 'Task finished' }, signal())).toEqual({})
    expect(await controller.findDuplicate({ title: 'Task check' }, signal())).toEqual({})
    expect(await controller.findDuplicate({ title: '   ' }, signal())).toEqual({})
  })
})

describe('task changes from a row menu', () => {
  const page = (patch: object = {}) => ({ id: 't1', spaceId: SPACE, kind: 'task', title: 'Task t1', updatedAt: 'x', assigneeAgentId: null, ...patch })
  function registry() {
    return {
      getPage: vi.fn(() => page()),
      updatePage: vi.fn((..._args: unknown[]) => Promise.resolve(page())),
      assignTask: vi.fn((..._args: unknown[]) => Promise.resolve({ revision: 2 })),
      advanceHumanTask: vi.fn(() => Promise.resolve(page())),
      trashPage: vi.fn((_id: string, _preconditions?: { authorize: () => void }) => Promise.resolve(page())),
      untrashPage: vi.fn((_id: string, _preconditions?: { authorize: () => void }) => Promise.resolve(page())),
    }
  }

  it('reschedules, reassigns, advances, trashes and restores through the Space registry', async () => {
    const mine = registry()
    const { controller, assertPageAction } = await fixture({ tasks: [{ id: 't1', dueAt: null }], registry: mine })
    const due = new Date(Date.UTC(2026, 10, 13)).toISOString()
    expect(await controller.updateTask({ id: 't1', change: { kind: 'due', due } }, signal())).toEqual({ outcome: 'updated' })
    expect(mine.updatePage).toHaveBeenCalledWith('t1', { dueAt: due }, undefined, undefined,
      expect.objectContaining({ expectedStateRevision: expect.any(String) as string, authorize: expect.any(Function) as () => void }))
    await controller.updateTask({ id: 't1', change: { kind: 'due', due: null } }, signal())
    expect(mine.updatePage).toHaveBeenLastCalledWith('t1', { dueAt: null }, undefined, undefined, expect.anything())
    await controller.updateTask({ id: 't1', change: { kind: 'assign', assignee: { kind: 'agent', id: 'agent-1' } } }, signal())
    expect(mine.assignTask).toHaveBeenLastCalledWith('t1', 1, 'agent-1', ME, expect.any(Function))
    await controller.updateTask({ id: 't1', change: { kind: 'assign', assignee: null } }, signal())
    expect(mine.assignTask).toHaveBeenLastCalledWith('t1', 1, null, ME, expect.any(Function))
    await controller.updateTask({ id: 't1', change: { kind: 'advance', action: 'submit', note: 'done' } }, signal())
    expect(mine.advanceHumanTask).toHaveBeenLastCalledWith({ pageId: 't1', actorId: ME, action: 'submit', note: 'done' }, expect.any(Function))
    await controller.updateTask({ id: 't1', change: { kind: 'advance', action: 'start' } }, signal())
    expect(mine.advanceHumanTask).toHaveBeenLastCalledWith({ pageId: 't1', actorId: ME, action: 'start' }, expect.any(Function))
    await controller.updateTask({ id: 't1', change: { kind: 'trash' } }, signal())
    expect(mine.trashPage).toHaveBeenCalledWith('t1', expect.objectContaining({ expectedStateRevision: expect.any(String) as string }))
    await controller.updateTask({ id: 't1', change: { kind: 'restore' } }, signal())
    expect(mine.untrashPage).toHaveBeenCalledWith('t1', { authorize: expect.any(Function) as () => void })
    const authorize = mine.untrashPage.mock.calls[0]?.[1]?.authorize
    authorize?.()
    expect(assertPageAction).toHaveBeenLastCalledWith('t1', ME, 'read')
  })

  it('checks the page action each write needs when the registry asks for authorization', async () => {
    const mine = registry()
    mine.updatePage.mockImplementation(async (...args: unknown[]) => {
      (args[4] as { authorize: () => void }).authorize()
      return page()
    })
    const { controller, assertPageAction } = await fixture({ registry: mine })
    await controller.updateTask({ id: 't1', change: { kind: 'due', due: null } }, signal())
    expect(assertPageAction).toHaveBeenLastCalledWith('t1', ME, 'write')
  })

  it('returns the reassignment inverse and refuses it once the task changed', async () => {
    const mine = registry()
    mine.getPage.mockReturnValue(page({ assigneeAgentId: 'agent-1' }))
    const { controller, snapshot } = await fixture({ tasks: [{ id: 't1', dueAt: null }], registry: mine })
    snapshot.mockReturnValue({ ...snapshotOf([{ id: 't1', dueAt: null }]), taskMeta: [{ pageId: 't1', revision: 4, ownerPrincipalId: 'agent-1' }] } as never)
    const result = await controller.updateTask({ id: 't1', change: { kind: 'assign', assignee: { kind: 'person', id: OTHER } } }, signal())
    expect(result).toEqual({
      outcome: 'updated',
      undo: { kind: 'assign', expectedRevision: 2, assignee: { kind: 'agent', id: 'agent-1' } },
    })
    await controller.updateTask({ id: 't1', change: result.undo as never }, signal())
    expect(mine.assignTask).toHaveBeenLastCalledWith('t1', 2, 'agent-1', ME, expect.any(Function))
    mine.assignTask.mockRejectedValueOnce(new SpaceStateError('page/revision-conflict', 'task revision is stale'))
    expect(await controller.updateTask({ id: 't1', change: result.undo as never }, signal())).toEqual({ outcome: 'changed' })
    mine.getPage.mockReturnValue(page())
    snapshot.mockReturnValue({ ...snapshotOf([{ id: 't1', dueAt: null }]), taskMeta: [{ pageId: 't1', revision: 3, ownerPrincipalId: ME }] } as never)
    expect(await controller.updateTask({ id: 't1', change: { kind: 'assign', assignee: null } }, signal()))
      .toEqual({ outcome: 'updated', undo: { kind: 'assign', expectedRevision: 2, assignee: { kind: 'person', id: ME } } })
    snapshot.mockReturnValue({ ...snapshotOf([{ id: 't1', dueAt: null }]), taskMeta: [] })
    expect(await controller.updateTask({ id: 't1', change: { kind: 'assign', assignee: null } }, signal()))
      .toEqual({ outcome: 'updated', undo: { kind: 'assign', expectedRevision: 2, assignee: null } })
  })

  it('assigns against the task revision the snapshot shows', async () => {
    const mine = registry()
    const { controller, snapshot } = await fixture({ tasks: [{ id: 't1', dueAt: null }], registry: mine })
    snapshot.mockReturnValue({ ...snapshotOf([{ id: 't1', dueAt: null }]), taskMeta: [{ pageId: 't1', revision: 4 }] } as never)
    await controller.updateTask({ id: 't1', change: { kind: 'assign', assignee: { kind: 'person', id: OTHER } } }, signal())
    expect(mine.assignTask).toHaveBeenCalledWith('t1', 4, OTHER, ME, expect.any(Function))
  })

  it('reports a task edited first as changed and a refused change as denied', async () => {
    const mine = registry()
    const { controller } = await fixture({ registry: mine })
    mine.updatePage.mockRejectedValueOnce(new SpaceStateError('page/revision-conflict', 'stale'))
    expect(await controller.updateTask({ id: 't1', change: { kind: 'due', due: null } }, signal())).toEqual({ outcome: 'changed' })
    mine.trashPage.mockRejectedValueOnce(new SpaceStateError('task/active-run', 'running'))
    await expect(controller.updateTask({ id: 't1', change: { kind: 'trash' } }, signal()))
      .rejects.toMatchObject({ code: 'home/task-denied', details: { reason: 'task/active-run' } })
    mine.trashPage.mockRejectedValueOnce(new Error('disk'))
    await expect(controller.updateTask({ id: 't1', change: { kind: 'trash' } }, signal())).rejects.toThrow('disk')
  })

  it('refuses a missing, foreign, or non-task page and a due text that is not canonical', async () => {
    const mine = registry()
    const { controller } = await fixture({ registry: mine })
    for (const found of [undefined, page({ spaceId: 'other-space' }), page({ kind: 'content' })]) {
      mine.getPage.mockReturnValueOnce(found as never)
      await expect(controller.updateTask({ id: 't1', change: { kind: 'trash' } }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    }
    await expect(controller.updateTask({ id: 't1', change: { kind: 'due', due: '2026-11-13' } }, signal()))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(mine.updatePage).not.toHaveBeenCalled()
  })

  it('stops a write whose member changed or whose request was cancelled', async () => {
    const mine = registry()
    const { controller } = await fixture({ registry: mine })
    mine.trashPage.mockImplementation(async (_id: string, preconditions?: { authorize: () => void }) => {
      vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: OTHER } as never)
      preconditions?.authorize()
      return page()
    })
    await expect(controller.updateTask({ id: 't1', change: { kind: 'trash' } }, signal())).rejects.toMatchObject({ code: 'home/unauthenticated' })
    const aborted = new AbortController()
    aborted.abort()
    await expect(controller.updateTask({ id: 't1', change: { kind: 'trash' } }, aborted.signal)).rejects.toBeDefined()
  })
})
