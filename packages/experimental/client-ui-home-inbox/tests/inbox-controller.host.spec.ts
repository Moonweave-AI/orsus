/** Host tests for the Inbox controller: authorization, section placement, and decisions audited by the inbox. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { HumanInboxItem, InboxChange, InboxChangeListener, InboxDecision, InboxDecisionScope, InboxPage, InboxPageResult, MemberRef } from '@moonweaveai/dsh-experimental-human-inbox/types'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { Config } from '../src/home/controller.ts'
import { InboxController } from '../src/inbox/controller.ts'
import type { InboxDecisionName } from '../src/inbox/sections.ts'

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

interface AuditRow {
  readonly seq: number
  readonly itemId: string
  readonly action: string
  readonly actor: MemberRef
  readonly at: number
  readonly note?: string
}

interface ItemPatch {
  readonly kind?: HumanInboxItem['kind']
  readonly to?: readonly string[]
  readonly from?: { readonly kind: 'human'; readonly principal: string } | { readonly kind: 'agent'; readonly resident: string }
  readonly title?: string
  readonly body?: string
  readonly basis?: { readonly trigger?: string; readonly triage?: string; readonly facts?: readonly string[]; readonly diff?: string }
  readonly section?: string
  readonly state?: HumanInboxItem['state']
  readonly createdAt?: number
  readonly expiresAt?: number
  readonly review?: HumanInboxItem['review']
  readonly toolCall?: {
    readonly sessionId: string
    readonly callId?: string
    readonly toolName: string
    readonly pluginId?: string
    readonly arguments?: string
  }
}

function item(id: string, patch: ItemPatch = {}): HumanInboxItem {
  return {
    id, kind: 'approval', to: [ME], from: { kind: 'agent', resident: 'res-1' }, title: `Item ${id}`, body: `Body ${id}`,
    basis: {}, section: 'approval', state: 'open', createdAt: NOW.getTime() - 1000, ...patch,
  } as HumanInboxItem
}

function named(name: string): Error {
  const error = new Error(name)
  error.name = name
  return error
}

interface Options {
  readonly items?: readonly HumanInboxItem[]
  readonly scanLimit?: number
  readonly searchLimit?: number
  readonly invocation?: object | undefined
  readonly principals?: Record<string, { displayName: string } | undefined>
  readonly residents?: Record<string, { name: string; charter?: { personaPage: { spaceId: string } } } | undefined>
  readonly principalError?: Error
  readonly residentError?: Error
  readonly queuedDecision?: Promise<void>
  readonly onDecided?: (id: string) => void
  readonly notices?: readonly NoticeRow[]
  readonly tasks?: readonly ReviewTask[]
  readonly runs?: readonly { id: string; taskPageId: string; phase: string; attempt: number; revision: number }[]
  readonly agentsGet?: (sessionId: string) => unknown
  readonly answerReturns?: boolean
  readonly withoutQuestions?: boolean
  readonly schedule?: unknown
  readonly catalog?: { bindings: { sessionId: string; spaceId: string }[]; managedSessionIds: string[] }
  readonly members?: { principalId: string; status: string; role: string }[]
  /** Resident each Session is bound to; Sessions not listed belong to no resident. */
  readonly bound?: Record<string, string>
  /** Allowance lifetimes the autonomy service offers; absent mounts no autonomy service. */
  readonly scopes?: (resident: string, tool: string, input: unknown) => readonly string[]
}

interface ReviewTask {
  readonly id: string
  readonly title?: string
  readonly status?: string
  readonly owner?: string
  readonly updatedAt?: string
  readonly spaceId?: string
}

interface NoticeRow {
  readonly id: string
  readonly kind: 'mention' | 'assignment' | 'comment' | 'update'
  readonly pageId: string
  readonly pageTitle: string
  readonly pageKind: string
  readonly summary: string
  readonly recipientPrincipalId: string
  readonly archivedAt: string | null
  readonly readAt: string | null
  readonly createdAt: string
}

function notice(id: string, patch: Partial<NoticeRow> = {}): NoticeRow {
  return {
    id, kind: 'mention', pageId: `page-${id}`, pageTitle: `Page ${id}`, pageKind: 'content', summary: `Summary ${id}`,
    recipientPrincipalId: ME, archivedAt: null, readAt: null, createdAt: new Date(NOW.getTime() - 500).toISOString(), ...patch,
  }
}

