import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { InboxItemId, InboxUrgencyRejected } from '@moonweaveai/dsh-experimental-human-inbox'
import type { HumanInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  AssemblyRefused, AssemblyStepFailed, ProvisioningApprovalInvalid, ProvisioningApprovalPending, ReassemblyUnavailable,
  RequisitionNotApproved, TemplateNotFound, personaText, mergedBudget, RoleTemplateId,
  type Requisition, type RoleTemplate,
} from '../src/index.ts'
import { approvalOf, assemblerWith, assemblySetup, type AssemblyHarness, type AssemblySetup } from './assembly-harness.ts'
import { credentialGrantDomainSpec, ResidentCredentialGrantLedger, type ResidentCredentialGrants } from '../src/credential-grants.ts'
import {
  approvedRequisition, assistant, circle, lead, owner, readScope, standingDraft, temporaryDraft, writeScope,
} from './harness.ts'

const contexts: Context[] = []
const boot = async (config?: AssemblySetup): Promise<AssemblyHarness> => {
  const h = await assemblySetup(config)
  contexts.push(h.ctx)
  return h
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const analyst = (h: AssemblyHarness): RoleTemplate => {
  const template = h.registry.forRole('Analyst')
  if (template === undefined) throw new Error('seed missing')
  return template
}

/** A temporary requisition approved by the agent coordinator, so it carries no inbox approval. */
async function coordinatorApproved(h: AssemblyHarness, overrides = {}): Promise<Requisition> {
  h.coordinator.current = lead
  const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h, overrides))
  return h.workforce.decide(draft.id, 'approved', lead, undefined, 1)
}

const provisioningItems = (h: AssemblyHarness): HumanInboxItem[] =>
  h.inbox.list('owner', undefined, { limit: 50 }).items.filter(item => item.basis.trigger?.startsWith('workforce:assembly-approval:') === true)

