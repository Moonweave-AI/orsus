import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as InboxConfig, createHumanInboxPlugin, InboxItemId,
  type HumanInboxItem, type HumanInboxService, type NewInboxItem,
} from '@moonweaveai/orsus-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId, type MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import {
  checkedMember, checkedRound, escalationSender, needsEscalation, objectionStatus,
} from '../src/decisions.ts'
import {
  OrgAssignmentInvalid, OrgCircleNotFound, OrgClosed, OrgCoordinatorMismatch, OrgCoordinatorUnassigned,
  OrgDecisionNotFound, OrgDecisionNotOpen, OrgEscalationUndelivered, OrgInvalid, OrgObjectionsOutstanding,
  OrgRoleExists, OrgRoleNotFound,
} from '../src/errors.ts'
import {
  assignmentDomainSpec, assignmentKey, assignmentSchema, circleDomainSpec, circleSchema, decisionRecordDomainSpec,
  decisionRecordSchema, roleDomainSpec, roleSchema,
} from '../src/schema.ts'
import {
  CircleId, Config, DecisionRecordId, RoleId, apply, createOrgPlugin, inject, name,
  type Circle, type DecisionEntry, type DecisionResolution, type DecisionRoundKind,
  type OrgService, type Role,
} from '../src/index.ts'

const human: MemberRef = { kind: 'human', principal: 'ada' }
const agent: MemberRef = { kind: 'agent', resident: ResidentId('resident-1') }
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

interface Recording {
  readonly inbox: HumanInboxService
  readonly posts: NewInboxItem[]
  fail: boolean
}

function recordingInbox(): Recording {
  const posts: NewInboxItem[] = []
  const recording: Recording = {
    posts,
    fail: false,
    inbox: {
      revokeResident: async () => undefined,
      registerRecipientRouter: () => () => undefined,
      registerApprovalOwner: () => () => undefined,
      expireRetiredRequests: () => Promise.reject(new Error('unused')),
      bindQuestionContinuation: () => () => undefined,
      closeQuestion: () => Promise.reject(new Error('unused')),
      describeToolApproval: () => ({ approved: () => false, decision: () => undefined, release: () => {} }),
      post: async (item) => {
        if (recording.fail) throw new Error('inbox down')
        posts.push(structuredClone(item))
        const stored: HumanInboxItem = {
          id: InboxItemId(`inbox-${posts.length}`),
          kind: item.kind,
          to: [...item.to],
          from: item.from,
          title: item.title,
          body: item.body,
          basis: item.basis ?? {},
          section: item.section ?? item.kind,
          state: 'open',
          createdAt: 0,
        }
        return stored
      },
      decide: () => Promise.reject(new Error('unused')),
      setLater: () => Promise.reject(new Error('unused')),
      snooze: () => Promise.reject(new Error('unused')),
      reopen: () => Promise.reject(new Error('unused')),
      reply: () => Promise.reject(new Error('unused')),
      answerQuestion: () => Promise.reject(new Error('unused')),
      performAction: () => Promise.reject(new Error('unused')),
      setRead: () => Promise.reject(new Error('unused')),
      markAllRead: () => Promise.reject(new Error('unused')),
      registerApproverPolicy: () => () => undefined,
      postSystemAlert: () => Promise.reject(new Error('unused')),
      get: () => undefined,
      list: () => ({ items: [], total: 0 }),
      audit: () => [],
      onChange: () => () => undefined,
    },
  }
  return recording
}

interface Harness {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly media: MemoryStorageMedia
  readonly org: OrgService
  readonly inbox: Recording
}

async function boot(options: {
  readonly media?: MemoryStorageMedia
  readonly ids?: () => string
  readonly inbox?: Recording
  readonly realInbox?: boolean
} = {}): Promise<Harness> {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(new Date('2026-11-12T12:00:00.000Z'))
  const media = options.media ?? new MemoryStorageMedia()
  await mountMemoryStorageDomain(ctx, { media })
  const inbox = options.inbox ?? recordingInbox()
  if (options.realInbox === true) {
    const residents: ResidentService = {
      validateCharter: async () => undefined,
      provision: vi.fn<ResidentService['provision']>(),
      get: () => undefined,
      lastNamedDailyCostLimitUsd: () => undefined,
      list: () => [],
      amendCharter: vi.fn<ResidentService['amendCharter']>(),
      openThread: vi.fn<ResidentService['openThread']>(),
      threads: () => [],
      archive: vi.fn<ResidentService['archive']>(),
      reactivate: vi.fn<ResidentService['reactivate']>(),
      activateProbation: vi.fn<ResidentService['activateProbation']>(() => Promise.reject(new Error('Unexpected probation activation'))),
      registerCharterResolver: () => () => undefined,
      registerIdentityMessage: () => () => undefined,
      onChange: () => () => undefined,
      registerAdmissionPrecondition: () => () => undefined,
      registerThreadAdmissionPrecondition: () => () => undefined,
      roleTitles: () => undefined,
      registerRoleTitles: () => () => undefined,
      rename: () => Promise.reject(new Error('Unexpected rename')),
    }
    ctx.provide('residents', residents)
    ctx.provide('residentBindings', { boundResidentId: () => undefined })
    await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
  } else {
    ctx.provide('humanInbox', inbox.inbox)
  }
  let n = 0
  await ctx.plugin(createOrgPlugin({ clock, ids: options.ids ?? (() => `id-${n++}`) }), Config({ ownerPrincipal: 'owner' }))
  return { ctx, clock, media, org: ctx.org, inbox }
}

