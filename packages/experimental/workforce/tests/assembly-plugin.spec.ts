import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import type { BudgetAccount, BudgetService } from '@moonweaveai/dsh-experimental-budget'
import { HumanInboxProvider, InboxItemId, inboxItemDomainSpec } from '@moonweaveai/dsh-experimental-human-inbox'
import { CircleId, RoleId } from '@moonweaveai/dsh-experimental-org'
import type { Assignment, Circle, OrgService, Role } from '@moonweaveai/dsh-experimental-org'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { MemberRef, ResidentView, ScopeGrant } from '@moonweaveai/dsh-experimental-resident/types'
import {
  AssemblyConfig, Config, ReassemblyUnavailable, SEED_ROLE_TEMPLATES, WorkforceOffboarding, assemblyInject, assemblyName,
  createAssemblyPlugin, createWorkforcePlugin, roleTemplateDomainSpec, type RequisitionDraft,
} from '../src/index.ts'
import { readScope } from './harness.ts'

const leadScopes: readonly ScopeGrant[] = [readScope]

const contexts: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const owner: MemberRef = { kind: 'human', principal: 'owner' }
const leadId = ResidentId('lead')
const assistantId = ResidentId('assistant')
const lead: MemberRef = { kind: 'agent', resident: leadId }
const assistant: MemberRef = { kind: 'agent', resident: assistantId }
const circle = CircleId('circle-1')

interface Host {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly inbox: HumanInboxProvider
  readonly pages: Record<string, unknown>[]
  readonly views: ResidentView[]
  readonly accounts: BudgetAccount[]
  readonly assignments: Assignment[]
  readonly failures: { provision: boolean }
  readonly warnings: string[]
}

async function host(): Promise<Host> {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(new Date('2026-11-12T09:00:00.000Z'))
  await mountMemoryStorageDomain(ctx)
  const inboxDomain = await ctx.storageDomain.open(inboxItemDomainSpec)
  const inbox = new HumanInboxProvider(ctx, inboxDomain, { clock, urgencyPhrases: ['urgent'], expirySweepSeconds: 3600 })
  ctx.effect(() => async () => { await inbox.close(); await inboxDomain.close() }, 'plugin.test.inbox')
  const roles: Role[] = [{ id: RoleId('analyst'), circleId: circle, name: 'Analyst', purpose: 'Analyze', accountabilities: [] }]
  const assignments: Assignment[] = []
  const views: ResidentView[] = []
  const accounts: BudgetAccount[] = []
  const pages: Record<string, unknown>[] = []
  const failures = { provision: false }
  const circleRow: Circle = { id: circle, name: 'C', purpose: 'p', domains: [], coordinatorRole: RoleId('coordinator') }
  const org: Pick<OrgService, 'circle' | 'coordinatorOf' | 'roles' | 'role' | 'createRole' | 'assignVacant' | 'assignments'> = {
    circle: id => id === circle ? circleRow : undefined,
    coordinatorOf: () => lead,
    roles: () => roles,
    role: id => roles.find(role => role.id === id),
    createRole: (input) => {
      const role: Role = { ...input, id: RoleId(`role-${String(roles.length)}`) }
      roles.push(role)
      return Promise.resolve(role)
    },
    assignVacant: (roleId, member) => {
      const assignment: Assignment = { roleId, member, since: clock.now().getTime() }
      assignments.push(assignment)
      return Promise.resolve(assignment)
    },
    assignments: roleId => assignments.filter(item => item.roleId === roleId),
  }
  const residents: Pick<ResidentService, 'get' | 'provision' | 'list' | 'validateCharter' | 'registerAdmissionPrecondition' | 'activateProbation'> = {
    get: id => views.find(view => view.id === id) ?? (id === leadId || id === assistantId
      ? { id, charter: { scopes: leadScopes } } as ResidentView : undefined),
    validateCharter: async () => undefined,
    activateProbation: async (id) => {
      const index = views.findIndex(view => view.id === id)
      const current = views[index]
      if (current?.state === 'active') return 'already-active'
      if (current?.state !== 'probation') return 'ineligible'
      views[index] = { ...current, state: 'active' }
      return 'activated'
    },
    provision: (request) => {
      if (failures.provision) return Promise.reject(new Error('provision exploded'))
      const id = ResidentId(`resident-${String(views.length + 1)}`)
      const view: ResidentView = {
        id, name: request.name, state: 'active', charterRevision: 1,
        charter: { ...request.charter, residentId: id, revision: 1 }, createdAt: 0,
      }
      views.push(view)
      return Promise.resolve(view)
    },
    list: () => views,
    registerAdmissionPrecondition: () => () => undefined,
  }
  const budget: Pick<BudgetService, 'accountFor' | 'createAccount'> = {
    accountFor: () => undefined,
    createAccount: (input) => {
      accounts.push({ ...input })
      return Promise.resolve({ ...input })
    },
  }
  ctx.provide('humanInbox', inbox)
  ctx.provide('org', org as OrgService)
  ctx.provide('residents', residents as ResidentService)
  ctx.provide('budget', budget as BudgetService)
  ctx.provide('spaceRegistry', {
    createPage: (input: Record<string, unknown>) => {
      pages.push(input)
      return Promise.resolve({ page: { id: `page-${String(pages.length)}` } })
    },
  } as never)
  const warnings: string[] = []
  vi.spyOn(ctx.logger, 'warn').mockImplementation((...args: unknown[]) => { warnings.push(args.map(String).join(' ')) })
  return { ctx, clock, inbox, pages, views, accounts, assignments, failures, warnings }
}