function fixture(options: Options = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const invocation = 'invocation' in options ? options.invocation : { peer: {} }
  ctx.root.accessor('invocation', { get: () => invocation })
  const principals = options.principals ?? { [ME]: { displayName: 'Me' }, [OTHER]: { displayName: 'Other Person' } }
  const residents = options.residents ?? { 'res-1': { name: 'Analyst', charter: { personaPage: { spaceId: SPACE } } } }
  const notices = new Map((options.notices ?? []).map(row => [row.id, { ...row }]))
  const resolveNotice = vi.fn(async (space: string, id: string, actor: string, authorize?: () => boolean) => {
    const row = notices.get(id)
    if (row === undefined || space !== SPACE || row.recipientPrincipalId !== actor || authorize?.() === false) return 'not-found' as const
    if (row.archivedAt !== null) return 'not-open' as const
    notices.set(id, { ...row, archivedAt: NOW.toISOString() })
    return 'resolved' as const
  })
  const pages = (options.tasks ?? []).map(task => ({
    id: task.id, kind: 'task', lifecycle: 'active', title: task.title ?? `Task ${task.id}`, status: task.status ?? 'review',
    updatedAt: task.updatedAt ?? NOW.toISOString(), spaceId: task.spaceId ?? SPACE,
  }))
  const acceptRun = vi.fn(async (_runId: string, _by: string, _basis: string, _rule: null, preconditions: { authorize: () => void }) => {
    preconditions.authorize()
    return {}
  })
  const transitionTask = vi.fn(async (_id: string, _status: string, _actor: string, preconditions: { authorize: () => void }) => {
    preconditions.authorize()
    return {}
  })
  ctx.provide('spaceRegistry', {
    snapshot: () => ({
      pages,
      taskMeta: (options.tasks ?? []).map(task => ({ pageId: task.id, ownerPrincipalId: task.owner ?? ME })),
      runs: options.runs ?? [],
    }),
    getPage: (id: string) => pages.find(page => page.id === id),
    acceptRun,
    transitionTask,
    listAddressedNotices: (_space: string, principal: string) => [...notices.values()]
      .filter(row => row.recipientPrincipalId === principal),
    resolveNotice,
    listMembers: () => options.members ?? [{ principalId: ME, status: 'active', role: 'owner' }],
    sessionCatalog: () => options.catalog ?? { bindings: [], managedSessionIds: [] },
    getPrincipal: (id: string) => {
      if (options.principalError !== undefined) throw options.principalError
      return principals[id]
    },
  } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  ctx.provide('residentBindings', { boundResidentId: (session: string) => options.bound?.[session] } as never)
  if (options.scopes !== undefined) ctx.provide('autonomy', { approvalScopes: options.scopes } as never)
  ctx.provide('residents', {
    get: (id: string) => {
      if (options.residentError !== undefined) throw options.residentError
      return residents[id]
    },
  } as never)
  const stored = new Map<string, HumanInboxItem>((options.items ?? []).map(entry => [entry.id, { ...entry }]))
  const audits: AuditRow[] = []
  const decisionKinds = ['approval', 'draft', 'requisition', 'proposal']
  const list = vi.fn((principal: string, section: string | undefined, page: InboxPage): InboxPageResult => {
    const matching = [...stored.values()].filter(candidate => candidate.to.includes(principal)
      && (section === undefined || candidate.section === section)
      && (page.states === undefined || page.states.includes(candidate.state)))
      .toSorted((left, right) => right.createdAt - left.createdAt)
    return { items: matching.slice(page.offset ?? 0, (page.offset ?? 0) + page.limit), total: matching.length }
  })
  const decide = vi.fn(async (id: string, decision: InboxDecision, actor: MemberRef, note?: string, authorize?: () => boolean,
    _scope?: InboxDecisionScope) => {
    await options.queuedDecision
    if (authorize?.() === false) throw named('InboxDecisionForbidden')
    const current = stored.get(id)
    if (current === undefined) throw named('InboxItemNotFound')
    if (actor.kind !== 'human' || !current.to.includes(actor.principal)) throw named('InboxDecisionForbidden')
    if (current.state !== 'open') throw named('InboxItemNotOpen')
    if (decisionKinds.includes(current.kind) === (decision === 'done')) throw named('InboxDecisionInvalid')
    const next = { ...current, state: decision }
    stored.set(id, next)
    const row: AuditRow = {
      seq: audits.length + 1, itemId: id, action: decision, actor, at: Date.now(),
      ...(note === undefined ? {} : { note }),
    }
    audits.push(row)
    options.onDecided?.(id)
    return next
  })
  let listener: InboxChangeListener | undefined
  const stop = vi.fn(() => { listener = undefined })
  const moved = (id: string) => Promise.resolve(stored.get(id))
  const mutations = {
    setLater: vi.fn((id: string, _later: boolean, _actor: MemberRef, _authorize: () => boolean) => moved(id)),
    snooze: vi.fn((id: string, _until: number, _actor: MemberRef, _authorize: () => boolean) => moved(id)),
    reopen: vi.fn((id: string, _completion: number, _actor: MemberRef, _authorize: () => boolean) =>
      stored.has(id) ? moved(id) : Promise.reject(named('InboxReopenInvalid'))),
    reply: vi.fn((id: string, _body: string, _actor: MemberRef, authorize: (sender: string) => boolean) =>
      authorize(ME) && !authorize(OTHER) ? moved(id) : Promise.reject(named('InboxDecisionForbidden'))),
    isDeferred: undefined,
  }
  const answerQuestion = vi.fn(async (
    id: string, answer: object, _actor: MemberRef,
    bridge: (call: { sessionId: string; callId: string }, answer: object) => boolean,
  ) => {
    const current = stored.get(id)
    if (current?.toolCall === undefined) throw named('InboxDecisionInvalid')
    if (!bridge({ sessionId: current.toolCall.sessionId, callId: current.toolCall.callId ?? 'c1' }, answer)) throw named('InboxQuestionClosed')
    return current
  })
  const performAction = vi.fn(async (
    id: string, index: number, _actor: MemberRef, perform: (action: unknown) => Promise<void>,
  ) => {
    const action = (stored.get(id) as { actions?: unknown[] } | undefined)?.actions?.[index]
    await perform(action)
    return stored.get(id)
  })
  const setRead = vi.fn((id: string, _read: boolean, _actor: MemberRef, _authorize: () => boolean) => moved(id))
  const markAllRead = vi.fn(async (_principal: string) => 3)
  ctx.provide('agents', { get: options.agentsGet ?? (() => ({ id: 'agent' })) } as never)
  const userAnswer = vi.fn(() => options.answerReturns ?? true)
  if (options.withoutQuestions !== true) ctx.provide('userQuestions', { answer: userAnswer } as never)
  if (options.schedule !== undefined) ctx.provide('schedule', options.schedule as never)
  ctx.provide('humanInbox', {
    ...mutations, answerQuestion, performAction, setRead, markAllRead, list, decide, get: (id: string) => stored.get(id),
    onChange: (callback: InboxChangeListener) => { listener = callback; return stop },
  } as never)
  const config = Config({ home: {
    ...(options.scanLimit === undefined ? {} : { inboxScanLimit: options.scanLimit }),
    ...(options.searchLimit === undefined ? {} : { inboxSearchLimit: options.searchLimit }),
  } })
  const controller = new InboxController(ctx, config)
  const audit = (id: string) => audits.filter(row => row.itemId === id)
  return {
    ...mutations, controller, list, decide, audit, stored, resolveNotice, stop, acceptRun, transitionTask,
    answerQuestion, performAction, setRead, markAllRead, userAnswer,
    change: (event: InboxChange) => { listener?.(event) },
  }
}

const BASH = { sessionId: 's1', toolName: 'bash' } as const
const urgent = (id: string, patch: ItemPatch = {}): HumanInboxItem => item(id, { toolCall: BASH, ...patch })

it('streams only newly posted agent requests for the verified recipient and stops on abort', async () => {
  const f = fixture({ items: [item('existing')] })
  const controller = new AbortController()
  const stream = f.controller.watchApprovals(controller.signal)[Symbol.asyncIterator]()
  const first = stream.next()
  f.change({ type: 'posted', item: urgent('wrong-recipient', { to: [OTHER] }) })
  f.change({ type: 'posted', item: item('mention', { kind: 'mention' }) })
  f.change({ type: 'posted', item: urgent('from-human', { from: { kind: 'human', principal: OTHER } }) })
  f.change({ type: 'posted', item: item('routine') })
  f.change({ type: 'posted', item: item('read-only', { toolCall: { sessionId: 's1', toolName: 'read_file' } }) })
  f.change({ type: 'posted', item: item('expiring', { expiresAt: NOW.getTime() + 10 * 60_000 }) })
  expect(await first).toEqual({ done: false, value: 'expiring' })
  const second = stream.next()
  f.change({ type: 'posted', item: item('late', { expiresAt: NOW.getTime() + 3 * 3_600_000 }) })
  f.change({ type: 'posted', item: urgent('approval') })
  expect(await second).toEqual({ done: false, value: 'approval' })
  const end = stream.next()
  controller.abort()
  expect((await end).done).toBe(true)
  expect(f.stop).toHaveBeenCalledOnce()
})

it('drops a queued approval if the subscriber has lost access', async () => {
  const f = fixture()
  const stream = f.controller.watchApprovals(new AbortController().signal)[Symbol.asyncIterator]()
  const next = stream.next()
  f.change({ type: 'posted', item: urgent('queued') })
  vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
  expect((await next).done).toBe(true)
  expect(f.stop).toHaveBeenCalledOnce()
})

const signal = () => new AbortController().signal

it('streams a request rerouted to this member, and not one rerouted to someone else', async () => {
  const f = fixture()
  const controller = new AbortController()
  const stream = f.controller.watchApprovals(controller.signal)[Symbol.asyncIterator]()
  const first = stream.next()
  f.change({ type: 'rerouted', item: urgent('elsewhere'), added: [OTHER] })
  f.change({ type: 'rerouted', item: urgent('unlisted') })
  f.change({ type: 'rerouted', item: urgent('mine'), added: [ME] })
  expect(await first).toEqual({ done: false, value: 'mine' })
  controller.abort()
  await stream.return?.()
})

describe('Later, snooze, restore, and reply', () => {
  it('forwards each queue change for the authenticated member', async () => {
    const f = fixture({ items: [item('a1')] })
    const actor = { kind: 'human', principal: ME }
    const done = { settled: ['a1'], failed: [] }
    await expect(f.controller.setLater({ ids: ['a1'], later: true }, signal())).resolves.toEqual(done)
    await expect(f.controller.snooze({ ids: ['a1'], until: 9 }, signal())).resolves.toEqual(done)
    await expect(f.controller.reopen({ id: 'a1', completion: 2 }, signal())).resolves.toEqual(done)
    await expect(f.controller.reply({ id: 'a1', body: '  Thanks  ' }, signal())).resolves.toEqual(done)
    expect(f.setLater.mock.calls[0]?.slice(0, 3)).toEqual(['a1', true, actor])
    expect(f.snooze.mock.calls[0]?.slice(0, 3)).toEqual(['a1', 9, actor])
    expect(f.reopen.mock.calls[0]?.slice(0, 3)).toEqual(['a1', 2, actor])
    expect(f.reply.mock.calls[0]?.slice(0, 3)).toEqual(['a1', 'Thanks', actor])
    await expect(f.controller.reopen({ id: 'gone', completion: 1 }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'gone', code: 'invalid' }] })
  })

  it.each([
    ['a fractional wake time', (f: ReturnType<typeof fixture>) => f.controller.snooze({ ids: ['a1'], until: 1.5 }, signal())],
    ['a fractional acknowledgement', (f: ReturnType<typeof fixture>) => f.controller.reopen({ id: 'a1', completion: 1.5 }, signal())],
    ['a zero acknowledgement', (f: ReturnType<typeof fixture>) => f.controller.reopen({ id: 'a1', completion: 0 }, signal())],
    ['a blank reply', (f: ReturnType<typeof fixture>) => f.controller.reply({ id: 'a1', body: '  ' }, signal())],
    ['a long reply', (f: ReturnType<typeof fixture>) => f.controller.reply({ id: 'a1', body: 'x'.repeat(4001) }, signal())],
  ])('refuses %s', async (_label, call) => {
    await expect(call(fixture({ items: [item('a1')] }))).rejects.toMatchObject({ code: 'inbox/invalid-request' })
  })

  it('falls back to the member id when the registry refuses a name read', async () => {
    const f = fixture({
      items: [item('a1', { kind: 'mention' }), item('h1', { kind: 'mention', from: { kind: 'human', principal: OTHER } })],
      residentError: named('SpaceStateError'), principalError: named('SpaceStateError'),
    })
    const listed = await f.controller.list(signal())
    expect(listed.items.map(row => row.from).toSorted()).toEqual([OTHER, 'res-1'])
    const broken = fixture({ items: [item('a1', { kind: 'mention' })], residentError: new Error('offline') })
    await expect(broken.controller.list(signal())).rejects.toThrow('offline')
  })
})

