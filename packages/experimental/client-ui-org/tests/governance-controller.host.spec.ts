/** Organization governance admission and topology disclosure. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { BusError, CircleId, ThreadId, type BusThread, type MemberRef } from '@moonweaveai/dsh-experimental-agent-bus'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { remoteMethods } from '@moonweaveai/dsh-typert-protocol'
import { OrgGovernanceController } from '../src/governance/controller.ts'
import { DISPATCH_OBJECTIVE_LIMIT } from '../src/governance/types.ts'

const OWN_SPACE = 'owner-space'
const OWNER = 'owner'
const RITA = ResidentId('rita')
const HIDDEN = ResidentId('private')
const FOREIGN = ResidentId('foreign')
const ID = ThreadId('handoff')
const CIRCLE = CircleId('circle')
const ROLE = RoleId('coordinator')
const KEY = 'c08d7e72-66d7-426d-94cb-9a68788ef935'
const owner: MemberRef = { kind: 'human', principal: OWNER }
const agent = (resident: ReturnType<typeof ResidentId>): MemberRef => ({ kind: 'agent', resident })
const signal = new AbortController().signal
const roots: Context[] = []

function resident(id: ReturnType<typeof ResidentId>, spaceId = OWN_SPACE): ResidentView {
  return {
    id, name: id.toUpperCase(), state: 'active', charterRevision: 1, createdAt: 0,
    charter: {
      residentId: id,
      revision: 1,
      role: { title: 'Operator' },
      purpose: 'Review operations',
      domains: [],
      accountabilities: [],
      duties: [],
      autonomy: {
        read: 1, 'write-domain': 0, task: 1, 'message-agent': 1, 'message-human': 0,
        'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
      },
      budget: {},
      scopes: [],
      escalation: [owner],
      quietHours: [],
      presetId: 'test',
      personaPage: { spaceId, pageId: `persona-${id}` },
      kpis: [],
    },
  }
}

function handoff(id: string, participants: readonly MemberRef[], topic = 'Sensitive objective'): BusThread {
  return { id: ThreadId(id), topic, participants, starter: participants[0] ?? owner,
    state: 'open', tokensUsed: 401, createdAt: 1, budgetRef: 'b' }
}

interface Setup {
  readonly invocation?: object | undefined
  readonly anyOwner?: boolean
  readonly members?: readonly { principalId: string; status: string }[]
  readonly circles?: readonly object[]
  readonly roles?: readonly ReturnType<typeof RoleId>[]
  readonly assignee?: (role: string) => MemberRef | undefined
  readonly residentState?: ResidentView['state']
  readonly pageFailure?: Error
  readonly watchdog?: boolean
  readonly items?: readonly object[]
  /** Latest delivery edge per thread id, added to the default edges. */
  readonly activity?: Readonly<Record<string, object>>
}

