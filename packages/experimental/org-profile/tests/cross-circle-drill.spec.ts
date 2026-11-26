/** Keyless P3 drill over one Host: scripted model turns, actual task ownership and acceptance. */

import { expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { Config as BusConfig, createAgentBusPlugin, type BusEnvelope } from '@moonweaveai/dsh-experimental-agent-bus'
import { BudgetAccountId, Config as BudgetConfig, createBudgetPlugin } from '@moonweaveai/dsh-experimental-budget'
import { Config as InboxConfig, createHumanInboxPlugin } from '@moonweaveai/dsh-experimental-human-inbox'
import { Config as OrgConfig, createOrgPlugin } from '@moonweaveai/dsh-experimental-org'
import { TopicKey, type MemberRef, type ResidentId } from '@moonweaveai/dsh-experimental-resident'
import { Config as MarketConfig, createTaskMarketPlugin, TaskMarketCallNotOpen } from '@moonweaveai/dsh-experimental-task-market'
import { SEED_ROLE_TEMPLATES } from '@moonweaveai/dsh-experimental-workforce'
import ProjectGraph, { type ProjectGraphAccess } from '@moonweaveai/dsh-project-graph'
import { SessionId } from '@moonweaveai/dsh-session'
import SpaceRegistry from '@moonweaveai/dsh-space'
import TokenMeter from '@moonweaveai/dsh-token-meter'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { directoryResolver } from '../../resident/tests/charter-fixtures.ts'
import { charterDraft } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, type Host } from '../../resident/tests/threads-fixtures.ts'

type ResidentMember = Extract<MemberRef, { kind: 'agent' }>

const circles = [{
  name: 'Intelligence',
  roles: ['Analyst', 'Knowledge Assistant'],
  skill: 'citation',
  tasks: ['Collect sources', 'Compare claims', 'Identify gaps', 'Check source dates', 'Publish research notes'],
}, {
  name: 'Product engineering',
  roles: ['PM Coordinator', 'Engineer', 'Reviewer'],
  skill: 'testing',
  tasks: ['Specify requirements', 'Draft implementation', 'Verify behavior', 'Triage failures', 'Record release evidence'],
}, {
  name: 'Knowledge and operations',
  roles: ['Librarian', 'Workforce Assistant', 'Chief of Staff'],
  skill: 'briefing',
  tasks: ['Index references', 'Summarize decisions', 'Review handoffs', 'Write runbook', 'Publish project brief'],
}] as const

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message)
  return value
}

async function waitForRecipients(ctx: Context, ...envelopes: readonly BusEnvelope[]): Promise<void> {
  await Promise.all(envelopes.flatMap(envelope => envelope.delivery.receipts.map((receipt) => {
    expect(receipt.state).toBe('delivered')
    const sessionId = required(receipt.sessionId, 'Expected a resident session receipt')
    const thread = ctx.agents.get(SessionId(sessionId))
    return required(thread, `Missing live session ${sessionId}`).whenIdle()
  })))
}