async function circleWithRole(org: OrgService, circleName = 'Intelligence'): Promise<{ circle: Circle; role: Role }> {
  const circle = await org.createCircle({ name: circleName, purpose: `${circleName} purpose`, domains: [circleName] })
  const role = await org.createRole({
    id: circle.coordinatorRole,
    circleId: circle.id,
    name: `${circleName} coordinator`,
    purpose: 'Coordinate',
    accountabilities: ['priorities'],
  })
  return { circle, role }
}

function entry(member: MemberRef, text: string, resolved?: boolean): DecisionEntry {
  return resolved === undefined ? { member, text } : { member, text, resolved }
}

it('matches only the principal configured as organization owner', async () => {
  const { org } = await boot()
  expect(org.isOwner('owner')).toBe(true)
  expect(org.isOwner('another-member')).toBe(false)
})

describe('decision rounds', () => {
  it('counts standing objections, consent, and the other round kinds', () => {
    const rounds = [
      checkedRound('clarify', [entry(human, 'what?')], 1),
      checkedRound('react', [entry(agent, 'concern')], 2),
      checkedRound('amend', [entry(human, 'narrow it')], 3),
      checkedRound('object', [entry(human, 'withdrawn', true), entry(agent, 'harm', false)], 4),
    ]
    expect(objectionStatus(rounds)).toMatchObject({ unresolved: 1, sender: agent })
    expect(needsEscalation(rounds)).toBe(false)
    const consent = checkedRound('object', [], 5)
    expect(needsEscalation([...rounds, consent])).toBe(false)
    expect(objectionStatus([...rounds, consent])).toEqual({ unresolved: 0 })
    const again = checkedRound('object', [entry(human, 'still')], 6)
    const twice = [...rounds, again]
    expect(needsEscalation(twice)).toBe(true)
    expect(escalationSender(twice)).toEqual(human)
  })

  it('rejects empty non-objection rounds, resolved flags, blank text, and blank members', () => {
    expect(() => checkedRound('clarify', [], 1)).toThrow(OrgInvalid)
    expect(() => checkedRound('react', [entry(human, 'ok', true)], 1)).toThrow(/only an objection round/)
    expect(() => checkedRound('amend', [entry(human, '  ')], 1)).toThrow(/needs text/)
    expect(() => checkedRound('object', [entry(human, ' ')], 1)).toThrow(/needs text/)
    expect(() => checkedMember({ kind: 'human', principal: ' ' })).toThrow(/principal/)
    expect(() => checkedMember({ kind: 'agent', resident: ResidentId('') })).toThrow(/resident/)
    expect(() => checkedRound('nope' as DecisionRoundKind, [], 1)).toThrow(/unreachable variant/)
    expect(() => needsEscalation([{ kind: 'nope' as DecisionRoundKind, entries: [], at: 1 }])).toThrow(/unreachable variant/)
    expect(() => escalationSender([])).toThrow(/two unresolved/)
    expect(() => escalationSender([checkedRound('object', [entry(human, 'once')], 1)])).toThrow(/two unresolved/)
  })
})