const draft = (h: Host, overrides: Partial<RequisitionDraft> = {}): RequisitionDraft => ({
  role: 'Analyst', circleId: circle, purpose: 'Analyze weekly metrics.', accountabilities: ['Weekly report'], skills: ['sql'],
  tools: ['query'], scopes: [{ scope: { kind: 'space-page', id: 'page-1' }, access: 'read' }], kpis: [],
  budget: { dailyCostLimitUsd: 2 }, justification: 'Nobody covers analytics.', kind: 'temporary',
  expiresAt: h.clock.now().getTime() + 86_400_000, ...overrides,
})

const start = async (h: Host, assembly: Record<string, unknown> | 'none' = { spaceId: 'space-1' }): Promise<void> => {
  await h.ctx.plugin(createWorkforcePlugin({ clock: h.clock, ids: (() => { let n = 0; return () => String(++n) })() }),
    Config({ ownerPrincipal: 'owner', ...assembly === 'none' ? {} : { assembly } } as never))
}

/** Draft as the assistant and let the agent coordinator approve, so provisioning needs the owner. */
async function coordinatorApproved(h: Host) {
  const drafted = await h.ctx.workforce.draftRequisition(assistant, draft(h))
  return h.ctx.workforce.decide(drafted.id, 'approved', lead, undefined, 1)
}

const provisioningItem = (h: Host) => h.inbox.list('owner', 'approval', { limit: 10 }).items
  .find(item => item.basis.trigger?.startsWith('workforce:assembly-approval:') === true)

describe('assembly configuration', () => {
  it('needs a Space, and takes defaults for everything else', () => {
    expect(AssemblyConfig({ spaceId: 's' })).toEqual({
      spaceId: 's', maxStoredTemplateVersions: 1024, monthlyDays: 30, breakerDailyFraction: 0.5,
      inboxScanPageSize: 100, resumeOnDecision: true,
    })
    expect(AssemblyConfig({ spaceId: 's', parentPageId: 'p' }).parentPageId).toBe('p')
  })

  it.each<[string, Record<string, unknown>]>([
    ['a missing Space', {}],
    ['too few stored versions for seeds', { spaceId: 's', maxStoredTemplateVersions: 7 }],
    ['a fractional stored version limit', { spaceId: 's', maxStoredTemplateVersions: 8.5 }],
    ['a blank Space', { spaceId: '' }],
    ['a blank parent page', { spaceId: 's', parentPageId: '' }],
    ['a fractional month', { spaceId: 's', maxStoredTemplateVersions: 1024, monthlyDays: 1.5 }],
    ['zero month days', { spaceId: 's', maxStoredTemplateVersions: 1024, monthlyDays: 0 }],
    ['a breaker fraction above 1', { spaceId: 's', breakerDailyFraction: 1.5 }],
    ['a breaker fraction of 0', { spaceId: 's', breakerDailyFraction: 0 }],
    ['a scan page of 0', { spaceId: 's', inboxScanPageSize: 0 }],
    ['a scan page above 500', { spaceId: 's', inboxScanPageSize: 501 }],
  ])('rejects %s at load', (_name, input) => {
    expect(() => AssemblyConfig(input as never)).toThrow()
  })

  it('is optional in the workforce config and rejected there when invalid', () => {
    expect(Config({ ownerPrincipal: 'o' }).assembly).toBeUndefined()
    expect(Config({ ownerPrincipal: 'o', assembly: { spaceId: 's' } }).assembly)
      .toMatchObject({ spaceId: 's', maxStoredTemplateVersions: 1024, monthlyDays: 30 })
    expect(() => Config({ ownerPrincipal: 'o', assembly: {} } as never)).toThrow()
  })

  it('declares the services the child needs', () => {
    const plugin = createAssemblyPlugin({ ownerPrincipal: 'owner' })
    expect(plugin).toMatchObject({ name: assemblyName, inject: assemblyInject, Config: AssemblyConfig })
    expect(assemblyInject).toEqual(['workforce', 'storageDomain', 'humanInbox', 'org', 'residents', 'budget', 'spaceRegistry'])
  })
})