describe('assembly from a human-approved requisition', () => {
  it('provisions a resident from the template and the requisition, with the requisition approval', async () => {
    const h = await boot()
    const capabilities = {
      model: 'provider/analyst', systemPrompt: 'Review the data.\nCite each source.',
      skills: ['metrics'], mcpServers: ['local-reports'], plugins: ['report-tools'],
    }
    const requisition = await approvedRequisition(h, standingDraft({ scopes: [readScope, writeScope, readScope], capabilities }), owner)
    expect(h.workforce.requisition(requisition.id)?.capabilities).toEqual(capabilities)
    expect(JSON.parse(h.inbox.get(InboxItemId(requisition.request.inboxItemId))?.basis.diff ?? '{}')).toMatchObject({ capabilities })
    expect(h.registry.personaForAssembly(requisition.id)).toBeUndefined()
    const record = await h.workforce.assemble(requisition.id)
    expect(h.provisions).toHaveLength(1)
    const { request, approval } = h.provisions[0] ?? (() => { throw new Error('no provision') })()
    expect(request).toMatchObject({ name: 'Analyst' })
    expect(request.charter).toMatchObject({
      role: { title: 'Analyst', roleId: 'analyst' },
      purpose: 'Analyze weekly metrics.',
      accountabilities: ['Weekly report'],
      presetId: analyst(h).presetId,
      autonomy: analyst(h).defaultAutonomy,
      budget: { dailyCostLimitUsd: 20 },
      scopes: [readScope, writeScope, readScope],
      domains: [readScope.scope, writeScope.scope],
      escalation: [{ kind: 'human', principal: 'owner' }],
      quietHours: [],
      kpis: [{ metric: 'reports', target: 4 }],
      personaPage: { spaceId: 'space-1', pageId: 'page-1' },
    })
    expect(request.charter.duties).toEqual(analyst(h).defaultDuties)
    expect(h.views[0]?.charter.capabilities).toEqual(capabilities)
    expect(h.registry.personaForAssembly(requisition.id)).toEqual(request.charter.personaPage)
    expect(approval).toMatchObject({ kind: 'human', principal: 'owner', requestId: requisition.request.inboxItemId })
    expect(record).toMatchObject({ state: 'assembly', residentId: h.views[0]?.id, roleId: 'analyst' })
  })

  it('writes the persona page from the template and the requisition', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h, standingDraft({ skills: ['sql', 'research'] }))
    await h.workforce.assemble(requisition.id)
    const page = h.pageRequests[0]
    expect(page?.requestId).toBe(`workforce-persona:${requisition.id}`)
    expect(page?.title).toBe('Analyst persona')
    expect(page?.text).toBe(personaText(analyst(h), requisition))
    expect(page?.text).toContain('You are an analyst.')
    expect(page?.text).toContain('## Skills\n\n- research\n- summarization\n- source-credibility\n- sql')
    expect(page?.text).toContain('## Tools\n\n- query')
    expect(page?.text).toContain('- reports (target 4)')
    expect(page?.text).toContain(`Role template analyst@1. Requisition ${requisition.id}.`)
  })

  it('omits empty persona sections and targetless key results', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h, standingDraft({ tools: [], accountabilities: [], kpis: [{ metric: 'quality' }] }))
    const text = personaText(analyst(h), requisition)
    expect(text).not.toContain('## Tools')
    expect(text).not.toContain('## Accountabilities')
    expect(text).toContain('## Key results\n\n- quality\n')
  })

  it('opens a budget account sized from the merged daily limit and assigns the seat', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h)
    const record = await h.workforce.assemble(requisition.id)
    expect(h.accounts).toEqual([{
      id: 'budget-resident-1', owner: { kind: 'resident', ref: record.residentId },
      daily: 20_000_000, monthly: 600_000_000, breakerRate: 10_000_000,
    }])
    const seats = h.assignments.get('analyst')
    expect(seats).toHaveLength(1)
    expect(seats?.[0]).toMatchObject({ roleId: 'analyst', member: { kind: 'agent', resident: record.residentId } })
    expect(seats?.[0]?.until).toBeUndefined()
  })

  it('takes a configured monthly horizon and breaker fraction', async () => {
    const h = await boot({ limits: { monthlyDays: 10, breakerDailyFraction: 0.25 } })
    await h.workforce.assemble((await approvedRequisition(h)).id)
    expect(h.accounts[0]).toMatchObject({ daily: 20_000_000, monthly: 200_000_000, breakerRate: 5_000_000 })
  })

  it('keeps the template budget for fields the requisition omits and overrides the rest', async () => {
    const h = await boot()
    const template = analyst(h)
    const requisition = await approvedRequisition(h, standingDraft({ budget: { dailyTokenLimit: 5000 } }))
    expect(mergedBudget(template, requisition))
      .toEqual({ dailyCostLimitUsd: template.defaultBudget.dailyCostLimitUsd, dailyTokenLimit: 5000 })
    expect(mergedBudget({ ...template, defaultBudget: { dailyCostLimitUsd: 3, dailyTokenLimit: 100 } }, requisition))
      .toEqual({ dailyCostLimitUsd: 3, dailyTokenLimit: 5000 })
    expect(mergedBudget(template, { ...requisition, budget: {} })).toEqual({ dailyCostLimitUsd: template.defaultBudget.dailyCostLimitUsd })
  })

  it('selects the template by role name ignoring case and spacing', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h, standingDraft({ role: '  analyst ' }))
    const record = await h.workforce.assemble(requisition.id)
    expect(record.roleId).toBe('analyst')
    expect(h.provisions[0]?.request.charter.presetId).toBe(analyst(h).presetId)
  })

  it('reuses a vacant seat and creates a new one, recording the template, when the seat is filled', async () => {
    const h = await boot()
    const first = await approvedRequisition(h)
    const second = await approvedRequisition(h)
    const a = await h.workforce.assemble(first.id)
    const b = await h.workforce.assemble(second.id)
    expect(a.roleId).toBe('analyst')
    expect(b.roleId).toBe(h.provisions[1]?.request.charter.role?.roleId)
    const created = [...h.roles.values()].filter(role => role.templateRef !== undefined)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ circleId: circle, name: 'Analyst', templateRef: 'analyst@1' })
    expect(h.provisions[1]?.request.charter.role?.roleId).toBe(created[0]?.id)
    expect(h.assignments.get(created[0]?.id ?? '')).toHaveLength(1)
  })

  it('fails with a typed error when no template serves the role, then succeeds once one is registered', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h, standingDraft({ role: 'Astronaut' }))
    await expect(h.workforce.assemble(requisition.id)).rejects.toEqual(new TemplateNotFound('Astronaut'))
    expect(h.provisions).toHaveLength(0)
    await h.registry.register({ ...analyst(h), id: RoleTemplateId('astronaut'), name: 'Astronaut' })
    await expect(h.workforce.assemble(requisition.id)).resolves.toMatchObject({ role: 'Astronaut' })
  })

  it('fails when the pinned template version is no longer stored', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h)
    await h.options.domain.table('assembly_progress').put(requisition.id, {
      requisitionId: requisition.id, template: { id: RoleTemplateId('analyst'), version: 9 },
    })
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(TemplateNotFound)
  })
})