describe('stored schemas', () => {
  it('parses every stored field and rejects a malformed circle', () => {
    expect(circleSchema.safeParse({
      id: 'c', name: 'N', purpose: 'P', domains: ['d'], parent: 'parent', coordinatorRole: 'r',
    }).success).toBe(true)
    expect(circleSchema.safeParse({
      id: 'c', name: 'N', purpose: 'P', domains: [], coordinatorRole: 'r',
    }).success).toBe(true)
    expect(circleSchema.safeParse({ id: '', name: 'N', purpose: 'P', domains: [], coordinatorRole: 'r' }).success).toBe(false)
    expect(roleSchema.safeParse({
      id: 'r', circleId: 'c', name: 'N', purpose: 'P', accountabilities: ['a'], templateRef: 'template',
    }).success).toBe(true)
    expect(roleSchema.safeParse({
      id: 'r', circleId: 'c', name: 'N', purpose: 'P', accountabilities: [],
    }).success).toBe(true)
    expect(assignmentSchema.safeParse({ roleId: 'r', member: human, since: 1 }).success).toBe(true)
    expect(assignmentSchema.safeParse({
      roleId: 'r', member: agent, since: 1, until: 2,
    }).success).toBe(true)
    expect(decisionRecordSchema.safeParse({
      id: 'd',
      circleIds: ['c'],
      proposal: 'Ship it',
      rounds: [
        { kind: 'clarify', entries: [{ member: human, text: 'q' }], at: 1 },
        { kind: 'react', entries: [{ member: agent, text: 'r' }], at: 2 },
        { kind: 'amend', entries: [{ member: human, text: 'a' }], at: 3 },
        { kind: 'object', entries: [{ member: agent, text: 'o', resolved: false }], at: 4 },
      ],
      outcome: 'escalated',
      escalatedTo: human,
    }).success).toBe(true)
    expect(assignmentKey(RoleId('role'), 5)).toBe('role:5')
    expect([circleDomainSpec.name, roleDomainSpec.name, assignmentDomainSpec.name, decisionRecordDomainSpec.name])
      .toEqual(['circle', 'role', 'assignment', 'decision_record'])
  })
})

