/** Approved offboarding through the same configured Workforce provider as the organization bundle. */
import { expect, it, vi } from 'vitest'
import { Config as BusConfig, createAgentBusPlugin } from '@moonweaveai/dsh-experimental-agent-bus'
import { BudgetServiceImpl, budgetAccountDomainSpec, budgetEntryDomainSpec } from '@moonweaveai/dsh-experimental-budget'
import { Config as DutyConfig, createDutyPlugin } from '@moonweaveai/dsh-experimental-duty'
import { Config as InboxConfig, createHumanInboxPlugin, InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import { Config as OrgConfig, createOrgPlugin } from '@moonweaveai/dsh-experimental-org'
import SpaceRegistry from '@moonweaveai/dsh-space'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { Config, createWorkforcePlugin } from '../src/index.ts'

it.each(['assigned', 'missing'])('resumes offboarding with the coordinator role %s without repeating handoff', async (roleState) => {
  const { ctx, clock } = await bootHost(await makeDisk(), { presets: ['resident'] })
  await ctx.plugin(SpaceRegistry)
  const space = await ctx.spaceRegistry.createSpace('Offboarding profile test')
  const ownerMember = await ctx.spaceRegistry.provisionLocalOwner(space.id, 'Profile owner')
  if (ownerMember === undefined) throw new Error('Expected a local owner')
  const owner = { kind: 'human', principal: ownerMember.principalId } as const
  const guest = await ctx.spaceRegistry.inviteMember(space.id, owner.principal, 'Reader', 'member', 'fixture')
  await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
  await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: owner.principal }))
  await ctx.plugin(createAgentBusPlugin({ clock }), BusConfig({}))
  await ctx.inject(['storageDomain', 'residentBindings'], async (scope) => {
    const accounts = await scope.storageDomain.open(budgetAccountDomainSpec)
    const entries = await scope.storageDomain.open(budgetEntryDomainSpec)
    const budget = new BudgetServiceImpl(scope, accounts, entries, scope.residentBindings, {
      clock, breakerWindowMinutes: 15, totalsOf: () => undefined, log: scope.logger,
    })
    scope.effect(() => async () => {
      budget.close()
      await budget.drain()
      await entries.close()
      await accounts.close()
    }, 'test.budget')
    scope.provide('budget', budget)
  })
  await ctx.plugin((scope) => { new InMemoryMemory(scope, () => clock.now()) })
  await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: 'mock/mock' }))
  await ctx.plugin(createWorkforcePlugin({ clock }), Config({
    ownerPrincipal: owner.principal, assembly: { spaceId: space.id },
    offboarding: { spaceId: space.id, factPageSize: 2 },
  }))
  await vi.waitFor(() => {
    const missing = ['storageDomain', 'workforce', 'workforceAdmission', 'residents', 'residentControls', 'org',
      'spaceRegistry', 'agentBus', 'humanInbox', 'memory', 'sessionPersistence', 'duties', 'budget',
      'workforceOffboardingHost', 'workforceOffboarding'].filter(name => ctx.get(name) === undefined)
    expect(missing).toEqual([])
  })

  const circle = await ctx.org.createCircle({ name: 'Research', purpose: 'Research', domains: [] })
  if (roleState === 'assigned') {
    const coordinatorRole = await ctx.org.createRole({ id: circle.coordinatorRole, circleId: circle.id,
      name: 'Coordinator', purpose: 'Review handoffs', accountabilities: ['Handoffs'] })
    await ctx.org.assign(coordinatorRole.id, owner)
  }
  const drafted = await ctx.workforce.draftRequisition(owner, {
    role: 'Knowledge Assistant', circleId: circle.id, purpose: 'Review facts', accountabilities: ['Research'],
    skills: [], tools: [], scopes: [], kpis: [{ metric: 'briefs', target: 1 }],
    budget: { dailyCostLimitUsd: 2 }, justification: 'Research needs coverage', kind: 'standing',
    credentials: ['approved/fixture'],
  })
  await ctx.humanInbox.decide(InboxItemId(drafted.request.inboxItemId), 'approved', owner)
  const approved = await ctx.workforce.decide(drafted.id, 'approved', owner, 'approved hire', drafted.revision)
  const { residentId } = await ctx.workforce.assemble(approved.id)
  expect(ctx.workforceCredentialGrants.grantsFor(residentId)).toMatchObject([{ credential: 'approved/fixture', state: 'active' }])
  await ctx.workforce.startProbation(residentId)
  await ctx.workforce.completeProbation(residentId, { passRate: 1, evaluated: 1, safetyPassed: true })
  const task = await ctx.spaceRegistry.createPage({ spaceId: space.id, actorId: owner.principal, title: 'Research handoff',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: 'Work in progress' })
  await ctx.spaceRegistry.upsertAgent({ spaceId: space.id, agentId: residentId, name: 'Knowledge Assistant',
    duty: '', instructions: '', modelId: 'mock/mock', toolPreset: 'default', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await ctx.spaceRegistry.saveTask(task.page.id, 1, { ownerPrincipalId: residentId })
  await ctx.spaceRegistry.setMember(space.id, residentId, 'member')
  await ctx.spaceRegistry.grant(task.page.id, residentId, 'view')
  await clock.advance(1_000)

  const proposal = await ctx.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'End engagement' }, owner)
  const requestId = InboxItemId(proposal.inboxItemId)
  await ctx.humanInbox.decide(requestId, 'approved', owner)
  const pause = vi.spyOn(ctx.spaceRegistry, 'handoffTask').mockRejectedValueOnce(new Error('Interrupted after handoff delivery'))
  await expect(ctx.workforce.offboard(proposal.id, { kind: 'human', principal: owner.principal, requestId, at: clock.now() }))
    .rejects.toMatchObject({ code: 'offboarding-incomplete', cause: { stage: 'handoff-cas' } })
  pause.mockRestore()
  expect(ctx.workforce.record(residentId)?.state).toBe('offboarding')
  expect(ctx.residentControls.isResidentFrozen(residentId)).toBe(true)

  const postponeArchive = vi.spyOn(ctx.residents, 'archive').mockRejectedValueOnce(new Error('Archive temporarily unavailable'))
  await expect(ctx.workforce.resumeOffboarding(residentId))
    .rejects.toMatchObject({ code: 'offboarding-incomplete', cause: { stage: 'archive' } })
  postponeArchive.mockRestore()
  const handoff = vi.spyOn(ctx.agentBus, 'handoff')
  const archived = await ctx.workforce.resumeOffboarding(residentId)
  expect(handoff).not.toHaveBeenCalled()
  handoff.mockRestore()
  expect(archived.state).toBe('archived')
  expect(ctx.residents.get(residentId)?.state).toBe('archived')
  expect(ctx.spaceRegistry.snapshot(space.id).taskMeta.find(item => item.pageId === task.page.id)?.ownerPrincipalId)
    .toBe(owner.principal)
  expect(ctx.spaceRegistry.listMembers(space.id).some(item => item.principalId === residentId)).toBe(false)
  expect(ctx.spaceRegistry.grantsFor(task.page.id)).toEqual([])
  expect(ctx.workforceCredentialGrants.grantsFor(residentId)).toMatchObject([{ credential: 'approved/fixture', state: 'revoked' }])
  expect(ctx.budget.accountFor({ kind: 'resident', ref: residentId })?.closed).toBe(true)
  const draft = ctx.spaceRegistry.listPages(space.id).find(item => item.title === `Knowledge draft: ${residentId}`)
  if (draft === undefined) throw new Error('Expected a private draft')
  expect(ctx.spaceRegistry.resolveReadableRevision(draft.id, owner.principal)?.text).toContain(residentId)
  expect(ctx.spaceRegistry.resolveReadableRevision(draft.id, guest.principalId)).toBeUndefined()
  expect(ctx.workforceOffboarding.progress(residentId, requestId)?.completed)
    .toEqual(['freeze', 'handoff', 'knowledge-draft', 'revocation', 'budget-close', 'archive'])
  const threads = ctx.agentBus.threads(owner).filter(thread => thread.topic === 'Workforce offboarding handoff')
  expect(threads).toHaveLength(1)
  const [thread] = threads
  if (thread === undefined) throw new Error('Expected a handoff thread')
  expect(ctx.agentBus.read(thread.id, owner).envelopes).toHaveLength(2)
})
