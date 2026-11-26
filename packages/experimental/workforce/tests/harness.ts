/** In-memory host for workforce tests: real human inbox and storage domains, stubbed org and residents. */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain, type FakeClock, type MemoryStorageMedia } from '@moonweaveai/dsh-agent-loop-testkit'
import { HumanInboxProvider, InboxItemId, inboxItemDomainSpec } from '@moonweaveai/dsh-experimental-human-inbox'
import { CircleId, RoleId, type Circle, type Role, type OrgService } from '@moonweaveai/dsh-experimental-org'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ApprovalRef, MemberRef, ResidentView, ScopeGrant } from '@moonweaveai/dsh-experimental-resident/types'
import {
  WorkforceProvider, requisitionDomainSpec, workforceRecordDomainSpec, workforceReviewSessionDomainSpec,
  type CapabilityGapSource, type Requisition, type RequisitionDraft, type WorkforceAssembler, type WorkforceLimits,
  type WorkforceRecord,
} from '../src/index.ts'

export const owner: MemberRef = { kind: 'human', principal: 'owner' }
export const stranger: MemberRef = { kind: 'human', principal: 'stranger' }
export const assistant: MemberRef = { kind: 'agent', resident: ResidentId('assistant') }
export const lead: MemberRef = { kind: 'agent', resident: ResidentId('lead') }
export const circle = CircleId('circle-1')
export const otherCircle = CircleId('circle-2')

export const LIMITS: WorkforceLimits = {
  ownerPrincipal: 'owner',
  dormancyRetentionDays: 45,
  temporaryMaxDays: 14,
  temporaryMaxDailyCostUsd: 5,
  probationPassRate: 0.75,
  maxHiresPerWeek: 2,
  maxHeadcountPerCircle: 12,
  overloadThreadsPerMember: 4,
  overloadDays: 3,
  gapScanMinutes: 15,
  scorecardImprovementPeriods: 2,
}

export const readScope: ScopeGrant = { scope: { kind: 'space-page', id: 'page-1' }, access: 'read' }
export const writeScope: ScopeGrant = { scope: { kind: 'space-page', id: 'page-2' }, access: 'write' }

export interface Harness {
  readonly roles: Map<string, Role>
  readonly domains: import('../src/service.ts').WorkforceDomains
  readonly org: Pick<OrgService, 'circle' | 'coordinatorOf' | 'roles' | 'role'>
  readonly ctx: Context
  readonly clock: FakeClock
  readonly inbox: HumanInboxProvider
  readonly workforce: WorkforceProvider
  readonly warnings: string[]
  /** Principal or resident who coordinates `circle`; change it to move the coordinator. */
  coordinator: { current: MemberRef }
  /** Charter scopes by resident id. */
  readonly charters: Map<string, readonly ScopeGrant[]>
  readonly gaps: { current: ReturnType<CapabilityGapSource['capabilityGaps']> }
  readonly provisioned: ResidentId[]
  readonly reassembled: WorkforceRecord[]
}

export interface SetupOptions {
  readonly media?: MemoryStorageMedia
  readonly residentViews?: Map<string, ResidentView>
  readonly activateProbation?: ResidentService['activateProbation']
  readonly urgencyPhrases?: readonly string[]
  readonly limits?: Partial<WorkforceLimits>
  readonly withGapSource?: boolean
  readonly withOffboarder?: boolean
  readonly getResidentControls?: import('../src/service.ts').WorkforceProviderOptions['getResidentControls']
  readonly withAssembler?: boolean
  /** Replaces inbox operations the service calls, to simulate a lost or inconsistent inbox. */
  readonly inboxPatch?: Partial<Pick<HumanInboxProvider, 'get' | 'audit' | 'decide' | 'post'>>
}