describe('circles, roles, and assignments', () => {
  it('stores a nested circle, fills and replaces its coordinator, and reads the open member', async () => {
    const { org, clock } = await boot()
    expect(org.circles()).toEqual([])
    const root = await org.createCircle({ name: 'Root', purpose: 'Hold children', domains: [] })
    const child = await org.createCircle({
      name: 'Product', purpose: 'Build', domains: ['product', 'design'], parent: root.id,
    })
    expect(org.circle(child.id)?.parent).toBe(root.id)
    expect(org.circles().map(circle => circle.id)).toEqual([root.id, child.id])
    expect(org.circle(CircleId('missing'))).toBeUndefined()
    expect(() => org.coordinatorOf(CircleId('missing'))).toThrow(OrgCircleNotFound)
    await expect(org.createCircle({
      name: 'Orphan', purpose: 'Missing parent', domains: [], parent: CircleId('missing'),
    })).rejects.toBeInstanceOf(OrgCircleNotFound)
    await expect(org.createCircle({ name: ' ', purpose: 'P', domains: [] })).rejects.toThrow(/name is blank/)
    await expect(org.createCircle({ name: 'N', purpose: ' ', domains: [] })).rejects.toThrow(/purpose is blank/)
    await expect(org.createCircle({ name: 'N', purpose: 'P', domains: [''] })).rejects.toThrow(/blank entry/)
    await expect(org.createCircle({ name: 'N', purpose: 'P', domains: ['a', 'a'] })).rejects.toThrow(/repeats/)

    expect(() => org.coordinatorOf(child.id)).toThrow(OrgRoleNotFound)
    expect(org.role(child.coordinatorRole)).toBeUndefined()
    expect(org.roles(child.id)).toEqual([])
    const coordinator = await org.createRole({
      id: child.coordinatorRole,
      circleId: child.id,
      name: 'Coordinator',
      purpose: 'Set priorities',
      accountabilities: [],
    })
    const other = await org.createRole({
      circleId: child.id,
      name: 'Builder',
      purpose: 'Build',
      accountabilities: ['ship'],
      templateRef: 'builder-template',
    })
    expect(org.roles(child.id).map(role => role.id)).toEqual([coordinator.id, other.id])
    expect(org.role(other.id)?.templateRef).toBe('builder-template')
    await expect(org.createRole({
      id: coordinator.id, circleId: child.id, name: 'Again', purpose: 'P', accountabilities: [],
    })).rejects.toBeInstanceOf(OrgRoleExists)
    await expect(org.createRole({
      circleId: CircleId('missing'), name: 'N', purpose: 'P', accountabilities: [],
    })).rejects.toBeInstanceOf(OrgCircleNotFound)
    await expect(org.createRole({
      circleId: child.id, name: ' ', purpose: 'P', accountabilities: [],
    })).rejects.toThrow(/name is blank/)
    await expect(org.createRole({
      circleId: child.id, name: 'N', purpose: ' ', accountabilities: [],
    })).rejects.toThrow(/purpose is blank/)
    await expect(org.createRole({
      circleId: child.id, name: 'N', purpose: 'P', accountabilities: [''],
    })).rejects.toThrow(/blank entry/)
    await expect(org.createRole({
      circleId: child.id, name: 'N', purpose: 'P', accountabilities: ['a', 'a'],
    })).rejects.toThrow(/repeats/)
    await expect(org.createRole({
      circleId: child.id, name: 'N', purpose: 'P', accountabilities: [], templateRef: ' ',
    })).rejects.toThrow(/templateRef is blank/)
    expect(() => org.roles(CircleId('missing'))).toThrow(OrgCircleNotFound)

    expect(() => org.coordinatorOf(child.id)).toThrow(OrgCoordinatorUnassigned)
    expect(org.assignments(coordinator.id)).toEqual([])
    await expect(org.assign(RoleId('missing'), human)).rejects.toBeInstanceOf(OrgRoleNotFound)
    await expect(org.assign(coordinator.id, { kind: 'human', principal: ' ' })).rejects.toThrow(/principal/)
    await org.assign(coordinator.id, human)
    expect(org.coordinatorOf(child.id)).toEqual(human)
    await expect(org.assign(coordinator.id, agent)).rejects.toBeInstanceOf(OrgAssignmentInvalid)
    await expect(org.endAssignment(coordinator.id)).rejects.toBeInstanceOf(OrgAssignmentInvalid)
    await clock.advance(1)
    const replaced = await org.assign(coordinator.id, agent)
    expect(replaced.member).toEqual(agent)
    expect(org.assignments(coordinator.id)[0]?.until).toBe(replaced.since)
    expect(org.coordinatorOf(child.id)).toEqual(agent)
    await clock.advance(1)
    const second = await org.assign(other.id, human)
    expect(second.since).toBeGreaterThan(replaced.since)
    expect(org.assignments(other.id)).toEqual([second])
    expect(org.assignments(coordinator.id)).toHaveLength(2)
    await clock.advance(1)
    const closed = await org.endAssignment(coordinator.id)
    expect(closed.until).toBeGreaterThan(closed.since)
    expect(closed.member).toEqual(agent)
    expect(() => org.coordinatorOf(child.id)).toThrow(OrgCoordinatorUnassigned)
    await expect(org.endAssignment(coordinator.id)).rejects.toThrow(/no open assignment/)
    await expect(org.endAssignment(RoleId('missing'))).rejects.toBeInstanceOf(OrgRoleNotFound)
    await clock.advance(1)
    const reopened = await org.assign(coordinator.id, human)
    expect(org.coordinatorOf(child.id)).toEqual(human)
    expect(reopened.until).toBeUndefined()
    expect(org.assignments(coordinator.id)).toHaveLength(3)
    expect(() => org.assignments(RoleId('missing'))).toThrow(OrgRoleNotFound)
  })

  it('rejects a coordinator role that was stored on another circle', async () => {
    const { org } = await boot()
    const left = await org.createCircle({ name: 'Left', purpose: 'L', domains: ['l'] })
    const right = await org.createCircle({ name: 'Right', purpose: 'R', domains: ['r'] })
    await org.createRole({
      id: right.coordinatorRole, circleId: left.id, name: 'Borrowed', purpose: 'P', accountabilities: [],
    })
    expect(org.roles(right.id)).toEqual([])
    expect(() => org.coordinatorOf(right.id)).toThrow(OrgCoordinatorMismatch)
  })

  it('rejects a blank id from the id source', async () => {
    const { org } = await boot({ ids: () => ' ' })
    await expect(org.createCircle({ name: 'N', purpose: 'P', domains: [] })).rejects.toThrow(/blank id/)
  })
})

