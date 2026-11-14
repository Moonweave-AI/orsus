/** Assembly test host: the workforce harness plus in-memory residents, role seats, budget accounts, and persona pages. */

import type { BudgetAccount, BudgetService } from '@moonweaveai/dsh-experimental-budget'
import type { Assignment, NewRole, OrgService, Role } from '@moonweaveai/dsh-experimental-org'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import type { ProvisionRequest, ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { CharterInvalid } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ApprovalRef, MemberRef, PageRef, ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import {
  RoleAssembler, RoleTemplateRegistry, SEED_ROLE_TEMPLATES, roleTemplateDomainSpec,
  type AssemblerOptions, type AssemblyLimits, type PersonaPageRequest, type Requisition, type RequisitionApproval,
} from '../src/index.ts'
import { setup, type Harness, type SetupOptions } from './harness.ts'

export const ASSEMBLY_LIMITS: AssemblyLimits = {
  ownerPrincipal: 'owner', monthlyDays: 30, breakerDailyFraction: 0.5, inboxScanPageSize: 2,
}

export interface AssemblyHarness extends Harness {
  readonly assembler: RoleAssembler
  readonly registry: RoleTemplateRegistry
  readonly options: AssemblerOptions
  readonly views: ResidentView[]
  readonly provisions: { readonly request: ProvisionRequest; readonly approval: ApprovalRef }[]
  readonly pages: Map<string, PageRef>
  readonly pageRequests: PersonaPageRequest[]
  readonly assignments: Map<string, Assignment[]>
  readonly accounts: BudgetAccount[]
  /** Calls to throw once, keyed by the operation name. */
  readonly failOnce: Set<'persona' | 'provision' | 'createRole' | 'assign' | 'account' | 'accountAfter'>
  /** Runs after `provision` stores its view, for simulating a concurrent change. */
  afterProvision: (view: ResidentView) => void
}

export interface AssemblySetup extends SetupOptions {
  readonly limits?: Partial<AssemblyLimits>
  readonly patch?: (options: AssemblerOptions) => AssemblerOptions
}

/** Build a harness whose workforce service uses a real `RoleAssembler` over fake neighbors. */
export async function assemblySetup(config: AssemblySetup = {}): Promise<AssemblyHarness> {
  const residentViews = new Map<string, ResidentView>()
  const h = await setup({ ...config, residentViews, withAssembler: false })
  const domain = await h.ctx.storageDomain.open(roleTemplateDomainSpec)
  h.ctx.effect(() => () => domain.close(), 'assembly.test.domain')
  const registry = new RoleTemplateRegistry(domain, 1024)
  await registry.seed(SEED_ROLE_TEMPLATES)
  const views: ResidentView[] = []
  const provisions: AssemblyHarness['provisions'] = []
  const pages = new Map<string, PageRef>()
  const pageRequests: PersonaPageRequest[] = []
  const assignments = new Map<string, Assignment[]>()
  const accounts: BudgetAccount[] = []
  const failOnce: AssemblyHarness['failOnce'] = new Set()
  const hooks = { afterProvision: (_view: ResidentView): void => undefined }
  const trip = (name: Parameters<typeof failOnce.delete>[0]): void => {
    if (failOnce.delete(name)) throw new Error(`injected ${name} failure`)
  }
  const residents: Pick<ResidentService, 'provision' | 'list' | 'validateCharter'> = {
    validateCharter: async (draft) => {
      if (draft.presetId !== 'resident' || draft.autonomy.spend > 2) {
        throw new CharterInvalid([{ kind: 'unknown-preset', path: 'presetId', message: 'invalid charter' }])
      }
    },
    provision: (request, approval) => {
      trip('provision')
      const id = ResidentId(`resident-${String(views.length + 1)}`)
      const view: ResidentView = {
        id, name: request.name, state: request.state ?? 'active', charterRevision: 1,
        charter: { ...request.charter, residentId: id, revision: 1 }, createdAt: 0,
      }
      views.push(view)
      residentViews.set(id, view)
      provisions.push({ request, approval })
      hooks.afterProvision(view)
      return Promise.resolve(view)
    },
    list: () => views,
  }
  const org: Pick<OrgService, 'roles' | 'createRole' | 'assignVacant' | 'assignments'> = {
    roles: circleId => [...h.roles.values()].filter(role => role.circleId === circleId),
    createRole: (input: NewRole) => {
      trip('createRole')
      const role: Role = { ...input, id: RoleId(`role-new-${String(h.roles.size)}`) }
      h.roles.set(role.id, role)
      return Promise.resolve(role)
    },
    assignVacant: (roleId, member: MemberRef) => {
      trip('assign')
      const list = assignments.get(roleId) ?? []
      if (list.some(item => item.until === undefined)) throw new Error('role is occupied')
      const now = h.clock.now().getTime()
      const closed = list.map(item => item.until === undefined ? { ...item, until: now } : item)
      const opened: Assignment = { roleId, member, since: now }
      assignments.set(roleId, [...closed, opened])
      return Promise.resolve(opened)
    },
    assignments: roleId => assignments.get(roleId) ?? [],
  }
  const budget: Pick<BudgetService, 'accountFor' | 'createAccount'> = {
    accountFor: owner => accounts.find(account => account.owner.kind === owner.kind && account.owner.ref === owner.ref),
    createAccount: (input) => {
      trip('account')
      const account: BudgetAccount = { ...input }
      accounts.push(account)
      trip('accountAfter')
      return Promise.resolve(account)
    },
  }
  const base: AssemblerOptions = {
    limits: { ...ASSEMBLY_LIMITS, ...config.limits },
    domain,
    templates: registry,
    residents,
    org,
    budget,
    inbox: {
      post: item => h.inbox.post(item), get: id => h.inbox.get(id), audit: id => h.inbox.audit(id),
      list: (principal, section, page) => h.inbox.list(principal, section, page),
    },
    personas: {
      create: (request) => {
        trip('persona')
        pageRequests.push(request)
        const existing = pages.get(request.requestId)
        if (existing !== undefined) return Promise.resolve(existing)
        const page: PageRef = { spaceId: 'space-1', pageId: `page-${String(pages.size + 1)}` }
        pages.set(request.requestId, page)
        return Promise.resolve(page)
      },
    },
  }
  const options = config.patch === undefined ? base : config.patch(base)
  const assembler = new RoleAssembler(options)
  h.workforce.registerAssembler(assembler)
  return {
    ...h, assembler, registry, options, views, provisions, pages, pageRequests, assignments, accounts, failOnce,
    get afterProvision() { return hooks.afterProvision },
    set afterProvision(value) { hooks.afterProvision = value },
  }
}

/**
 * Read the settlement of a requisition that was approved.
 * @param requisition - a requisition in `assembly`.
 * @returns its approval.
 */
export function approvalOf(requisition: Requisition): RequisitionApproval {
  if (requisition.approval === undefined) throw new Error('requisition has no approval')
  return requisition.approval
}

/** Build a second assembler over the same fakes with some options replaced. */
export function assemblerWith(h: AssemblyHarness, patch: (options: AssemblerOptions) => AssemblerOptions): RoleAssembler {
  return new RoleAssembler(patch(h.options))
}