it('reports an item the inbox rejects as invalid and shows a timed deferral and an acknowledgement', async () => {
  const until = NOW.getTime() + 60_000
  const f = fixture({
    items: [
      item('asleep', { kind: 'mention', section: 'mention', snoozedFor: [{ principal: ME, until }] } as ItemPatch),
      item('read', { kind: 'mention', section: 'mention', state: 'done', completion: 3 } as ItemPatch),
    ],
  })
  const { items } = await f.controller.list(signal())
  expect(items.find(row => row.id === 'asleep')).toMatchObject({ deferred: true, snoozedUntil: until, section: 'later' })
  expect(items.find(row => row.id === 'read')).toMatchObject({ completion: 3 })
  f.setLater.mockRejectedValueOnce(named('InboxItemInvalid'))
  await expect(f.controller.setLater({ ids: ['asleep'], later: true }, signal()))
    .resolves.toEqual({ settled: [], failed: [{ id: 'asleep', code: 'invalid' }] })
})

describe('authorization', () => {
  it('refuses a call outside a Remote invocation', async () => {
    const { controller } = fixture({ invocation: undefined })
    await expect(controller.list(signal())).rejects.toMatchObject({
      code: 'inbox/unauthenticated', details: { reason: 'invocation context is missing' },
    })
    await expect(controller.decide({ ids: ['a1'], decision: 'approved' }, signal())).rejects.toBeInstanceOf(RemoteError)
  })

  it('refuses a Peer without a verified Space member', async () => {
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    const { controller } = fixture()
    const failure = await controller.list(signal()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RemoteError)
    expect(failure).toMatchObject({ code: 'inbox/unauthenticated', details: { reason: 'authenticated Space member peer is required' } })
  })

  it('stops when the request is already aborted and when the read aborts it', async () => {
    const aborted = new AbortController()
    aborted.abort()
    await expect(fixture().controller.list(aborted.signal)).rejects.toBeDefined()
    const during = new AbortController()
    const { controller, list } = fixture()
    list.mockImplementation(() => {
      during.abort()
      return { items: [], total: 0 }
    })
    await expect(controller.list(during.signal)).rejects.toBeDefined()
  })
})