describe('integrative decisions', () => {
  it('accepts after consent, rejects one standing objection, and refuses a missing decision', async () => {
    const { org } = await boot()
    const { circle } = await circleWithRole(org)
    await expect(org.openDecision({ circleIds: [], proposal: 'P' })).rejects.toThrow(/needs a circle/)
    await expect(org.openDecision({ circleIds: [circle.id], proposal: ' ' })).rejects.toThrow(/proposal is blank/)
    await expect(org.openDecision({ circleIds: [CircleId('missing')], proposal: 'P' })).rejects.toBeInstanceOf(OrgCircleNotFound)
    await expect(org.openDecision({ circleIds: [circle.id, circle.id], proposal: 'P' })).rejects.toThrow(/repeats a circle/)
    const opened = await org.openDecision({ circleIds: [circle.id], proposal: 'Ship the weekly review' })
    await expect(org.resolve(opened.id, 'nope' as DecisionResolution)).rejects.toThrow(/unreachable variant/)
    expect(org.decision(opened.id)?.outcome).toBe('open')
    expect(org.decision(DecisionRecordId('missing'))).toBeUndefined()
    await expect(org.addRound(DecisionRecordId('missing'), 'clarify', [entry(human, 'q')])).rejects.toBeInstanceOf(OrgDecisionNotFound)
    await expect(org.resolve(DecisionRecordId('missing'), 'accepted')).rejects.toBeInstanceOf(OrgDecisionNotFound)

    await org.addRound(opened.id, 'clarify', [entry(human, 'Which week?')])
    await org.addRound(opened.id, 'object', [entry(agent, 'It drops a report', false)])
    await expect(org.resolve(opened.id, 'accepted')).rejects.toBeInstanceOf(OrgObjectionsOutstanding)
    const rejected = await org.resolve(opened.id, 'rejected')
    expect(rejected.outcome).toBe('rejected')
    await expect(org.addRound(opened.id, 'clarify', [entry(human, 'again')])).rejects.toBeInstanceOf(OrgDecisionNotOpen)
    await expect(org.resolve(opened.id, 'accepted')).rejects.toBeInstanceOf(OrgDecisionNotOpen)

    const second = await org.openDecision({ circleIds: [circle.id], proposal: 'Keep the report' })
    await org.addRound(second.id, 'object', [entry(human, 'harm')])
    await org.addRound(second.id, 'object', [])
    const accepted = await org.resolve(second.id, 'accepted')
    expect(accepted.outcome).toBe('accepted')
    await expect(org.resolve(second.id, 'rejected')).rejects.toMatchObject({ outcome: 'accepted' })
  })

  it('escalates the second standing objection through the inbox and retries a failed post', async () => {
    const inbox = recordingInbox()
    const { org, clock } = await boot({ inbox })
    const { circle } = await circleWithRole(org)
    const other = await org.createCircle({ name: 'Operations', purpose: 'Run', domains: ['ops'] })
    const decision = await org.openDecision({
      circleIds: [circle.id, other.id],
      proposal: 'Share the on-call rota',
    })
    await org.addRound(decision.id, 'clarify', [entry(human, 'Who is on Friday?')])
    await org.addRound(decision.id, 'react', [entry(agent, 'Fridays are full')])
    await org.addRound(decision.id, 'amend', [entry(human, 'Rotate Friday')])
    await org.addRound(decision.id, 'object', [entry(human, 'withdrawn', true), entry(agent, 'pages the wrong resident', false)])
    inbox.fail = true
    await expect(org.addRound(decision.id, 'object', [entry(agent, 'still pages the wrong resident')])).rejects.toBeInstanceOf(OrgEscalationUndelivered)
    const pending = org.decision(decision.id)
    expect(pending?.outcome).toBe('open')
    expect(pending?.rounds).toHaveLength(5)
    await expect(org.resolve(decision.id, 'rejected')).rejects.toBeInstanceOf(OrgObjectionsOutstanding)
    inbox.fail = false
    await clock.advance(1)
    const escalated = await org.addRound(decision.id, 'clarify', [entry(human, 'this round is not stored')])
    expect(escalated.outcome).toBe('escalated')
    expect(escalated.escalatedTo).toEqual({ kind: 'human', principal: 'owner' })
    expect(escalated.rounds).toHaveLength(5)
    expect(inbox.posts).toHaveLength(1)
    const post = inbox.posts[0]
    expect(post?.kind).toBe('proposal')
    expect(post?.to).toEqual(['owner'])
    expect(post?.from).toEqual(agent)
    expect(post?.section).toBe('decisions')
    expect(post?.basis?.trigger).toBe(`org-decision:${decision.id}`)
    expect(post?.body).toContain('Share the on-call rota')
    expect(post?.body).toContain('pages the wrong resident')
    expect(post?.body).toContain('still pages the wrong resident')
    expect(post?.body).not.toContain('withdrawn')
    expect(post?.body).not.toContain('Who is on Friday?')
    await expect(org.resolve(decision.id, 'accepted')).rejects.toMatchObject({ outcome: 'escalated' })
    await expect(org.resolve(decision.id, 'nope' as DecisionResolution)).rejects.toBeInstanceOf(OrgDecisionNotOpen)
  })

  it('posts a proposal the human inbox accepts', async () => {
    const { ctx, org } = await boot({ realInbox: true })
    const { circle } = await circleWithRole(org)
    const decision = await org.openDecision({ circleIds: [circle.id], proposal: 'Publish the notes' })
    await org.addRound(decision.id, 'object', [entry(agent, 'The notes name a customer')])
    const escalated = await org.addRound(decision.id, 'object', [entry(human, 'The notes still name a customer')])
    expect(escalated.outcome).toBe('escalated')
    const page = ctx.humanInbox.list('owner', 'decisions', { limit: 10 })
    expect(page.total).toBe(1)
    expect(page.items[0]?.title).toBe('Integrative decision')
    expect(page.items[0]?.from).toEqual(human)
  })

  it('reopens stored circles, roles, assignments, and decisions from the same media', async () => {
    const first = await boot()
    const { circle, role } = await circleWithRole(first.org)
    await first.clock.advance(1)
    await first.org.assign(role.id, agent)
    const decision = await first.org.openDecision({ circleIds: [circle.id], proposal: 'Keep the record' })
    await first.org.addRound(decision.id, 'object', [entry(agent, 'one')])
    await first.org.addRound(decision.id, 'object', [entry(human, 'two')])
    const media = first.media
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)

    const second = await boot({ media, inbox: recordingInbox() })
    expect(second.org.circle(circle.id)).toEqual(circle)
    expect(second.org.role(role.id)?.templateRef).toBeUndefined()
    expect(second.org.coordinatorOf(circle.id)).toEqual(agent)
    expect(second.org.decision(decision.id)?.outcome).toBe('escalated')
    expect(second.org.decision(decision.id)?.escalatedTo).toEqual({ kind: 'human', principal: 'owner' })
  })
})

