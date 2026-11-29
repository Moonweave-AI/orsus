/** Host tests for the organization-chart controller: authorization and circle assembly. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Assignment, Circle, MemberRef, NewCircle, NewRole, Role } from '@moonweaveai/dsh-experimental-org'
import {
  CircleId, OrgAssignmentInvalid, OrgCircleChangeRefused, OrgCircleNotFound, OrgInvalid, OrgRoleNotFound, RoleId,
} from '@moonweaveai/dsh-experimental-org'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import * as plugin from '../src/index.ts'
import { Config, OrgChartController, type OrgChartControllerConfig } from '../src/chart/controller.ts'
import OrgChartControllerDefault from '../src/chart/controller.ts'

vi.mock('@moonweaveai/dsh-experimental-space-peer-auth', () => ({ verifiedSpaceMember: vi.fn() }))

const SPACE = 'space-1'
const ME = 'principal-me'
const roots: Context[] = []

beforeEach(() => {
  vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
})

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.mocked(peerAuth.verifiedSpaceMember).mockReset()
})

function circle(id: string, patch: Partial<Circle> = {}): Circle {
  return {
    id: CircleId(id), name: `Circle ${id}`, purpose: `Purpose ${id}`, domains: ['ops'],
    coordinatorRole: RoleId(`coord-${id}`), ...patch,
  }
}

function role(id: string, circleId: string, name = `Role ${id}`): Role {
  return { id: RoleId(id), circleId: CircleId(circleId), name, purpose: `Purpose ${id}`, accountabilities: [] }
}

function resident(id: string, patch: {
  state?: ResidentView['state']
  spaceId?: string
  budget?: ResidentView['charter']['budget']
  autonomy?: ResidentView['charter']['autonomy']
  name?: string
} = {}): ResidentView {
  return {
    id, name: patch.name ?? `Resident ${id}`, state: patch.state ?? 'active', charterRevision: 1, createdAt: 0,
    charter: {
      residentId: ResidentId(id), revision: 1, role: { title: 'Analyst' }, purpose: '', domains: [], accountabilities: [],
      duties: [], autonomy: patch.autonomy ?? { read: 2, task: 3 }, budget: patch.budget ?? {}, scopes: [],
      escalation: [], quietHours: [], presetId: 'p',
      personaPage: { spaceId: patch.spaceId ?? SPACE, pageId: `persona-${id}` }, kpis: [],
    },
  } as never
}

interface Options {
  readonly circles?: readonly Circle[]
  readonly authorizeCircleWrite?: () => Promise<void>
  readonly awaitRoleWrite?: () => Promise<void>
  readonly roles?: readonly Role[]
  readonly assignments?: Readonly<Record<string, readonly { member: { kind: 'agent'; resident: string } | { kind: 'human'; principal: string }; until?: number }[]>>
  readonly residents?: readonly ResidentView[]
  readonly config?: OrgChartControllerConfig
  readonly invocation?: object | undefined
  readonly deniedPersona?: readonly string[]
  readonly missingPersona?: readonly string[]
  readonly brokenPersona?: boolean
  readonly owner?: string
  readonly principals?: Readonly<Record<string, string>>
  readonly accountPrincipals?: readonly string[]
  readonly anyOwner?: boolean
}

function fixture(options: Options = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const invocation = 'invocation' in options ? options.invocation : { peer: {} }
  ctx.root.accessor('invocation', { get: () => invocation })
  const circles = options.circles ?? []
  const roles = options.roles ?? []
  const createCircle = vi.fn(async (input: NewCircle, authorize?: () => void) => {
    await options.authorizeCircleWrite?.()
    authorize?.()
    return circle('created-circle', input)
  })
  const writeRole = async <T>(authorize: (() => void) | undefined, value: T): Promise<T> => {
    await options.awaitRoleWrite?.()
    authorize?.()
    return value
  }
  const createRole = vi.fn((input: NewRole, authorize?: () => void) =>
    writeRole(authorize, role('created-role', input.circleId, input.name)))
  const updateRole = vi.fn(async (id: RoleId) => role(id, 'c1'))
  const updateCircle = vi.fn(async (id: CircleId) => circle(id))
  const assign = vi.fn((roleId: RoleId, member: MemberRef, authorize?: () => void): Promise<Assignment> =>
    writeRole(authorize, { roleId, member, since: 100 }))
  const endAssignment = vi.fn((roleId: RoleId, authorize?: () => void): Promise<Assignment> =>
    writeRole(authorize, { roleId, member: { kind: 'human', principal: ME }, since: 10, until: 200 }))
  const handoffAssignment = vi.fn((expected: Assignment, member: MemberRef, authorize?: () => void): Promise<Assignment> =>
    writeRole(authorize, { roleId: expected.roleId, member, since: 300 }))
  const org = { createCircle, updateCircle, createRole, updateRole, assign, endAssignment, handoffAssignment }
  ctx.provide('org', {
    ...org,
    circles: () => circles,
    isOwner: (principal: string) => options.anyOwner === true || principal === (options.owner ?? ME),
    circle: (id: string) => circles.find(row => row.id === id),
    role: (id: string) => roles.find(row => row.id === id),
    roles: (circleId: string) => roles.filter(row => row.circleId === circleId),
    assignments: (roleId: string) => (options.assignments?.[roleId] ?? []).map(row => ({
      roleId, member: row.member, since: 1, ...row.until === undefined ? {} : { until: row.until },
    })),
  } as never)
  const residents = options.residents ?? []
  ctx.provide('residents', {
    get: (id: string) => residents.find(candidate => candidate.id === id),
    list: () => residents,
  } as never)
  const assertPageAction = vi.fn((pageId: string) => {
    if (options.brokenPersona === true) throw new Error('registry offline')
    if (options.deniedPersona?.some(id => pageId === `persona-${id}`) === true) throw new SpaceStateError('page/forbidden', 'denied')
    if (options.missingPersona?.some(id => pageId === `persona-${id}`) === true) throw new SpaceStateError('page/not-found', 'missing')
  })
  ctx.provide('spaceRegistry', {
    assertPageAction,
    listMembers: () => [ME, 'ghost', ...Object.keys(options.principals ?? {})].map(principalId => ({ principalId, status: 'active' })),
    getPrincipal: (id: string) => id === ME || id === 'ghost' || options.principals?.[id] !== undefined
      ? { id, kind: options.accountPrincipals?.includes(id) === true ? 'account' : 'local-user', displayName: options.principals?.[id] }
      : undefined,
  } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  const config = Config({ spaceId: SPACE, ...options.config }) as OrgChartControllerConfig
  const controller = new OrgChartController(ctx, config)
  return { controller, ctx, org, assertPageAction, createCircle }
}

const signal = () => new AbortController().signal

describe('circle creation authority', () => {
  const draft = { name: ' Support ', responsibility: ' Help customers ', parentId: 'product' }

  it('normalizes an owner draft and returns the stored identity', async () => {
    const { controller, createCircle } = fixture()
    await expect(controller.createCircle(draft, signal())).resolves.toEqual({ id: 'created-circle' })
    expect(createCircle).toHaveBeenCalledWith({ name: 'Support', purpose: 'Help customers', domains: [], parent: 'product' },
      expect.any(Function), { actorId: ME })
  })

  it('refuses a blank responsibility, unauthorized members, and the wrong Space', async () => {
    const bound = fixture()
    await expect(bound.controller.createCircle({ ...draft, responsibility: ' ' }, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-circle' })
    const nonOwner = fixture({ owner: 'someone-else' })
    await expect(nonOwner.controller.createCircle(draft, signal())).rejects.toMatchObject({ code: 'org-chart/forbidden' })
    const otherSpace = fixture({ config: { spaceId: 'another-space' } })
    await expect(otherSpace.controller.createCircle(draft, signal())).rejects.toMatchObject({ code: 'org-chart/forbidden' })
    for (const row of [bound, nonOwner, otherSpace]) expect(row.createCircle).not.toHaveBeenCalled()
  })

  it('rechecks the calling identity before committing a queued write', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { controller } = fixture({ authorizeCircleWrite: () => gate.promise })
    const queued = controller.createCircle(draft, signal())
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    gate.resolve(undefined)
    await expect(queued).rejects.toMatchObject({ code: 'org-chart/unauthenticated' })
  })

  it('cancels a queued write when its calling lease is aborted', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { controller } = fixture({ authorizeCircleWrite: () => gate.promise })
    const request = new AbortController()
    const queued = controller.createCircle(draft, request.signal)
    request.abort()
    gate.resolve(undefined)
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('authorization', () => {
  it('refuses a call outside a Remote invocation', async () => {
    const { controller } = fixture({ invocation: undefined })
    await expect(controller.getChart(signal())).rejects.toMatchObject({ code: 'org-chart/unauthenticated' })
  })

  it('refuses a Peer without a verified Space member', async () => {
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    const { controller } = fixture()
    const failure = await controller.getChart(signal()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RemoteError)
    expect(failure).toMatchObject({ code: 'org-chart/unauthenticated', details: { reason: 'authenticated Space member peer is required' } })
  })

  it('denies an unconfigured Space and a different Space', async () => {
    const noBinding = fixture({ config: { spaceId: null } })
    const wrongBinding = fixture({ config: { spaceId: 'other-space' } })
    for (const { controller } of [noBinding, wrongBinding]) {
      await expect(controller.getChart(signal())).rejects.toMatchObject({ code: 'org-chart/forbidden' })
    }
  })

  it('lets a member other than the owner read the chart without editing, and refuses every owner-only call', async () => {
    const { controller } = fixture({ owner: 'another-human', circles: [circle('c1')] })
    expect(await controller.getChart(signal())).toMatchObject({ canEdit: false, circles: [{ id: 'c1' }] })
    const refused = { code: 'org-chart/forbidden' }
    await expect(controller.createCircle({ name: 'N', responsibility: 'R' }, signal())).rejects.toMatchObject(refused)
    await expect(controller.listAssignmentCandidates(signal())).rejects.toMatchObject(refused)
    await expect(controller.setCoordinator({ circleId: 'c1' }, signal())).rejects.toMatchObject(refused)
  })

  it('stops for an aborted request', async () => {
    const { controller } = fixture()
    const aborted = new AbortController()
    aborted.abort()
    await expect(controller.getChart(aborted.signal)).rejects.toBeDefined()
  })
})

describe('organization structure', () => {
  it('returns no teams when the registry is empty', async () => {
    const { controller } = fixture()
    expect(await controller.getChart(signal())).toEqual({ canEdit: true, circles: [] })
  })

  it('returns teams with responsibility, parent, vacant roles, and readable holders', async () => {
    const { controller } = fixture({
      circles: [circle('root'), circle('child', { parent: CircleId('root'), archivedAt: 5 })],
      roles: [role('lead', 'root', 'Lead'), role('bot', 'child', 'Bot'), role('empty', 'child', 'Open')],
      assignments: {
        lead: [{ member: { kind: 'human', principal: 'acct' } }],
        bot: [{ member: { kind: 'agent', resident: 'r1' } }],
        empty: [{ member: { kind: 'agent', resident: 'r1' }, until: 10 }],
      },
      residents: [resident('r1', { name: 'Analyst' })],
      principals: { acct: 'Account' },
      accountPrincipals: ['acct'],
    })
    expect(await controller.getChart(signal())).toEqual({ canEdit: true, circles: [
      { id: 'root', revision: 1, coordinatorRoleId: 'coord-root', name: 'Circle root', responsibility: 'Purpose root', roles: [
        { id: 'lead', name: 'Lead', responsibility: 'Purpose lead', filled: true,
          holder: { kind: 'human', id: 'acct', name: 'Account' } },
      ] },
      { id: 'child', revision: 1, coordinatorRoleId: 'coord-child', name: 'Circle child', responsibility: 'Purpose child', parentId: 'root', archivedAt: 5, roles: [
        { id: 'bot', name: 'Bot', responsibility: 'Purpose bot', filled: true,
          holder: { kind: 'agent', id: 'r1', name: 'Analyst' } },
        { id: 'empty', name: 'Open', responsibility: 'Purpose empty', filled: false },
      ] },
    ] })
  })

  it.each([
    { reason: 'archived', options: { residents: [resident('r1', { state: 'archived' })] } },
    { reason: 'missing', options: {} },
    { reason: 'in another Space', options: { residents: [resident('r1', { spaceId: 'other' })] } },
    { reason: 'unreadable', options: { residents: [resident('r1')], deniedPersona: ['r1'] } },
  ] satisfies { reason: string; options: Options }[])('keeps a role filled and withholds a $reason holder', async ({ options }) => {
    const { controller } = fixture({
      circles: [circle('c')], roles: [role('a', 'c')],
      assignments: { a: [{ member: { kind: 'agent', resident: 'r1' } }] }, ...options,
    })
    const [row] = (await controller.getChart(signal())).circles
    expect(row?.roles[0]?.filled).toBe(true)
    expect(row?.roles[0]?.holder).toBeUndefined()
  })

  it('rethrows a registry failure that is not a Space state error', async () => {
    const { controller } = fixture({
      circles: [circle('c')], roles: [role('a', 'c')],
      assignments: { a: [{ member: { kind: 'agent', resident: 'r1' } }] },
      residents: [resident('r1')], brokenPersona: true,
    })
    await expect(controller.getChart(signal())).rejects.toThrow('registry offline')
  })
})

describe('plugin export', () => {
  it('mounts the controller', async () => {
    const { ctx } = fixture()
    await ctx.plugin(plugin, plugin.Config({}))
    expect(OrgChartControllerDefault).toBe(OrgChartController)
    expect(plugin.name).toBe('client-ui-org')
    expect(plugin.inject).toEqual(['org', 'residents', 'verifiedSpaceMember', 'spaceRegistry'])
    expect(ctx.get('orgChart')).toBeInstanceOf(OrgChartController)
  })
})

describe('local organization binding', () => {
  it.each([
    { configured: null, bound: SPACE, allowed: true },
    { configured: SPACE, bound: SPACE, allowed: true },
    { configured: null, bound: undefined, allowed: false },
    { configured: SPACE, bound: undefined, allowed: false },
    { configured: SPACE, bound: 'second-space', allowed: false },
    { configured: 'second-space', bound: SPACE, allowed: false },
  ])('checks explicit Space $configured and local Space $bound', async ({ configured, bound, allowed }) => {
    const { ctx, controller } = fixture({ config: { spaceId: configured } })
    ctx.provide('localOrganizationSpace', {
      readOwner: () => bound === undefined ? undefined : { kind: 'space-member', spaceId: bound, principalId: ME } as never,
    })
    if (allowed) await expect(controller.getChart(signal())).resolves.toMatchObject({ circles: [] })
    else await expect(controller.getChart(signal())).rejects.toMatchObject({ code: 'org-chart/forbidden' })
  })
})

const roleWrites = [
  { name: 'createRole', run: (controller: OrgChartController) => controller.createRole(
    { circleId: 'c1', name: 'QA', responsibility: 'Own checks' }, signal()) },
  { name: 'assign', run: (controller: OrgChartController) => controller.assign(
    { roleId: 'ro-1', member: { kind: 'human', id: ME } }, signal()) },
  { name: 'endAssignment', run: (controller: OrgChartController) => controller.endAssignment({ roleId: 'ro-1' }, signal()) },
  { name: 'handoffAssignment', run: (controller: OrgChartController) => controller.handoffAssignment(
    { roleId: 'ro-1', to: { kind: 'human', id: ME } }, signal()) },
] as const

describe('role write authority', () => {
  it.each(roleWrites)('refuses $name for an ordinary member with a role assignment', async ({ name, run }) => {
    const { ctx, controller, org } = fixture({
      owner: 'organization-owner', assignments: { 'ro-1': [{ member: { kind: 'human', principal: ME } }] },
    })
    ctx.provide('localOrganizationSpace', {
      readOwner: () => ({ kind: 'space-member', spaceId: SPACE, principalId: 'organization-owner' } as never),
    })
    await expect(run(controller)).rejects.toMatchObject({ code: 'org-chart/forbidden' })
    expect(org[name]).not.toHaveBeenCalled()
  })

  it('refuses to update a global role for an ordinary member', async () => {
    const { controller, org } = fixture({ owner: 'organization-owner' })
    await expect(controller.updateRole({ roleId: 'ro-1', name: 'QA', responsibility: 'Own checks' }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/forbidden' })
    expect(org.updateRole).not.toHaveBeenCalled()
  })

  it('refuses a queued assignment when the proposed human leaves the Space', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { controller, ctx } = fixture({ awaitRoleWrite: () => gate.promise })
    const pending = controller.assign({ roleId: 'ro-1', member: { kind: 'human', id: 'ghost' } }, signal())
    const members = ctx.spaceRegistry.listMembers(SPACE).filter(member => member.principalId !== 'ghost')
    vi.spyOn(ctx.spaceRegistry, 'listMembers').mockReturnValue(members)
    gate.resolve(undefined)
    await expect(pending).rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
  })

  it.each(roleWrites)('rechecks the owner before $name mutates a queued write', async ({ name, run }) => {
    const gate = Promise.withResolvers<undefined>()
    const { controller, ctx, org } = fixture({
      config: { spaceId: null }, awaitRoleWrite: () => gate.promise,
      assignments: { 'ro-1': [{ member: { kind: 'human', principal: 'ghost' } }] },
    })
    let bound = true
    ctx.provide('localOrganizationSpace', {
      readOwner: () => bound ? { kind: 'space-member', spaceId: SPACE, principalId: ME } as never : undefined,
    })
    const pending = run(controller)
    expect(org[name]).toHaveBeenCalledOnce()
    bound = false
    gate.resolve(undefined)
    await expect(pending).rejects.toMatchObject({ code: 'org-chart/forbidden' })
  })
})

describe('roles and assignments', () => {
  it('creates a role from its responsibility and maps org validation failures', async () => {
    const { controller, org } = fixture({ circles: [circle('c1')] })
    const draft = { circleId: 'c1', name: 'QA', responsibility: 'Own release checks' }
    expect(await controller.createRole(draft, signal())).toEqual({ id: 'created-role' })
    expect(org.createRole).toHaveBeenCalledWith(
      { circleId: 'c1', name: 'QA', purpose: 'Own release checks', accountabilities: [] }, expect.any(Function))
    await expect(controller.createRole({ ...draft, name: ' ' }, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-role' })
    org.createRole.mockRejectedValueOnce(new OrgCircleNotFound(CircleId('c1')))
    await expect(controller.createRole(draft, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-role' })
    const boom = new Error('boom')
    org.createRole.mockRejectedValueOnce(boom)
    await expect(controller.createRole(draft, signal())).rejects.toBe(boom)
  })

  it('updates a role without dropping stored accountabilities', async () => {
    const stored = { ...role('ro-1', 'c1'), accountabilities: ['Verify builds'] }
    const { controller, org } = fixture({ circles: [circle('c1')], roles: [stored] })
    await controller.updateRole({ roleId: 'ro-1', name: ' QA ', responsibility: ' Releases ' }, signal())
    expect(org.updateRole).toHaveBeenCalledWith(
      'ro-1', { name: 'QA', purpose: 'Releases', accountabilities: ['Verify builds'] }, expect.any(Function))
    await expect(controller.updateRole({ roleId: 'absent', name: 'QA', responsibility: 'x' }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-role' })
  })

  it('assigns, hands off, and ends assignments with typed error mapping', async () => {
    const { controller, org } = fixture({
      circles: [circle('c1')],
      roles: [role('ro-1', 'c1'), role('ro-vacant', 'c1')],
      residents: [resident('r1'), resident('r2')],
      assignments: { 'ro-1': [{ member: { kind: 'human', principal: ME } }] },
    })
    expect(await controller.assign({ roleId: 'ro-1', member: { kind: 'agent', id: 'r1' } }, signal())).toEqual({
      roleId: 'ro-1', memberKind: 'agent', memberId: 'r1', since: 100,
    })
    await expect(controller.assign({ roleId: '', member: { kind: 'agent', id: 'r1' } }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    await expect(controller.assign({ roleId: 'ro-1', member: { kind: 'human', id: ' ' } }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    org.assign.mockRejectedValueOnce(new OrgRoleNotFound(RoleId('ro-1')))
    await expect(controller.assign({ roleId: 'ro-1', member: { kind: 'human', id: ME } }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    const assignBoom = new Error('assign-boom')
    org.assign.mockRejectedValueOnce(assignBoom)
    await expect(controller.assign({ roleId: 'ro-1', member: { kind: 'human', id: ME } }, signal())).rejects.toBe(assignBoom)

    expect(await controller.endAssignment({ roleId: 'ro-1' }, signal())).toEqual({
      roleId: 'ro-1', memberKind: 'human', memberId: ME, since: 10, until: 200,
    })
    await expect(controller.endAssignment({ roleId: ' ' }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    org.endAssignment.mockRejectedValueOnce(new OrgAssignmentInvalid('none'))
    await expect(controller.endAssignment({ roleId: 'ro-1' }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    const endBoom = new Error('end-boom')
    org.endAssignment.mockRejectedValueOnce(endBoom)
    await expect(controller.endAssignment({ roleId: 'ro-1' }, signal())).rejects.toBe(endBoom)

    expect(await controller.handoffAssignment({ roleId: 'ro-1', to: { kind: 'agent', id: 'r2' } }, signal())).toEqual({
      roleId: 'ro-1', memberKind: 'agent', memberId: 'r2', since: 300,
    })
    await expect(controller.handoffAssignment({ roleId: 'ro-vacant', to: { kind: 'agent', id: 'r2' } }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    await expect(controller.handoffAssignment({ roleId: '', to: { kind: 'agent', id: 'r2' } }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    org.handoffAssignment.mockRejectedValueOnce(new OrgInvalid('bad'))
    await expect(controller.handoffAssignment({ roleId: 'ro-1', to: { kind: 'human', id: ME } }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    const handoffBoom = new Error('handoff-boom')
    org.handoffAssignment.mockRejectedValueOnce(handoffBoom)
    await expect(controller.handoffAssignment({ roleId: 'ro-1', to: { kind: 'human', id: ME } }, signal())).rejects.toBe(handoffBoom)
  })

  it('updates a circle and maps validation errors', async () => {
    const { controller, org } = fixture({ circles: [circle('c1')] })
    expect(await controller.updateCircle({ circleId: 'c1', name: 'Renamed', responsibility: 'Care', parentId: null }, signal())).toEqual({ id: 'c1' })
    await expect(controller.updateCircle({ circleId: ' ', name: 'X' }, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-circle' })
    await expect(controller.updateCircle({ circleId: 'c1', responsibility: ' ' }, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-circle' })
    org.updateCircle.mockRejectedValueOnce(new OrgCircleNotFound(CircleId('c1')))
    await expect(controller.updateCircle({ circleId: 'c1', name: 'X' }, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-circle' })
  })
})

describe('circle lifecycle', () => {
  const lifecycle = (setCircleArchived: (id: CircleId, archived: boolean, options: object, authorize?: () => void) => Promise<Circle>) => {
    const built = fixture({ circles: [circle('c1')] })
    const archive = vi.fn(setCircleArchived)
    Object.assign(built.ctx.org, { setCircleArchived: archive })
    return { ...built, archive }
  }

  it.each([
    { method: 'archiveCircle' as const, archived: true },
    { method: 'restoreCircle' as const, archived: false },
  ])('$method sends the observed revision under the current owner', async ({ method, archived }) => {
    const { controller, archive } = lifecycle(async (id, _archived, _options, authorize) => {
      authorize?.()
      return circle(id, { revision: 4 })
    })
    await expect(controller[method]({ circleId: ' c1 ', expectedRevision: 3 }, signal())).resolves.toEqual({ id: 'c1', revision: 4 })
    expect(archive).toHaveBeenCalledExactlyOnceWith(
      'c1', archived, { actorId: ME, expectedRevision: 3 }, expect.any(Function))
  })

  it.each(['archiveCircle', 'restoreCircle'] as const)('%s explains each refusal and rethrows other failures', async (method) => {
    let failure: Error = new OrgCircleChangeRefused('held-roles')
    const { controller } = lifecycle(async () => { throw failure })
    const run = (circleId = 'c1', expectedRevision = 3) => controller[method]({ circleId, expectedRevision }, signal())
    await expect(run()).rejects.toMatchObject({ code: 'org-chart/circle-change-refused', details: { reason: 'held-roles' } })
    failure = new OrgCircleNotFound(CircleId('c1'))
    await expect(run()).rejects.toMatchObject({ code: 'org-chart/circle-change-refused', details: { reason: 'not-found' } })
    failure = new Error('disk full')
    await expect(run()).rejects.toBe(failure)
    for (const attempt of [run(' '), run('c1', 0), run('c1', 1.5)]) {
      await expect(attempt).rejects.toMatchObject({ code: 'org-chart/invalid-circle' })
    }
  })
})

describe('circle and role write failures', () => {
  it('creates a top-level circle, and maps only org validation failures', async () => {
    const { controller, createCircle } = fixture()
    const draft = { name: 'Support', responsibility: 'Help' }
    await controller.createCircle(draft, signal())
    expect(createCircle.mock.calls[0]?.[0]).toEqual({ name: 'Support', purpose: 'Help', domains: [] })
    createCircle.mockRejectedValueOnce(new OrgInvalid('bad'))
    await expect(controller.createCircle(draft, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-circle' })
    const boom = new Error('boom')
    createCircle.mockRejectedValueOnce(boom)
    await expect(controller.createCircle(draft, signal())).rejects.toBe(boom)
  })

  it('moves a circle under a parent at an observed revision, and keeps the stored revision', async () => {
    const { controller, org } = fixture({ circles: [circle('c1')] })
    org.updateCircle.mockResolvedValueOnce(circle('c1', { revision: 8 }))
    await expect(controller.updateCircle({ circleId: 'c1', parentId: ' root ', expectedRevision: 7 }, signal()))
      .resolves.toEqual({ id: 'c1', revision: 8 })
    expect(org.updateCircle).toHaveBeenCalledWith('c1', { parent: 'root' }, expect.any(Function), { actorId: ME, expectedRevision: 7 })
    await expect(controller.updateCircle({ circleId: 'c1', expectedRevision: -1 }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-circle' })
    org.updateCircle.mockRejectedValueOnce(new OrgCircleChangeRefused('stale'))
    await expect(controller.updateCircle({ circleId: 'c1', name: 'X' }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/circle-change-refused', details: { reason: 'stale' } })
    const boom = new Error('boom')
    org.updateCircle.mockRejectedValueOnce(boom)
    await expect(controller.updateCircle({ circleId: 'c1', name: 'X' }, signal())).rejects.toBe(boom)
  })

  it('maps role update failures and refuses a blank role id', async () => {
    const { controller, org } = fixture({ circles: [circle('c1')], roles: [role('ro-1', 'c1')] })
    const draft = { roleId: 'ro-1', name: 'QA', responsibility: 'Checks' }
    await expect(controller.updateRole({ ...draft, roleId: ' ' }, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-role' })
    org.updateRole.mockRejectedValueOnce(new OrgRoleNotFound(RoleId('ro-1')))
    await expect(controller.updateRole(draft, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-role' })
    const boom = new Error('boom')
    org.updateRole.mockRejectedValueOnce(boom)
    await expect(controller.updateRole(draft, signal())).rejects.toBe(boom)
  })

  it('refuses a queued write when another member takes over the Peer', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { controller } = fixture({ authorizeCircleWrite: () => gate.promise, anyOwner: true, principals: { other: 'Other' } })
    const queued = controller.createCircle({ name: 'Support', responsibility: 'Help' }, signal())
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: 'other' } as never)
    gate.resolve(undefined)
    await expect(queued).rejects.toMatchObject({
      code: 'org-chart/unauthenticated', details: { reason: 'authenticated Space member peer changed' },
    })
  })

  it.each([null, { kind: 'robot', id: 'r1' }])('refuses the untyped assignee %o', async (member) => {
    const { controller, org } = fixture()
    await expect(controller.assign({ roleId: 'ro-1', member: member as never }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    expect(org.assign).not.toHaveBeenCalled()
  })
})

describe('assignment candidates', () => {
  it('serves a viewer signed in with an account', async () => {
    const { controller } = fixture({ accountPrincipals: [ME], principals: { [ME]: 'Me' } })
    await expect(controller.listAssignmentCandidates(signal())).resolves.toContainEqual({ id: ME, kind: 'human', name: 'Me' })
  })

  it('lists active humans with a principal and the residents the viewer may read', async () => {
    const { controller, ctx } = fixture({
      principals: { acct: 'Account' }, accountPrincipals: ['acct'],
      residents: [
        resident('r1', { name: 'Analyst' }), resident('gone', { state: 'archived' }),
        resident('far', { spaceId: 'other' }), resident('hidden'),
      ],
      deniedPersona: ['hidden'],
    })
    vi.spyOn(ctx.spaceRegistry, 'getPrincipal').mockImplementation(id => id === 'ghost' ? undefined : {
      id, kind: 'local-user', displayName: id === ME ? 'Me' : 'Account',
    } as never)
    await expect(controller.listAssignmentCandidates(signal())).resolves.toEqual([
      { id: ME, kind: 'human', name: 'Me' }, { id: 'acct', kind: 'human', name: 'Account' },
      { id: 'r1', kind: 'agent', name: 'Analyst' },
    ])
  })

  it('names a human holder by id without a principal record, and drops a resident that disappears', async () => {
    const { controller, ctx } = fixture({
      circles: [circle('c', { revision: 3 })], roles: [role('human', 'c'), role('bot', 'c')], residents: [resident('r1')],
      assignments: {
        human: [{ member: { kind: 'human', principal: 'ghost' } }],
        bot: [{ member: { kind: 'agent', resident: 'r1' } }],
      },
    })
    const principal = ctx.spaceRegistry.getPrincipal.bind(ctx.spaceRegistry)
    let reads = 0
    // The principal record is removed between the eligibility check and the name lookup.
    vi.spyOn(ctx.spaceRegistry, 'getPrincipal').mockImplementation((id) => {
      if (id !== 'ghost') return principal(id)
      reads += 1
      return reads === 1 ? principal(id) : undefined
    })
    const get = ctx.residents.get.bind(ctx.residents)
    let lookups = 0
    vi.spyOn(ctx.residents, 'get').mockImplementation(id => ++lookups === 1 ? get(id) : undefined)
    const [row] = (await controller.getChart(signal())).circles
    expect(row?.revision).toBe(3)
    expect(row?.roles.map(item => item.holder)).toEqual([{ kind: 'human', id: 'ghost', name: 'ghost' }, undefined])
  })
})

describe('team coordinator', () => {
  const coordinatorOpen = { member: { kind: 'human', principal: ME } } as const

  it('creates the coordinator role on first use and assigns a human or an agent', async () => {
    const { controller, org } = fixture({ circles: [circle('c1')], residents: [resident('r1')] })
    expect(await controller.setCoordinator({ circleId: 'c1', member: { kind: 'human', id: ME } }, signal()))
      .toEqual({ id: 'coord-c1' })
    expect(org.createRole).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'coord-c1', circleId: 'c1', name: 'Coordinator' }), expect.any(Function),
    )
    expect(org.assign).toHaveBeenCalledWith('coord-c1', { kind: 'human', principal: ME }, expect.any(Function))
  })

  it('hands the role to a successor and ends it without recreating the role', async () => {
    const { controller, org } = fixture({
      circles: [circle('c1')], roles: [role('coord-c1', 'c1', 'Coordinator')], residents: [resident('r1')],
      assignments: { 'coord-c1': [coordinatorOpen] },
    })
    await controller.setCoordinator({ circleId: 'c1', member: { kind: 'agent', id: 'r1' } }, signal())
    expect(org.createRole).not.toHaveBeenCalled()
    expect(org.handoffAssignment).toHaveBeenCalledWith(
      expect.objectContaining({ roleId: 'coord-c1' }), { kind: 'agent', resident: 'r1' }, expect.any(Function),
    )
    await controller.setCoordinator({ circleId: 'c1' }, signal())
    expect(org.endAssignment).toHaveBeenCalledWith('coord-c1', expect.any(Function))
  })

  it('leaves a vacant coordinator role vacant when asked to clear it', async () => {
    const { controller, org } = fixture({ circles: [circle('c1')], roles: [role('coord-c1', 'c1')] })
    await controller.setCoordinator({ circleId: 'c1' }, signal())
    expect(org.endAssignment).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'a missing team', input: { circleId: 'nope' } },
    { name: 'an archived team', input: { circleId: 'old' } },
    { name: 'an ineligible member', input: { circleId: 'c1', member: { kind: 'agent', id: 'ghost' } } },
  ] as const)('refuses $name', async ({ input }) => {
    const { controller } = fixture({ circles: [circle('c1'), circle('old', { archivedAt: 1 })] })
    await expect(controller.setCoordinator(input, signal())).rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
  })

  it('maps registry refusals to an invalid assignment and rethrows other failures', async () => {
    const { controller, org } = fixture({ circles: [circle('c1')], roles: [role('coord-c1', 'c1')] })
    org.assign.mockRejectedValueOnce(new OrgInvalid('bad'))
    await expect(controller.setCoordinator({ circleId: 'c1', member: { kind: 'human', id: ME } }, signal()))
      .rejects.toMatchObject({ code: 'org-chart/invalid-assignment' })
    const boom = new Error('boom')
    org.assign.mockRejectedValueOnce(boom)
    await expect(controller.setCoordinator({ circleId: 'c1', member: { kind: 'human', id: ME } }, signal())).rejects.toBe(boom)
  })
})