describe('list', () => {
  it('sends the whole tool call of an approval to its recipients only', async () => {
    const args = JSON.stringify({ command: 'x'.repeat(100_000) })
    const { controller } = fixture({
      items: [
        item('mine', { toolCall: { sessionId: 's', callId: 'c', toolName: 'shell', pluginId: 'p', arguments: args } }),
        item('bare', { createdAt: NOW.getTime() - 2000, toolCall: { sessionId: 's', toolName: 'shell' } }),
        item('foreign', { to: [OTHER], toolCall: { sessionId: 's', toolName: 'secret', arguments: '{"token":1}' } }),
      ],
    })
    const view = await controller.list(new AbortController().signal)
    expect(view.items.map(entry => [entry.id, entry.toolCall])).toEqual([
      ['mine', { toolName: 'shell', pluginId: 'p', arguments: args }],
      ['bare', { toolName: 'shell' }],
    ])
  })

  it('lists the allowance lifetimes the resident autonomy offers for each approval call', async () => {
    const scopes = vi.fn((_resident: string, tool: string, _input: unknown) => tool === 'mail' ? ['once', 'always'] : ['once', 'session', 'hour', 'always'])
    const { controller } = fixture({
      bound: { sa: 'res-1', sb: 'res-1', sc: 'res-1' }, scopes,
      items: [
        item('send', { toolCall: { sessionId: 'sa', toolName: 'mail', arguments: '{"to":"x"}' } }),
        item('save', { createdAt: NOW.getTime() - 1500, toolCall: { sessionId: 'sb', toolName: 'save' } }),
        item('cut', { createdAt: NOW.getTime() - 1600, toolCall: { sessionId: 'sc', toolName: 'save', arguments: '{"to' } }),
        item('mirrored', { createdAt: NOW.getTime() - 1700, toolCall: { sessionId: 'other', toolName: 'mail' } }),
      ],
    })
    const view = await controller.list(new AbortController().signal)
    expect(Object.fromEntries(view.items.map(entry => [entry.id, entry.toolCall?.allowanceScopes]))).toEqual({
      send: ['once', 'always'], save: ['once', 'session', 'hour', 'always'], cut: ['once', 'session', 'hour', 'always'],
      mirrored: undefined,
    })
    expect(scopes).toHaveBeenCalledWith('res-1', 'mail', { to: 'x' })
    expect(scopes).toHaveBeenCalledWith('res-1', 'save', undefined)
  })

  it('lists no lifetimes for a resident call when the Host has no autonomy service', async () => {
    const { controller } = fixture({ bound: { sa: 'res-1' }, items: [item('send', { toolCall: { sessionId: 'sa', toolName: 'mail' } })] })
    const view = await controller.list(new AbortController().signal)
    expect(view.items[0]?.toolCall).toEqual({ toolName: 'mail' })
  })

  it('places open items into Important, Other, Later, and Cleared', async () => {
    const { controller, list } = fixture({
      items: [
        item('new', { kind: 'draft', createdAt: NOW.getTime() - 10, from: { kind: 'human', principal: OTHER } }),
        item('old', { kind: 'proposal', createdAt: NOW.getTime() - 50, from: { kind: 'human', principal: 'missing' } }),
        item('req', { kind: 'requisition', from: { kind: 'agent', resident: 'ghost' } }),
        item('mention', { kind: 'mention', section: 'mention' }),
        item('later', { kind: 'approval', section: 'later', body: '' }),
        item('cleared', { state: 'approved', section: 'later' }),
        item('expired', {
          kind: 'alert', state: 'expired', section: 'alert', expiresAt: NOW.getTime() + 5000,
          basis: { trigger: '', triage: '', facts: [''], diff: '' },
        }),
        item('full', {
          kind: 'brief', section: 'brief', state: 'done',
          basis: { trigger: 'feed', triage: 'keep', facts: ['f1', ''], diff: '-a\n+b' },
          from: { kind: 'agent', resident: 'res-1' },
        }),
        item('blank-agent', { from: { kind: 'agent', resident: 'blank' } }),
        item('theirs', { to: [OTHER] }),
      ],
      residents: {
        'res-1': { name: 'Analyst', charter: { personaPage: { spaceId: SPACE } } },
        blank: { name: '  ', charter: { personaPage: { spaceId: SPACE } } },
      },
    })
    const view = await controller.list(signal())
    expect(list).toHaveBeenCalledWith(ME, undefined, { offset: 0, limit: 100, states: ['open'] })
    expect(view.viewer).toEqual({ spaceId: SPACE, principalId: ME })
    expect(view.generatedAt).toBe(NOW.getTime())
    expect(view.truncated).toBe(false)
    expect(view.items.map(entry => [entry.id, entry.section, entry.from, entry.fromAgent])).toEqual([
      ['new', 'important', 'Other Person', false],
      ['old', 'important', 'missing', false],
      ['req', 'important', 'ghost', true],
      ['mention', 'other', 'Analyst', true],
      ['later', 'later', 'Analyst', true],
      ['blank-agent', 'important', 'blank', true],
      ['cleared', 'cleared', 'Analyst', true],
      ['expired', 'cleared', 'Analyst', true],
      ['full', 'cleared', 'Analyst', true],
    ])
    expect(view.items.find(entry => entry.id === 'expired')?.basis).toEqual({})
    expect(view.items.find(entry => entry.id === 'expired')?.expiresAt).toBe(NOW.getTime() + 5000)
    expect(view.items.find(entry => entry.id === 'full')?.basis).toEqual({ trigger: 'feed', triage: 'keep', facts: ['f1'], diff: '-a\n+b' })
    expect(view.items.find(entry => entry.id === 'later')?.expiresAt).toBeUndefined()
    expect(view.items.find(entry => entry.id === 'new')?.storedSection).toBe('approval')
  })

  it('falls back to the id when the registry raises SpaceStateError and rethrows anything else', async () => {
    const denied = fixture({
      items: [item('human', { from: { kind: 'human', principal: OTHER } }), item('agent')],
      principalError: named('SpaceStateError'),
    })
    expect((await denied.controller.list(signal())).items.map(entry => entry.from)).toEqual([OTHER, 'Analyst'])
    // A settled item projects no decision authority, so only the name lookup reads the resident.
    const agentDenied = fixture({ items: [item('agent', { state: 'done' })], residentError: named('SpaceStateError') })
    expect((await agentDenied.controller.list(signal())).items[0]?.from).toBe('res-1')
    const broken = fixture({ items: [item('agent')], residentError: new Error('registry offline') })
    await expect(broken.controller.list(signal())).rejects.toThrow('registry offline')
  })

  it('uses a blank human name as the id', async () => {
    const { controller } = fixture({
      items: [item('human', { from: { kind: 'human', principal: OTHER } })],
      principals: { [OTHER]: { displayName: '  ' } },
    })
    expect((await controller.list(signal())).items[0]?.from).toBe(OTHER)
  })

  it('reads every open item page by page and marks settled history that the limit leaves out', async () => {
    const open = Array.from({ length: 250 }, (_unused, index) => item(`a${String(index)}`, { createdAt: NOW.getTime() - index }))
    const full = fixture({ items: open })
    expect((await full.controller.list(signal())).items).toHaveLength(250)
    expect(full.list.mock.calls.filter(call => call[2].states?.[0] === 'open').map(call => [call[2].offset, call[2].limit]))
      .toEqual([[0, 100], [100, 100], [200, 100]])
    const history = Array.from({ length: 200 }, (_unused, index) => item(`h${String(index)}`, { state: 'approved', createdAt: NOW.getTime() - index }))
    const capped = fixture({ items: history, scanLimit: 150 })
    const view = await capped.controller.list(signal())
    expect(view.truncated).toBe(true)
    expect(view.items).toHaveLength(150)
    expect(capped.list.mock.calls.filter(call => call[2].states?.[0] !== 'open').map(call => [call[2].offset, call[2].limit]))
      .toEqual([[0, 100], [100, 50]])
  })

  it('never cuts an open decision for newer notices, alerts, or cleared history', async () => {
    const at = (offset: number) => new Date(NOW.getTime() - offset).toISOString()
    const { controller } = fixture({
      scanLimit: 3,
      items: [
        item('old-approval', { createdAt: 1 }),
        item('old-draft', { kind: 'draft', createdAt: 2 }),
        item('settled', { state: 'approved', createdAt: NOW.getTime() - 10 }),
        item('alert', { kind: 'alert', createdAt: NOW.getTime() - 400 }),
        item('older-alert', { kind: 'alert', createdAt: 3 }),
      ],
      notices: Array.from({ length: 10 }, (_unused, index) => notice(`n${String(index)}`, { archivedAt: at(index), createdAt: at(index) })),
    })
    const view = await controller.list(signal())
    expect(view.items.map(row => row.id)).toEqual(['alert', 'old-draft', 'old-approval'])
    expect(view.truncated).toBe(true)
  })

  it('keeps every open decision even when they alone exceed the limit', async () => {
    const { controller } = fixture({ scanLimit: 1, items: [item('one'), item('two'), item('done', { state: 'rejected' })] })
    const view = await controller.list(signal())
    expect(view.items.map(row => row.id).toSorted()).toEqual(['one', 'two'])
    expect(view.truncated).toBe(true)
  })

  it('shows a notice already read before this page existed as cleared, and fills spare room with it', async () => {
    const { controller } = fixture({ notices: [notice('seen', { readAt: NOW.toISOString() })] })
    expect((await controller.list(signal())).items).toMatchObject([{ id: 'space-notice:seen', state: 'done', section: 'cleared' }])
  })
})

describe('decisions bound to the viewer who made them', () => {
  it('settles only while the same member is signed in', async () => {
    const { controller, decide } = fixture({ items: [item('a1')] })
    await expect(controller.decide({ ids: ['a1'], decision: 'approved', viewer: { spaceId: SPACE, principalId: OTHER } }, signal()))
      .rejects.toMatchObject({ code: 'inbox/identity-changed' })
    await expect(controller.decide({ ids: ['a1'], decision: 'approved', viewer: { spaceId: 'other-space', principalId: ME } }, signal()))
      .rejects.toMatchObject({ code: 'inbox/identity-changed' })
    expect(decide).not.toHaveBeenCalled()
    expect(await controller.decide({ ids: ['a1'], decision: 'approved', viewer: { spaceId: SPACE, principalId: ME } }, signal()))
      .toEqual({ settled: ['a1'], failed: [] })
  })
})