describe('assembly plugin', () => {
  it('provides neither templates nor an assembler without the assembly block', async () => {
    const h = await host()
    await start(h, 'none')
    expect(h.ctx.get('roleTemplates')).toBeUndefined()
    await expect(h.ctx.workforce.assemble('missing' as never)).rejects.toMatchObject({ code: 'requisition-not-found' })
  })

  it('provides seeded templates and registers the assembler, and withdraws both on dispose', async () => {
    const h = await host()
    const owned = await h.ctx.plugin(createWorkforcePlugin({ clock: h.clock }), Config({ ownerPrincipal: 'owner', assembly: { spaceId: 'space-1' } }))
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    expect(h.ctx.roleTemplates.list()).toHaveLength(SEED_ROLE_TEMPLATES.length)
    await owned.dispose()
    expect(h.ctx.get('roleTemplates')).toBeUndefined()
  })

  it('creates the persona page as the owner in the configured Space and parent', async () => {
    const h = await host()
    await start(h, { spaceId: 'space-1', parentPageId: 'parent-1' })
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const drafted = await h.ctx.workforce.draftRequisition(owner, { ...draft(h), kind: 'standing', expiresAt: undefined })
    const approved = await h.ctx.workforce.decide(drafted.id, 'approved', owner, undefined, 1)
    const record = await h.ctx.workforce.assemble(approved.id)
    expect(record.state).toBe('assembly')
    expect(h.pages).toEqual([expect.objectContaining({
      requestId: `workforce-persona:${approved.id}`, actorId: 'owner', spaceId: 'space-1', title: 'Analyst persona',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', parentId: 'parent-1',
    })])
    expect(String(h.pages[0]?.text)).toContain('You are an analyst.')
    expect(h.views[0]?.charter.personaPage).toEqual({ spaceId: 'space-1', pageId: 'page-1' })
    expect(h.accounts[0]).toMatchObject({ owner: { kind: 'resident', ref: record.residentId }, daily: 2_000_000 })
  })

  it('writes requisition credential names to the published grant ledger', async () => {
    const h = await host()
    const install = vi.fn(async () => [])
    h.ctx.provide('workforceCredentialGrants', { install } as never)
    await start(h)
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const drafted = await h.ctx.workforce.draftRequisition(owner, {
      ...draft(h), kind: 'standing', expiresAt: undefined, credentials: ['VAULT_API'],
    })
    const approved = await h.ctx.workforce.decide(drafted.id, 'approved', owner, undefined, 1)
    const record = await h.ctx.workforce.assemble(approved.id)
    expect(install).toHaveBeenCalledWith(record.residentId, expect.objectContaining({ kind: 'human' }), ['VAULT_API'])
  })

  it('creates persona pages at the top of the Space without a parent page', async () => {
    const h = await host()
    await start(h)
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const drafted = await h.ctx.workforce.draftRequisition(owner, { ...draft(h), kind: 'standing', expiresAt: undefined })
    await h.ctx.workforce.decide(drafted.id, 'approved', owner, undefined, 1)
    await h.ctx.workforce.assemble(drafted.id)
    expect(h.pages[0]).not.toHaveProperty('parentId')
  })

  it('stores templates in the role_template domain so they survive a restart', async () => {
    const h = await host()
    await start(h)
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const analyst = h.ctx.roleTemplates.forRole('Analyst')
    await h.ctx.roleTemplates.register({ ...analyst as NonNullable<typeof analyst>, version: 2, persona: 'second' })
    expect(h.ctx.roleTemplates.get(analyst?.id as never)?.version).toBe(2)
    expect(roleTemplateDomainSpec.name).toBe('role_template')
  })

  it('fails to load, closing its domain, when the seed templates cannot be stored', async () => {
    const h = await host()
    await start(h, 'none')
    const real = h.ctx.storageDomain.open.bind(h.ctx.storageDomain)
    let closed = 0
    h.ctx.storageDomain.open = async (spec, migration) => {
      const domain = await real(spec, migration)
      if (spec.name !== 'role_template') return domain
      let transactions = 0
      return new Proxy(domain, {
        get: (target, key) => {
          if (key === 'transaction') {
            return (run: never) => transactions++ === 0 ? target.transaction(run) : Promise.reject(new Error('disk full'))
          }
          if (key === 'close') return () => { closed += 1; return target.close() }
          const value: unknown = Reflect.get(target, key)
          return value
        },
      })
    }
    const child = createAssemblyPlugin({ ownerPrincipal: 'owner' })
    await expect(child.apply(h.ctx, AssemblyConfig({ spaceId: 'space-1' }))).rejects.toThrow('disk full')
    expect(closed).toBe(1)
  })

  it('fails to load when another assembler is already registered', async () => {
    const h = await host()
    await start(h, 'none')
    h.ctx.workforce.registerAssembler({ assemble: () => Promise.reject(new Error('other')), reassemble: () => Promise.resolve() })
    const child = createAssemblyPlugin({ ownerPrincipal: 'owner' })
    await expect(child.apply(h.ctx, AssemblyConfig({ spaceId: 'space-1' }))).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('resuming assembly when the owner decides', () => {
  it('assembles the requisition after the owner approves the provisioning item', async () => {
    const h = await host()
    await start(h)
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const requisition = await coordinatorApproved(h)
    await expect(h.ctx.workforce.assemble(requisition.id)).rejects.toMatchObject({ code: 'provisioning-approval-pending' })
    const item = provisioningItem(h)
    expect(item?.state).toBe('open')
    await h.inbox.decide(InboxItemId(item?.id ?? ''), 'approved', owner)
    await vi.waitFor(() => { expect(h.ctx.workforce.records()).toHaveLength(1) })
    expect(h.ctx.workforce.records()[0]).toMatchObject({ requisitionId: requisition.id, state: 'assembly' })
    expect(h.warnings).toEqual([])
  })

  it('ends the requisition quietly when the owner rejects', async () => {
    const h = await host()
    await start(h)
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const requisition = await coordinatorApproved(h)
    await expect(h.ctx.workforce.assemble(requisition.id)).rejects.toMatchObject({ code: 'provisioning-approval-pending' })
    await h.inbox.decide(InboxItemId(provisioningItem(h)?.id ?? ''), 'rejected', owner, 'not needed')
    await vi.waitFor(() => { expect(h.ctx.workforce.requisition(requisition.id)?.state).toBe('rejected') })
    expect(h.warnings).toEqual([])
  })

  it('logs a failed resumption and leaves the assembly resumable', async () => {
    const h = await host()
    await start(h)
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const requisition = await coordinatorApproved(h)
    await expect(h.ctx.workforce.assemble(requisition.id)).rejects.toMatchObject({ code: 'provisioning-approval-pending' })
    h.failures.provision = true
    await h.inbox.decide(InboxItemId(provisioningItem(h)?.id ?? ''), 'approved', owner)
    await vi.waitFor(() => { expect(h.warnings).toHaveLength(1) })
    expect(h.warnings[0]).toContain(`resuming assembly of requisition '${requisition.id}' failed`)
    expect(h.warnings[0]).toContain('provision exploded')
    h.failures.provision = false
    await expect(h.ctx.workforce.assemble(requisition.id)).resolves.toMatchObject({ requisitionId: requisition.id })
  })

  it('ignores decisions on items that are not provisioning approvals', async () => {
    const h = await host()
    await start(h)
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const plain = await h.inbox.post({ kind: 'approval', to: ['owner'], from: lead, title: 'Plain', body: 'x' })
    const odd = await h.inbox.post({
      kind: 'approval', to: ['owner'], from: lead, title: 'Odd', body: 'x', basis: { trigger: 'workforce:assembly-approval:a:b:c' },
    })
    await h.inbox.decide(plain.id, 'approved', owner)
    await h.inbox.decide(odd.id, 'approved', owner)
    expect(h.warnings).toEqual([])
    expect(h.ctx.workforce.records()).toEqual([])
  })

  it('does nothing on a decision when resumption is switched off', async () => {
    const h = await host()
    await start(h, { spaceId: 'space-1', resumeOnDecision: false })
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const requisition = await coordinatorApproved(h)
    await expect(h.ctx.workforce.assemble(requisition.id)).rejects.toMatchObject({ code: 'provisioning-approval-pending' })
    await h.inbox.decide(InboxItemId(provisioningItem(h)?.id ?? ''), 'approved', owner)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(h.ctx.workforce.records()).toEqual([])
    await expect(h.ctx.workforce.assemble(requisition.id)).resolves.toMatchObject({ requisitionId: requisition.id })
  })

  it('waits for a resumption in flight when it unloads', async () => {
    const h = await host()
    const owned = await h.ctx.plugin(createWorkforcePlugin({ clock: h.clock }), Config({ ownerPrincipal: 'owner', assembly: { spaceId: 'space-1' } }))
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    const requisition = await coordinatorApproved(h)
    await expect(h.ctx.workforce.assemble(requisition.id)).rejects.toMatchObject({ code: 'provisioning-approval-pending' })
    await h.inbox.decide(InboxItemId(provisioningItem(h)?.id ?? ''), 'approved', owner)
    await owned.dispose()
    expect(h.warnings.filter(line => line.includes('resuming assembly'))).toEqual([])
  })

  it('restores a rehired resident through workforce.rehire when offboarding is installed', async () => {
    const h = await host()
    await start(h)
    await vi.waitFor(() => { expect(h.ctx.get('roleTemplates')).toBeDefined() })
    h.ctx.provide('residentControls', {
      fenceOffboarding: async () => undefined, releaseOffboardingFence: async () => undefined, isResidentFrozen: () => false,
    } as never)
    h.ctx.workforce.registerOffboarder({ name: 'test', run: async () => undefined })
    const drafted = await h.ctx.workforce.draftRequisition(owner, { ...draft(h), kind: 'standing', expiresAt: undefined })
    const approved = await h.ctx.workforce.decide(drafted.id, 'approved', owner, undefined, 1)
    const assembled = await h.ctx.workforce.assemble(approved.id)
    await h.ctx.workforce.startProbation(assembled.residentId)
    const active = await h.ctx.workforce.completeProbation(assembled.residentId, { passRate: 1, evaluated: 4, safetyPassed: true, note: 'passed' })
    expect(h.ctx.residents.get(active.residentId)?.state).toBe('active')
    const offboarding = await h.ctx.workforce.proposeOffboarding(active.residentId, { kind: 'other', detail: 'Retire' }, owner)
    await h.inbox.decide(InboxItemId(offboarding.inboxItemId), 'approved', owner)
    await h.ctx.workforce.offboard(offboarding.id, { kind: 'human', principal: 'owner', at: h.clock.now(), requestId: offboarding.inboxItemId })
    expect(h.ctx.workforce.record(active.residentId)?.state).toBe('archived')
    const rehire = await h.ctx.workforce.proposeRehire(active.residentId, 'Return', owner)
    await h.inbox.decide(InboxItemId(rehire.inboxItemId), 'approved', owner)
    const approval = { kind: 'human' as const, principal: 'owner', at: h.clock.now(), requestId: rehire.inboxItemId }
    await expect(h.ctx.workforce.rehire(active.residentId, approval)).rejects.toEqual(new ReassemblyUnavailable())
    expect(h.ctx.workforce.record(active.residentId)?.state).toBe('assembly')
    const restore = vi.fn(async () => undefined)
    const provider: WorkforceOffboarding = Object.assign(Object.create(WorkforceOffboarding.prototype), { reassemble: restore })
    h.ctx.provide('workforceOffboarding', provider)
    await expect(h.ctx.workforce.rehire(active.residentId, approval)).resolves.toMatchObject({ state: 'assembly' })
    expect(restore).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'assembly', residentId: active.residentId }),
      expect.objectContaining({ requestId: approval.requestId, principal: 'owner', kind: 'human' }),
    )
  })
})