function setup(options: Setup = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const member = { kind: 'space-member', spaceId: OWN_SPACE, principalId: OWNER } as VerifiedSpaceMember
  const invocation = 'invocation' in options ? options.invocation : { peer: {} }
  ctx.root.accessor('invocation', { get: () => invocation })
  const authenticated = vi.fn((): VerifiedSpaceMember | undefined => member)
  ctx.provide('verifiedSpaceMember', authenticated)
  const residents = [
    { ...resident(RITA), state: options.residentState ?? 'active' }, resident(HIDDEN), resident(FOREIGN, 'another-space'),
  ]
  const myThread = handoff(ID, [owner, agent(RITA)])
  const threadRows = [
    myThread,
    handoff('agent-only', [agent(RITA)], 'Agent-owned private topic'),
    handoff('foreign', [owner, agent(FOREIGN)]),
    handoff('private', [agent(RITA), agent(HIDDEN)]),
    handoff('other-human', [agent(RITA), { kind: 'human', principal: 'inactive' }]),
  ]
  const openThread = vi.fn((): Promise<BusThread> => Promise.resolve(myThread))
  const isResidentRevoked = vi.fn(() => false)
  const deliver = vi.fn((): Promise<object> => Promise.resolve({}))
  const freeze = vi.fn(() => Promise.resolve(myThread))
  const unfreeze = vi.fn(() => Promise.resolve(myThread))
  const folder = { id: CIRCLE, name: 'Ops', coordinatorRole: ROLE }
  const noticeId = InboxItemId('system-alert:watchdog:issue')
  ctx.provide('typert', { resources: { register: () => () => {} } } as never)
  const allows = vi.fn(() => true)
  ctx.provide('remoteAccess', { allows } as never)
  ctx.provide('spaceRegistry', {
    getPrincipal: (id: string) => id === OWNER ? { kind: 'local-user', displayName: 'Owner' }
      : id === 'second' ? { kind: 'local-user', displayName: 'Second' }
        : id === 'pat' ? { kind: 'account', displayName: 'Pat' }
          : id === 'bot' ? { kind: 'service', displayName: 'Bot' } : undefined,
    listMembers: (space: string) => space !== OWN_SPACE ? []
      : options.members ?? [{ principalId: OWNER, status: 'active' }, { principalId: 'second', status: 'active' }],
    assertPageAction: (page: string) => {
      if (options.pageFailure !== undefined) throw options.pageFailure
      if (page === `persona-${HIDDEN}`) throw new SpaceStateError('page/forbidden', 'Denied')
    },
  } as never)
  ctx.provide('residents', { list: () => residents, get: (id: string) => residents.find(row => row.id === id) } as never)
  ctx.provide('org', {
    isOwner: (id: string) => options.anyOwner === true || id === OWNER,
    circles: () => options.circles ?? [folder],
    roles: (circle: string) => circle === CIRCLE || options.circles !== undefined
      ? (options.roles ?? [ROLE]).map(id => ({ id })) : [],
    assignments: (role: string) => {
      const member = options.assignee === undefined ? agent(RITA) : options.assignee(role)
      return member === undefined ? [] : [{ member }]
    },
  } as never)
  const isPaused = vi.fn(() => false)
  ctx.provide('duties', { isPaused } as never)
  const items = [
    { id: noticeId, kind: 'alert', title: 'Queue stalled', body: 'Operator action needed.', state: 'open', to: [OWNER] },
    { id: InboxItemId('other-recipient'), kind: 'alert', title: 'Private alert', body: '', state: 'open', to: ['someone-else'] },
  ]
  const inbox = (options.items ?? items) as readonly { id: string }[]
  ctx.provide('humanInbox', { get: (id: string) => inbox.find(item => item.id === id) } as never)
  const incidents = options.items === undefined ? [
    { residentId: RITA, delivery: { state: 'delivered', inboxItem: noticeId } },
    { residentId: RITA, delivery: { state: 'delivered', inboxItem: 'other-recipient' } },
    { residentId: HIDDEN, delivery: { state: 'delivered', inboxItem: noticeId } },
  ] : inbox.map(item => ({ residentId: RITA, delivery: { state: 'delivered', inboxItem: item.id } }))
  if (options.watchdog !== false) ctx.provide('watchdog', { listIncidents: () => incidents } as never)
  ctx.provide('agentBus', {
    threads: (ref: MemberRef) => threadRows.filter(thread =>
      thread.participants.some(item => JSON.stringify(item) === JSON.stringify(ref))),
    thread: (id: string) => threadRows.find(row => row.id === id),
    activity: () => new Map([
      [ID, { from: owner, to: agent(RITA), recipients: [agent(RITA)], act: 'handoff', hop: 0, maxHop: 7, delivery: 'delivered' }],
      [ThreadId('agent-only'), {
        from: agent(RITA), to: agent(HIDDEN), recipients: [agent(HIDDEN)], act: 'inform', hop: 0, maxHop: 7, delivery: 'delivered',
      }],
      ...Object.entries(options.activity ?? {}).map(([id, edge]) => [ThreadId(id), edge] as const),
    ]),
    openThread, isResidentRevoked, handoff: deliver, freeze, unfreeze,
  } as never)
  const controller = new OrgGovernanceController(ctx, { spaceId: OWN_SPACE })
  return { controller, authenticated, allows, openThread, deliver, freeze, unfreeze, isPaused, isResidentRevoked, threadRows, myThread }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

describe('organization governance', () => {
  it('bounds topology by actual resident and peer visibility and only shows delivered alerts addressed to the caller', () => {
    const { controller, authenticated } = setup()
    const board = controller.getBoard(signal)
    expect(board.targets).toEqual([{ id: RITA, name: 'RITA', canDispatch: true, circleIds: [CIRCLE] }])
    expect(board.circles).toEqual([{ id: CIRCLE, name: 'Ops', coordinatorId: RITA }])
    expect(board.threads.map(thread => thread.id).sort()).toEqual(['agent-only', ID].sort())
    expect(board.threads.find(thread => thread.id === ID)?.activity).toMatchObject({ act: 'handoff', maxHop: 7 })
    expect(board.threads.find(thread => thread.id === 'agent-only')).toMatchObject({ route: ['RITA'] })
    expect(JSON.stringify(board)).not.toMatch(/Agent-owned private topic|other-human|Private alert|foreign/)
    expect(board.alerts.map(alert => alert.title)).toEqual(['Queue stalled'])
    authenticated.mockReturnValue(undefined)
    expect(() => controller.getBoard(signal)).toThrow(/refused/)
  })

  it('refuses other-Space and paused recipients before opening, then delivers a keyed handoff from the verified owner', async () => {
    const { controller, openThread, deliver, isPaused, authenticated, isResidentRevoked } = setup()
    const request = { objective: '  Review the queue\nProvide a summary.  ', requestKey: KEY }
    await expect(controller.dispatch({ ...request, residentId: FOREIGN }, signal)).rejects.toMatchObject({ details: { reason: 'unavailable' } })
    isPaused.mockReturnValueOnce(true)
    await expect(controller.dispatch({ ...request, residentId: RITA }, signal)).rejects.toMatchObject({ details: { reason: 'unavailable' } })
    isResidentRevoked.mockReturnValue(true)
    expect(controller.getBoard(signal).targets[0]?.canDispatch).toBe(false)
    await expect(controller.dispatch({ ...request, residentId: RITA }, signal)).rejects.toMatchObject({ details: { reason: 'unavailable' } })
    isResidentRevoked.mockReturnValue(false)
    expect(openThread).not.toHaveBeenCalled()
    const current = authenticated()
    authenticated.mockReturnValueOnce(current).mockReturnValueOnce(undefined)
    await expect(controller.dispatch({ ...request, residentId: RITA }, signal)).rejects.toMatchObject({ details: { reason: 'forbidden' } })
    expect(deliver).not.toHaveBeenCalled()
    deliver.mockRejectedValueOnce(new BusError('delivery-failed', 'internal failure'))
    await expect(controller.dispatch({ ...request, residentId: RITA }, signal)).rejects.toMatchObject({ details: { reason: 'delivery-failed' } })
    await expect(controller.dispatch({ ...request, residentId: RITA }, signal)).resolves.toEqual({ threadId: ID })
    expect(deliver.mock.calls[0]).toEqual(deliver.mock.calls[1])
    expect(deliver).toHaveBeenCalledWith(expect.stringContaining(KEY), owner, {
      to: agent(RITA), threadId: ID, act: 'handoff', content: 'Review the queue\nProvide a summary.',
    })
  })

  it('can freeze and resume the visible thread and refuses a guessed thread across the Space boundary', async () => {
    const { controller, allows, freeze, unfreeze, threadRows, myThread } = setup()
    await expect(controller.setFrozen({ threadId: ThreadId('foreign'), frozen: true }, signal))
      .rejects.toMatchObject({ details: { reason: 'unavailable' } })
    allows.mockReturnValueOnce(false)
    await expect(controller.setFrozen({ threadId: ID, frozen: true }, signal))
      .rejects.toMatchObject({ details: { reason: 'unavailable' } })
    expect(freeze).not.toHaveBeenCalled()
    await expect(controller.setFrozen({ threadId: ID, frozen: true }, signal)).resolves.toEqual({ threadId: ID })
    expect(freeze).toHaveBeenCalledWith(ID, expect.any(String), owner)
    threadRows[0] = { ...myThread, state: 'frozen', frozenReason: 'budget' }
    await expect(controller.setFrozen({ threadId: ID, frozen: false }, signal)).rejects.toMatchObject({ details: { reason: 'state-changed' } })
    expect(unfreeze).not.toHaveBeenCalled()
    threadRows[0] = { ...myThread, state: 'frozen', frozenReason: 'operator' }
    await expect(controller.setFrozen({ threadId: ID, frozen: false }, signal)).resolves.toEqual({ threadId: ID })
    expect(unfreeze).toHaveBeenCalledWith(ID, owner)
  })
})

describe('organization governance refusals', () => {
  it('declares the record each guarded write touches', () => {
    const { controller } = setup()
    const readers = Object.fromEntries(remoteMethods(controller).map(marker => [marker.method, marker.resources]))
    expect(readers['dispatch']?.['org-bus-resident']?.({ residentId: RITA })).toBe(RITA)
    expect(readers['setFrozen']?.['org-bus-thread']?.({ threadId: ID })).toBe(ID)
  })

  it('refuses a call outside a Remote invocation', () => {
    const { controller } = setup({ invocation: undefined })
    expect(() => controller.getBoard(signal)).toThrow(/refused/)
  })

  it.each([
    { reason: 'blank objective', objective: '   ', requestKey: KEY },
    { reason: 'oversized objective', objective: 'x'.repeat(DISPATCH_OBJECTIVE_LIMIT + 1), requestKey: KEY },
    { reason: 'malformed retry key', objective: 'Review', requestKey: 'again' },
  ])('refuses a dispatch with a $reason', async ({ objective, requestKey }) => {
    const { controller, openThread } = setup()
    await expect(controller.dispatch({ residentId: RITA, objective, requestKey }, signal))
      .rejects.toMatchObject({ details: { reason: 'invalid' } })
    expect(openThread).not.toHaveBeenCalled()
  })

  it('refuses a concurrent retry, and a delivery after another member takes over the Peer', async () => {
    const { controller, openThread, deliver, authenticated } = setup({ anyOwner: true })
    const request = { residentId: RITA, objective: 'Review', requestKey: KEY }
    const gate = Promise.withResolvers<BusThread>()
    openThread.mockReturnValueOnce(gate.promise)
    const first = controller.dispatch(request, signal)
    await expect(controller.dispatch(request, signal)).rejects.toMatchObject({ details: { reason: 'state-changed' } })
    gate.resolve(handoff(ID, [owner, agent(RITA)]))
    await expect(first).resolves.toEqual({ threadId: ID })
    const current = authenticated()!
    authenticated.mockReturnValueOnce(current)
      .mockReturnValueOnce({ ...current, principalId: 'second' as VerifiedSpaceMember['principalId'] })
    await expect(controller.dispatch(request, signal)).rejects.toMatchObject({ details: { reason: 'forbidden' } })
    expect(deliver).toHaveBeenCalledOnce()
  })

  it.each([
    { code: 'content-invalid' as const, reason: 'invalid' },
    { code: 'not-participant' as const, reason: 'unavailable' },
    { code: 'thread-frozen' as const, reason: 'state-changed' },
  ])('reports the Bus failure $code as $reason', async ({ code, reason }) => {
    const { controller, deliver } = setup()
    deliver.mockRejectedValueOnce(new BusError(code, 'internal'))
    await expect(controller.dispatch({ residentId: RITA, objective: 'Review', requestKey: KEY }, signal))
      .rejects.toMatchObject({ details: { reason } })
  })

  it('leaves a thread already in the requested state, and rethrows a failure outside the Bus', async () => {
    const { controller, freeze, unfreeze, threadRows, myThread } = setup()
    await expect(controller.setFrozen({ threadId: ID, frozen: false }, signal)).resolves.toEqual({ threadId: ID })
    expect(unfreeze).not.toHaveBeenCalled()
    const boom = new Error('disk full')
    freeze.mockRejectedValueOnce(boom)
    await expect(controller.setFrozen({ threadId: ID, frozen: true }, signal)).rejects.toBe(boom)
    threadRows[0] = { ...myThread, state: 'closed' }
    await expect(controller.setFrozen({ threadId: ID, frozen: true }, signal))
      .rejects.toMatchObject({ details: { reason: 'state-changed' } })
  })
})

describe('organization governance board', () => {
  it('lists account members, ignores inactive ones, and groups a resident by each circle it serves once', () => {
    const { controller, threadRows } = setup({
      members: [
        { principalId: OWNER, status: 'active' }, { principalId: 'pat', status: 'active' }, { principalId: 'left', status: 'removed' }, { principalId: 'bot', status: 'active' },
      ],
      circles: [
        { id: CIRCLE, name: 'Ops', coordinatorRole: RoleId('vacant') },
        { id: CircleId('second'), name: 'Second', coordinatorRole: ROLE },
      ],
      roles: [ROLE, RoleId('deputy'), RoleId('human'), RoleId('vacant')],
      assignee: role => role === 'vacant' ? undefined : role === 'human' ? owner : agent(RITA),
      activity: {
        'with-account': {
          from: owner, to: { kind: 'circle', id: CircleId('second') }, recipients: [agent(RITA)],
          act: 'inform', hop: 1, maxHop: 7, delivery: 'delivered',
        },
      },
    })
    threadRows.push(
      handoff('with-account', [owner, { kind: 'human', principal: 'pat' }]),
      handoff('with-left', [owner, { kind: 'human', principal: 'left' }]),
      { ...handoff('empty', []), starter: owner },
    )
    const board = controller.getBoard(signal)
    expect(board.targets).toEqual([{ id: RITA, name: 'RITA', canDispatch: true, circleIds: [CIRCLE, 'second'] }])
    expect(board.circles).toEqual([{ id: CIRCLE, name: 'Ops' }, { id: 'second', name: 'Second', coordinatorId: RITA }])
    expect(board.threads.find(thread => thread.id === 'with-account')).toMatchObject({ route: ['Owner', 'Pat'] })
    expect(board.threads.map(thread => thread.id)).not.toContain('with-left')
    expect(board.threads.map(thread => thread.id)).not.toContain('empty')
    // An edge addressed to a circle is labelled with the circle's name.
    expect(board.threads.find(thread => thread.id === 'with-account')?.activity).toMatchObject({ from: 'Owner', to: 'Second' })
  })

  it('orders the newest threads first within a bounded window and marks operator freezes resumable', () => {
    const { controller, threadRows } = setup()
    threadRows.length = 0
    for (let index = 0; index < 25; index += 1) {
      threadRows.push({ ...handoff(`t-${index}`, [owner]), createdAt: index, state: 'frozen', frozenReason: 'operator' })
    }
    const threads = controller.getBoard(signal).threads
    expect(threads).toHaveLength(20)
    expect(threads[0]).toMatchObject({ id: 't-24', canResume: true, circleIds: [] })
  })

  it('keeps probationary residents dispatchable and a resident without a role in no circle', () => {
    const { controller } = setup({ residentState: 'probation', assignee: () => undefined })
    expect(controller.getBoard(signal).targets).toEqual([{ id: RITA, name: 'RITA', canDispatch: true, circleIds: [] }])
  })

  it('rethrows a page check failure that is not a Space refusal', () => {
    const { controller } = setup({ pageFailure: new Error('registry offline') })
    expect(() => controller.getBoard(signal)).toThrow('registry offline')
  })

  it('shows no alerts without a watchdog, and bounds and expires delivered alerts', () => {
    expect(setup({ watchdog: false }).controller.getBoard(signal)).toMatchObject({ alerts: [], watchdogAvailable: false })
    const ids = Array.from({ length: 23 }, (_, index) => `alert-${index}`)
    const { controller } = setup({ items: ids.map((id, index) => ({
      id: InboxItemId(id), kind: 'alert', title: id, body: '', state: 'open', to: [OWNER],
      ...(index === 22 ? { expiresAt: 1 } : {}),
    })) })
    const alerts = controller.getBoard(signal).alerts
    expect(alerts).toHaveLength(20)
    expect(alerts[0]?.title).toBe('alert-21')
  })
})