describe('decide', () => {
  it('writes an approval into the audit log through humanInbox.decide', async () => {
    const { controller, decide, audit } = fixture({ items: [item('a1', { title: 'Buy paper' })] })
    const report = await controller.decide({ ids: ['a1'], decision: 'approved', note: '  ship it  ' }, signal())
    expect(report).toEqual({ settled: ['a1'], failed: [] })
    expect(decide).toHaveBeenCalledWith('a1', 'approved', { kind: 'human', principal: ME }, 'ship it', expect.any(Function), undefined)
    expect(audit('a1')).toEqual([{
      seq: 1, itemId: 'a1', action: 'approved', actor: { kind: 'human', principal: ME }, at: NOW.getTime(), note: 'ship it',
    }])
  })

  it('omits a blank note and records done for an acknowledgement', async () => {
    const { controller, decide, audit } = fixture({ items: [item('m1', { kind: 'mention', section: 'mention' })] })
    await controller.decide({ ids: ['m1'], decision: 'done', note: '   ' }, signal())
    expect(decide.mock.calls[0]?.[3]).toBeUndefined()
    expect(audit('m1')[0]).toMatchObject({ action: 'done' })
    expect(audit('m1')[0]).not.toHaveProperty('note')
  })

  it('continues a batch after a refusal and leaves the refused id out of the audit log', async () => {
    const { controller, audit } = fixture({ items: [item('ok'), item('shut', { state: 'done' })] })
    const report = await controller.decide({ ids: ['missing', 'ok', 'shut'], decision: 'approved' }, signal())
    expect(report.settled).toEqual(['ok'])
    expect(report.failed).toEqual([
      { id: 'missing', code: 'not-found' },
      { id: 'shut', code: 'not-open' },
    ])
    expect(audit('ok')).toHaveLength(1)
    expect(audit('missing')).toEqual([])
    expect(audit('shut')).toEqual([])
  })

  it('makes a foreign item indistinguishable from an absent item', async () => {
    const { controller, audit } = fixture({ items: [item('theirs', { to: [OTHER], state: 'done' })] })
    expect((await controller.list(signal())).items).toEqual([])
    expect(await controller.decide({ ids: ['theirs', 'absent'], decision: 'rejected' }, signal())).toEqual({
      settled: [], failed: [{ id: 'theirs', code: 'not-found' }, { id: 'absent', code: 'not-found' }],
    })
    expect(audit('theirs')).toEqual([])
  })

  it('refuses an already queued decision when the exact Space peer is no longer verified', async () => {
    const queued = Promise.withResolvers<undefined>()
    const { controller, audit, stored, decide } = fixture({ queuedDecision: queued.promise, items: [item('a1')] })
    const pending = controller.decide({ ids: ['a1'], decision: 'approved' }, signal())
    expect(decide).toHaveBeenCalledTimes(1)
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    queued.resolve(undefined)
    await expect(pending).resolves.toEqual({ settled: [], failed: [{ id: 'a1', code: 'not-found' }] })
    expect(audit('a1')).toEqual([])
    expect(stored.get('a1')?.state).toBe('open')
  })

  it('refuses a queued decision when the request aborts before storage admission', async () => {
    const queued = Promise.withResolvers<undefined>()
    const { controller, audit, stored, decide } = fixture({ queuedDecision: queued.promise, items: [item('a1')] })
    const request = new AbortController()
    const pending = controller.decide({ ids: ['a1'], decision: 'approved' }, request.signal)
    expect(decide).toHaveBeenCalledTimes(1)
    request.abort()
    queued.resolve(undefined)
    await expect(pending).resolves.toEqual({ settled: [], failed: [{ id: 'a1', code: 'not-found' }] })
    expect(audit('a1')).toEqual([])
    expect(stored.get('a1')?.state).toBe('open')
  })

  it('reports invalid or closed decisions for the caller’s own Inbox item', async () => {
    const invalid = fixture({ items: [item('note', { kind: 'brief' })] })
    const invalidReport = await invalid.controller.decide({ ids: ['note'], decision: 'approved' }, signal())
    expect(invalidReport.failed).toEqual([{ id: 'note', code: 'invalid' }])
    const closed = fixture({ items: [item('a1')] })
    closed.decide.mockRejectedValueOnce(named('InboxClosed'))
    expect((await closed.controller.decide({ ids: ['a1'], decision: 'approved' }, signal())).failed[0]?.code).toBe('closed')
    expect(closed.audit('a1')).toEqual([])
  })

  it('rethrows an unexpected failure and a non-error', async () => {
    const broken = fixture({ items: [item('a1')] })
    broken.decide.mockRejectedValueOnce(new Error('disk'))
    await expect(broken.controller.decide({ ids: ['a1'], decision: 'approved' }, signal())).rejects.toThrow('disk')
    const odd = fixture({ items: [item('a1')] })
    odd.decide.mockRejectedValueOnce('boom')
    await expect(odd.controller.decide({ ids: ['a1'], decision: 'approved' }, signal())).rejects.toBe('boom')
  })

  it('rejects an empty, blank, duplicate, oversized, or unknown decision before calling the inbox', async () => {
    const { controller, decide } = fixture({ items: [item('a1')] })
    await expect(controller.decide({ ids: [], decision: 'approved' }, signal())).rejects.toMatchObject({ code: 'inbox/invalid-request' })
    await expect(controller.decide({ ids: [' '], decision: 'approved' }, signal())).rejects.toMatchObject({ details: { reason: 'ids' } })
    const duplicate = controller.decide({ ids: ['a1', 'a1'], decision: 'approved' }, signal())
    await expect(duplicate).rejects.toMatchObject({ details: { reason: 'ids' } })
    const oversized = Array.from({ length: 101 }, (_unused, index) => String(index))
    const tooMany = controller.decide({ ids: oversized, decision: 'approved' }, signal())
    await expect(tooMany).rejects.toMatchObject({ details: { reason: 'ids' } })
    const unknown = controller.decide({ ids: ['a1'], decision: 'snooze' as InboxDecisionName }, signal())
    await expect(unknown).rejects.toMatchObject({ details: { reason: 'decision' } })
    expect(decide).not.toHaveBeenCalled()
  })

  it('stops before the next id when the call aborts, and keeps the audit row already written', async () => {
    const early = new AbortController()
    early.abort()
    const { controller: first, decide: none } = fixture({ items: [item('a1')] })
    await expect(first.decide({ ids: ['a1'], decision: 'approved' }, early.signal)).rejects.toBeDefined()
    expect(none).not.toHaveBeenCalled()
    const later = new AbortController()
    const { controller, decide, audit } = fixture({
      items: [item('a1'), item('a2')],
      onDecided: (id) => { if (id === 'a1') later.abort() },
    })
    await expect(controller.decide({ ids: ['a1', 'a2'], decision: 'approved' }, later.signal)).rejects.toBeDefined()
    expect(decide).toHaveBeenCalledTimes(1)
    expect(audit('a1')).toEqual([expect.objectContaining({ action: 'approved' })])
    expect(audit('a2')).toEqual([])
  })
})