async function seedCircle(host: Host, spaceId: string, config: typeof circles[number], ownerPrincipal: string,
  pages: string[], affiliation: Map<ResidentId, string>) {
  const { ctx, clock } = host
  const circle = await ctx.org.createCircle({ name: config.name, purpose: config.name, domains: [config.name] })
  const role = await ctx.org.createRole({
    id: circle.coordinatorRole, circleId: circle.id, name: 'Coordinator',
    purpose: 'Commission and award task calls', accountabilities: ['task market'],
  })
  const coordinator = { kind: 'human', principal: ownerPrincipal } as const
  await ctx.org.assign(role.id, coordinator)
  const residents: ResidentMember[] = []
  for (const name of config.roles) {
    const template = required(SEED_ROLE_TEMPLATES.find(item => item.name === name), `Missing role template ${name}`)
    const persona = await ctx.spaceRegistry.createPage({
      spaceId, title: `${name} charter`, kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', text: template.persona,
    })
    pages.push(persona.page.id)
    const resident = await ctx.residents.provision({
      name,
      charter: charterDraft({
        role: { title: name }, purpose: template.persona,
        accountabilities: template.skills, duties: template.defaultDuties, autonomy: template.defaultAutonomy,
        budget: template.defaultBudget, personaPage: { spaceId, pageId: persona.page.id },
        domains: [{ kind: 'space-page', id: persona.page.id }],
        scopes: [{ scope: { kind: 'space-page', id: persona.page.id }, access: 'write' }],
        escalation: [{ kind: 'human', principal: ownerPrincipal }], presetId: template.presetId,
      }),
    }, { kind: 'human', principal: ownerPrincipal, requestId: `provision-${name}`, at: clock.now() })
    await ctx.budget.createAccount({
      id: BudgetAccountId(`budget-${resident.id}`), owner: { kind: 'resident', ref: resident.id },
      daily: 1_000, monthly: 1_000, breakerRate: 1_000,
    })
    await ctx.spaceRegistry.upsertAgent({
      spaceId, agentId: resident.id, name, duty: '', instructions: template.persona,
      modelId: 'mock/mock', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' },
    })
    const role = await ctx.org.createRole({
      circleId: circle.id, name, purpose: template.persona, accountabilities: template.skills, templateRef: template.id,
    })
    const member: ResidentMember = { kind: 'agent', resident: resident.id }
    await ctx.org.assign(role.id, member)
    affiliation.set(resident.id, circle.id)
    residents.push(member)
  }
  return { circle, members: residents, coordinator }
}

