/** Organization governance admission and topology disclosure. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { BusError, CircleId, ThreadId, type BusThread, type MemberRef } from '@moonweaveai/dsh-experimental-agent-bus'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { OrgGovernanceController } from '../src/governance/controller.ts'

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

function setup() {
  const ctx = new Context()
  roots.push(ctx)
  const member = { kind: 'space-member', spaceId: OWN_SPACE, principalId: OWNER } as VerifiedSpaceMember
  ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
  const authenticated = vi.fn((): VerifiedSpaceMember | undefined => member)
  ctx.provide('verifiedSpaceMember', authenticated)
  const residents = [resident(RITA), resident(HIDDEN), resident(FOREIGN, 'another-space')]
  const myThread = handoff(ID, [owner, agent(RITA)])
  const threadRows = [
    myThread,
    handoff('agent-only', [agent(RITA)], 'Agent-owned private topic'),
    handoff('foreign', [owner, agent(FOREIGN)]),
    handoff('private', [agent(RITA), agent(HIDDEN)]),
    handoff('other-human', [agent(RITA), { kind: 'human', principal: 'inactive' }]),
  ]
  const openThread = vi.fn(() => Promise.resolve(myThread))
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
    getPrincipal: (id: string) => id === OWNER ? { kind: 'local-user', displayName: 'Owner' } : undefined,
    listMembers: (space: string) => space === OWN_SPACE ? [{ principalId: OWNER, status: 'active' }] : [],
    assertPageAction: (page: string) => { if (page === `persona-${HIDDEN}`) throw new SpaceStateError('page/forbidden', 'Denied') },
  } as never)
  ctx.provide('residents', { list: () => residents, get: (id: string) => residents.find(row => row.id === id) } as never)
  ctx.provide('org', {
    isOwner: (id: string) => id === OWNER,
    circles: () => [folder],
    roles: () => [{ id: ROLE }],
    assignments: () => [{ member: agent(RITA) }],
  } as never)
  const isPaused = vi.fn(() => false)
  ctx.provide('duties', { isPaused } as never)
  const items = [
    { id: noticeId, kind: 'alert', title: 'Queue stalled', body: 'Operator action needed.', state: 'open', to: [OWNER] },
    { id: InboxItemId('other-recipient'), kind: 'alert', title: 'Private alert', body: '', state: 'open', to: ['someone-else'] },
  ]
  ctx.provide('humanInbox', { get: (id: string) => items.find(item => item.id === id) } as never)
  ctx.provide('watchdog', { listIncidents: () => [
    { residentId: RITA, delivery: { state: 'delivered', inboxItem: noticeId } },
    { residentId: RITA, delivery: { state: 'delivered', inboxItem: 'other-recipient' } },
    { residentId: HIDDEN, delivery: { state: 'delivered', inboxItem: noticeId } },
  ] } as never)
  ctx.provide('agentBus', {
    threads: (ref: MemberRef) => threadRows.filter(thread =>
      thread.participants.some(item => JSON.stringify(item) === JSON.stringify(ref))),
    thread: (id: string) => threadRows.find(row => row.id === id),
    activity: () => new Map([
      [ID, { from: owner, to: agent(RITA), recipients: [agent(RITA)], act: 'handoff', hop: 0, maxHop: 7, delivery: 'delivered' }],
      [ThreadId('agent-only'), {
        from: agent(RITA), to: agent(HIDDEN), recipients: [agent(HIDDEN)], act: 'inform', hop: 0, maxHop: 7, delivery: 'delivered',
      }],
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