describe('Space notices and system alerts', () => {
  it('lists addressed mentions and assignments beside stored items, newest first, and names the alert source', async () => {
    const { controller } = fixture({
      items: [
        item('system-alert:automations:run-1', { kind: 'alert', createdAt: NOW.getTime() - 100 }),
        item('system-alert:malformed', { kind: 'alert', createdAt: NOW.getTime() - 900 }),
        item('plain', { kind: 'mention', createdAt: NOW.getTime() - 2000 }),
      ],
      notices: [
        notice('m'),
        notice('a', { kind: 'assignment', pageKind: 'task', createdAt: new Date(NOW.getTime() - 50).toISOString() }),
        notice('old', { archivedAt: NOW.toISOString(), createdAt: new Date(NOW.getTime() - 3000).toISOString() }),
        notice('shared', { kind: 'comment' }),
        notice('edited', { kind: 'update' }),
      ],
    })
    const view = await controller.list(signal())
    expect(view.truncated).toBe(false)
    expect(view.items.map(row => row.id)).toEqual([
      'space-notice:a', 'system-alert:automations:run-1', 'space-notice:m', 'system-alert:malformed', 'plain', 'space-notice:old',
    ])
    expect(view.items[0]).toEqual({
      id: 'space-notice:a', kind: 'assignment', title: 'Summary a', body: 'Page a', section: 'other', storedSection: 'assignment',
      state: 'open', from: '', fromAgent: false, createdAt: NOW.getTime() - 50, basis: {}, read: false, notice: { spaceId: 'space-1', pageId: 'page-a', task: true },
    })
    expect(view.items[1]).toMatchObject({ alertSource: 'automations' })
    expect(view.items[2]).toMatchObject({ notice: { spaceId: 'space-1', pageId: 'page-m', task: false } })
    expect(view.items[3]).not.toHaveProperty('alertSource')
    expect(view.items[5]).toMatchObject({ state: 'done', section: 'cleared' })
  })

  it('resolves a notice with done and refuses every other operation on it', async () => {
    const { controller, resolveNotice, decide } = fixture({ notices: [notice('m'), notice('other', { recipientPrincipalId: OTHER })] })
    const id = 'space-notice:m'
    expect(await controller.decide({ ids: [id], decision: 'approved' }, signal()))
      .toEqual({ settled: [], failed: [{ id, code: 'invalid' }] })
    for (const call of [
      () => controller.setLater({ ids: [id], later: true }, signal()),
      () => controller.snooze({ ids: [id], until: NOW.getTime() + 1000 }, signal()),
      () => controller.reopen({ id, completion: 1 }, signal()),
      () => controller.reply({ id, body: 'hello' }, signal()),
    ]) expect(await call()).toEqual({ settled: [], failed: [{ id, code: 'invalid' }] })
    expect(await controller.decide({ ids: [id, 'space-notice:other', 'space-notice:gone'], decision: 'done' }, signal()))
      .toEqual({ settled: [id], failed: [{ id: 'space-notice:other', code: 'not-found' }, { id: 'space-notice:gone', code: 'not-found' }] })
    expect(await controller.decide({ ids: [id], decision: 'done' }, signal()))
      .toEqual({ settled: [], failed: [{ id, code: 'not-open' }] })
    expect(resolveNotice).toHaveBeenCalledTimes(4)
    expect(decide).not.toHaveBeenCalled()
  })
})

describe('allowance scope on approval', () => {
  it('passes a scope for an approval to the inbox and refuses one on any other decision', async () => {
    const f = fixture({ items: [item('a1'), item('m1', { kind: 'mention', section: 'mention' })] })
    await f.controller.decide({ ids: ['a1'], decision: 'approved', scope: 'hour' }, signal())
    expect(f.decide.mock.calls[0]?.[5]).toBe('hour')
    await expect(f.controller.decide({ ids: ['a1'], decision: 'rejected', scope: 'hour' }, signal()))
      .rejects.toMatchObject({ code: 'inbox/invalid-request', details: { reason: 'scope' } })
    await expect(f.controller.decide({ ids: ['a1'], decision: 'approved', scope: 'forever' as never }, signal()))
      .rejects.toMatchObject({ code: 'inbox/invalid-request' })
  })
})

describe('row fields of the v7 items', () => {
  it('lists read state, the sandbox risk note, the decision record, drafts and mirrored requests', async () => {
    const f = fixture({
      items: [
        item('open-read', { toolCall: BASH, createdAt: NOW.getTime() - 10 }),
        item('sandbox', { toolCall: { sessionId: 's1', toolName: 'grep' }, createdAt: NOW.getTime() - 20 }),
        item('done', { state: 'approved', createdAt: NOW.getTime() - 30 }),
        item('draft', { kind: 'draft', createdAt: NOW.getTime() - 40 }),
        item('mirror', { createdAt: NOW.getTime() - 50 }),
      ].map(entry => ({
        ...entry,
        ...entry.id === 'open-read' ? { readBy: [ME] } : {},
        ...entry.id === 'sandbox' ? { risk: { level: 'high', sandboxMode: 'danger-full-access', note: 'Full access' } } : {},
        ...entry.id === 'done' ? { decision: { verdict: 'approved', scope: 'session', by: { kind: 'human', principal: OTHER }, at: 5 } } : {},
        ...entry.id === 'draft' ? { draft: { to: ['a@b.c'], subject: 'Hi', body: 'Hello' } } : {},
        ...entry.id === 'mirror' ? { mirrored: true } : {},
      })),
    })
    const rows = Object.fromEntries((await f.controller.list(signal())).items.map(row => [row.id, row]))
    expect(rows['open-read']).toMatchObject({ read: true, risk: 'high' })
    expect(rows.sandbox).toMatchObject({ read: false, risk: 'high', riskNote: 'Full access' })
    expect(rows.done).toMatchObject({ read: true, decision: { by: 'Other Person', at: 5, scope: 'session' } })
    expect(rows.draft).toMatchObject({ draft: { to: ['a@b.c'], subject: 'Hi', body: 'Hello' } })
    expect(rows.mirror).toMatchObject({ mirrored: true })
  })

  it('keeps the tool class when the sandbox class is lower and omits a draft subject and a decision scope', async () => {
    const f = fixture({
      items: [
        { ...item('low', { toolCall: BASH }), risk: { level: 'low', sandboxMode: 'read-only', note: 'n' } },
        { ...item('plain-draft', { kind: 'draft', createdAt: NOW.getTime() - 5 }), draft: { to: [], body: 'x' } },
        { ...item('rejected', { state: 'rejected', createdAt: NOW.getTime() - 6 }), decision: { verdict: 'rejected', by: { kind: 'human', principal: ME }, at: 1 } },
      ] as HumanInboxItem[],
    })
    const rows = Object.fromEntries((await f.controller.list(signal())).items.map(row => [row.id, row]))
    expect(rows.low).toMatchObject({ risk: 'high' })
    expect(rows['plain-draft']?.draft).toEqual({ to: [], body: 'x' })
    expect(rows.rejected?.decision).toEqual({ by: 'Me', at: 1 })
  })

  it('lists a question with its options and, once answered, the answers', async () => {
    const question = { questions: [
      { id: 'q1', question: 'Which?', detail: 'More', header: 'Pick', multiSelect: true, options: [{ label: 'A', description: 'a' }, { label: 'B' }] },
      { id: 'q2', question: 'Why?' },
    ] }
    const f = fixture({
      items: [
        { ...item('ask', { kind: 'question' as never }), question },
        { ...item('asked', { kind: 'question' as never, state: 'done', createdAt: NOW.getTime() - 5 }),
          question: { ...question, answer: { answers: [{ id: 'q1', selected: ['A'], custom: 'x' }, { id: 'q2', selected: [] }] } } },
      ] as HumanInboxItem[],
    })
    const rows = Object.fromEntries((await f.controller.list(signal())).items.map(row => [row.id, row]))
    expect(rows.ask?.question).toEqual({ questions: [
      { id: 'q1', question: 'Which?', detail: 'More', header: 'Pick', multiSelect: true, options: [{ label: 'A', description: 'a' }, { label: 'B' }] },
      { id: 'q2', question: 'Why?' },
    ] })
    expect(rows.asked?.question?.answers).toEqual([{ id: 'q1', selected: ['A'], custom: 'x' }, { id: 'q2', selected: [] }])
  })

  it('lists the schedule retries this Host can run and the sign-in prompts', async () => {
    const f = fixture({
      items: [
        { ...item('alert', { kind: 'alert' }), actions: [
          { kind: 'reauth', provider: 'github' }, { kind: 'retry', target: { kind: 'schedule', scheduleId: 's1' } },
          { kind: 'retry', target: { kind: 'automation', automationId: 'a1' } },
        ] },
        { ...item('only-reauth', { kind: 'alert', createdAt: NOW.getTime() - 5 }), actions: [{ kind: 'reauth', provider: 'github' }] },
        { ...item('automation-only', { kind: 'alert', createdAt: NOW.getTime() - 7 }), actions: [{ kind: 'retry', target: { kind: 'automation', automationId: 'a1' } }] },
        { ...item('closed', { kind: 'alert', state: 'done', createdAt: NOW.getTime() - 6 }), actions: [{ kind: 'retry', target: { kind: 'schedule', scheduleId: 's1' } }] },
      ] as HumanInboxItem[],
    })
    const rows = Object.fromEntries((await f.controller.list(signal())).items.map(row => [row.id, row]))
    expect(rows.alert?.actions).toEqual([{ index: 0, kind: 'reauth', provider: 'github' }, { index: 1, kind: 'retry' }])
    expect(rows['only-reauth']?.actions).toEqual([{ index: 0, kind: 'reauth', provider: 'github' }])
    expect(rows['automation-only']).not.toHaveProperty('actions')
    expect(rows.closed).not.toHaveProperty('actions')
  })
})