// The drill runs 15 sets of JSONL-backed resident turns and Space transactions.
it('completes a scripted cross-circle project through the Host market and independent Space acceptance', async () => {
  const pages: string[] = []
  const humans: string[] = []
  const approvers: Record<string, 'accepted'> = {}
  const host = await bootHost(await makeDisk(), {
    presets: ['resident'],
    charterResolver: directoryResolver({ presets: ['resident'], pages, humans, approvers }),
    script: Array.from({ length: 200 }, () => textResponse('Received for the keyless drill.')),
  })
  const { ctx, clock } = host
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(ProjectGraph)
  await ctx.plugin(TokenMeter)
  const space = await ctx.spaceRegistry.createSpace('Organization delivery drill')
  const owner = await ctx.spaceRegistry.inviteMember(space.id, null, 'Drill owner', 'owner', 'local-fixture')
  const reviewer = await ctx.spaceRegistry.inviteMember(space.id, owner.principalId, 'Drill reviewer', 'admin', 'local-fixture')
  humans.push(owner.principalId)
  approvers[owner.principalId] = 'accepted'
  await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
  await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: owner.principalId }))
  let busId = 0
  await ctx.plugin(createAgentBusPlugin({ clock, createId: () => String(++busId).padStart(4, '0') }), BusConfig({}))
  await ctx.plugin(createBudgetPlugin({ clock }), BudgetConfig({}))
  await ctx.plugin(createTaskMarketPlugin({ clock }), MarketConfig({}))
  const project = await ctx.spaceRegistry.applyProject({
    spaceId: space.id, actorId: owner.principalId, requestId: 'drill-project',
    action: 'create', project: { title: 'Cross-circle delivery drill' },
  })
  const access = { spaceId: space.id, projectId: project.projectId, actorId: owner.principalId } satisfies ProjectGraphAccess
  const affiliation = new Map<ResidentId, string>()
  const teams = []
  for (const config of circles) {
    const team = await seedCircle(host, space.id, config, owner.principalId, pages, affiliation)
    const account = await ctx.budget.createAccount({
      id: BudgetAccountId(team.circle.id), owner: { kind: 'circle', ref: team.circle.id },
      daily: 1_000, monthly: 1_000, breakerRate: 100,
    })
    teams.push({ config, ...team, account })
  }
  expect(ctx.residents.list()).toHaveLength(8)
  expect(ctx.org.circles()).toHaveLength(3)
  const projectBudget = await ctx.budget.createAccount({
    id: BudgetAccountId(project.projectId), owner: { kind: 'project', ref: project.projectId },
    daily: 10_000, monthly: 10_000, breakerRate: 1_000,
  })
  ctx.effect(() => ctx.budget.registerAttribution({
    circleOf: resident => affiliation.get(resident), projectOf: () => project.projectId,
  }))

  let lastTask: string | undefined
  const completed = []
  const producers = new Set<ResidentId>()
  for (const { config, circle, members, coordinator } of teams) {
    const thread = await ctx.agentBus.openThread(coordinator, {
      topic: `${config.name} delivery`, participants: [{ kind: 'circle', id: circle.id }], budgetRef: projectBudget.id,
    })
    for (const [index, title] of config.tasks.entries()) {
      const task = await ctx.spaceRegistry.createPage({
        spaceId: space.id, title, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', actorId: owner.principalId,
      })
      const taskId = task.page.id
      const criteria = 'Evidence covers the stated objective'
      await ctx.spaceRegistry.saveTask(taskId, 1, { objective: title, acceptanceCriteria: criteria, expectedOutputs: ['Evidence'] })
      await ctx.spaceRegistry.relateTask({
        taskPageId: taskId, actorId: owner.principalId, requestId: `relate-${taskId}`,
        expectedRevision: 0, projectIds: [project.projectId], primaryProjectId: project.projectId,
        ...(lastTask === undefined ? {} : { dependencies: [{ taskId: lastTask, requires: 'accepted' }] }),
      })
      const call = await ctx.taskMarket.callForProposals(coordinator, {
        taskRef: taskId, circleId: circle.id, skills: [config.skill],
        deadline: new Date(clock.now().getTime() + 60_000), criteria, access, budgetRef: projectBudget.id,
        threadId: thread.id,
      })
      const messages = () => ctx.agentBus.read(thread.id, coordinator).envelopes
        .filter(envelope => envelope.refs.some(ref => ref.kind === 'task' && ref.id === taskId))
      const winner = required(members[index % members.length], 'Missing scripted bidder')
      const competitor = required(members[(index + 1) % members.length], 'Missing competing bidder')
      for (const [bidder, estimateMicros] of [[competitor, 100], [winner, 10]] as const) {
        await ctx.agentBus.send(bidder, {
          to: bidder === winner ? competitor : winner,
          act: 'bid', threadId: thread.id,
          content: JSON.stringify({ estimateMicros, load: 0.25, acceptanceRate: 1, skills: [config.skill] }),
          refs: [{ kind: 'task', id: taskId }],
        })
      }

      const awards = await Promise.allSettled([
        ctx.taskMarket.award(coordinator, call.id), ctx.taskMarket.award(coordinator, call.id),
      ])
      expect(awards).toEqual([
        { status: 'fulfilled', value: expect.objectContaining({
          call: expect.objectContaining({ awardee: winner.resident, state: 'awarded' }),
        }) },
        { status: 'rejected', reason: expect.any(TaskMarketCallNotOpen) },
      ])
      expect(ctx.taskMarket.call(call.id)?.bids).toHaveLength(2)
      const envelopes = messages()
      expect(envelopes.map(envelope => envelope.act)).toEqual(['cfp', 'bid', 'bid', 'award', 'handoff'])
      await waitForRecipients(ctx, ...envelopes)
      expect(ctx.spaceRegistry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)?.ownerPrincipalId)
        .toBe(winner.resident)

      await ctx.spaceRegistry.transitionTask(taskId, 'queued', owner.principalId)
      const { run } = await ctx.spaceRegistry.startRun({
        taskPageId: taskId, ownerPrincipalId: winner.resident, actorId: owner.principalId,
        readablePageIds: [taskId], toolPreset: 'write',
      })
      const output = await ctx.spaceRegistry.createPage({
        spaceId: space.id, title: `${title} evidence`, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
        text: `Scripted outcome for ${title}`, actorId: owner.principalId,
      })
      await ctx.spaceRegistry.registerRunArtifacts(run.id, owner.principalId, [{
        kind: 'page', pageId: output.page.id, revisionId: output.revision.id, version: 'v1',
        evidence: `Fixture evidence for ${title}`,
      }])
      await ctx.spaceRegistry.submitRun(run.id)
      expect(() => ctx.projectGraph.assertIndependentReviewer(access, taskId, winner.resident))
        .toThrow(expect.objectContaining({ code: 'REVIEWER_CONFLICT' }))
      await expect(ctx.spaceRegistry.acceptRun(run.id, winner.resident, 'Attempt self-acceptance'))
        .rejects.toMatchObject({ code: 'self-accept' })
      ctx.projectGraph.assertIndependentReviewer(access, taskId, reviewer.principalId)
      const acceptance = await ctx.spaceRegistry.acceptRun(run.id, reviewer.principalId, criteria)
      expect(acceptance).toMatchObject({
        acceptedBy: reviewer.principalId,
        artifacts: [expect.objectContaining({ pageId: output.page.id, revisionId: output.revision.id })],
      })
      expect(ctx.spaceRegistry.getPage(taskId)?.status).toBe('done')
      completed.push(taskId)
      producers.add(winner.resident)
      lastTask = taskId
    }
  }
  expect(completed).toHaveLength(15)
  expect(producers.size).toBe(8)
  expect(ctx.taskMarket.calls()).toHaveLength(completed.length)
  expect(ctx.spaceRegistry.projectOverview(project.projectId, owner.principalId)).toMatchObject({
    taskCounts: { total: 15, completed: 15 },
  })
  expect(host.adapter.requests.length).toBeGreaterThan(0)

  const [first, second] = teams
  const chargedTeam = required(first, 'Missing charged circle')
  const otherTeam = required(second, 'Missing unaffected circle')
  const source = required(chargedTeam.members[0], 'Missing sending resident')
  const target = required(otherTeam.members[0], 'Missing recipient resident')
  const loop = await ctx.agentBus.openThread(source, {
    topic: 'Injected cross-circle loop', participants: [source, target], budgetRef: projectBudget.id,
  })
  const ping = await ctx.agentBus.send(source, { to: target, act: 'request', content: 'ping', threadId: loop.id })
  await waitForRecipients(ctx, ping.envelope)
  const targetSession = SessionId(required(ping.envelope.delivery.receipts[0]?.sessionId, 'Missing ping delivery'))
  expect(ctx.agentBus.triggering(targetSession, target)?.envelopeId).toBe(ping.envelope.id)
  const pong = await ctx.agentBus.send(target, { to: source, act: 'request', content: 'pong' }, targetSession)
  await waitForRecipients(ctx, pong.envelope)
  const sourceSession = SessionId(required(pong.envelope.delivery.receipts[0]?.sessionId, 'Missing pong delivery'))
  expect(pong.envelope.causedBy).toBe(ping.envelope.id)
  await expect(ctx.agentBus.send(source, { to: target, act: 'request', content: 'ping again' }, sourceSession))
    .rejects.toMatchObject({ code: 'loop-frozen' })
  expect(ctx.agentBus.read(loop.id, source)).toMatchObject({
    thread: { state: 'frozen', frozenReason: 'loop' }, envelopes: [{ hop: 0 }, { hop: 1 }],
  })

  const bound = await ctx.residents.openThread(source.resident, TopicKey('budget-drill'))
  await ctx.budget.recordUsage({
    residentId: source.resident, sessionId: bound.id, turn: 1,
    at: clock.now().getTime(), tokensIn: 10, tokensOut: 4, costMicros: 150,
  })
  expect(ctx.budget.isTripped(chargedTeam.account.id)).toBe(true)
  expect(ctx.budget.isTripped(otherTeam.account.id)).toBe(false)
  expect(ctx.budget.isTripped(projectBudget.id)).toBe(false)
}, 60_000)