describe('plugin wiring', () => {
  it('declares the service name, injected services, and required owner', () => {
    expect(name).toBe('org')
    expect(inject).toEqual(['storageDomain', 'humanInbox'])
    expect(Config({ ownerPrincipal: 'owner' })).toEqual({ ownerPrincipal: 'owner' })
    expect(() => Config({ ownerPrincipal: '' })).toThrow()
  })

  it('starts from the module plugin over the system clock', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx)
    ctx.provide('humanInbox', recordingInbox().inbox)
    await ctx.plugin({ name, inject, Config, apply }, Config({ ownerPrincipal: 'owner' }))
    const circle = await ctx.org.createCircle({ name: 'Live', purpose: 'Run', domains: ['live'] })
    expect(circle.coordinatorRole.length).toBeGreaterThan(0)
    const org = ctx.org
    await ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(ctx), 1)
    expect(() => org.circle(circle.id)).toThrow(OrgClosed)
    await expect(org.createCircle({ name: 'N', purpose: 'P', domains: [] })).rejects.toBeInstanceOf(OrgClosed)
  })

  it('rejects a blank owner before opening a domain', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx)
    ctx.provide('humanInbox', recordingInbox().inbox)
    const clock = createFakeClock(new Date('2026-11-12T12:00:00.000Z'))
    await expect(ctx.plugin(createOrgPlugin({ clock }), Config({ ownerPrincipal: ' ' }))).rejects.toBeInstanceOf(OrgInvalid)
    const circle = await ctx.storageDomain.open(circleDomainSpec)
    await circle.close()
  })

  it('closes domains opened before a later open fails', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx)
    ctx.provide('humanInbox', recordingInbox().inbox)
    let calls = 0
    const open = ctx.storageDomain.open.bind(ctx.storageDomain)
    vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec, migration) => {
      calls += 1
      if (calls === 2) throw new Error('role domain failed')
      return open(spec, migration)
    })
    const clock = createFakeClock(new Date('2026-11-12T12:00:00.000Z'))
    await expect(ctx.plugin(createOrgPlugin({ clock }), Config({ ownerPrincipal: 'owner' }))).rejects.toThrow('role domain failed')
    const circle = await ctx.storageDomain.open(circleDomainSpec)
    await circle.close()
  })

  it('rejects a backend without atomic batches and releases the domain', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx)
    ctx.provide('humanInbox', recordingInbox().inbox)
    const facet = ctx.storage.backend.get('memory').kv
    if (facet === undefined) throw new Error('memory backend has no kv facet')
    const open = facet.open.bind(facet)
    vi.spyOn(facet, 'open').mockImplementationOnce(async (descriptor) => {
      const unit = await open(descriptor)
      return {
        loadAll: unit.loadAll.bind(unit),
        putRecord: unit.putRecord.bind(unit),
        deleteRecord: unit.deleteRecord.bind(unit),
        setGlobal: unit.setGlobal.bind(unit),
        close: unit.close.bind(unit),
      }
    })
    const clock = createFakeClock(new Date('2026-11-12T12:00:00.000Z'))
    await expect(ctx.plugin(createOrgPlugin({ clock }), Config({ ownerPrincipal: 'owner' }))).rejects.toMatchObject({
      code: 'atomic-unsupported',
    })
    const circle = await ctx.storageDomain.open(circleDomainSpec)
    await circle.close()
  })
})