describe('task review', () => {
  const review = { spaceId: SPACE, taskId: 't1' }

  it('lists the viewer’s tasks in review as decision rows, newest first, and skips other work', async () => {
    const f = fixture({
      tasks: [
        { id: 't1', title: 'Check the draft' },
        { id: 't2', status: 'running' },
        { id: 't3', owner: OTHER },
      ],
    })
    const rows = (await f.controller.list(signal())).items
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'space-review:t1', kind: 'proposal', title: 'Check the draft', section: 'important', state: 'open', review,
      authority: { canApprove: true, canReject: true },
    })
  })

  it('accepts the newest submitted run with its revision', async () => {
    const f = fixture({
      tasks: [{ id: 't1' }],
      runs: [
        { id: 'r1', taskPageId: 't1', phase: 'submitted', attempt: 1, revision: 4 },
        { id: 'r2', taskPageId: 't1', phase: 'submitted', attempt: 2, revision: 7 },
        { id: 'r3', taskPageId: 't1', phase: 'running', attempt: 3, revision: 1 },
        { id: 'r4', taskPageId: 'other-task', phase: 'submitted', attempt: 9, revision: 2 },
      ],
    })
    await expect(f.controller.decide({ ids: ['space-review:t1'], decision: 'approved', note: 'Good' }, signal()))
      .resolves.toEqual({ settled: ['space-review:t1'], failed: [] })
    expect(f.acceptRun.mock.calls[0]?.slice(0, 4)).toEqual(['r2', ME, 'Good', null])
    expect(f.decide).not.toHaveBeenCalled()
  })

  it('accepts a submitted run with the default note when the approval carries none', async () => {
    const f = fixture({ tasks: [{ id: 't1' }], runs: [{ id: 'r1', taskPageId: 't1', phase: 'submitted', attempt: 1, revision: 4 }] })
    await f.controller.decide({ ids: ['space-review:t1'], decision: 'approved' }, signal())
    expect(f.acceptRun.mock.calls[0]?.[2]).toBe('Accepted from the Inbox')
  })

  it('lists a stored item that names a task review and settles it through the task', async () => {
    const f = fixture({ tasks: [{ id: 't1' }], items: [item('stored-review', { review })] })
    const rows = (await f.controller.list(signal())).items
    expect(rows.find(row => row.id === 'stored-review')?.review).toEqual(review)
    await f.controller.decide({ ids: ['stored-review'], decision: 'rejected' }, signal())
    expect(f.transitionTask.mock.calls[0]?.slice(0, 3)).toEqual(['t1', 'rework', ME])
  })

  it('moves a task without a submitted run to done, or sends any task back to rework', async () => {
    const f = fixture({ tasks: [{ id: 't1' }] })
    await f.controller.decide({ ids: ['space-review:t1'], decision: 'approved' }, signal())
    expect(f.transitionTask.mock.calls[0]?.slice(0, 3)).toEqual(['t1', 'done', ME])
    expect(f.acceptRun.mock.calls[0]?.[2]).toBeUndefined()
    await f.controller.decide({ ids: ['space-review:t1'], decision: 'rejected' }, signal())
    expect(f.transitionTask.mock.calls[1]?.slice(0, 3)).toEqual(['t1', 'rework', ME])
  })

  it('refuses a task that left review, a Space error, and a done decision, and rethrows other failures', async () => {
    const f = fixture({ tasks: [{ id: 't1', status: 'done' }, { id: 't4' }] })
    await expect(f.controller.decide({ ids: ['space-review:t1'], decision: 'approved' }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'space-review:t1', code: 'not-open' }] })
    await expect(f.controller.decide({ ids: ['space-review:gone'], decision: 'approved' }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'space-review:gone', code: 'not-open' }] })
    await expect(f.controller.decide({ ids: ['space-review:t4'], decision: 'done' }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'space-review:t4', code: 'invalid' }] })
    f.transitionTask.mockRejectedValueOnce(named('SpaceStateError'))
    await expect(f.controller.decide({ ids: ['space-review:t4'], decision: 'approved' }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'space-review:t4', code: 'not-open' }] })
    const failure = new Error('disk')
    f.transitionTask.mockRejectedValueOnce(failure)
    await expect(f.controller.decide({ ids: ['space-review:t4'], decision: 'approved' }, signal())).rejects.toBe(failure)
  })

  it('stops the Space write when the member changed, and settles a stored review item in the inbox too', async () => {
    const f = fixture({ tasks: [{ id: 't1' }], items: [{ ...item('p1', { kind: 'proposal' }), review }] })
    f.transitionTask.mockImplementationOnce(async (_id, _status, _actor, preconditions) => {
      vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ spaceId: SPACE, principalId: OTHER } as never)
      preconditions.authorize()
      return {}
    })
    await expect(f.controller.decide({ ids: ['space-review:t1'], decision: 'approved' }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'space-review:t1', code: 'not-open' }] })
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ spaceId: SPACE, principalId: ME } as never)
    await expect(f.controller.decide({ ids: ['p1'], decision: 'rejected' }, signal())).resolves.toEqual({ settled: ['p1'], failed: [] })
    expect(f.transitionTask.mock.calls[1]?.slice(0, 2)).toEqual(['t1', 'rework'])
    expect(f.decide).toHaveBeenCalledWith('p1', 'rejected', expect.anything(), undefined, expect.any(Function), undefined)
  })

  it('refuses another operation on a review row', async () => {
    const f = fixture({ tasks: [{ id: 't1' }] })
    await expect(f.controller.setLater({ ids: ['space-review:t1'], later: true }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'space-review:t1', code: 'invalid' }] })
  })
})