describe('resuming an interrupted assembly', () => {
  it('pins the template version when assembly starts, so a newer version does not change a retry', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h)
    h.failOnce.add('persona')
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(AssemblyStepFailed)
    await h.registry.register({ ...analyst(h), version: 2, presetId: 'newer-preset' })
    await h.workforce.assemble(requisition.id)
    expect(h.provisions[0]?.request.charter.presetId).toBe('resident')
    expect(h.pageRequests[0]?.text).toContain('Role template analyst@1.')
  })

  it.each([
    ['role', 'createRole'],
    ['persona-page', 'persona'],
    ['resident', 'provision'],
    ['assignment', 'assign'],
    ['budget-account', 'account'],
  ] as const)('names the %s step when it fails and finishes without duplicates on retry', async (step, operation) => {
    const h = await boot({ })
    const second = operation === 'createRole'
    if (second) await h.workforce.assemble((await approvedRequisition(h)).id)
    const requisition = await approvedRequisition(h)
    h.failOnce.add(operation)
    const failure = await h.workforce.assemble(requisition.id).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(AssemblyStepFailed)
    expect(failure).toMatchObject({ id: requisition.id, step, code: 'assembly-step-failed' })
    expect((failure as AssemblyStepFailed).cause).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain(`injected ${operation} failure`)
    expect(h.workforce.record(h.views[second ? 1 : 0]?.id ?? ResidentId('none'))).toBeUndefined()
    const record = await h.workforce.assemble(requisition.id)
    expect(h.views).toHaveLength(second ? 2 : 1)
    expect(h.pages.size).toBe(second ? 2 : 1)
    expect(h.accounts.filter(account => account.owner.ref === record.residentId)).toHaveLength(1)
    const seats = [...h.assignments.values()].flat().filter(item => item.until === undefined && item.member.kind === 'agent'
      && item.member.resident === record.residentId)
    expect(seats).toHaveLength(1)
  })

  it('reuses the resident, the seat, and the account that an earlier attempt created', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h)
    h.failOnce.add('accountAfter')
    await expect(h.workforce.assemble(requisition.id)).rejects.toMatchObject({ step: 'budget-account' })
    expect(h.accounts).toHaveLength(1)
    const record = await h.workforce.assemble(requisition.id)
    expect(h.views).toHaveLength(1)
    expect(h.accounts).toHaveLength(1)
    expect(h.assignments.get('analyst')).toHaveLength(1)
    expect(record.residentId).toBe(h.views[0]?.id)
  })

  it('reports a resident from an unfinished assembly as still assembling', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h)
    h.failOnce.add('account')
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(AssemblyStepFailed)
    const provisioned = h.views[0]!.id
    expect(h.workforce.record(provisioned)).toBeUndefined()
    expect(h.workforce.assembling(provisioned)).toBe(true)
    expect(h.workforce.assembling(ResidentId('unrelated'))).toBe(false)
    await h.workforce.assemble(requisition.id)
    expect(h.workforce.assembling(provisioned)).toBe(false)
  })

  it('skips the approval check once the resident exists', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h)
    h.failOnce.add('account')
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(AssemblyStepFailed)
    const blind = assemblerWith(h, options => ({ ...options, inbox: { ...options.inbox, get: () => undefined } }))
    await expect(blind.assemble(requisition, approvalOf(requisition))).resolves.toBe(h.views[0]?.id)
  })

  it('stops when another member took the seat while the resident was provisioned', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h)
    h.afterProvision = () => {
      h.assignments.set('analyst', [{ roleId: RoleId('analyst'), member: { kind: 'agent', resident: ResidentId('intruder') }, since: 0 }])
    }
    const failure = await h.workforce.assemble(requisition.id).then(() => undefined, (error: unknown) => error)
    expect(failure).toMatchObject({ step: 'assignment' })
    expect((failure as Error).message).toContain("role 'analyst' was filled by another member")
    expect(h.accounts).toHaveLength(0)
  })
})