describe('seat handoff compare-and-set', () => {
  it('atomically closes the approved assignment and returns the same successor on immediate retry', async () => {
    const h = await boot()
    const { role } = await circleWithRole(h.org)
    const expected = await h.org.assign(role.id, agent)
    await h.clock.advance(1)
    const next = await h.org.handoffAssignment(expected, human)
    expect(next.member).toEqual(human)
    expect(h.org.assignments(role.id)).toEqual([{ ...expected, until: next.since }, next])
    expect(await h.org.handoffAssignment(expected, human)).toEqual(next)
    expect(h.org.coordinatorOf(role.circleId)).toEqual(human)
  })

  it('rejects same-tick handoff, closed expectations, missing rows and concurrent changes', async () => {
    const h = await boot()
    const { role } = await circleWithRole(h.org)
    const expected = await h.org.assign(role.id, agent)
    await expect(h.org.handoffAssignment(expected, human)).rejects.toBeInstanceOf(OrgAssignmentInvalid)
    await h.clock.advance(1)
    for (const stale of [{ ...expected, since: expected.since - 1 }, { ...expected, until: expected.since + 1 },
      { ...expected, member: human }]) {
      await expect(h.org.handoffAssignment(stale, human)).rejects.toBeInstanceOf(OrgAssignmentInvalid)
    }
    await h.org.assign(role.id, { kind: 'human', principal: 'other' })
    await expect(h.org.handoffAssignment(expected, human)).rejects.toBeInstanceOf(OrgAssignmentInvalid)
    await h.clock.advance(1)
    await h.org.assign(role.id, agent)
    await expect(h.org.handoffAssignment(expected, human)).rejects.toBeInstanceOf(OrgAssignmentInvalid)
    await h.clock.advance(1)
    await h.org.endAssignment(role.id)
    await expect(h.org.handoffAssignment(expected, human)).rejects.toBeInstanceOf(OrgAssignmentInvalid)
    await expect(h.org.handoffAssignment({ ...expected, roleId: RoleId('missing') }, human)).rejects.toBeInstanceOf(OrgRoleNotFound)
  })

  it('serializes competing handoffs without overwriting a winner', async () => {
    const h = await boot()
    const { role } = await circleWithRole(h.org)
    const expected = await h.org.assign(role.id, agent)
    await h.clock.advance(1)
    const results = await Promise.allSettled([
      h.org.handoffAssignment(expected, human),
      h.org.handoffAssignment(expected, { kind: 'human', principal: 'other' }),
    ])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(h.org.coordinatorOf(role.circleId)).toEqual(human)
  })
})


describe('durable seat handoff receipts', () => {
  it('replays the original result after restart and later ownership changes without restoring an old successor', async () => {
    const h = await boot()
    const { role } = await circleWithRole(h.org)
    const expected = await h.org.assign(role.id, agent)
    await h.clock.advance(1)
    const result = await h.org.handoffAssignment(expected, human)
    await h.clock.advance(1)
    const later = await h.org.assign(role.id, { kind: 'human', principal: 'later' })
    await h.ctx.fiber.dispose()
    const restored = await boot({ media: h.media })
    expect(await restored.org.handoffAssignment(expected, human)).toEqual(result)
    expect(restored.org.assignments(role.id).at(-1)).toEqual(later)
    await expect(restored.org.handoffAssignment({ ...expected, until: result.since }, human))
      .rejects.toBeInstanceOf(OrgAssignmentInvalid)
  })
})


it('assigns only vacant seats and preserves an earlier queued assignment', async () => {
  const { org, clock } = await boot()
  const { role } = await circleWithRole(org)
  const first = org.assign(role.id, human)
  const second = org.assignVacant(role.id, agent)
  await expect(first).resolves.toMatchObject({ member: human })
  await expect(second).rejects.toBeInstanceOf(OrgAssignmentInvalid)
  expect(org.assignments(role.id)).toEqual([await first])
  await clock.advance(1)
  await org.endAssignment(role.id)
  const seated = await org.assignVacant(role.id, agent)
  expect(org.assignments(role.id).at(-1)).toEqual(seated)
  await expect(org.assignVacant(role.id, human)).rejects.toBeInstanceOf(OrgAssignmentInvalid)
  await expect(org.assignVacant(RoleId('missing'), human)).rejects.toBeInstanceOf(OrgRoleNotFound)
})