describe('answers, actions and read flags', () => {
  const asked = { ...item('ask', { kind: 'question' as never, toolCall: { sessionId: 's1', callId: 'c1', toolName: 'ask_user_question' } }) } as HumanInboxItem

  it('delivers an answer to the asking Session’s question', async () => {
    const f = fixture({ items: [asked] })
    const answers = [{ id: 'q1', selected: ['A'], custom: 'why' }, { id: 'q2', selected: [] }]
    await expect(f.controller.answer({ id: 'ask', answers }, signal())).resolves.toEqual({ settled: ['ask'], failed: [] })
    expect(f.answerQuestion.mock.calls[0]?.[1]).toEqual({ answers: [{ id: 'q1', selected: ['A'], custom: 'why' }, { id: 'q2', selected: [] }] })
    expect(f.userAnswer).toHaveBeenCalledWith({ id: 'agent' }, 'c1', expect.anything())
  })

  it('reports a question the Session no longer waits for, and refuses an empty answer', async () => {
    const closed = fixture({ items: [asked], answerReturns: false })
    await expect(closed.controller.answer({ id: 'ask', answers: [{ id: 'q1', selected: [] }] }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'ask', code: 'question-closed' }] })
    const gone = fixture({ items: [asked], agentsGet: () => undefined })
    await expect(gone.controller.answer({ id: 'ask', answers: [{ id: 'q1', selected: [] }] }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'ask', code: 'question-closed' }] })
    const bare = fixture({ items: [asked], withoutQuestions: true })
    await expect(bare.controller.answer({ id: 'ask', answers: [{ id: 'q1', selected: [] }] }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'ask', code: 'question-closed' }] })
    await expect(closed.controller.answer({ id: 'ask', answers: [] }, signal()))
      .rejects.toMatchObject({ code: 'inbox/invalid-request', details: { reason: 'answers' } })
  })

  const retry = { kind: 'retry', target: { kind: 'schedule', scheduleId: 's1' } }
  const alert = (actions: unknown[]) => ({ ...item('alert', { kind: 'alert' }), actions }) as HumanInboxItem
  const catalog = (entry: object) => ({ catalog: vi.fn(async () => [entry]), runNow: vi.fn(async () => ({ state: 'delivered' })) })

  it('runs the failed schedule again with the request the catalog last saw', async () => {
    const schedule = catalog({ id: 's1', sessionId: 'ses-1', manualRun: { requestId: 'earlier', state: 'delivered' } })
    const f = fixture({ items: [alert([retry])], schedule })
    await expect(f.controller.act({ id: 'alert', index: 0 }, signal())).resolves.toEqual({ settled: ['alert'], failed: [] })
    expect(schedule.runNow).toHaveBeenCalledWith({ id: 's1', sessionId: 'ses-1', requestId: expect.any(String) as string, expectedRunId: 'earlier' })
    const first = fixture({ items: [alert([retry])], schedule: catalog({ id: 's1', sessionId: 'ses-1' }) })
    await first.controller.act({ id: 'alert', index: 0 }, signal())
  })

  it('fails the action when the schedule is missing, refuses the run, or is not mounted, and for any other action', async () => {
    const run = (actions: unknown[], schedule?: unknown) =>
      fixture({ items: [alert(actions)], ...schedule === undefined ? {} : { schedule } }).controller.act({ id: 'alert', index: 0 }, signal())
    const failed = { settled: [], failed: [{ id: 'alert', code: 'action-failed' }] }
    await expect(run([retry])).resolves.toEqual(failed)
    await expect(run([retry], { catalog: async () => [] })).resolves.toEqual(failed)
    const refuse = { catalog: async () => [{ id: 's1', sessionId: 'ses-1' }], runNow: async () => ({ state: 'refused', code: 'stale_run' }) }
    await expect(run([retry], refuse)).resolves.toEqual(failed)
    await expect(run([{ kind: 'reauth', provider: 'github' }])).resolves.toEqual(failed)
    await expect(run([{ kind: 'retry', target: { kind: 'automation', automationId: 'a' } }])).resolves.toEqual(failed)
    await expect(fixture().controller.act({ id: 'x', index: -1 }, signal()))
      .rejects.toMatchObject({ code: 'inbox/invalid-request', details: { reason: 'index' } })
  })

  it('runs a retry only for a schedule in the member Space or an ordinary Session of an owner', async () => {
    const run = async (options: Pick<Options, 'catalog' | 'members'>) => {
      const schedule = catalog({ id: 's1', sessionId: 'ses-1' })
      const f = fixture({ items: [alert([retry])], schedule, ...options })
      const report = await f.controller.act({ id: 'alert', index: 0 }, signal())
      return { report, ran: schedule.runNow.mock.calls.length }
    }
    const refused = { settled: [], failed: [{ id: 'alert', code: 'action-failed' }] }
    const bound = (spaceId: string) => ({ bindings: [{ sessionId: 'ses-1', spaceId }], managedSessionIds: ['ses-1'] })
    expect(await run({ catalog: bound(SPACE) })).toMatchObject({ ran: 1, report: { settled: ['alert'] } })
    expect(await run({ catalog: bound('space-2') })).toEqual({ report: refused, ran: 0 })
    expect(await run({ catalog: { bindings: [], managedSessionIds: ['ses-1'] } })).toEqual({ report: refused, ran: 0 })
    expect(await run({ members: [{ principalId: ME, status: 'active', role: 'member' }] })).toEqual({ report: refused, ran: 0 })
    expect(await run({ members: [{ principalId: ME, status: 'removed', role: 'owner' }] })).toEqual({ report: refused, ran: 0 })
    expect(await run({ members: [{ principalId: OTHER, status: 'active', role: 'owner' }] })).toEqual({ report: refused, ran: 0 })
  })

  it('sets and clears the read flag and marks everything read', async () => {
    const f = fixture({ items: [item('a1')] })
    await expect(f.controller.setRead({ ids: ['a1'], read: true }, signal())).resolves.toEqual({ settled: ['a1'], failed: [] })
    expect(f.setRead.mock.calls[0]?.slice(0, 3)).toEqual(['a1', true, { kind: 'human', principal: ME }])
    await expect(f.controller.markAllRead(signal())).resolves.toEqual({ marked: 3 })
    expect(f.markAllRead).toHaveBeenCalledWith(ME)
    await expect(f.controller.setRead({ ids: ['space-notice:x'], read: true }, signal()))
      .resolves.toEqual({ settled: [], failed: [{ id: 'space-notice:x', code: 'invalid' }] })
  })
})

describe('search', () => {
  const stored = [
    item('a', { title: 'Quarterly Invoice', body: 'pay it' }),
    item('b', { title: 'Hello', body: 'The INVOICE is late', state: 'approved' }),
    item('c', { title: 'Other', body: 'none', from: { kind: 'human', principal: OTHER } }),
    item('d', { title: 'Unrelated', body: 'text', state: 'done', kind: 'brief', section: 'brief' }),
  ]

  it('finds a title or body match in any state, ignoring case', async () => {
    const { controller } = fixture({ items: stored })
    const found = await controller.search({ query: '  invoice ' }, signal())
    expect(found.items.map(row => row.id).toSorted()).toEqual(['a', 'b'])
    expect(found.truncated).toBe(false)
  })

  it('matches the sender name', async () => {
    const { controller } = fixture({ items: stored })
    expect((await controller.search({ query: 'other person' }, signal())).items.map(row => row.id)).toEqual(['c'])
  })

  it('says when the search limit left older items unread', async () => {
    const many = Array.from({ length: 5 }, (_unused, index) => item(`x${String(index)}`, { title: 'match', createdAt: NOW.getTime() - index }))
    const { controller } = fixture({ items: many, searchLimit: 3 })
    const found = await controller.search({ query: 'match' }, signal())
    expect(found.items).toHaveLength(3)
    expect(found.truncated).toBe(true)
  })

  it('refuses an empty or oversized query, an unverified peer, and an aborted call', async () => {
    const { controller } = fixture({ items: stored })
    for (const query of ['   ', 'x'.repeat(201)]) {
      await expect(controller.search({ query }, signal())).rejects.toMatchObject({ code: 'inbox/invalid-request' })
    }
    const aborted = new AbortController()
    aborted.abort()
    await expect(controller.search({ query: 'a' }, aborted.signal)).rejects.toBeDefined()
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    await expect(controller.search({ query: 'a' }, signal())).rejects.toBeInstanceOf(RemoteError)
  })

  it('stops when the read aborts the call', async () => {
    const during = new AbortController()
    const { controller, list } = fixture({ items: stored })
    list.mockImplementation(() => {
      during.abort()
      return { items: [], total: 0 }
    })
    await expect(controller.search({ query: 'a' }, during.signal)).rejects.toBeDefined()
  })
})