describe('approval of provisioning by an agent coordinator', () => {
  it('posts one inbox item to the owner and stays in assembly until the owner decides', async () => {
    const h = await boot()
    const requisition = await coordinatorApproved(h)
    expect(requisition.approval).toMatchObject({ by: lead })
    expect(requisition.approval?.inboxItemId).toBeUndefined()
    const failure = await h.workforce.assemble(requisition.id).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(ProvisioningApprovalPending)
    const items = provisioningItems(h)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'approval', to: ['owner'], from: lead, state: 'open' })
    expect(items[0]?.basis.trigger).toBe(`workforce:assembly-approval:${requisition.id}:1`)
    expect(failure).toMatchObject({ code: 'provisioning-approval-pending', id: requisition.id, inboxItemId: items[0]?.id })
    expect(h.views).toHaveLength(0)
    expect(h.pages.size).toBe(0)
    expect(h.workforce.requisition(requisition.id)?.state).toBe('assembly')
    expect(h.workforce.records()).toEqual([])
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    expect(provisioningItems(h)).toHaveLength(1)
  })

  it('finds the item among several pages of inbox items', async () => {
    const h = await boot()
    const requisition = await coordinatorApproved(h)
    for (let index = 0; index < 5; index += 1) {
      await h.inbox.post({ kind: 'approval', to: ['owner'], from: lead, title: `Other ${String(index)}`, body: 'x' })
    }
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    await h.clock.advance(1000)
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    expect(provisioningItems(h)).toHaveLength(1)
  })

  it('provisions with the owner approval after the owner approves the item', async () => {
    const h = await boot()
    const requisition = await coordinatorApproved(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    const item = provisioningItems(h)[0] as HumanInboxItem
    await h.inbox.decide(item.id, 'approved', owner, 'go')
    const record = await h.workforce.assemble(requisition.id)
    expect(record.state).toBe('assembly')
    expect(h.provisions[0]?.approval).toMatchObject({ kind: 'human', principal: 'owner', requestId: item.id })
    expect(h.provisions[0]?.approval.at).toEqual(h.clock.now())
    expect(h.provisions[0]?.request.charter.budget).toEqual({ dailyCostLimitUsd: 2 })
  })

  it('ends the requisition as rejected, freeing its slot, when the owner rejects, and refuses a replay', async () => {
    const h = await boot({ limits: {} })
    const requisition = await coordinatorApproved(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    const item = provisioningItems(h)[0] as HumanInboxItem
    await h.inbox.decide(item.id, 'rejected', owner, 'wrong role')
    const failure = await h.workforce.assemble(requisition.id).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(AssemblyRefused)
    expect((failure as AssemblyRefused).reason).toBe('provisioning was rejected by owner: wrong role')
    const stored = h.workforce.requisition(requisition.id)
    expect(stored).toMatchObject({ state: 'rejected', approval: { by: lead }, cancellation: { reason: 'provisioning was rejected by owner: wrong role' } })
    expect(h.views).toHaveLength(0)
    expect(h.workforce.records()).toEqual([])
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(RequisitionNotApproved)
    expect(h.options.domain.table('assembly_progress').get(requisition.id)).toBeDefined()
    expect(h.workforce.requisitions({ state: 'assembly' })).toEqual([])
  })

  it('records a rejection without a note', async () => {
    const h = await boot()
    const requisition = await coordinatorApproved(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    await h.inbox.decide((provisioningItems(h)[0] as HumanInboxItem).id, 'rejected', owner)
    await expect(h.workforce.assemble(requisition.id)).rejects.toMatchObject({ reason: 'provisioning was rejected by owner' })
  })

  it('frees the headcount slot of a rejected assembly', async () => {
    const h = await boot()
    const first = await coordinatorApproved(h)
    await expect(h.workforce.assemble(first.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    await h.inbox.decide((provisioningItems(h)[0] as HumanInboxItem).id, 'rejected', owner, 'no')
    await expect(h.workforce.assemble(first.id)).rejects.toBeInstanceOf(AssemblyRefused)
    const second = await approvedRequisition(h)
    await expect(h.workforce.assemble(second.id)).resolves.toMatchObject({ state: 'assembly' })
  })

  it('posts a fresh item when the earlier one expired', async () => {
    const h = await boot()
    const requisition = await coordinatorApproved(h)
    const stale = await h.inbox.post({
      kind: 'approval', to: ['owner'], from: lead, title: 'Provision', body: 'x',
      basis: { trigger: `workforce:assembly-approval:${requisition.id}:1` }, expiresAt: h.clock.now().getTime() + 1000,
    })
    await h.clock.advance(5000)
    await h.inbox.expireDue()
    expect(h.inbox.get(stale.id)?.state).toBe('expired')
    const failure = await h.workforce.assemble(requisition.id).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(ProvisioningApprovalPending)
    const fresh = provisioningItems(h).find(item => item.state === 'open') as HumanInboxItem
    expect(fresh.basis.trigger).toBe(`workforce:assembly-approval:${requisition.id}:1:retry:1`)
    expect((failure as ProvisioningApprovalPending).inboxItemId).toBe(fresh.id)
    await h.inbox.decide(fresh.id, 'approved', owner)
    await expect(h.workforce.assemble(requisition.id)).resolves.toMatchObject({ state: 'assembly' })
  })

  it('ignores items of other requisitions, other authors, and other recipients', async () => {
    const h = await boot()
    const requisition = await coordinatorApproved(h)
    const base = `workforce:assembly-approval:${requisition.id}:1`
    const other = await h.inbox.post({ kind: 'approval', to: ['owner'], from: lead, title: 'Other', body: 'x',
      basis: { trigger: 'workforce:assembly-approval:other:1' } })
    const forged = await h.inbox.post({ kind: 'approval', to: ['owner'], from: assistant, title: 'Forged', body: 'x', basis: { trigger: base } })
    const wide = await h.inbox.post({ kind: 'approval', to: ['owner', 'stranger'], from: lead, title: 'Wide', body: 'x', basis: { trigger: base } })
    const plain = await h.inbox.post({ kind: 'approval', to: ['owner'], from: lead, title: 'Plain', body: 'x' })
    await h.inbox.decide(other.id, 'approved', owner)
    await h.inbox.decide(forged.id, 'approved', owner)
    await h.inbox.decide(wide.id, 'approved', owner)
    await h.inbox.decide(plain.id, 'approved', owner)
    const failure = await h.workforce.assemble(requisition.id).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(ProvisioningApprovalPending)
    expect(h.views).toHaveLength(0)
  })

  it('surfaces the inbox refusal of an urgent title without provisioning', async () => {
    const h = await boot({ urgencyPhrases: ['asap'] })
    const requisition = await coordinatorApproved(h)
    const urgent = { ...requisition, role: 'Analyst asap' }
    await expect(h.assembler.assemble(urgent, approvalOf(urgent))).rejects.toBeInstanceOf(TemplateNotFound)
    await h.registry.register({ ...analyst(h), id: RoleTemplateId('asap'), name: 'Analyst asap' })
    await expect(h.assembler.assemble(urgent, approvalOf(urgent))).rejects.toBeInstanceOf(InboxUrgencyRejected)
    expect(h.views).toHaveLength(0)
  })
})

describe('approval by a human without an inbox reference', () => {
  it('asks the owner as that human and ignores items other members posted', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h)
    const bare = { ...approvalOf(requisition), by: { kind: 'human' as const, principal: 'carol' }, inboxItemId: undefined }
    const base = `workforce:assembly-approval:${requisition.id}:1`
    await h.inbox.post({ kind: 'approval', to: ['owner'], from: { kind: 'human', principal: 'dave' }, title: 'Dave', body: 'x', basis: { trigger: base } })
    await h.inbox.post({ kind: 'approval', to: ['owner'], from: lead, title: 'Lead', body: 'x', basis: { trigger: base } })
    const failure = await h.assembler.assemble(requisition, bare).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(ProvisioningApprovalPending)
    const posted = h.inbox.get(InboxItemId((failure as ProvisioningApprovalPending).inboxItemId))
    expect(posted).toMatchObject({ from: { kind: 'human', principal: 'carol' }, to: ['owner'] })
    await expect(h.assembler.assemble(requisition, bare)).rejects.toMatchObject({ inboxItemId: posted?.id })
  })
})

describe('provisioning approval checks', () => {
  const failureOf = async (assemble: Promise<unknown>): Promise<unknown> => assemble.then(() => undefined, (error: unknown) => error)

  it('rejects a human approval the inbox does not hold', async () => {
    const h = await boot({ patch: options => ({ ...options, inbox: { ...options.inbox, get: () => undefined } }) })
    const requisition = await approvedRequisition(h)
    const failure = await failureOf(h.workforce.assemble(requisition.id))
    expect(failure).toBeInstanceOf(ProvisioningApprovalInvalid)
    expect(failure).toMatchObject({ code: 'provisioning-approval-invalid', id: requisition.id })
    expect(h.views).toHaveLength(0)
  })

  it('rejects a human approval whose item answers another requisition revision', async () => {
    const h = await boot({
      patch: options => ({
        ...options,
        inbox: {
          ...options.inbox,
          get: (id) => {
            const item = options.inbox.get(id)
            return item === undefined ? undefined : { ...item, basis: { trigger: 'workforce:requisition:another:1' } }
          },
        },
      }),
    })
    const requisition = await approvedRequisition(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalInvalid)
  })

  it('rejects a human approval the inbox attributes to someone else', async () => {
    const h = await boot({ patch: options => ({ ...options, inbox: { ...options.inbox, audit: () => [] } }) })
    const requisition = await approvedRequisition(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalInvalid)
  })

  it('rejects an approved provisioning item that the owner did not decide', async () => {
    const h = await boot()
    const requisition = await coordinatorApproved(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    const item = provisioningItems(h)[0] as HumanInboxItem
    await h.inbox.decide(item.id, 'approved', owner)
    const decidedBy = (actor: { kind: 'human'; principal: string } | { kind: 'system' }) => assemblerWith(h, options => ({
      ...options,
      inbox: { ...options.inbox, audit: () => [{ seq: 1, itemId: item.id, action: 'approved', actor, at: 0 }] },
    }))
    await expect(decidedBy({ kind: 'human', principal: 'mallory' }).assemble(requisition, approvalOf(requisition)))
      .rejects.toBeInstanceOf(ProvisioningApprovalInvalid)
    await expect(decidedBy({ kind: 'system' }).assemble(requisition, approvalOf(requisition)))
      .rejects.toBeInstanceOf(ProvisioningApprovalInvalid)
    expect(h.views).toHaveLength(0)
  })

  it('rejects a provisioning item closed without a decision', async () => {
    const h = await boot()
    const requisition = await coordinatorApproved(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    const item = provisioningItems(h)[0] as HumanInboxItem
    const closed = assemblerWith(h, options => ({
      ...options, inbox: { ...options.inbox, list: () => ({ items: [{ ...item, state: 'done' }], total: 1 }) },
    }))
    await expect(closed.assemble(requisition, approvalOf(requisition))).rejects.toBeInstanceOf(ProvisioningApprovalInvalid)
  })

  it('names the owner when the audit log does not say who rejected', async () => {
    const h = await boot()
    const requisition = await coordinatorApproved(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(ProvisioningApprovalPending)
    const item = provisioningItems(h)[0] as HumanInboxItem
    const system = assemblerWith(h, options => ({
      ...options,
      inbox: {
        ...options.inbox,
        list: () => ({ items: [{ ...item, state: 'rejected' }], total: 1 }),
        audit: () => [{ seq: 1, itemId: item.id, action: 'rejected', actor: { kind: 'system' }, at: 0, note: '' }],
      },
    }))
    await expect(system.assemble(requisition, approvalOf(requisition))).rejects.toMatchObject({
      reason: 'provisioning was rejected by owner',
    })
  })
})

describe('reassembly', () => {
  it('rejects reassembly when no restoration delegate is installed', async () => {
    const h = await boot()
    const record = await h.workforce.assemble((await approvedRequisition(h)).id)
    await expect(h.assembler.reassemble(record, { kind: 'human', principal: 'owner', at: new Date(0), requestId: 'x' }))
      .rejects.toEqual(new ReassemblyUnavailable())
  })

  it('calls the restoration delegate with the assembly record and approval', async () => {
    const h = await boot()
    const record = await h.workforce.assemble((await approvedRequisition(h)).id)
    const approval = { kind: 'human' as const, principal: 'owner', at: new Date(0), requestId: 'x' }
    const restore = vi.fn(async () => undefined)
    const assembler = assemblerWith(h, options => ({ ...options, restore }))
    await assembler.reassemble(record, approval)
    expect(restore).toHaveBeenCalledWith(record, approval)
  })
})


describe('charter preflight', () => {
  it.each(['preset', 'autonomy'])('rejects invalid %s before allocating resources and releases the reservation', async (field) => {
    const h = await boot({ limits: {} })
    const template = analyst(h)
    await h.registry.register({
      ...template, version: 2,
      ...field === 'preset' ? { presetId: 'unregistered' } : { defaultAutonomy: { ...template.defaultAutonomy, spend: 4 } },
    })
    const requisition = await approvedRequisition(h)
    const roles = [...h.roles.values()]
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(AssemblyRefused)
    expect(h.workforce.requisition(requisition.id)?.state).toBe('rejected')
    expect(h.domains.record.table('assemblies').get(requisition.id)).toBeUndefined()
    expect([...h.roles.values()]).toEqual(roles)
    expect(h.pages.size).toBe(0)
    expect(h.views).toEqual([])
    expect(h.accounts).toEqual([])
    await expect(h.workforce.assemble(requisition.id)).rejects.toBeInstanceOf(RequisitionNotApproved)
  })

  it('keeps resolver outages retryable without allocating resources', async () => {
    const h = await boot({ patch: options => ({ ...options, residents: {
      ...options.residents, validateCharter: async () => { throw new Error('directory unavailable') },
    } }) })
    const requisition = await approvedRequisition(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toThrow('directory unavailable')
    expect(h.workforce.requisition(requisition.id)?.state).toBe('assembly')
    expect(h.pages.size).toBe(0)
  })

  it('preserves an incumbent seated after the assembler reads a vacancy', async () => {
    const h = await boot({ patch: options => ({ ...options, org: {
      ...options.org,
      assignVacant: async (role, member) => {
        await options.org.assignVacant(role, { kind: 'human', principal: 'incumbent' })
        return options.org.assignVacant(role, member)
      },
    } }) })
    const requisition = await approvedRequisition(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toMatchObject({ step: 'assignment' })
    expect(h.assignments.get('analyst')).toEqual([
      { roleId: 'analyst', member: { kind: 'human', principal: 'incumbent' }, since: h.clock.now().getTime() },
    ])
    expect(h.accounts).toEqual([])
  })

  it('uses the actual second seat when judging role removal', async () => {
    const h = await boot()
    await h.workforce.assemble((await approvedRequisition(h)).id)
    const second = await h.workforce.assemble((await approvedRequisition(h)).id)
    await h.workforce.startProbation(second.residentId)
    await h.workforce.completeProbation(second.residentId, { passRate: 1, evaluated: 4, safetyPassed: true })
    h.roles.delete('analyst')
    await expect(h.workforce.proposeOffboarding(second.residentId, { kind: 'role-removed', detail: 'removed' }, owner))
      .rejects.toMatchObject({ code: 'offboarding-not-due' })
    h.roles.delete(second.roleId!)
    await expect(h.workforce.proposeOffboarding(second.residentId, { kind: 'role-removed', detail: 'removed' }, owner))
      .resolves.toMatchObject({ state: 'pending' })
  })
})

describe('credential grants at hire', () => {
  async function withLedger() {
    let ledger: ResidentCredentialGrants | undefined
    const h = await boot({ patch: options => ({ ...options, credentialGrants: () => ledger }) })
    const domain = await h.ctx.storageDomain.open(credentialGrantDomainSpec)
    h.ctx.effect(() => () => domain.close(), 'assembly.test.grants')
    const open = (): ResidentCredentialGrants => (ledger = new ResidentCredentialGrantLedger(domain, () => 1000))
    return { h, open }
  }

  it('stores the requisition credential names on the ledger the credential service reads', async () => {
    const { h, open } = await withLedger()
    const ledger = open()
    const requisition = await approvedRequisition(h, standingDraft({ credentials: ['VAULT_API', 'VAULT_API', 'OTHER_KEY'] }), owner)
    const record = await h.workforce.assemble(requisition.id)
    const grants = ledger.grantsFor(record.residentId)
    expect(grants.map(grant => [grant.credential, grant.state, grant.approvalRequestId])).toEqual([
      ['VAULT_API', 'active', requisition.request.inboxItemId], ['OTHER_KEY', 'active', requisition.request.inboxItemId],
    ])
  })

  it('fails the credential-grants step while the ledger is closed and retries to the same resident once open', async () => {
    const { h, open } = await withLedger()
    const requisition = await approvedRequisition(h, standingDraft({ credentials: ['VAULT_API'] }), owner)
    await expect(h.workforce.assemble(requisition.id)).rejects.toMatchObject({ step: 'credential-grants' })
    expect(h.accounts).toHaveLength(0)
    const ledger = open()
    const record = await h.workforce.assemble(requisition.id)
    expect(record.residentId).toBe(h.views[0]?.id)
    expect(ledger.grantsFor(record.residentId).map(grant => grant.credential)).toEqual(['VAULT_API'])
  })

  it('stores nothing and does not need the ledger when the requisition names no credential', async () => {
    const { h } = await withLedger()
    const requisition = await approvedRequisition(h, standingDraft(), owner)
    await expect(h.workforce.assemble(requisition.id)).resolves.toMatchObject({ state: 'assembly' })
  })
})
