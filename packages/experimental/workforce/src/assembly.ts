/**
 * The workforce assembler: turns an approved requisition into a provisioned resident by composing a role template with
 * the requisition's overrides.
 * @module @moonweaveai/dsh-experimental-workforce/assembly
 */

import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { ResidentCredentialGrants } from './credential-grants.ts'
import { brandString } from '@moonweaveai/dsh-brand'
import type { BudgetService } from '@moonweaveai/dsh-experimental-budget'
import type { BudgetAccountId } from '@moonweaveai/dsh-experimental-budget/types'
import type { HumanInboxItem, HumanInboxService } from '@moonweaveai/dsh-experimental-human-inbox'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import type { OrgService, RoleId } from '@moonweaveai/dsh-experimental-org'
import { CharterInvalid } from '@moonweaveai/dsh-experimental-resident'
import type { ProvisionRequest, ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type {
  ApprovalRef, BudgetPolicy, CharterDraft, MemberRef, PageRef, ResidentId, ResidentView, ScopeRef,
} from '@moonweaveai/dsh-experimental-resident/types'
import {
  AssemblyStepFailed, ProvisioningApprovalInvalid, ProvisioningApprovalPending, ReassemblyUnavailable, TemplateNotFound,
} from './assembly-errors.ts'
import type { AssemblyStep } from './assembly-errors.ts'
import type { AssemblyProgress, roleTemplateDomainSpec } from './assembly-schema.ts'
import { normalizeRoleName, templateRef } from './assembly-types.ts'
import type { PersonaPageWriter, RoleTemplate, RoleTemplateService } from './assembly-types.ts'
import { AssemblyRefused } from './errors.ts'
import type { Requisition, RequisitionApproval, WorkforceAssembler, WorkforceRecord } from './types.ts'

const MICROS = 1_000_000

/** Tunables of the assembler; the plugin fills them from validated `Config`. */
export interface AssemblyLimits {
  /** Human who approves provisioning when an agent coordinator approved the requisition. */
  readonly ownerPrincipal: string
  /** A resident's monthly budget cap is its daily cap times this many days. */
  readonly monthlyDays: number
  /** A resident's breaker threshold is its daily cap times this fraction. */
  readonly breakerDailyFraction: number
  /** Inbox items read per page when looking for an earlier provisioning approval item. */
  readonly inboxScanPageSize: number
}

/** Neighbors the assembler calls. Tests substitute them. */
export interface AssemblerOptions {
  readonly limits: AssemblyLimits
  readonly domain: Domain<typeof roleTemplateDomainSpec>
  readonly templates: Pick<RoleTemplateService, 'get' | 'forRole'>
  readonly residents: Pick<ResidentService, 'provision' | 'list' | 'validateCharter'>
  readonly org: Pick<OrgService, 'roles' | 'createRole' | 'assignVacant' | 'assignments'>
  readonly budget: Pick<BudgetService, 'accountFor' | 'createAccount'>
  readonly inbox: Pick<HumanInboxService, 'post' | 'get' | 'audit' | 'list'>
  readonly personas: PersonaPageWriter
  /**
   * Open credential-grant ledger. Absent, a requisition that names credentials fails the credential-grants step.
   * @returns the ledger, or undefined when the offboarding host has not published it.
   */
  readonly credentialGrants?: () => ResidentCredentialGrants | undefined
  /**
   * Restore an archived resident after rehire commits `assembly`.
   * Absent, {@link RoleAssembler.reassemble} rejects with `ReassemblyUnavailable`.
   * @param record - the committed assembly record.
   * @param approval - the human approval consumed for the rehire.
   */
  readonly restore?: (record: WorkforceRecord, approval: ApprovalRef) => Promise<void>
}

/** Trigger text that ties a provisioning approval item to one requisition and, after expiry, one attempt. */
const APPROVAL_TRIGGER = 'workforce:assembly-approval'

function sameMember(a: MemberRef, b: MemberRef): boolean {
  return a.kind === 'human' ? b.kind === 'human' && b.principal === a.principal : b.kind === 'agent' && b.resident === a.resident
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

function bullets(values: readonly string[]): string {
  return values.map(value => `- ${value}`).join('\n')
}

/**
 * Build the Markdown of a persona page: the template persona followed by the requisition's own content.
 * The text depends only on the pinned template and the requisition, so a retry creates the same page.
 * @param template - the pinned template.
 * @param requisition - the approved requisition.
 * @returns the page body.
 */
export function personaText(template: RoleTemplate, requisition: Requisition): string {
  const sections: string[] = [template.persona.trim()]
  const add = (heading: string, lines: readonly string[]): void => {
    if (lines.length > 0) sections.push(`## ${heading}\n\n${bullets(lines)}`)
  }
  sections.push(`## Purpose\n\n${requisition.purpose}`)
  add('Accountabilities', requisition.accountabilities)
  add('Skills', unique([...template.skills, ...requisition.skills]))
  add('Tools', requisition.tools)
  add('Key results', requisition.kpis.map(kpi => kpi.target === undefined ? kpi.metric : `${kpi.metric} (target ${String(kpi.target)})`))
  sections.push(`---\n\nRole template ${templateRef(template)}. Requisition ${requisition.id}.`)
  return sections.join('\n\n')
}

/**
 * Merge a requisition's budget over a template's default budget.
 * @param template - source of defaults.
 * @param requisition - source of overrides; a field it omits keeps the template's value.
 * @returns the charter budget; its daily cost limit is always set.
 */
export function mergedBudget(template: RoleTemplate, requisition: Requisition): BudgetPolicy & { readonly dailyCostLimitUsd: number } {
  const tokens = requisition.budget.dailyTokenLimit ?? template.defaultBudget.dailyTokenLimit
  return {
    dailyCostLimitUsd: requisition.budget.dailyCostLimitUsd ?? template.defaultBudget.dailyCostLimitUsd,
    ...tokens === undefined ? {} : { dailyTokenLimit: tokens },
  }
}

/**
 * Provisions residents for approved requisitions. Every step looks for its own earlier output before acting, so a
 * retry after a crash resumes without creating a second page, resident, role seat, or account.
 */
export class RoleAssembler implements WorkforceAssembler {
  /** @param options - limits, storage, and the services the steps call. */
  constructor(private readonly options: AssemblerOptions) {}

  /** @inheritDoc */
  async assemble(requisition: Requisition, approval: RequisitionApproval): Promise<ResidentId> {
    const progress = await this.pinTemplate(requisition)
    const template = this.options.templates.get(progress.template.id, progress.template.version)
    if (template === undefined) throw new TemplateNotFound(requisition.role)
    const found = this.residentOn(progress.personaPage)
    if (found === undefined) {
      try {
        await this.options.residents.validateCharter(this.charterContent(requisition, template))
      } catch (error) {
        if (!(error instanceof CharterInvalid)) throw error
        throw new AssemblyRefused(requisition.id, error.message)
      }
    }
    const gate = found === undefined
      ? { approval: await this.provisioningApproval(requisition, approval, template) }
      : { found }
    const roleId = progress.roleId ?? await this.step(requisition, 'role', () => this.ensureRole(requisition, template))
    const personaPage = progress.personaPage ?? await this.step(requisition, 'persona-page', () => this.options.personas.create({
      requestId: `workforce-persona:${requisition.id}`,
      title: `${requisition.role} persona`,
      text: personaText(template, requisition),
    }))
    await this.save({ ...progress, roleId, personaPage })
    const resident = 'found' in gate ? gate.found : await this.step(requisition, 'resident', () => this.options.residents.provision(
      this.provisionRequest(requisition, template, roleId, personaPage), gate.approval,
    ))
    const credentialNames = requisition.credentials ?? []
    if (credentialNames.length > 0) {
      const grantApproval = 'approval' in gate
        ? gate.approval
        : await this.provisioningApproval(requisition, approval, template)
      await this.step(requisition, 'credential-grants', () => this.issueCredentialGrants(resident.id, grantApproval, credentialNames))
    }
    await this.step(requisition, 'assignment', () => this.assignSeat(roleId, resident.id))
    await this.step(requisition, 'budget-account', () => this.openAccount(template, requisition, resident.id))
    return resident.id
  }

  /** @inheritDoc */
  provisioned(requisition: Requisition): ResidentId | undefined {
    return this.residentOn(this.options.domain.table('assembly_progress').get(requisition.id)?.personaPage)?.id
  }

  /** @inheritDoc */
  reassemble(record: WorkforceRecord, approval: ApprovalRef): Promise<void> {
    const restore = this.options.restore
    if (restore === undefined) return Promise.reject(new ReassemblyUnavailable())
    return restore(record, approval)
  }

  private async pinTemplate(requisition: Requisition): Promise<AssemblyProgress> {
    const stored = this.options.domain.table('assembly_progress').get(requisition.id)
    if (stored !== undefined) return stored
    const template = this.options.templates.forRole(requisition.role)
    if (template === undefined) throw new TemplateNotFound(requisition.role)
    return this.save({ requisitionId: requisition.id, template: { id: template.id, version: template.version } })
  }

  private async save(progress: AssemblyProgress): Promise<AssemblyProgress> {
    await this.options.domain.table('assembly_progress').put(progress.requisitionId, progress)
    return progress
  }

  private async step<T>(requisition: Requisition, step: AssemblyStep, run: () => Promise<T> | T): Promise<T> {
    try {
      return await run()
    } catch (cause) {
      throw new AssemblyStepFailed(requisition.id, step, { cause })
    }
  }

  /**
   * Store the requisition's credential names on the open grant ledger.
   * @param residentId - resident receiving the grants.
   * @param approval - human approval that covers the names.
   * @param names - credential names. The caller has already rejected an empty list.
   */
  private async issueCredentialGrants(residentId: ResidentId, approval: ApprovalRef, names: readonly string[]): Promise<void> {
    const ledger = this.options.credentialGrants?.()
    if (ledger === undefined) throw new Error('Credential grants are not open.')
    await ledger.install(residentId, approval, names)
  }

  private residentOn(page: PageRef | undefined): ResidentView | undefined {
    if (page === undefined) return undefined
    return this.options.residents.list().find(view => view.charter.personaPage.spaceId === page.spaceId
      && view.charter.personaPage.pageId === page.pageId)
  }

  private provisionRequest(
    requisition: Requisition,
    template: RoleTemplate,
    roleId: RoleId,
    personaPage: PageRef,
  ): ProvisionRequest {
    return {
      name: requisition.portableImport?.residentName ?? requisition.role,
      charter: { ...this.charterContent(requisition, template), role: { title: requisition.role, roleId }, personaPage },
    }
  }

  private charterContent(requisition: Requisition, template: RoleTemplate): Omit<CharterDraft, 'role' | 'personaPage'> {
    const domains: ScopeRef[] = []
    for (const grant of requisition.scopes) {
      if (!domains.some(scope => scope.kind === grant.scope.kind && scope.id === grant.scope.id)) domains.push(grant.scope)
    }
    return {
      purpose: requisition.purpose,
      domains,
      accountabilities: requisition.accountabilities,
      duties: requisition.portableImport === undefined ? template.defaultDuties : [],
      autonomy: template.defaultAutonomy,
      budget: mergedBudget(template, requisition),
      scopes: requisition.scopes,
      escalation: [{ kind: 'human', principal: this.options.limits.ownerPrincipal }],
      quietHours: [],
      presetId: template.presetId,
      ...(requisition.capabilities !== undefined ? { capabilities: requisition.capabilities } : {}),
      kpis: requisition.kpis,
    }
  }

  /** Find a vacant seat in the circle with the requisition's role name, or create one that records the template. */
  private async ensureRole(requisition: Requisition, template: RoleTemplate): Promise<RoleId> {
    const { org } = this.options
    const wanted = normalizeRoleName(requisition.role)
    const vacant = org.roles(requisition.circleId).find(role => normalizeRoleName(role.name) === wanted
      && org.assignments(role.id).every(assignment => assignment.until !== undefined))
    if (vacant !== undefined) return vacant.id
    const created = await org.createRole({
      circleId: requisition.circleId,
      name: requisition.role,
      purpose: requisition.purpose,
      accountabilities: requisition.accountabilities,
      templateRef: templateRef(template),
    })
    return created.id
  }

  private async assignSeat(roleId: RoleId, residentId: ResidentId): Promise<void> {
    const { org } = this.options
    const open = org.assignments(roleId).find(assignment => assignment.until === undefined)
    if (open === undefined) {
      await org.assignVacant(roleId, { kind: 'agent', resident: residentId })
      return
    }
    if (!sameMember(open.member, { kind: 'agent', resident: residentId })) {
      throw new Error(`role '${roleId}' was filled by another member while the resident was provisioned`)
    }
  }

  private async openAccount(template: RoleTemplate, requisition: Requisition, residentId: ResidentId): Promise<void> {
    const { budget, limits } = this.options
    const owner = { kind: 'resident', ref: residentId } as const
    if (budget.accountFor(owner) !== undefined) return
    const daily = Math.round(mergedBudget(template, requisition).dailyCostLimitUsd * MICROS)
    await budget.createAccount({
      id: brandString<BudgetAccountId>(`budget-${residentId}`),
      owner,
      daily,
      monthly: daily * limits.monthlyDays,
      breakerRate: Math.max(1, Math.round(daily * limits.breakerDailyFraction)),
    })
  }

  /**
   * Resolve the human approval that authorizes provisioning. A human's decision on the requisition carries it.
   * An agent coordinator's decision does not, so the owner decides one inbox item per requisition revision.
   */
  private async provisioningApproval(
    requisition: Requisition,
    approval: RequisitionApproval,
    template: RoleTemplate,
  ): Promise<ApprovalRef> {
    const { inbox } = this.options
    if (approval.by.kind === 'human' && approval.inboxItemId !== undefined) {
      const id = InboxItemId(approval.inboxItemId)
      const trigger = `workforce:requisition:${requisition.id}:${String(approval.revision)}`
      const item = inbox.get(id)
      const decision = inbox.audit(id).at(-1)
      if (item?.state !== 'approved' || item.basis.trigger !== trigger
        || decision?.actor.kind !== 'human' || decision.actor.principal !== approval.by.principal) {
        throw new ProvisioningApprovalInvalid(requisition.id, 'the inbox does not hold the recorded approval of this revision')
      }
      return { kind: 'human', principal: approval.by.principal, at: new Date(decision.at), requestId: item.id }
    }
    const base = `${APPROVAL_TRIGGER}:${requisition.id}:${String(approval.revision)}`
    const items = this.approvalItems(base, approval.by)
    const latest = items[0]
    if (latest === undefined) return this.awaitOwner(requisition, approval, template, base)
    switch (latest.state) {
      case 'open': throw new ProvisioningApprovalPending(requisition.id, latest.id)
      case 'expired': return this.awaitOwner(requisition, approval, template, `${base}:retry:${String(items.length)}`)
      case 'rejected': throw new AssemblyRefused(requisition.id, this.rejection(latest))
      case 'approved': return this.ownerApproval(requisition, latest)
      case 'done': throw new ProvisioningApprovalInvalid(requisition.id, 'the approval item was closed without a decision')
    }
  }

  private rejection(item: HumanInboxItem): string {
    const entry = this.options.inbox.audit(item.id).at(-1)
    const who = entry?.actor.kind === 'human' ? entry.actor.principal : this.options.limits.ownerPrincipal
    return `provisioning was rejected by ${who}${entry?.note === undefined || entry.note === '' ? '' : `: ${entry.note}`}`
  }

  private ownerApproval(requisition: Requisition, item: HumanInboxItem): ApprovalRef {
    const entry = this.options.inbox.audit(item.id).at(-1)
    const owner = this.options.limits.ownerPrincipal
    if (entry?.actor.kind !== 'human' || entry.actor.principal !== owner) {
      throw new ProvisioningApprovalInvalid(requisition.id, `the owner '${owner}' did not decide the approval item`)
    }
    return { kind: 'human', principal: owner, at: new Date(entry.at), requestId: item.id }
  }

  /** Items this requisition revision's earlier attempts posted to the owner, newest first. */
  private approvalItems(base: string, from: MemberRef): HumanInboxItem[] {
    const { inbox, limits } = this.options
    const found: HumanInboxItem[] = []
    for (let offset = 0; ;) {
      const page = inbox.list(limits.ownerPrincipal, 'approval', { offset, limit: limits.inboxScanPageSize })
      for (const item of page.items) {
        const trigger = item.basis.trigger
        const ours = trigger === base || trigger?.startsWith(`${base}:retry:`) === true
        if (ours && item.kind === 'approval' && sameMember(item.from, from)
          && item.to.length === 1 && item.to[0] === limits.ownerPrincipal) found.push(item)
      }
      offset += page.items.length
      if (page.items.length === 0 || offset >= page.total) return found
    }
  }

  private async awaitOwner(
    requisition: Requisition,
    approval: RequisitionApproval,
    template: RoleTemplate,
    trigger: string,
  ): Promise<never> {
    const facts = {
      requisition: requisition.id, revision: approval.revision, role: requisition.role, circle: requisition.circleId,
      kind: requisition.kind, template: templateRef(template),
      scopes: requisition.scopes, tools: requisition.tools, budget: mergedBudget(template, requisition),
      ...(requisition.capabilities === undefined ? {} : { capabilities: requisition.capabilities }),
    }
    const item = await this.options.inbox.post({
      kind: 'approval',
      to: [this.options.limits.ownerPrincipal],
      from: approval.by,
      title: `Provision resident: ${requisition.role} (${requisition.kind})`,
      body: 'A coordinator approved this requisition. Approve to create the resident, its persona page, role seat, and budget.\n\n'
        + `Circle: ${requisition.circleId}\nRequisition: ${requisition.id} revision ${String(approval.revision)}`,
      basis: { trigger, diff: JSON.stringify(facts) },
    })
    throw new ProvisioningApprovalPending(requisition.id, item.id)
  }
}