export async function setup(options: SetupOptions = {}): Promise<Harness> {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-11-12T09:00:00.000Z'))
  await mountMemoryStorageDomain(ctx, options.media === undefined ? {} : { media: options.media })
  const warnings: string[] = []
  const coordinator = { current: lead }
  const charters = new Map<string, readonly ScopeGrant[]>([[String(assistant.kind === 'agent' ? assistant.resident : ''), [readScope]]])
  const gaps: Harness['gaps'] = { current: [] }
  const provisioned: ResidentId[] = []
  const seatedRoles = new Map<string, string>()
  const reassembled: WorkforceRecord[] = []
  const inboxDomain = await ctx.storageDomain.open(inboxItemDomainSpec)
  const inbox = new HumanInboxProvider(ctx, inboxDomain, {
    clock, urgencyPhrases: options.urgencyPhrases ?? ['urgent'], expirySweepSeconds: 3600,
  })
  const domains = {
    requisition: await ctx.storageDomain.open(requisitionDomainSpec),
    record: await ctx.storageDomain.open(workforceRecordDomainSpec),
    reviewSessions: await ctx.storageDomain.open(workforceReviewSessionDomainSpec),
  }
  const roles = new Map<string, Role>([['analyst', { id: RoleId('analyst'), circleId: circle, name: 'Analyst',
    purpose: 'Analyze', accountabilities: [] }]])
  const org: Pick<OrgService, 'circle' | 'coordinatorOf' | 'roles' | 'role'> = {
    circle: (id: CircleId): Circle | undefined => id === circle || id === otherCircle
      ? { id, name: 'Circle', purpose: 'Work', domains: [], coordinatorRole: RoleId('role-1') }
      : undefined,
    coordinatorOf: id => id === circle ? coordinator.current : { kind: 'human', principal: 'other-lead' },
    roles: id => [...roles.values()].filter(role => role.circleId === id),
    role: id => roles.get(id),
  }
  const residents: Pick<ResidentService, 'get' | 'activateProbation'> = {
    activateProbation: options.activateProbation ?? (async () => 'already-active'),
    get: (id: ResidentId) => {
      const view = options.residentViews?.get(id)
      if (view !== undefined) return view
      const scopes = charters.get(id)
      return scopes === undefined ? undefined : { id, charter: { scopes, role: { roleId: seatedRoles.get(id) } } } as ResidentView
    },
  }
  const workforce = new WorkforceProvider(domains, {
    clock,
    ids: (() => { let n = 0; return () => String(++n) })(),
    limits: { ...LIMITS, ...options.limits },
    org,
    inbox: options.inboxPatch === undefined ? inbox : {
      urgencyPhrases: inbox.urgencyPhrases, post: inbox.post.bind(inbox), get: inbox.get.bind(inbox),
      audit: inbox.audit.bind(inbox), decide: inbox.decide.bind(inbox),
      ...options.inboxPatch,
    },
    residents,
    getResidentControls: options.getResidentControls ?? (() => ({
      fenceOffboarding: async () => undefined, releaseOffboardingFence: async () => undefined,
      isResidentFrozen: () => false,
    })),
    logger: { warn: message => warnings.push(message) },
    ...options.withGapSource === true ? { gapSource: { capabilityGaps: () => gaps.current } } : {},
  })
  if (options.withOffboarder !== false) workforce.registerOffboarder({ name: 'fixture-cleanup', run: async () => undefined })
  if (options.withAssembler !== false) {
    let n = 0
    const assembler: WorkforceAssembler = {
      assemble: (requisition) => {
        const id = ResidentId(`resident-${String(++n)}`)
        provisioned.push(id)
        const role = [...roles.values()].find(row => row.name === requisition.role)
        if (role !== undefined) { seatedRoles.set(id, role.id); charters.set(id, requisition.scopes) }
        return Promise.resolve(id)
      },
      reassemble: (record) => {
        reassembled.push(record)
        return Promise.resolve()
      },
    }
    workforce.registerAssembler(assembler)
  }
  ctx.effect(() => async () => {
    await workforce.close()
    await domains.reviewSessions.close()
    await domains.record.close()
    await domains.requisition.close()
    await inbox.close()
    await inboxDomain.close()
  }, 'workforce.test')
  return { roles, domains, org, ctx, clock, inbox, workforce, warnings, coordinator, charters, gaps, provisioned, reassembled }
}

export function standingDraft(overrides: Partial<RequisitionDraft> = {}): RequisitionDraft {
  return {
    role: 'Analyst',
    circleId: circle,
    purpose: 'Analyze weekly metrics.',
    accountabilities: ['Weekly report'],
    skills: ['sql'],
    tools: ['query'],
    scopes: [readScope],
    kpis: [{ metric: 'reports', target: 4 }],
    budget: { dailyCostLimitUsd: 20 },
    justification: 'Nobody covers analytics.',
    kind: 'standing',
    ...overrides,
  }
}

export function temporaryDraft(h: Harness, overrides: Partial<RequisitionDraft> = {}): RequisitionDraft {
  return standingDraft({
    kind: 'temporary',
    expiresAt: h.clock.now().getTime() + 3 * 86_400_000,
    budget: { dailyCostLimitUsd: 2 },
    ...overrides,
  })
}

/** Draft as the human owner's assistant would and approve it as the owner. */
export async function approvedRequisition(h: Harness, draft = standingDraft(), by: MemberRef = assistant): Promise<Requisition> {
  const drafted = await h.workforce.draftRequisition(by, draft)
  return h.workforce.decide(drafted.id, 'approved', owner, 'ok', drafted.revision)
}

/** Take a requisition through assembly and probation to `active`. */
export async function activeResident(h: Harness, draft = standingDraft()): Promise<WorkforceRecord> {
  const requisition = await approvedRequisition(h, draft)
  const assembled = await h.workforce.assemble(requisition.id)
  await h.workforce.startProbation(assembled.residentId)
  return h.workforce.completeProbation(assembled.residentId, { passRate: 0.9, evaluated: 30, safetyPassed: true })
}

/** Approve an inbox item as the owner and return the matching approval reference. */
export async function ownerApproves(h: Harness, itemId: string): Promise<ApprovalRef> {
  await h.inbox.decide(InboxItemId(itemId), 'approved', owner)
  return { kind: 'human', principal: 'owner', at: h.clock.now(), requestId: itemId }
}