it('updates circle fields, reparents, clears parent to root, and rejects cycles or unknown ids', async () => {
  const { org } = await boot()
  const root = await org.createCircle({ name: 'Root', purpose: 'Top', domains: ['ops'] })
  const child = await org.createCircle({ name: 'Child', purpose: 'Sub', domains: ['eng'], parent: root.id })
  const updated = await org.updateCircle(child.id, { name: 'Platform', purpose: 'Infra', domains: ['infra', 'ops'] })
  expect(updated).toMatchObject({ id: child.id, name: 'Platform', purpose: 'Infra', domains: ['infra', 'ops'], parent: root.id })
  const promoted = await org.updateCircle(child.id, { parent: null })
  expect(promoted.parent).toBeUndefined()
  await org.updateCircle(child.id, { parent: root.id })
  await expect(org.updateCircle(root.id, { parent: child.id })).rejects.toBeInstanceOf(OrgInvalid)
  await expect(org.updateCircle(child.id, { parent: child.id })).rejects.toBeInstanceOf(OrgInvalid)
  await expect(org.updateCircle(CircleId('missing'), { name: 'X' })).rejects.toBeInstanceOf(OrgCircleNotFound)
  await expect(org.updateCircle(child.id, { parent: CircleId('missing') })).rejects.toBeInstanceOf(OrgCircleNotFound)
})

it('keeps circle revisions across archive, restoration, restart, and stale edits', async () => {
  const { org, clock, ctx, media } = await boot()
  const root = await org.createCircle({ name: 'Root', purpose: 'Parent', domains: [] }, undefined, { actorId: 'owner' })
  const child = await org.createCircle({ name: 'Child', purpose: 'Leaf', domains: [], parent: root.id })
  await expect(org.setCircleArchived(root.id, true, { expectedRevision: 1 })).rejects.toMatchObject({ reason: 'active-children' })
  const role = await org.createRole({ circleId: child.id, name: 'Seat', purpose: 'Work', accountabilities: [] })
  await org.assign(role.id, human)
  await expect(org.setCircleArchived(child.id, true, { expectedRevision: 1 })).rejects.toMatchObject({ reason: 'held-roles' })
  await clock.advance(1)
  await org.endAssignment(role.id)
  const decision = await org.openDecision({ circleIds: [child.id], proposal: 'Open decision' })
  await expect(org.setCircleArchived(child.id, true, { expectedRevision: 1 })).rejects.toMatchObject({ reason: 'open-decisions' })
  await org.resolve(decision.id, 'accepted')
  await expect(org.updateCircle(child.id, { name: 'Edited' }, undefined, { expectedRevision: 1, actorId: 'owner' }))
    .resolves.toMatchObject({ name: 'Edited', revision: 2 })
  await expect(org.setCircleArchived(child.id, true, { expectedRevision: 1 })).rejects.toMatchObject({ reason: 'stale' })
  await org.setCircleArchived(child.id, true, { expectedRevision: 2, actorId: 'owner' })
  expect(org.circle(child.id)).toBeUndefined()
  expect(org.circle(child.id, true)).toMatchObject({ archivedAt: clock.now().getTime(), revision: 3 })
  await expect(org.assignVacant(role.id, human)).rejects.toMatchObject({ reason: 'parent-unavailable' })
  await org.setCircleArchived(root.id, true, { expectedRevision: 1 })
  await expect(org.setCircleArchived(child.id, false, { expectedRevision: 3 })).rejects.toMatchObject({ reason: 'parent-unavailable' })
  await org.setCircleArchived(root.id, false, { expectedRevision: 2 })
  await ctx.fiber.dispose()
  contexts.splice(contexts.indexOf(ctx), 1)
  const restored = (await boot({ media })).org
  await restored.setCircleArchived(child.id, false, { expectedRevision: 3 })
  expect(await restored.restoreCircleRevision(child.id, 1, { expectedRevision: 4 })).toMatchObject({ name: 'Child', revision: 5 })
  expect(restored.circleHistory(child.id, 3).map(entry => [entry.revision, entry.action])).toEqual([
    [5, 'restored-revision'], [4, 'restored'], [3, 'archived'],
  ])
  expect(restored.circleHistory(child.id, 3, 3)[0]).toMatchObject({ revision: 2, actorId: 'owner', before: { name: 'Child' }, after: { name: 'Edited' } })
})
