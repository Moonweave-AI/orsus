/** Host tests for the Workforce controller: authorization, visibility, requisitions, lifecycle views, offboarding, and rehire. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { InboxDecisionForbidden, InboxItemNotOpen, InboxItemId, type HumanInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import { CircleId, OrgCircleNotFound } from '@moonweaveai/dsh-experimental-org'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import {
  IllegalWorkforceTransition, OffboardingIncomplete, RequisitionAlreadyAssembled, RequisitionId, RequisitionNotFound,
  StaleApproval, WorkforceProposalId,
  type Requisition, type WorkforceProposal, type WorkforceRecord,
} from '@moonweaveai/dsh-experimental-workforce'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import * as plugin from '../src/index.ts'
import {
  Config, WorkforceController, type WorkforceControllerConfigInput,
} from '../src/workforce/controller.ts'
import WorkforceControllerDefault from '../src/workforce/controller.ts'
import type { WorkforceRequisitionInput } from '../src/workforce/types.ts'

vi.mock('@moonweaveai/dsh-experimental-space-peer-auth', () => ({ verifiedSpaceMember: vi.fn() }))

const SPACE = 'space-1'
const ME = 'principal-me'
const OWNER = 'principal-owner'
const roots: Context[] = []

beforeEach(() => {
  vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
})

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.mocked(peerAuth.verifiedSpaceMember).mockReset()
})

function resident(id: string, patch: { spaceId?: string; name?: string } = {}): ResidentView {
  return {
    id, name: patch.name ?? `Resident ${id}`, state: 'active', charterRevision: 1, createdAt: 0,
    charter: {
      residentId: ResidentId(id), revision: 1, role: { title: 'Analyst' }, purpose: '',
      domains: [], accountabilities: ['Triage', 'Report'], duties: [{ name: 'd1' }, { name: 'd2' }],
      autonomy: {}, budget: { dailyCostLimitUsd: 5, dailyTokenLimit: 100 },
      scopes: [{ scope: { kind: 'space-page', id: 'page-1' }, access: 'write' }],
      escalation: [], quietHours: [], presetId: 'p',
      personaPage: { spaceId: patch.spaceId ?? SPACE, pageId: `persona-${id}` },
      kpis: [{ metric: 'accuracy', target: 0.9 }, { metric: 'speed' }],
    },
  } as never
}

function record(id: string, patch: Partial<WorkforceRecord> = {}): WorkforceRecord {
  return {
    residentId: ResidentId(id), state: 'active', role: 'Analyst', circleId: CircleId('c1'), kind: 'standing',
    requisitionId: RequisitionId('rq-0'), hiredAt: 1, since: 2, history: [], ...patch,
  } as never
}

function requisition(id: string, patch: Record<string, unknown> = {}): Requisition {
  return {
    id: RequisitionId(id), state: 'requisition', role: 'Analyst', circleId: CircleId('c1'), purpose: 'Analyze', accountabilities: ['a'],
    skills: ['s'], tools: ['t'], scopes: [{ scope: { kind: 'space-page', id: 'p1' }, access: 'read' }],
    kpis: [{ metric: 'm', target: 1 }, { metric: 'n' }], budget: { dailyCostLimitUsd: 2, dailyTokenLimit: 9 },
    justification: 'Needed', kind: 'standing', draftedBy: { kind: 'human', principal: ME }, revision: 1, createdAt: 10,
    request: { revision: 1, inboxItemId: `inbox-${id}` }, ...patch,
  } as never
}

function item(id: string, patch: Partial<HumanInboxItem> = {}): HumanInboxItem {
  return {
    id: InboxItemId(id), kind: 'approval', to: [ME], from: { kind: 'human', principal: 'x' }, title: 't', body: 'b',
    basis: {}, section: 'approval', state: 'open', createdAt: 1, ...patch,
  } as never
}

function proposal(id: string, residentId: string, patch: Partial<WorkforceProposal> = {}): WorkforceProposal {
  return {
    id: WorkforceProposalId(id), type: 'offboarding', residentId: ResidentId(residentId),
    reason: { kind: 'other', detail: `why ${id}` }, proposedBy: { kind: 'human', principal: 'x' }, inboxItemId: `inbox-${id}`,
    recordSeq: 0, state: 'pending', createdAt: 5, ...patch,
  } as never
}

interface Options {
  readonly requisitions?: readonly Requisition[]
  readonly records?: readonly WorkforceRecord[]
  readonly proposals?: readonly WorkforceProposal[]
  readonly items?: readonly HumanInboxItem[]
  readonly residents?: readonly ResidentView[]
  readonly config?: WorkforceControllerConfigInput
  readonly invocation?: object | undefined
  readonly inactive?: boolean
  readonly principalKind?: string | undefined
  readonly deniedPersona?: readonly string[]
  readonly brokenPersona?: boolean
  readonly coordinator?: unknown
  readonly coordinatorError?: Error
  readonly nonOwner?: boolean
  readonly roles?: Readonly<Record<string, readonly string[]>>
  readonly assignments?: Readonly<Record<string, readonly { member: object; until?: number }[]>>
}

function fixture(options: Options = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const invocation = 'invocation' in options ? options.invocation : { peer: {} }
  ctx.root.accessor('invocation', { get: () => invocation })
  const records = options.records ?? []
  const proposals = options.proposals ?? []
  const requisitions = options.requisitions ?? []
  const items = options.items ?? []
  const workforce = {
    requisitions: vi.fn((_filter?: object) => requisitions),
    requisition: vi.fn((id: string) => requisitions.find(row => row.id === id)),
    draftRequisition: vi.fn((_by: unknown, draft: { role: string }) => Promise.resolve(requisition('rq-new', { role: draft.role }))),
    reviseRequisition: vi.fn((id: string, _by: unknown, draft: { role: string }) =>
      Promise.resolve(requisition(id, { role: draft.role, revision: 2 }))),
    completeProbation: vi.fn((residentId: string, result: { evaluated: number; passRate: number; safetyPassed: boolean }) => Promise.resolve(record(residentId, { state: 'active', probation: { ...result, passed: true, threshold: 0.8 } }))),
    startImprovement: vi.fn((residentId: string, targets: readonly string[]) => Promise.resolve(record(residentId, { state: 'improvement', improvement: { targets, startedAt: 50 } }))),
    startProbationImprovement: vi.fn((residentId: string, targets: readonly string[]) => Promise.resolve(record(residentId, { state: 'probation', improvement: { targets, startedAt: 50 } }))),
    decide: vi.fn((id: string, decision: 'approved' | 'rejected') => Promise.resolve(requisition(id, {
      state: decision === 'approved' ? 'assembly' : 'rejected',
      approval: { decision, by: { kind: 'human', principal: ME }, at: 20, revision: 1 },
    }))),
    assemble: vi.fn(async (id: string, authorize?: () => void) => {
      authorize?.()
      return record('new-resident', { requisitionId: RequisitionId(id), state: 'probation' })
    }),
    startProbation: vi.fn(async (id: string, authorize?: () => void) => {
      authorize?.()
      return record(id, { state: 'probation' })
    }),
    records: vi.fn(() => records),
    record: vi.fn((id: string) => records.find(row => row.residentId === id)),
    proposal: vi.fn((id: string) => proposals.find(row => row.id === id)),
    proposeOffboarding: vi.fn((residentId: string) => Promise.resolve(proposal('prop-new', residentId))),
    proposeRehire: vi.fn((residentId: string) => Promise.resolve(proposal('prop-re', residentId, { type: 'rehire' }))),
    rejectProposal: vi.fn(() => Promise.resolve()),
    offboard: vi.fn((_id: string, _approval: unknown) => Promise.resolve(record('r1', { state: 'archived' }))),
    rehire: vi.fn((_id: string, _approval: unknown) => Promise.resolve(record('r1', { state: 'assembly' }))),
    resumeOffboarding: vi.fn((_id: string) => Promise.resolve(record('r1', { state: 'archived' }))),
  }
  ctx.provide('workforce', workforce as never)
  const inbox = {
    get: vi.fn((id: string) => items.find(row => row.id === id)),
    list: vi.fn((_principal: string, _section: unknown, page: { states: readonly string[] }) => ({
      items: items.filter(row => page.states.includes(row.state)), total: items.length,
    })),
    decide: vi.fn((_id: string, _decision: string, _actor: unknown, _note?: string) => Promise.resolve(item('x'))),
  }
  ctx.provide('humanInbox', inbox as never)
  ctx.provide('org', {
    circles: () => [{ id: 'c1', name: 'Circle One' }, { id: 'c2', name: 'Circle Two' }],
    isOwner: (principal: string) => options.nonOwner !== true && principal === ME,
    roles: (circleId: string) => (options.roles?.[circleId] ?? []).map(id => ({ id, name: id })),
    assignments: (roleId: string) => options.assignments?.[roleId] ?? [],
    circle: (id: string) => id === 'c1' ? { id, name: 'Circle One' } : undefined,
    coordinatorOf: () => {
      if (options.coordinatorError !== undefined) throw options.coordinatorError
      return options.coordinator ?? { kind: 'agent', resident: 'coord' }
    },
  } as never)
  const residents = options.residents ?? []
  ctx.provide('residents', { get: (id: string) => residents.find(row => row.id === id), list: () => residents, threads: () => [] } as never)
  ctx.provide('spaceRegistry', {
    listMembers: () => options.inactive === true ? [] : [{ principalId: ME, status: 'active', role: 'owner' }, { principalId: 'gone', status: 'removed', role: 'member' }],
    getPrincipal: (id: string) => {
      if (id === ME) return options.principalKind === 'none' ? undefined : { id, kind: options.principalKind ?? 'local-user', displayName: 'Me' }
      if (id === OWNER) return { kind: 'account', displayName: 'Owner' }
      return undefined
    },
    assertPageAction: (pageId: string) => {
      if (options.brokenPersona === true) throw new Error('registry offline')
      if (options.deniedPersona?.some(id => pageId === `persona-${id}`) === true) throw new SpaceStateError('page/forbidden', 'denied')
    },
  } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  const controller = new WorkforceController(ctx, Config({ spaceId: SPACE, ...options.config }))
  return { ctx, controller, workforce, inbox }
}

const signal = () => new AbortController().signal
const aborted = () => { const controller = new AbortController(); controller.abort(); return controller.signal }

function draft(patch: Record<string, unknown> = {}): WorkforceRequisitionInput {
  return {
    role: 'Analyst', circleId: 'c1', purpose: 'Analyze', accountabilities: ['a'], skills: [], tools: ['t'],
    scopes: [{ kind: 'space-page', id: 'p1', access: 'read' }], kpis: [{ metric: 'm', target: 2 }, { metric: 'n' }],
    budget: { dailyCostLimitUsd: 3, dailyTokenLimit: 10 }, justification: 'Needed', kind: 'standing', ...patch,
  } as never
}

describe('plugin entry', () => {
  it('exposes the host plugin, the default export, and combined config defaults', () => {
    expect(WorkforceControllerDefault).toBe(WorkforceController)
    expect(plugin.WorkforceController).toBe(WorkforceController)
    expect(plugin.Config({})).toMatchObject({
      orgChart: { ledgerReadLimit: 1000 },
      workforce: { inboxScanLimit: 500, requisitionLimit: 200, maxTextLength: 2000, maxListItems: 50 },
    })
    expect(() => plugin.Config({ workforce: { inboxScanLimit: 0 } })).toThrow()
    expect(WorkforceController.inject).toContain('workforce')
  })
})

describe('authorization', () => {
  it('refuses a call outside a Remote invocation', async () => {
    const { controller } = fixture({ invocation: undefined })
    await expect(controller.listCircles(signal())).rejects.toMatchObject({ code: 'workforce/unauthenticated' })
  })

  it('refuses a Peer without a verified Space member', async () => {
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    const { controller } = fixture()
    const failure = await controller.listCircles(signal()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RemoteError)
    expect(failure).toMatchObject({ code: 'workforce/unauthenticated', details: { reason: 'authenticated Space member peer is required' } })
  })

  it('refuses a member that is no longer active in the Space', async () => {
    const { controller } = fixture({ inactive: true })
    await expect(controller.listCircles(signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
  })

  it.each(['none', 'agent'])('refuses a missing or non-human principal (%s)', async (kind) => {
    const { controller } = fixture({ principalKind: kind })
    await expect(controller.listCircles(signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
  })

  it.each([
    { configured: null, bound: SPACE, allowed: true },
    { configured: SPACE, bound: SPACE, allowed: true },
    { configured: null, bound: undefined, allowed: false },
    { configured: SPACE, bound: undefined, allowed: false },
    { configured: SPACE, bound: 'second-space', allowed: false },
    { configured: 'second-space', bound: SPACE, allowed: false },
  ])('applies the same binding to reads and writes ($configured / $bound)', async ({ configured, bound, allowed }) => {
    const { controller, workforce, ctx } = fixture({ config: { spaceId: configured } })
    ctx.provide('localOrganizationSpace', {
      readOwner: () => bound === undefined ? undefined : { kind: 'space-member', spaceId: bound, principalId: ME } as never,
    })
    if (allowed) {
      await expect(controller.listCircles(signal())).resolves.toContainEqual({ id: 'c1', name: 'Circle One' })
      await expect(controller.createRequisition(draft(), signal())).resolves.toMatchObject({ id: 'rq-new' })
    } else {
      await expect(controller.listCircles(signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
      await expect(controller.createRequisition(draft(), signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
      expect(workforce.draftRequisition).not.toHaveBeenCalled()
    }
  })

  it('refuses probation and improvement writes for a member allowed to read the circle', async () => {
    const { controller, workforce } = fixture({
      nonOwner: true, roles: { c1: ['operator'] },
      assignments: { operator: [{ member: { kind: 'human', principal: ME } }] },
      records: [record('r1')], residents: [resident('r1')],
    })
    await expect(controller.listResidents(signal())).resolves.toMatchObject([{ residentId: 'r1', canManageLifecycle: false }])
    await expect(controller.completeProbation({
      residentId: 'r1', result: { evaluated: 1, passRate: 1, safetyPassed: true },
    }, signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
    await expect(controller.startImprovement({ residentId: 'r1', targets: ['Improve accuracy'] }, signal()))
      .rejects.toMatchObject({ code: 'workforce/forbidden' })
    expect(workforce.completeProbation).not.toHaveBeenCalled()
    expect(workforce.startImprovement).not.toHaveBeenCalled()
  })

  it('stops an aborted call before any work', async () => {
    const { controller, workforce } = fixture()
    for (const call of [
      () => controller.listCircles(aborted()),
      () => controller.listRequisitions({}, aborted()),
      () => controller.createRequisition(draft(), aborted()),
      () => controller.decideRequisition({ requisitionId: 'x', decision: 'approved', revision: 1 }, aborted()),
      () => controller.listResidents(aborted()),
      () => controller.listArchived(aborted()),
      () => controller.previewOffboarding({ residentId: 'r1' }, aborted()),
      () => controller.startOffboarding({ residentId: 'r1', reason: 'other', detail: 'd' }, aborted()),
      () => controller.resumeOffboarding({ residentId: 'r1' }, aborted()),
      () => controller.proposeRehire({ residentId: 'r1', detail: 'd' }, aborted()),
      () => controller.decideProposal({ proposalId: 'p', decision: 'approved' }, aborted()),
    ]) await expect(call()).rejects.toBeDefined()
    expect(workforce.draftRequisition).not.toHaveBeenCalled()
  })
})

describe('circles and requisition list', () => {
  it('lists circles in registry order', async () => {
    const { controller } = fixture()
    expect(await controller.listCircles(signal())).toEqual([{ id: 'c1', name: 'Circle One' }, { id: 'c2', name: 'Circle Two' }])
  })

  it('shows a requisition to its human drafter and to inbox recipients, and hides it from others', async () => {
    const { controller } = fixture({
      requisitions: [
        requisition('mine', { draftedBy: { kind: 'human', principal: ME } }),
        requisition('addressed', { draftedBy: { kind: 'agent', resident: 'r9' } }),
        requisition('foreign', { draftedBy: { kind: 'human', principal: 'other' }, circleId: CircleId('gone') }),
        requisition('agent-hidden', { draftedBy: { kind: 'agent', resident: 'r9' } }),
      ],
      items: [
        item('inbox-addressed'),
        item('inbox-foreign', { to: ['someone'] }),
        item('inbox-agent-hidden', { to: ['someone'] }),
      ],
      residents: [resident('r9', { name: 'Nine' })],
    })
    const rows = await controller.listRequisitions({ state: 'requisition' }, signal())
    expect(rows.map(row => row.id)).toEqual(['mine', 'addressed'])
    expect(rows[0]).toMatchObject({
      circleName: 'Circle One', draftedBy: 'Me', canDecide: false, revision: 1, inboxItemId: 'inbox-mine',
      kpis: [{ metric: 'm', target: 1 }, { metric: 'n' }], budget: { dailyCostLimitUsd: 2, dailyTokenLimit: 9 },
      scopes: [{ kind: 'space-page', id: 'p1', access: 'read' }],
    })
    expect(rows[0]).not.toHaveProperty('expiresAt')
    expect(rows[0]).not.toHaveProperty('decision')
    expect(rows[1]).toMatchObject({ draftedBy: 'Nine', canDecide: true })
  })

  it('omits requisitions from an unavailable circle and names a visible drafter by id', async () => {
    const { controller } = fixture({
      requisitions: [
        requisition('a', { draftedBy: { kind: 'agent', resident: 'ghost' }, state: 'requisition', circleId: CircleId('gone'), budget: {} }),
        requisition('b', { draftedBy: { kind: 'human', principal: 'stranger' }, request: { revision: 1, inboxItemId: 'inbox-b' } }),
      ],
      items: [item('inbox-a', { state: 'approved' }), item('inbox-b')],
    })
    const rows = await controller.listRequisitions({}, signal())
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ draftedBy: 'stranger', canDecide: true })
  })

  it('maps decisions, notes, expiry, and cancellations and stops at the list limit', async () => {
    const { controller } = fixture({
      requisitions: [
        requisition('done', {
          state: 'assembly', kind: 'temporary', expiresAt: 99,
          approval: { decision: 'approved', by: { kind: 'human', principal: OWNER }, note: 'ok', at: 30, revision: 1 },
        }),
        requisition('cancelled', {
          state: 'rejected',
          approval: { decision: 'approved', by: { kind: 'human', principal: OWNER }, at: 31, revision: 1 },
          cancellation: { at: 40, reason: 'expired' },
        }),
        requisition('third'),
      ],
      items: [item('inbox-done'), item('inbox-cancelled'), item('inbox-third')],
      records: [record('former', { state: 'archived', requisitionId: RequisitionId('done'), history: [
        { kind: 'transition', seq: 1, from: 'probation', to: 'active', at: 31, by: { kind: 'system' } },
        { kind: 'transition', seq: 2, from: 'offboarding', to: 'archived', at: 50, by: { kind: 'system' } },
      ] })],
      config: { workforce: { requisitionLimit: 2 } },
    })
    const rows = await controller.listRequisitions({}, signal())
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      expiresAt: 99, decision: { decision: 'approved', by: 'Owner', note: 'ok', at: 30 }, canDecide: false,
      assembled: true, reachedActive: true,
    })
    expect(rows[1]).toMatchObject({ cancellation: { at: 40, reason: 'expired' } })
    expect(rows[1]?.decision).not.toHaveProperty('note')
  })
})

describe('creating and deciding requisitions', () => {
  it('drafts a requisition as the member and returns it', async () => {
    const { controller, workforce } = fixture({ items: [item('inbox-rq-new')] })
    const created = await controller.createRequisition(draft({ kind: 'temporary', expiresAt: 5 }), signal())
    expect(created).toMatchObject({ id: 'rq-new', canDecide: true })
    expect(workforce.draftRequisition).toHaveBeenCalledWith({ kind: 'human', principal: ME }, {
      role: 'Analyst', circleId: 'c1', purpose: 'Analyze', accountabilities: ['a'], skills: [], tools: ['t'],
      scopes: [{ scope: { kind: 'space-page', id: 'p1' }, access: 'read' }],
      kpis: [{ metric: 'm', target: 2 }, { metric: 'n' }], budget: { dailyCostLimitUsd: 3, dailyTokenLimit: 10 },
      justification: 'Needed', kind: 'temporary', expiresAt: 5,
    })
  })

  it('saves and projects model, multi-line prompt, and capabilities through requisition calls', async () => {
    const capabilities = {
      model: 'provider/model', systemPrompt: 'Handle incoming briefs.\n\nCite the source.',
      skills: ['review'], mcpServers: ['docs'], plugins: ['notes'],
    }
    const { controller, workforce } = fixture({ requisitions: [requisition('rq-caps', { capabilities })] })
    await controller.createRequisition(draft({ capabilities }), signal())
    expect(workforce.draftRequisition.mock.calls[0]?.[1]).toMatchObject({ capabilities })
    expect(await controller.listRequisitions({}, signal())).toEqual([expect.objectContaining({ capabilities })])
    await expect(controller.createRequisition(draft({ capabilities: { ...capabilities, mcpServers: [0] } }), signal()))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
  })

  it('omits unset optional fields from the draft', async () => {
    const { controller, workforce } = fixture({ items: [item('inbox-rq-new')] })
    await controller.createRequisition({
      role: 'R', circleId: 'c1', purpose: 'P', justification: 'J', kind: 'standing',
    } as never, signal())
    expect(workforce.draftRequisition.mock.calls[0]?.[1]).toEqual({
      role: 'R', circleId: 'c1', purpose: 'P', accountabilities: [], skills: [], tools: [], scopes: [], kpis: [], budget: {},
      justification: 'J', kind: 'standing',
    })
  })

  it.each([
    ['a missing role', { role: undefined }],
    ['a blank purpose', { purpose: '' }],
    ['an over-long justification', { justification: 'x'.repeat(2001) }],
    ['an unknown kind', { kind: 'forever' }],
    ['an unknown access', { scopes: [{ kind: 'space-page', id: 'p', access: 'admin' }] }],
    ['too many tools', { tools: Array.from({ length: 51 }, (_, index) => `t${String(index)}`) }],
  ])('rejects %s before calling the service', async (_name, patch) => {
    const { controller, workforce } = fixture()
    await expect(controller.createRequisition(draft(patch), signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(workforce.draftRequisition).not.toHaveBeenCalled()
  })

  it('reports a service refusal as a typed Remote failure', async () => {
    const { controller, workforce } = fixture()
    workforce.draftRequisition.mockRejectedValue(new RequisitionNotFound(RequisitionId('x')))
    await expect(controller.createRequisition(draft(), signal())).rejects.toMatchObject({
      code: 'workforce/refused', details: { reason: 'requisition-not-found' },
    })
  })

  it('lets an unexpected failure propagate unchanged', async () => {
    const { controller, workforce } = fixture()
    const boom = new Error('disk')
    workforce.draftRequisition.mockRejectedValue(boom)
    await expect(controller.createRequisition(draft(), signal())).rejects.toBe(boom)
  })

  it('settles a visible requisition under the member and the reviewed revision', async () => {
    const { controller, workforce } = fixture({ requisitions: [requisition('rq-1')], items: [item('inbox-rq-1')] })
    const settled = await controller.decideRequisition({ requisitionId: 'rq-1', decision: 'approved', revision: 1, note: ' ok ' }, signal())
    expect(settled).toMatchObject({ state: 'assembly', decision: { decision: 'approved', by: 'Me' } })
    expect(workforce.decide).toHaveBeenCalledWith('rq-1', 'approved', { kind: 'human', principal: ME }, ' ok ', 1)
    await controller.decideRequisition({ requisitionId: 'rq-1', decision: 'rejected', revision: 1 }, signal())
    expect(workforce.decide).toHaveBeenLastCalledWith('rq-1', 'rejected', { kind: 'human', principal: ME }, undefined, 1)
  })

  it('reports a stale revision as a refusal', async () => {
    const { controller, workforce } = fixture({ requisitions: [requisition('rq-1')], items: [item('inbox-rq-1')] })
    workforce.decide.mockRejectedValue(new StaleApproval('changed'))
    await expect(controller.decideRequisition({ requisitionId: 'rq-1', decision: 'approved', revision: 1 }, signal()))
      .rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'stale-approval' } })
  })

  it('treats an unknown requisition and one the member cannot see alike', async () => {
    const { controller, workforce } = fixture({
      requisitions: [requisition('hidden', { draftedBy: { kind: 'human', principal: 'other' } })],
      items: [item('inbox-hidden', { to: ['other'] })],
    })
    for (const id of ['hidden', 'nope']) {
      await expect(controller.decideRequisition({ requisitionId: id, decision: 'approved', revision: 1 }, signal()))
        .rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'requisition-not-found' } })
    }
    expect(workforce.decide).not.toHaveBeenCalled()
  })

  it.each([
    [{ requisitionId: '', decision: 'approved', revision: 1 }],
    [{ requisitionId: 'x'.repeat(2001), decision: 'approved', revision: 1 }],
    [{ requisitionId: 'rq', decision: 'maybe', revision: 1 }],
    [{ requisitionId: 'rq', decision: 'approved', revision: 0 }],
    [{ requisitionId: 'rq', decision: 'approved', revision: 1.5 }],
    [{ requisitionId: 'rq', decision: 'approved', revision: 1, note: '  ' }],
    [{ requisitionId: 'rq', decision: 'approved', revision: 1, note: 5 }],
  ])('rejects the malformed decision %j', async (request) => {
    const { controller } = fixture()
    await expect(controller.decideRequisition(request as never, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
  })
})

describe('assembling a requisition', () => {
  const approval = { decision: 'approved', by: { kind: 'human', principal: ME }, at: 20, revision: 1 }
  const approved = requisition('rq-approved', { state: 'assembly', approval })
  const request = { requisitionId: approved.id, revision: 1 }
  const assembling = record('new-resident', {
    requisitionId: approved.id, state: 'assembly', history: [{
      kind: 'transition', seq: 1, from: 'requisition', to: 'assembly', at: 25, by: { kind: 'human', principal: ME },
    }],
  })
  const assembled: WorkforceRecord = { ...assembling, state: 'probation' }

  it('starts probation under the approved requisition and treats a repeat assembly request as complete', async () => {
    const { controller, workforce, inbox } = fixture({ requisitions: [approved], residents: [resident(assembling.residentId)] })
    expect(await controller.listRequisitions({}, signal())).toMatchObject([{ canAssemble: true, assembled: false }])
    workforce.assemble.mockImplementationOnce(async (_id, authorize) => {
      authorize?.()
      workforce.record.mockReturnValue(assembling)
      workforce.records.mockReturnValue([assembling])
      return assembling
    })
    workforce.startProbation.mockImplementationOnce(async (_id, authorize) => {
      authorize?.()
      workforce.record.mockReturnValue(assembled)
      workforce.records.mockReturnValue([assembled])
      return assembled
    })
    expect(await controller.assembleRequisition(request, signal())).toMatchObject({ canAssemble: false, assembled: true })
    workforce.assemble.mockRejectedValueOnce(new RequisitionAlreadyAssembled(approved.id, assembled.residentId))
    expect(await controller.assembleRequisition(request, signal())).toMatchObject({ canAssemble: false, assembled: true })
    expect(workforce.assemble).toHaveBeenCalledWith(approved.id, expect.any(Function))
    expect(workforce.startProbation).toHaveBeenCalledExactlyOnceWith(assembling.residentId, expect.any(Function))
    expect(inbox.decide).not.toHaveBeenCalled()
  })

  it('can retry failed probation admission and treats a concurrent completed transition as success', async () => {
    const { controller, workforce } = fixture({
      requisitions: [approved], records: [assembling], residents: [resident(assembling.residentId)],
    })
    workforce.assemble.mockImplementation(async (_id, authorize) => {
      authorize?.()
      throw new RequisitionAlreadyAssembled(approved.id, assembling.residentId)
    })
    workforce.startProbation.mockRejectedValueOnce(new Error('temporarily unavailable'))
    await expect(controller.assembleRequisition(request, signal())).rejects.toThrow('temporarily unavailable')
    expect(await controller.listRequisitions({}, signal())).toMatchObject([{ canAssemble: true, assembled: false }])
    workforce.startProbation.mockImplementationOnce(async (_id, authorize) => {
      authorize?.()
      workforce.record.mockReturnValue(assembled)
      workforce.records.mockReturnValue([assembled])
      throw new IllegalWorkforceTransition('probation', 'probation')
    })
    expect(await controller.assembleRequisition(request, signal())).toMatchObject({ canAssemble: false, assembled: true })
  })

  it('refuses pending, stale, and non-owner requests before starting assembly', async () => {
    const pending = requisition('rq-pending')
    const { controller, workforce } = fixture({ requisitions: [pending, approved] })
    await expect(controller.assembleRequisition({ requisitionId: pending.id, revision: 1 }, signal()))
      .rejects.toMatchObject({ details: { reason: 'requisition-not-approved' } })
    await expect(controller.assembleRequisition({ ...request, revision: 2 }, signal()))
      .rejects.toMatchObject({ details: { reason: 'stale-approval' } })
    expect(workforce.assemble).not.toHaveBeenCalled()
    const nonOwner = fixture({ nonOwner: true, requisitions: [approved] })
    await expect(nonOwner.controller.assembleRequisition(request, signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
    expect(nonOwner.workforce.assemble).not.toHaveBeenCalled()
  })

  it('rechecks the active owner when the assembly service admits the write', async () => {
    const { controller, workforce } = fixture({ requisitions: [approved] })
    const mutate = vi.fn()
    workforce.assemble.mockImplementationOnce(async (_id, authorize) => {
      vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
      authorize?.()
      mutate()
      return record('new-resident')
    })
    await expect(controller.assembleRequisition(request, signal())).rejects.toMatchObject({ code: 'workforce/unauthenticated' })
    expect(mutate).not.toHaveBeenCalled()
  })
})

describe('organization access', () => {
  it('lists only circles where the member owns the organization or holds an open human assignment', async () => {
    const mine = { member: { kind: 'human', principal: ME } }
    const cases: readonly (readonly [string, Options])[] = [
      ['visible', { nonOwner: true, roles: { c1: ['r'], c2: ['r'] }, assignments: { r: [mine] } }],
      ['ended', { nonOwner: true, roles: { c1: ['r'], c2: ['r'] }, assignments: { r: [{ ...mine, until: 9 }] } }],
      ['agent', { nonOwner: true, roles: { c1: ['r'], c2: ['r'] }, assignments: { r: [{ member: { kind: 'agent', resident: 'x' } }] } }],
      ['someone else', { nonOwner: true, roles: { c1: ['r'], c2: ['r'] }, assignments: { r: [{ member: { kind: 'human', principal: 'other' } }] } }],
      ['no roles', { nonOwner: true }],
    ]
    const listed: Record<string, number> = {}
    for (const [name, options] of cases) {
      const { controller } = fixture(options)
      listed[name] = (await controller.listCircles(signal())).length
    }
    expect(listed).toEqual({ visible: 2, ended: 0, agent: 0, 'someone else': 0, 'no roles': 0 })
  })

  it('accepts an account principal as an organization member', async () => {
    const { controller } = fixture({ principalKind: 'account' })
    expect(await controller.listCircles(signal())).toHaveLength(2)
  })

  it('refuses a member when the configured organization Space differs from the member Space', async () => {
    const { controller } = fixture({ config: { spaceId: 'other-space' } })
    await expect(controller.listCircles(signal())).rejects.toMatchObject({
      code: 'workforce/forbidden', details: { reason: 'organization access is unavailable for this Space member' },
    })
  })

  it('refuses a requisition naming a circle that is not available to the member', async () => {
    const { controller, workforce } = fixture()
    await expect(controller.createRequisition(draft({ circleId: 'c2' }), signal()))
      .rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'circle-not-found' } })
    expect(workforce.draftRequisition).not.toHaveBeenCalled()
  })

  it('names the circle by id when it disappears after the draft was created', async () => {
    const { controller, workforce } = fixture()
    workforce.draftRequisition.mockResolvedValueOnce(requisition('rq-new', { circleId: CircleId('gone') }))
    expect(await controller.createRequisition(draft(), signal())).toMatchObject({ circleId: 'gone', circleName: 'gone' })
  })
})

describe('residents and archive', () => {
  const reviews = [
    { kind: 'review', seq: 2, period: '2026-W44', outcome: 'meets', at: 1 },
    { kind: 'review', seq: 3, period: '2026-W45', outcome: 'below', at: 2, note: 'slow' },
    { kind: 'transition', seq: 4, from: 'active', to: 'improvement', at: 3, by: { kind: 'system' } },
    { kind: 'review', seq: 5, period: '2026-W46', outcome: 'below', at: 4 },
  ]

  it('shows lifecycle details, scorecard streak, improvement, and pending offboarding', async () => {
    const { controller, inbox } = fixture({
      records: [
        record('r1', {
          state: 'improvement', since: 7, expiresAt: 70, kind: 'temporary',
          probation: { passRate: 0.8, evaluated: 5, passed: true, threshold: 0.75, note: 'fine' } as never,
          improvement: { targets: ['faster'], startedAt: 8 }, history: reviews as never,
        }),
        record('r2', { state: 'probation', probation: { passRate: 0.5, evaluated: 2, passed: false, threshold: 0.75 } as never }),
        record('r3', { state: 'archived' }),
        record('r4'),
        record('r5'),
      ],
      residents: [resident('r1'), resident('r2'), resident('r3'), resident('r4', { spaceId: 'other' }), resident('r5')],
      deniedPersona: ['r5'],
      proposals: [
        proposal('p1', 'r1', { state: 'pending' }),
        proposal('p-done', 'r2', { state: 'executed' }),
        proposal('p-mismatch', 'r2', { inboxItemId: 'elsewhere' }),
      ],
      items: [
        item('inbox-p1', { basis: { trigger: 'workforce:offboarding:p1' }, state: 'approved' }),
        item('inbox-p-done', { basis: { trigger: 'workforce:offboarding:p-done' } }),
        item('inbox-p-mismatch', { basis: { trigger: 'workforce:offboarding:p-mismatch' } }),
        item('inbox-ghost', { basis: { trigger: 'workforce:offboarding:ghost' } }),
        item('inbox-other', { basis: { trigger: 'something else' } }),
        item('inbox-none'),
      ],
    })
    const rows = await controller.listResidents(signal())
    expect(inbox.list).toHaveBeenCalledWith(ME, undefined, { limit: 500, states: ['open', 'approved'] })
    expect(rows.map(row => row.residentId)).toEqual(['r1', 'r2'])
    expect(rows[0]).toMatchObject({
      name: 'Resident r1', circleName: 'Circle One', state: 'improvement', kind: 'temporary', since: 7, expiresAt: 70,
      probation: { passRate: 0.8, evaluated: 5, passed: true, threshold: 0.75, note: 'fine' },
      improvement: { targets: ['faster'], startedAt: 8 },
      scorecard: { consecutiveBelow: 2, periods: [
        { period: '2026-W44', outcome: 'meets', at: 1 },
        { period: '2026-W45', outcome: 'below', at: 2, note: 'slow' },
        { period: '2026-W46', outcome: 'below', at: 4 },
      ] },
      offboarding: { id: 'p1', type: 'offboarding', state: 'approved', inboxItemId: 'inbox-p1', detail: 'why p1', canDecide: true },
    })
    expect(rows[1]).toMatchObject({ scorecard: { periods: [], consecutiveBelow: 0 } })
    expect(rows[1]).not.toHaveProperty('offboarding')
    expect(rows[1]).not.toHaveProperty('improvement')
    expect(rows[1]?.probation).not.toHaveProperty('note')
  })

  it('reports an open proposal as open', async () => {
    const { controller } = fixture({
      records: [record('r1')], residents: [resident('r1')], proposals: [proposal('p1', 'r1')],
      items: [item('inbox-p1', { basis: { trigger: 'workforce:offboarding:p1' } })],
    })
    expect((await controller.listResidents(signal()))[0]?.offboarding).toMatchObject({ state: 'open' })
  })

  it('lets an unexpected persona-page failure propagate', async () => {
    const { controller } = fixture({ records: [record('r1')], residents: [resident('r1')], brokenPersona: true })
    await expect(controller.listResidents(signal())).rejects.toThrow('registry offline')
  })

  it('lists archived residents with their archive date and pending rehire', async () => {
    const { controller } = fixture({
      records: [
        record('r1', { state: 'archived', since: 9, history: [
          { kind: 'transition', seq: 1, from: 'active', to: 'offboarding', at: 20, by: { kind: 'system' } },
          { kind: 'transition', seq: 2, from: 'offboarding', to: 'archived', at: 30, by: { kind: 'system' } },
          { kind: 'review', seq: 3, period: 'x', outcome: 'meets', at: 31 },
        ] as never }),
        record('r2', { state: 'archived', since: 9 }),
        record('r3', { state: 'archived' }),
        record('r4'),
      ],
      residents: [resident('r1'), resident('r2'), resident('r4')],
      proposals: [proposal('rh', 'r1', { type: 'rehire' }), proposal('off', 'r2')],
      items: [
        item('inbox-rh', { basis: { trigger: 'workforce:rehire:rh' } }),
        item('inbox-off', { basis: { trigger: 'workforce:offboarding:off' } }),
      ],
    })
    const rows = await controller.listArchived(signal())
    expect(rows).toEqual([
      {
        residentId: 'r1', name: 'Resident r1', role: 'Analyst', circleName: 'Circle One', archivedAt: 30,
        rehire: { id: 'rh', type: 'rehire', inboxItemId: 'inbox-rh', detail: 'why rh', state: 'open', canDecide: true },
      },
      { residentId: 'r2', name: 'Resident r2', role: 'Analyst', circleName: 'Circle One', archivedAt: 9 },
    ])
  })
})

describe('offboarding', () => {
  const base = { records: [record('r1')], residents: [resident('r1')] }

  it('previews handoff, export, and revocations without changing anything', async () => {
    const { controller, workforce } = fixture({
      ...base,
      coordinator: { kind: 'agent', resident: 'coord' },
      residents: [resident('r1'), resident('coord', { name: 'Coordinator' })],
    })
    const preview = await controller.previewOffboarding({ residentId: 'r1' }, signal())
    expect(preview).toEqual({
      residentId: 'r1', name: 'Resident r1', handoff: { name: 'Coordinator', kind: 'agent' },
      knowledgeExport: { title: 'Resident r1', accountabilities: ['Triage', 'Report'], duties: 2, kpis: ['accuracy', 'speed'] },
      revocations: {
        scopes: [{ kind: 'space-page', id: 'page-1', access: 'write' }], duties: 2,
        budget: { dailyTokenLimit: 100, dailyCostLimitUsd: 5 },
      },
    })
    expect(workforce.proposeOffboarding).not.toHaveBeenCalled()
  })

  it('previews a resident whose charter sets no budget limits', async () => {
    const bare = resident('r1')
    const none = { ...bare, charter: { ...bare.charter, budget: {} } } as ResidentView
    const { controller } = fixture({ records: [record('r1')], residents: [none] })
    expect((await controller.previewOffboarding({ residentId: 'r1' }, signal())).revocations.budget).toEqual({})
  })

  it('names a human coordinator and reports no target when the resident coordinates itself', async () => {
    const human = fixture({ ...base, coordinator: { kind: 'human', principal: OWNER } })
    expect((await human.controller.previewOffboarding({ residentId: 'r1' }, signal())).handoff).toEqual({ name: 'Owner', kind: 'human' })
    const self = fixture({ ...base, coordinator: { kind: 'agent', resident: 'r1' } })
    expect((await self.controller.previewOffboarding({ residentId: 'r1' }, signal())).handoff).toEqual({})
  })

  it('reports no target for a circle without a coordinator and propagates other failures', async () => {
    const none = fixture({ ...base, coordinatorError: new OrgCircleNotFound(CircleId('c1')) })
    expect((await none.controller.previewOffboarding({ residentId: 'r1' }, signal())).handoff).toEqual({})
    const broken = fixture({ ...base, coordinatorError: new Error('db') })
    await expect(broken.controller.previewOffboarding({ residentId: 'r1' }, signal())).rejects.toThrow('db')
  })

  it('refuses a preview for a resident that cannot be offboarded or is not visible', async () => {
    const dormantOnly = fixture({ records: [record('r1', { state: 'probation' })], residents: [resident('r1')] })
    await expect(dormantOnly.controller.previewOffboarding({ residentId: 'r1' }, signal()))
      .rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'illegal-transition' } })
    const foreign = fixture({ records: [record('r1')], residents: [resident('r1', { spaceId: 'other' })] })
    await expect(foreign.controller.previewOffboarding({ residentId: 'r1' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'record-not-found' } })
    const unknown = fixture({ residents: [resident('r1')] })
    await expect(unknown.controller.previewOffboarding({ residentId: 'r1' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'record-not-found' } })
    await expect(unknown.controller.previewOffboarding({ residentId: '' }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
  })

  it('proposes offboarding as the member', async () => {
    const { controller, workforce } = fixture(base)
    const view = await controller.startOffboarding({ residentId: 'r1', reason: 'role-removed', detail: ' gone ' }, signal())
    expect(workforce.proposeOffboarding).toHaveBeenCalledWith('r1', { kind: 'role-removed', detail: ' gone ' }, { kind: 'human', principal: ME })
    expect(view).toEqual({ id: 'prop-new', type: 'offboarding', inboxItemId: 'inbox-prop-new', detail: 'why prop-new', state: 'open', canDecide: true })
  })

  it('rejects a blank offboarding detail and reports service refusals', async () => {
    const { controller, workforce } = fixture(base)
    await expect(controller.startOffboarding({ residentId: 'r1', reason: 'other', detail: ' ' }, signal()))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    workforce.proposeOffboarding.mockRejectedValue(new OffboardingIncomplete(ResidentId('r1'), 'step', new Error('x')))
    await expect(controller.startOffboarding({ residentId: 'r1', reason: 'other', detail: 'd' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'offboarding-incomplete' } })
  })

  it('shows an executed offboarding as resumable without proposal decision buttons', async () => {
    const { controller } = fixture({
      records: [record('r1', { state: 'offboarding' })], residents: [resident('r1')],
      proposals: [proposal('p1', 'r1', { state: 'executed' })],
      items: [item('inbox-p1', { basis: { trigger: 'workforce:offboarding:p1' }, state: 'approved' })],
    })
    expect((await controller.listResidents(signal()))[0]).toMatchObject({
      state: 'offboarding', offboarding: { id: 'p1', state: 'approved', canDecide: false },
    })
  })

  it('resumes only for a member holding an approved offboarding request for that resident', async () => {
    const allowed = fixture({
      ...base, records: [record('r1', { state: 'offboarding' })], proposals: [proposal('p1', 'r1', { state: 'executed' })],
      items: [item('inbox-p1', { basis: { trigger: 'workforce:offboarding:p1' }, state: 'approved' })],
    })
    expect(await allowed.controller.resumeOffboarding({ residentId: 'r1' }, signal())).toEqual({ result: 'executed', state: 'archived' })
    expect(allowed.workforce.resumeOffboarding).toHaveBeenCalledWith('r1')
    const open = fixture({
      ...base, proposals: [proposal('p1', 'r1')],
      items: [item('inbox-p1', { basis: { trigger: 'workforce:offboarding:p1' }, state: 'open' })],
    })
    await expect(open.controller.resumeOffboarding({ residentId: 'r1' }, signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
    const rehire = fixture({
      ...base, proposals: [proposal('p1', 'r1', { type: 'rehire' }), proposal('p2', 'r2')],
      items: [
        item('inbox-p1', { basis: { trigger: 'workforce:rehire:p1' }, state: 'approved' }),
        item('inbox-p2', { basis: { trigger: 'workforce:offboarding:p2' }, state: 'approved' }),
      ],
    })
    await expect(rehire.controller.resumeOffboarding({ residentId: 'r1' }, signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
    expect(rehire.workforce.resumeOffboarding).not.toHaveBeenCalled()
  })
})

describe('rehire and proposal decisions', () => {
  const archived = { records: [record('r1', { state: 'archived' })], residents: [resident('r1')] }

  it('proposes a rehire as the member', async () => {
    const { controller, workforce } = fixture(archived)
    const view = await controller.proposeRehire({ residentId: 'r1', detail: 'back' }, signal())
    expect(workforce.proposeRehire).toHaveBeenCalledWith('r1', 'back', { kind: 'human', principal: ME })
    expect(view).toMatchObject({ id: 'prop-re', type: 'rehire', state: 'open' })
    await expect(controller.proposeRehire({ residentId: 'r1', detail: '' }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
  })

  it('approves an open offboarding request in the inbox, then executes it', async () => {
    const { controller, inbox, workforce } = fixture({
      ...archived, records: [record('r1')], proposals: [proposal('p1', 'r1')], items: [item('inbox-p1')],
    })
    const outcome = await controller.decideProposal({ proposalId: 'p1', decision: 'approved', note: 'go' }, signal())
    expect(outcome).toEqual({ result: 'executed', state: 'archived' })
    expect(inbox.decide).toHaveBeenCalledWith('inbox-p1', 'approved', { kind: 'human', principal: ME }, 'go')
    const [id, approval] = workforce.offboard.mock.calls[0] as [string, { kind: string; principal: string; requestId: string; at: Date }]
    expect(id).toBe('p1')
    expect(approval).toMatchObject({ kind: 'human', principal: ME, requestId: 'inbox-p1' })
    expect(approval.at).toBeInstanceOf(Date)
  })

  it('adopts an approval already recorded in the inbox without deciding twice', async () => {
    const { controller, inbox, workforce } = fixture({
      ...archived, proposals: [proposal('p1', 'r1', { type: 'rehire' })], items: [item('inbox-p1', { state: 'approved' })],
    })
    expect(await controller.decideProposal({ proposalId: 'p1', decision: 'approved' }, signal())).toEqual({ result: 'executed', state: 'assembly' })
    expect(inbox.decide).not.toHaveBeenCalled()
    expect(workforce.rehire).toHaveBeenCalledWith('r1', expect.objectContaining({ requestId: 'inbox-p1' }))
  })

  it.each(['approved', 'rejected'] as const)('dismisses a pending proposal with a closed %s inbox item', async (state) => {
    const { controller, inbox, workforce } = fixture({
      ...archived, proposals: [proposal('p1', 'r1', { type: 'rehire' })], items: [item('inbox-p1', { state })],
    })
    await expect(controller.decideProposal({ proposalId: 'p1', decision: 'rejected' }, signal()))
      .resolves.toEqual({ result: 'rejected', state: 'archived' })
    expect(inbox.decide).not.toHaveBeenCalled()
    expect(workforce.rejectProposal).toHaveBeenCalledWith('p1', { kind: 'human', principal: ME })
  })

  it.each([
    { type: 'offboarding', state: 'active', recordSeq: 1 },
    { type: 'offboarding', state: 'archived', recordSeq: 0 },
    { type: 'rehire', state: 'active', recordSeq: 0 },
    { type: 'rehire', state: 'archived', recordSeq: 1 },
  ] as const)('leaves stale $type approval open for dismissal ($state, $recordSeq)', async ({ type, state, recordSeq }) => {
    const { controller, inbox, workforce } = fixture({
      records: [record('r1', { state })], residents: [resident('r1')],
      proposals: [proposal('p1', 'r1', { type, recordSeq })], items: [item('inbox-p1')],
    })
    await expect(controller.decideProposal({ proposalId: 'p1', decision: 'approved' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'stale-approval' } })
    expect(inbox.decide).not.toHaveBeenCalled()
    expect(workforce.offboard).not.toHaveBeenCalled()
    expect(workforce.rehire).not.toHaveBeenCalled()
    await controller.decideProposal({ proposalId: 'p1', decision: 'rejected' }, signal())
    expect(workforce.rejectProposal).toHaveBeenCalled()
  })

  it('retries an executed offboarding without closing the inbox again', async () => {
    const { controller, inbox, workforce } = fixture({
      records: [record('r1', { state: 'offboarding' })], residents: [resident('r1')],
      proposals: [proposal('p1', 'r1', { state: 'executed' })], items: [item('inbox-p1', { state: 'approved' })],
    })
    await controller.decideProposal({ proposalId: 'p1', decision: 'approved' }, signal())
    expect(workforce.offboard).toHaveBeenCalled()
    expect(inbox.decide).not.toHaveBeenCalled()
  })

  it('records a rejection in the inbox without executing', async () => {
    const { controller, inbox, workforce } = fixture({ ...archived, proposals: [proposal('p1', 'r1', { type: 'rehire' })], items: [item('inbox-p1')] })
    expect(await controller.decideProposal({ proposalId: 'p1', decision: 'rejected' }, signal())).toEqual({ result: 'rejected', state: 'archived' })
    expect(inbox.decide).toHaveBeenCalledWith('inbox-p1', 'rejected', { kind: 'human', principal: ME }, undefined)
    expect(workforce.rehire).not.toHaveBeenCalled()
    expect(workforce.rejectProposal).toHaveBeenCalledWith('p1', { kind: 'human', principal: ME })
  })

  it('reports inbox refusals and workforce refusals as typed failures', async () => {
    const { controller, inbox, workforce } = fixture({ ...archived, records: [record('r1')], proposals: [proposal('p1', 'r1')], items: [item('inbox-p1')] })
    inbox.decide.mockRejectedValueOnce(new InboxItemNotOpen(InboxItemId('inbox-p1'), 'approved'))
    await expect(controller.decideProposal({ proposalId: 'p1', decision: 'rejected' }, signal()))
      .rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'inbox-item-not-open' } })
    inbox.decide.mockRejectedValueOnce(new InboxDecisionForbidden(InboxItemId('inbox-p1')))
    await expect(controller.decideProposal({ proposalId: 'p1', decision: 'approved' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'inbox-decision-forbidden' } })
    workforce.offboard.mockRejectedValueOnce(new StaleApproval('changed'))
    await expect(controller.decideProposal({ proposalId: 'p1', decision: 'approved' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'stale-approval' } })
  })

  it('refuses an unknown proposal, one addressed to someone else, and a missing inbox item', async () => {
    const { controller, inbox } = fixture({
      ...archived, records: [record('r1')],
      proposals: [proposal('p1', 'r1'), proposal('p2', 'r1', { inboxItemId: 'inbox-missing' })],
      items: [item('inbox-p1', { to: ['someone'] })],
    })
    await expect(controller.decideProposal({ proposalId: 'zzz', decision: 'approved' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'proposal-not-found' } })
    await expect(controller.decideProposal({ proposalId: 'p1', decision: 'approved' }, signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
    await expect(controller.decideProposal({ proposalId: 'p2', decision: 'approved' }, signal())).rejects.toMatchObject({ code: 'workforce/forbidden' })
    expect(inbox.decide).not.toHaveBeenCalled()
  })

  it('refuses a proposal about a resident the member cannot see', async () => {
    const { controller } = fixture({
      records: [record('r1')], residents: [resident('r1', { spaceId: 'other' })], proposals: [proposal('p1', 'r1')], items: [item('inbox-p1')],
    })
    await expect(controller.decideProposal({ proposalId: 'p1', decision: 'approved' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'record-not-found' } })
  })

  it.each([
    [{ proposalId: '', decision: 'approved' }],
    [{ proposalId: 'p', decision: 'nah' }],
    [{ proposalId: 'p', decision: 'approved', note: '' }],
  ])('rejects the malformed proposal decision %j', async (request) => {
    const { controller } = fixture()
    await expect(controller.decideProposal(request as never, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
  })
})

describe('native offboarding approval', () => {
  it('opens the bound Session once and projects only the recipient’s current proposal', async () => {
    const approval = proposal('offboard', 'r1')
    const inboxItem = item(approval.inboxItemId)
    const { ctx, controller, workforce, inbox } = fixture({
      proposals: [approval], items: [inboxItem], records: [record('r1')], residents: [resident('r1')],
    })
    const sessionId = 'd1ea1d14-a17f-4ed3-bf27-471f7cfee3c3'
    let created = false
    const create = vi.fn(async () => { created = true; return { sessionId } })
    ctx.provide('sessionController', { create } as never)
    ctx.provide('sessionPersistence', { stat: async () => created ? {} : undefined } as never)
    ctx.provide('agents', { get: () => undefined } as never)
    let bound = approval
    Object.assign(workforce, {
      proposalSession: vi.fn(async () => sessionId),
      proposalForSession: vi.fn((session: string, principal: string) =>
        session === sessionId && principal === ME ? bound : undefined),
    })
    const expected = { sessionId }
    await expect(Promise.all([
      controller.openOffboardingApproval({ proposalId: approval.id }, signal()),
      controller.openOffboardingApproval({ proposalId: approval.id }, signal()),
    ])).resolves.toEqual([expected, expected])
    expect(create).toHaveBeenCalledTimes(1)
    await expect(controller.getOffboardingApproval({ sessionId }, signal())).resolves.toMatchObject({
      proposalId: approval.id, state: 'open', pending: true,
    })
    bound = proposal('offboard', 'r1', { state: 'executed' })
    inbox.get.mockReturnValue(item(approval.inboxItemId, { state: 'approved' }))
    workforce.record.mockReturnValue(record('r1', { state: 'offboarding', history: [{
      kind: 'transition', seq: 1, from: 'active', to: 'offboarding', at: 3,
      by: { kind: 'human', principal: ME }, approvalRequestId: approval.inboxItemId,
    }] }))
    await expect(controller.getOffboardingApproval({ sessionId }, signal())).resolves.toMatchObject({ state: 'approved', pending: true })
    workforce.record.mockReturnValue(record('r1', { state: 'archived' }))
    await expect(controller.getOffboardingApproval({ sessionId }, signal())).resolves.toMatchObject({ state: 'approved', pending: false })
    await expect(controller.getOffboardingApproval({ sessionId: 'unbound' }, signal())).resolves.toBeNull()
    inbox.get.mockReturnValue(undefined)
    await expect(controller.getOffboardingApproval({ sessionId }, signal())).resolves.toBeNull()
    await expect(controller.openOffboardingApproval({ proposalId: approval.id }, signal()))
      .rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'proposal-not-found' } })
  })
})

describe('Members & Agents directory', () => {
  it('projects active people and visible agents with circle membership and capability counts', async () => {
    const agent = resident('r1')
    const capabilities = { model: 'provider/model', systemPrompt: 'private prompt', skills: ['one'], mcpServers: [], plugins: ['p'] }
    const { controller } = fixture({
      records: [record('r1'), record('hidden'), record('retired', { state: 'archived' })],
      residents: [{ ...agent, charter: { ...agent.charter, capabilities } }, resident('hidden'), resident('retired')],
      deniedPersona: ['hidden'],
      roles: { c1: ['operator'] },
      assignments: { operator: [{ member: { kind: 'human', principal: ME } }] },
    })
    expect(await controller.listMembers(signal())).toEqual([
      expect.objectContaining({
        id: ME, kind: 'human', circles: [{ id: 'c1', name: 'Circle One' }],
        assignments: [{ roleId: 'operator', role: 'operator', circle: 'Circle One' }],
      }),
      expect.objectContaining({
        id: 'r1', kind: 'resident', circles: [{ id: 'c1', name: 'Circle One' }],
        capabilities: { model: 'provider/model', skills: 1, mcpServers: 0, plugins: 1 },
      }),
    ])
  })
})

describe('a charter without a role', () => {
  it('lists the resident with an empty role', async () => {
    const base = resident('r1')
    const { role: _role, ...charter } = base.charter
    const { controller } = fixture({ records: [record('r1')], residents: [{ ...base, charter }] })
    expect(await controller.listMembers(signal())).toContainEqual(expect.objectContaining({ id: 'r1', role: '' }))
  })
})

describe('reviseRequisition, completeProbation, and startImprovement', () => {
  it('revises a visible requisition and rejects hidden or missing circles', async () => {
    const { controller, workforce } = fixture({ requisitions: [requisition('rq-1')], items: [item('inbox-rq-1')] })
    const revised = await controller.reviseRequisition({ requisitionId: 'rq-1', draft: draft({ role: 'Senior Analyst' }) }, signal())
    expect(revised).toMatchObject({ id: 'rq-1', role: 'Senior Analyst', revision: 2 })
    expect(workforce.reviseRequisition).toHaveBeenCalled()
    await expect(controller.reviseRequisition({ requisitionId: 'missing', draft: draft() }, signal()))
      .rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'requisition-not-found' } })
    await expect(controller.reviseRequisition({ requisitionId: 'rq-1', draft: draft({ circleId: 'missing-circle' }) }, signal()))
      .rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'circle-not-found' } })
  })

  it('settles probation and starts improvement for visible residents', async () => {
    const { controller, workforce } = fixture({
      records: [record('r1', { state: 'probation' })],
      residents: [resident('r1')],
    })
    const passed = await controller.completeProbation({
      residentId: 'r1', result: { evaluated: 10, passRate: 0.9, safetyPassed: true },
    }, signal())
    expect(passed).toMatchObject({ residentId: 'r1', state: 'active' })
    await expect(controller.completeProbation({
      residentId: 'missing', result: { evaluated: 10, passRate: 0.9, safetyPassed: true },
    }, signal())).rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'record-not-found' } })

    const request = { residentId: 'r1', targets: ['Raise accuracy'] }
    await expect(controller.startImprovement(request, signal())).resolves.toMatchObject({
      residentId: 'r1', state: 'probation', improvement: { targets: request.targets },
    })
    expect(workforce.startProbationImprovement).toHaveBeenCalled()
    workforce.record.mockReturnValue(record('r1', { state: 'active' }))
    await expect(controller.startImprovement(request, signal())).resolves.toMatchObject({ residentId: 'r1', state: 'improvement' })
    expect(workforce.startImprovement).toHaveBeenCalled()
    await expect(controller.startImprovement({ residentId: 'r1', targets: ['  '] }, signal()))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(controller.startImprovement({ residentId: 'missing', targets: ['Raise accuracy'] }, signal()))
      .rejects.toMatchObject({ code: 'workforce/refused', details: { reason: 'record-not-found' } })
  })

  it('keeps a saved pass in probation while its runtime is pending and retries the recorded evaluation', async () => {
    const result = { evaluated: 10, passRate: 0.9, safetyPassed: true }
    const probation = { ...result, passed: true, threshold: 0.8, note: 'Recorded suite evidence' }
    const runtime = { ...resident('r1'), state: 'probation' as const }
    const { controller, workforce } = fixture({
      records: [record('r1', { state: 'active', probation })],
      residents: [runtime],
    })
    expect(await controller.listResidents(signal())).toEqual([
      expect.objectContaining({ residentId: 'r1', state: 'probation', probation }),
    ])
    expect(await controller.listMembers(signal())).toContainEqual(
      expect.objectContaining({ residentId: 'r1', state: 'probation' }),
    )
    await controller.completeProbation({ residentId: 'r1', result }, signal())
    expect(workforce.completeProbation).toHaveBeenCalledWith('r1', { ...result, note: probation.note })
  })
})
