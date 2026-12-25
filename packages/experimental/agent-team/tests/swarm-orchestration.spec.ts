import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/orsus-agent-loop-testkit'
import { SessionId } from '@moonweaveai/orsus-session'
import * as JsonlSessionPersistence from '@moonweaveai/orsus-session-persistence-jsonl'
import SubagentService from '@moonweaveai/orsus-subagent'
import * as SubagentFork from '@moonweaveai/orsus-subagent-fork-in-process'
import * as SubagentSpawn from '@moonweaveai/orsus-subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import TeamService from '../src/index.ts'
import { teamProjectionDefinition } from '../src/projection.ts'
import { TestSessionQuery } from './test-session-query.ts'

const SIGNAL = new AbortController().signal
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function setup(
  script: ConstructorParameters<typeof MockAdapter>[0],
  teamConfig?: { readonly maxTasks?: number; readonly maxMembers?: number },
) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  const storageRoot = mkdtempSync(join(tmpdir(), 'orsus-swarm-'))
  roots.push(storageRoot)
  await ctx.plugin(JsonlSessionPersistence, { root: storageRoot })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(SubagentFork, { providerName: 'fork' })
  await ctx.plugin(TeamService, teamConfig)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const lead = await ctx.agentLoop.create(SessionId('swarm-lead'), { provider: 'mock', model: 'mock' })
  return { ctx, lead, adapter }
}

async function replayTeam(h: Awaited<ReturnType<typeof setup>>) {
  await h.ctx.sessions.flush(h.lead.session)
  const events = h.lead.session.snapshotEvents()
  let state = teamProjectionDefinition.init(h.lead.session.header)
  for (const event of events) {
    state = teamProjectionDefinition.apply(state, event)
  }
  return teamProjectionDefinition.wire.view(state)
}

describe('Agent Teams swarm orchestration and context engineering', () => {
  it('fans out a parallel DAG wave, unlocks blocked downstream tasks, and settles the wave on completion', async () => {
    const { ctx, lead } = await setup([textResponse('api done'), textResponse('ui done')])
    const dispatched = await ctx.agentTeams.dispatchWave(lead, {
      label: 'Wave 1 Refactor',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        {
          id: 'api',
          role: 'api-worker',
          objective: 'Refactor gateway token checks',
          writeScope: ['packages/api/auth'],
          contextPacket: {
            constraints: ['Preserve wire compatibility'],
            keyFacts: ['14 existing rejection tests'],
            artifactPaths: ['packages/api/auth/src/index.ts'],
            tokenBudget: 3500,
            droppedNoiseSummary: 'Omitted 12 UI styling messages',
          },
        },
        {
          id: 'ui',
          role: 'ui-worker',
          objective: 'Build swarm observatory views',
          writeScope: ['packages/client/swarm'],
        },
        {
          id: 'verify',
          role: 'qa-worker',
          objective: 'Run end-to-end contract tests',
          dependsOn: ['api', 'ui'],
          writeScope: ['packages/tests/e2e'],
        },
      ],
    })

    expect(dispatched.wave.status).toBe('running')
    expect(dispatched.wave.memberNames.sort()).toEqual(['api-worker', 'ui-worker'])
    expect(dispatched.spawnedMembers.map(member => member.name).sort()).toEqual(['api-worker', 'ui-worker'])
    expect(dispatched.blockedTaskIds).toEqual([dispatched.taskIdMap['verify']])
    expect(dispatched.synthesisSummary).toContain('Wave 1 Refactor')

    const apiTaskId = dispatched.taskIdMap['api']!
    const uiTaskId = dispatched.taskIdMap['ui']!
    const verifyTaskId = dispatched.taskIdMap['verify']!

    // Blocked downstream task starts not ready and unlocks automatically once both blockers complete.
    expect(ctx.agentTeams.getTask(lead, verifyTaskId)).toMatchObject({
      status: 'pending',
      ready: false,
      blockedBy: [apiTaskId, uiTaskId],
    })

    const apiCurrent = ctx.agentTeams.getTask(lead, apiTaskId)
    await ctx.agentTeams.updateTask(lead, {
      taskId: apiTaskId,
      expectedRevision: apiCurrent.revision,
      action: 'complete',
    })
    expect(ctx.agentTeams.getTask(lead, verifyTaskId).ready).toBe(false)

    const uiCurrent = ctx.agentTeams.getTask(lead, uiTaskId)
    await ctx.agentTeams.updateTask(lead, {
      taskId: uiTaskId,
      expectedRevision: uiCurrent.revision,
      action: 'complete',
    })
    expect(ctx.agentTeams.getTask(lead, verifyTaskId).ready).toBe(true)

    const verifyClaimed = await ctx.agentTeams.updateTask(lead, {
      taskId: verifyTaskId,
      expectedRevision: ctx.agentTeams.getTask(lead, verifyTaskId).revision,
      action: 'claim',
    })
    await ctx.agentTeams.updateTask(lead, {
      taskId: verifyTaskId,
      expectedRevision: verifyClaimed.revision,
      action: 'complete',
    })

    const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
    expect(teamProjectionDefinition.wire.viewSchema.parse(projection)).toEqual(projection)
    expect(projection.waves?.find(wave => wave.id === dispatched.wave.id)?.status).toBe('completed')
    expect(projection.handoffs).toHaveLength(2)
    expect(projection.spans?.some(span => span.kind === 'synthesis')).toBe(true)
    expect(projection.stateTransitions?.length).toBeGreaterThanOrEqual(4)

    for (const member of dispatched.spawnedMembers) {
      await vi.waitFor(() => { expect(ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }
  })

  it('rejects cyclic and missing wave dependencies before mutating the board', async () => {
    const { ctx, lead } = await setup([])
    await expect(ctx.agentTeams.dispatchWave(lead, {
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 'a', role: 'worker-a', objective: 'step a', dependsOn: ['b'] },
        { id: 'b', role: 'worker-b', objective: 'step b', dependsOn: ['a'] },
      ],
    })).rejects.toThrow(/cycle/u)

    await expect(ctx.agentTeams.dispatchWave(lead, {
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 'a', role: 'worker-a', objective: 'step a', dependsOn: ['missing-task'] },
      ],
    })).rejects.toThrow(/not found/u)

    expect(ctx.agentTeams.listTasks(lead)).toEqual([])
  })

  it('records structured ContextPacket handoffs with compression metadata and delivers isolated prompts', async () => {
    const { ctx, lead, adapter } = await setup([
      textResponse('initial ok'),
      textResponse('lead settled'),
      textResponse('handoff ok'),
      textResponse('lead settled 2'),
    ])
    const spawned = await ctx.agentTeams.spawnTeammate(lead, {
      name: 'reviewer',
      description: 'Code reviewer',
      prompt: [{ type: 'text', text: 'Stand by for review.' }],
      context: 'fresh',
      provider: 'spawn',
      signal: SIGNAL,
    })
    await vi.waitFor(() => { expect(ctx.agents.get(spawned.member.id)).toBeUndefined() }, { timeout: 5_000 })
    await lead.whenIdle()

    const handoff = await ctx.agentTeams.handoffTeammate(lead, {
      target: 'reviewer',
      objective: 'Verify auth error mapping without breaking wire compatibility',
      constraints: ['No new external packages', 'Keep strict TypeScript'],
      keyFacts: ['verify.ts has 14 rejection tests'],
      artifactPaths: ['packages/api/auth/src/verify.ts'],
      openQuestions: ['Should expired tokens emit 401 or 403?'],
      tokenBudget: 3000,
      droppedNoiseSummary: 'Dropped 22 raw debug logs',
      signal: SIGNAL,
    })

    expect(handoff.handoff.fromAgent).toBe('lead')
    expect(handoff.handoff.toAgent).toBe('reviewer')
    expect(handoff.handoff.packet.compressionRatio).toBeGreaterThan(0)
    expect(handoff.handoff.packet.compressionRatio).toBeLessThanOrEqual(1)
    expect(handoff.handoff.packet.droppedNoiseSummary).toBe('Dropped 22 raw debug logs')

    const reviewerRequests = () => adapter.requests.filter(req => req.sessionId === spawned.member.id)
    await vi.waitFor(() => { expect(reviewerRequests().length).toBeGreaterThanOrEqual(2) }, { timeout: 5_000 })
    const secondPrompt = JSON.stringify(reviewerRequests().at(-1)?.messages ?? [])
    expect(secondPrompt).toContain('Verify auth error mapping')
    expect(secondPrompt).toContain('No new external packages')
    await vi.waitFor(() => { expect(ctx.agents.get(spawned.member.id)).toBeUndefined() }, { timeout: 5_000 })

    const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
    expect(projection.handoffs).toContainEqual(expect.objectContaining({
      id: handoff.handoff.id,
      fromAgent: 'lead',
      toAgent: 'reviewer',
    }))

    await expect(ctx.agentTeams.handoffTeammate(lead, {
      target: 'lead',
      objective: 'self handoff forbidden',
      signal: SIGNAL,
    })).rejects.toThrow(/cannot hand off to itself/u)
  })

  it('persists, deduplicates, links, and queries shared Blackboard / Memory Graph insights', async () => {
    const { ctx, lead } = await setup([])
    const decision = await ctx.agentTeams.recordInsight(lead, {
      key: 'arch.stateless-hmac',
      kind: 'decision',
      summary: 'Use stateless HMAC token checks to eliminate shared lock contention.',
      confidence: 0.95,
      tags: ['auth', 'perf'],
      linksTo: ['risk.shared-schema'],
    })
    expect(decision.revision).toBe(1)

    const updated = await ctx.agentTeams.recordInsight(lead, {
      key: 'arch.stateless-hmac',
      kind: 'decision',
      summary: 'Use stateless HMAC-SHA256 token checks with constant-time compare.',
      confidence: 0.98,
      tags: ['auth', 'perf', 'security'],
      linksTo: ['risk.shared-schema'],
    })
    expect(updated.id).toBe(decision.id)
    expect(updated.revision).toBe(2)

    await ctx.agentTeams.recordInsight(lead, {
      key: 'risk.shared-schema',
      kind: 'risk',
      summary: 'packages/shared/schema.ts is touched by both API and E2E branches.',
      tags: ['dag', 'scope'],
      linksTo: ['arch.stateless-hmac'],
    })

    expect(ctx.agentTeams.queryMemory(lead, { kind: 'decision' })).toHaveLength(1)
    expect(ctx.agentTeams.queryMemory(lead, { tag: 'security' })[0]?.key).toBe('arch.stateless-hmac')
    expect(ctx.agentTeams.queryMemory(lead, { search: 'schema.ts' })[0]?.key).toBe('risk.shared-schema')

    const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
    expect(projection.insights).toHaveLength(2)
    expect(teamProjectionDefinition.wire.viewSchema.parse(projection)).toEqual(projection)
  })

  it('binds Lead and spawned Swarm teammates to canonical Org Residents when Org services are mounted', async () => {
    const { ctx, lead } = await setup([textResponse('nova done'), textResponse('architect done')])
    const fakeResidents = [
      {
        id: 'nova',
        name: 'Nova',
        state: 'active',
        charter: {
          role: { title: 'Workspace Lead' },
          purpose: 'Coordinate product engineering waves',
          capabilities: { model: 'mock/nova-lead', systemPrompt: 'Keep outputs structured and concise.' },
        },
      },
      {
        id: 'fe-arch',
        name: '前端架构师',
        state: 'active',
        charter: {
          role: { title: 'Frontend Architect' },
          purpose: 'Design Affect-UI surfaces',
          capabilities: { model: 'mock/fe-model', systemPrompt: 'Preserve visual token fidelity.' },
        },
      },
    ]
    ctx.provide('residents' as never, {
      get: (id: string) => fakeResidents.find(item => item.id === id),
      list: () => fakeResidents,
    } as never)
    ctx.provide('residentBindings' as never, {
      boundResidentId: (sessionId: SessionId) => (sessionId === lead.id ? 'nova' : undefined),
    } as never)
    ctx.provide('org' as never, {
      circles: () => [{ id: 'team-product', name: 'Product Core', coordinatorRole: 'role-coord' }],
      roles: () => [
        { id: 'role-coord', circleId: 'team-product', name: 'Coordinator' },
        { id: 'role-lead', circleId: 'team-product', name: 'Tech Lead' },
        { id: 'role-fe', circleId: 'team-product', name: 'Frontend Architect' },
      ],
      assignments: (roleId: string) => {
        if (roleId === 'role-coord') return [{ roleId, member: { kind: 'human', principal: 'owner-demo' } }]
        if (roleId === 'role-lead') return [{ roleId, member: { kind: 'agent', resident: 'nova' } }]
        if (roleId === 'role-fe') return [{ roleId, member: { kind: 'agent', resident: 'fe-arch' } }]
        return []
      },
    } as never)

    const initialMembers = ctx.agentTeams.listMembers(lead)
    expect(initialMembers[0]).toMatchObject({
      name: 'lead',
      role: 'lead',
      residentId: 'nova',
      displayName: 'Nova',
      roleTitle: 'Tech Lead',
      teamId: 'team-product',
      teamName: 'Product Core',
      ownerId: 'owner-demo',
      avatarSeed: 'nova',
    })

    const dispatched = await ctx.agentTeams.dispatchWave(lead, {
      label: 'Org Unified Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        {
          id: 't1',
          role: 'Frontend Architect',
          residentId: 'fe-arch',
          objective: 'Build unified Affect-UI cards',
        },
      ],
    })
    expect(dispatched.spawnedMembers[0]).toMatchObject({
      name: 'fe-arch',
      residentId: 'fe-arch',
      displayName: '前端架构师',
      roleTitle: 'Frontend Architect',
      teamId: 'team-product',
      teamName: 'Product Core',
      ownerId: 'owner-demo',
      avatarSeed: 'fe-arch',
    })

    const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
    expect(projection.members[0]).toMatchObject({
      name: 'lead',
      residentId: 'nova',
      displayName: 'Nova',
      teamName: 'Product Core',
    })
    expect(projection.members[1]).toMatchObject({
      name: 'fe-arch',
      residentId: 'fe-arch',
      displayName: '前端架构师',
      roleTitle: 'Frontend Architect',
      teamName: 'Product Core',
    })
    expect(teamProjectionDefinition.wire.viewSchema.parse(projection)).toEqual(projection)

    const feAgentId = dispatched.spawnedMembers[0]!.id
    await vi.waitFor(() => { expect(ctx.agents.get(feAgentId)).toBeUndefined() }, { timeout: 5_000 })

    // A task's own identity fields win over what the organization would supply.
    const identity = {
      displayName: 'Vega',
      roleTitle: 'Release Captain',
      teamId: 'team-release',
      teamName: 'Release Crew',
      ownerId: 'owner-release',
      avatarSeed: 'vega-seed',
    }
    const explicit = await ctx.agentTeams.dispatchWave(lead, {
      label: 'Explicit identity wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [{ id: 't2', role: 'Release', objective: 'Ship it', model: 'release-model', ...identity }],
    })
    expect(explicit.spawnedMembers[0]).toMatchObject({ ...identity, model: 'release-model' })
    const releaseAgentId = explicit.spawnedMembers[0]!.id
    await vi.waitFor(() => { expect(ctx.agents.get(releaseAgentId)).toBeUndefined() }, { timeout: 5_000 })
  })

  it('falls back to workspaceDomain for Lead identity, uses human-readable slugs for UUID residents, inherits Lead model/selection, and settles worker spans with real tokens', async () => {
    const { ctx, lead } = await setup([
      [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text: 'worker complete' },
        { type: 'block-end', index: 0, block: { type: 'text', text: 'worker complete' } },
        { type: 'usage', usage: { inputTokens: 320, outputTokens: 145 } },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
      textResponse('lead settled'),
    ])
    const uuidResident = {
      id: '765a6ed3-5a9d-4c6f-a312-9f4e2a8c1234',
      name: 'test role',
      state: 'active',
      charter: {
        role: { title: 'QA Specialist' },
        capabilities: { model: 'mock/deepseek-flash' },
      },
    }
    const leadResident = {
      id: '11111111-2222-3333-4444-555555555555',
      name: '公子智',
      state: 'active',
      charter: {
        role: { title: 'Lead Architect' },
        capabilities: { model: 'mock/deepseek-flash' },
      },
    }
    ctx.provide('residents' as never, {
      get: (id: string) => [leadResident, uuidResident].find(item => item.id === id),
      list: () => [leadResident, uuidResident],
    } as never)
    ctx.provide('spaceRegistry' as never, {
      listSpaces: () => [{ id: 'space-1' }],
    } as never)
    ctx.provide('workspaceDomain' as never, {
      query: (kind: string) => (kind === 'session'
        ? { items: [{ id: 'ses_1', sessionId: lead.id, agent: leadResident.id, status: 'idle' }] }
        : { items: [] }),
    } as never)

    // User switches the Lead session model explicitly to gpt-4o-mini.
    lead.session.append('model/selection', { provider: 'mock', model: 'gpt-4o-mini' } as never)

    const members = ctx.agentTeams.listMembers(lead)
    expect(members[0]).toMatchObject({
      name: 'lead',
      residentId: leadResident.id,
      displayName: '公子智',
      model: 'mock/gpt-4o-mini',
    })

    const dispatched = await ctx.agentTeams.dispatchWave(lead, {
      label: 'Model Inheritance Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        {
          id: 't1',
          role: 'QA Specialist',
          title: 'Verify live tokens',
          residentId: uuidResident.id,
          objective: 'A very long objective prompt that should stay in description instead of polluting span labels with hundreds of characters of prose.',
        },
      ],
    })

    expect(dispatched.spawnedMembers[0]).toMatchObject({
      name: 'test-role',
      residentId: uuidResident.id,
      displayName: 'test role',
      model: 'mock/gpt-4o-mini',
    })
    expect(dispatched.tasks[0]?.subject).toBe('Verify live tokens')

    const workerId = dispatched.spawnedMembers[0]!.id
    await vi.waitFor(() => { expect(ctx.agents.get(workerId)).toBeUndefined() }, { timeout: 5_000 })

    await vi.waitFor(() => {
      const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
      const waveSpan = projection.spans?.find(span => span.kind === 'orchestrator')
      const workerSpan = projection.spans?.find(span => span.kind === 'worker')
      expect(waveSpan?.status).toBe('ok')
      expect(workerSpan).toMatchObject({
        agentName: 'test role',
        label: 'Verify live tokens',
        status: 'ok',
        tokenIn: 320,
        tokenOut: 145,
      })
      expect(workerSpan?.durationMs).toBeGreaterThanOrEqual(1)
      expect(projection.stateTransitions?.some(tr => tr.agentName === 'test-role' && tr.to === 'done')).toBe(true)
    }, { timeout: 5_000 })
  })

  it('never assigns the Lead residentId to a child teammate, picks unclaimed Org residents first, then disambiguates from description and projects description', async () => {
    const { ctx, lead } = await setup([
      textResponse('reassigned resident done'),
      textResponse('specialized worker done'),
      textResponse('direct spawn done'),
    ])
    const leadResident = {
      id: 'res-lead-only',
      name: 'test role',
      state: 'active',
      charter: {
        role: { title: 'Lead Coordinator' },
        capabilities: { model: 'mock/lead-model' },
      },
    }
    const helperResident = {
      id: 'res-helper-2',
      name: 'Nova Helper',
      state: 'active',
      charter: {
        role: { title: 'Research Partner' },
        capabilities: { model: 'mock/helper-model' },
      },
    }
    ctx.provide('residents' as never, {
      get: (id: string) => [leadResident, helperResident].find(item => item.id === id),
      list: () => [leadResident, helperResident],
    } as never)
    ctx.provide('residentBindings' as never, {
      boundResidentId: (sessionId: SessionId) => (sessionId === lead.id ? leadResident.id : undefined),
    } as never)

    // Wave with 2 tasks that both collide with the Lead's residentId:
    // Task 1 should pick the unclaimed active Org Resident (Nova Helper);
    // Task 2 has no unclaimed Org Residents left, so it clears orgIdentity and uses concise description label.
    const dispatched = await ctx.agentTeams.dispatchWave(lead, {
      label: 'Non-Overlapping Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        {
          id: 't1',
          role: '调研助手：收集公开资料',
          residentId: leadResident.id,
          displayName: leadResident.name,
          objective: 'Collect public release schedule',
        },
        {
          id: 't2',
          role: '夏季新番研究员：调查并整理2026年夏季新番清单',
          residentId: leadResident.id,
          displayName: leadResident.name,
          objective: 'Compile 2026 summer anime catalog',
        },
      ],
    })

    expect(dispatched.spawnedMembers).toHaveLength(2)
    const first = dispatched.spawnedMembers[0]!
    const second = dispatched.spawnedMembers[1]!

    expect(first.residentId).toBe(helperResident.id)
    expect(first.residentId).not.toBe(leadResident.id)
    expect(first.displayName).toBe('Nova Helper')

    expect(second.residentId).toBeUndefined()
    expect(second.displayName).toBe('夏季新番研究员')
    expect(second.name).not.toBe('lead')
    expect(second.name).not.toBe('test-role')

    // Direct spawnTeammate colliding with Lead when no unclaimed Org residents remain
    const direct = await ctx.agentTeams.spawnTeammate(lead, {
      name: 'test-role',
      description: '口碑数据汇总员：对比评分与讨论热度',
      prompt: [{ type: 'text', text: 'Summarize review scores' }],
      context: 'fresh',
      provider: 'spawn',
      residentId: leadResident.id,
      displayName: leadResident.name,
      signal: SIGNAL,
    })
    expect(direct.member.residentId).toBeUndefined()
    expect(direct.member.name).toBe('test-role-worker-1')
    expect(direct.member.displayName).toBe('口碑数据汇总员')

    const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
    expect(teamProjectionDefinition.wire.viewSchema.parse(projection)).toEqual(projection)
    expect(projection.members[0]?.residentId).toBe(leadResident.id)
    expect(projection.members.slice(1).every(m => m.residentId !== leadResident.id)).toBe(true)
    expect(projection.members.find(m => m.id === second.id)?.description).toBe('夏季新番研究员：调查并整理2026年夏季新番清单')
    expect(projection.members.find(m => m.id === direct.member.id)?.description).toBe('口碑数据汇总员：对比评分与讨论热度')
    expect(projection.handoffs?.every(ho => ho.fromAgent !== ho.toAgent)).toBe(true)

    for (const member of [...dispatched.spawnedMembers, direct.member]) {
      await vi.waitFor(() => { expect(ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }
  })

  it('settles all worker spans and closes the wave automatically once all dispatched workers complete without manual task completion', async () => {
    const { ctx, lead } = await setup([
      textResponse('summer anime done'),
      textResponse('autumn anime done'),
      textResponse('lead settled 1'),
      textResponse('lead settled 2'),
    ])
    const dispatched = await ctx.agentTeams.dispatchWave(lead, {
      label: 'Auto-Settle Parallel Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 'summer', role: 'summer-researcher', title: '2026 夏番', objective: 'Research summer season' },
        { id: 'autumn', role: 'autumn-researcher', title: '2026 秋番', objective: 'Research autumn season' },
      ],
    })

    for (const member of dispatched.spawnedMembers) {
      await vi.waitFor(() => { expect(ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }

    await vi.waitFor(() => {
      const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
      expect(teamProjectionDefinition.wire.viewSchema.parse(projection)).toEqual(projection)
      expect(projection.spans?.every(span => span.status !== 'running')).toBe(true)
      expect(projection.spans?.every(span => span.endMs !== undefined && (span.durationMs ?? 0) >= 1)).toBe(true)
      const wave = projection.waves?.find(candidate => candidate.id === dispatched.wave.id)
      expect(wave?.status).toBe('completed')
      expect(wave?.endedAt).toBeGreaterThanOrEqual(wave?.startedAt ?? 0)
      expect(projection.stateTransitions?.some(tr => tr.agentName === 'lead' && tr.to === 'done')).toBe(true)
    }, { timeout: 5_000 })
  })

  it('settles failed worker spans with error status and marks the wave failed when a child run errors', async () => {
    const { ctx, lead } = await setup([
      () => { throw new Error('worker crashed') },
      textResponse('lead acknowledged failure'),
    ])
    const dispatched = await ctx.agentTeams.dispatchWave(lead, {
      label: 'Failing Worker Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 'fail-task', role: 'failing-worker', title: 'Failing task', objective: 'Trigger worker error' },
      ],
    })

    for (const member of dispatched.spawnedMembers) {
      await vi.waitFor(() => { expect(ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }

    await vi.waitFor(() => {
      const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
      expect(teamProjectionDefinition.wire.viewSchema.parse(projection)).toEqual(projection)
      const workerSpan = projection.spans?.find(span => span.kind === 'worker')
      expect(workerSpan?.status).toBe('error')
      expect(workerSpan?.endMs).toBeGreaterThanOrEqual(workerSpan?.startMs ?? 0)
      const wave = projection.waves?.find(candidate => candidate.id === dispatched.wave.id)
      expect(wave?.status).toBe('failed')
      expect(wave?.endedAt).toBeGreaterThanOrEqual(wave?.startedAt ?? 0)
    }, { timeout: 5_000 })
  })

  it('auto-provisions a durable Org Resident with Lead-capped least-privilege permissions and registers residentBindings when spawning an unmatched specialist', async () => {
    const { ctx, lead } = await setup([textResponse('specialist done'), textResponse('lead settled')])
    const createdResidents: Array<{
      readonly id: string
      readonly name: string
      readonly state: string
      readonly tags?: readonly string[]
      readonly charter?: {
        readonly role?: { readonly title?: string }
        readonly purpose?: string
        readonly personaPage?: { readonly spaceId?: string; readonly pageId?: string }
        readonly capabilities?: {
          readonly model?: string
          readonly systemPrompt?: string
          readonly pluginPermissions?: Readonly<Record<string, 'read' | 'ask' | 'write'>>
        }
      }
    }> = [
      {
        id: 'res-lead-nova',
        name: 'Nova Lead',
        state: 'active',
        charter: {
          role: { title: 'Workspace Lead' },
          purpose: 'Coordinate engineering waves',
          personaPage: { spaceId: 'space-main', pageId: 'page-nova' },
          capabilities: {
            model: 'mock/lead-pro',
            systemPrompt: 'Lead prompt',
            pluginPermissions: {
              files: 'write',
              web: 'read',
              shell: 'write',
              agents: 'write',
              '@moonweaveai/orsus-experimental-tool-agent-team': 'write',
              '@moonweaveai/orsus-tool-present': 'read',
            },
          },
        },
      },
    ]

    const createSpy = vi.fn((payload: {
      readonly name: string
      readonly tags: readonly string[]
      readonly spaceId?: string
      readonly charter: {
        readonly role?: { readonly title: string }
        readonly purpose: string
        readonly capabilities: {
          readonly model?: string
          readonly systemPrompt: string
          readonly pluginPermissions: Readonly<Record<string, 'read' | 'ask' | 'write'>>
        }
      }
    }) => {
      const resident = {
        id: `res-spec-${createdResidents.length}`,
        name: payload.name,
        state: 'active',
        tags: payload.tags,
        charter: {
          ...payload.charter.role === undefined ? {} : { role: payload.charter.role },
          purpose: payload.charter.purpose,
          personaPage: { spaceId: payload.spaceId ?? 'space-main', pageId: `page-${createdResidents.length}` },
          capabilities: {
            ...payload.charter.capabilities.model === undefined ? {} : { model: payload.charter.capabilities.model },
            systemPrompt: payload.charter.capabilities.systemPrompt,
            pluginPermissions: payload.charter.capabilities.pluginPermissions,
          },
        },
      }
      createdResidents.push(resident)
      return resident
    })

    const boundSessions = new Map<SessionId, string>()
    const registerSessionBinding = vi.fn((sessionId: SessionId, residentId: string) => {
      boundSessions.set(sessionId, residentId)
      return () => {
        if (boundSessions.get(sessionId) === residentId) boundSessions.delete(sessionId)
      }
    })

    ctx.provide('residents' as never, {
      get: (id: string) => createdResidents.find(item => item.id === id),
      list: () => createdResidents,
      create: createSpy,
    } as never)
    ctx.provide('residentBindings' as never, {
      boundResidentId: (sessionId: SessionId) => (
        sessionId === lead.id ? 'res-lead-nova' : boundSessions.get(sessionId)
      ),
      registerSessionBinding,
    } as never)

    const spawned = await ctx.agentTeams.spawnTeammate(lead, {
      name: 'summer-anime-researcher',
      description: '夏季新番研究员：调查并整理 2026 夏季新番清单',
      prompt: [{ type: 'text', text: 'Collect 2026 summer anime release schedule and studios.' }],
      context: 'fresh',
      provider: 'spawn',
      signal: SIGNAL,
    })

    expect(createSpy).toHaveBeenCalledOnce()
    const createdInput = createSpy.mock.calls[0]![0]
    expect(createdInput.name).toBe('夏季新番研究员')
    expect(createdInput.tags).toContain('team-specialist')
    expect(createdInput.spaceId).toBe('space-main')
    expect(createdInput.charter.capabilities.model).toBe('mock/lead-pro')
    // Least-privilege permissions strictly capped by Lead (never exceeding Lead and never granting `agents`).
    expect(createdInput.charter.capabilities.pluginPermissions).toEqual({
      files: 'read',
      web: 'read',
      shell: 'ask',
      '@moonweaveai/orsus-experimental-tool-agent-team': 'write',
      '@moonweaveai/orsus-tool-present': 'read',
    })
    expect(createdInput.charter.capabilities.pluginPermissions['agents']).toBeUndefined()

    expect(spawned.member.residentId).toBe('res-spec-1')
    expect(spawned.member.displayName).toBe('夏季新番研究员')
    expect(registerSessionBinding).toHaveBeenCalledWith(spawned.member.id, 'res-spec-1')

    const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
    expect(projection.members.find(m => m.id === spawned.member.id)).toMatchObject({
      residentId: 'res-spec-1',
      displayName: '夏季新番研究员',
    })

    await vi.waitFor(() => { expect(ctx.agents.get(spawned.member.id)).toBeUndefined() }, { timeout: 5_000 })
  })

  it('auto-provisions specialists through workspaceDomain createAgent when residents.create is absent', async () => {
    const { ctx, lead } = await setup([textResponse('domain specialist done')])
    const residentsList: Array<{
      readonly id: string
      readonly name: string
      readonly state: string
      readonly charter: {
        readonly personaPage: { readonly spaceId: string; readonly pageId: string }
        readonly capabilities: {
          readonly model: string
          readonly pluginPermissions: Readonly<Record<string, 'read' | 'ask' | 'write'>>
        }
      }
    }> = [
      {
        id: 'res-lead-1',
        name: 'Nova',
        state: 'active',
        charter: {
          personaPage: { spaceId: 'space-org', pageId: 'page-lead' },
          capabilities: {
            model: 'mock/lead-model',
            pluginPermissions: { web: 'read', files: 'ask' },
          },
        },
      },
    ]
    const actSpy = vi.fn(async (action: string, input: Record<string, unknown>) => {
      if (action !== 'createAgent') return { ok: false }
      const id = 'res-domain-spec'
      residentsList.push({
        id,
        name: String(input['name']),
        state: 'active',
        charter: {
          personaPage: { spaceId: 'space-org', pageId: 'page-spec' },
          capabilities: {
            model: typeof input['model'] === 'string' ? input['model'] : 'mock/lead-model',
            pluginPermissions: (input['perms'] as Record<string, 'read' | 'ask' | 'write'>) ?? {},
          },
        },
      })
      return { ok: true, value: id }
    })

    ctx.provide('residents' as never, {
      get: (id: string) => residentsList.find(item => item.id === id),
      list: () => residentsList,
    } as never)
    ctx.provide('residentBindings' as never, {
      boundResidentId: (sessionId: SessionId) => (sessionId === lead.id ? 'res-lead-1' : undefined),
    } as never)
    ctx.provide('spaceRegistry' as never, {
      listSpaces: () => [{ id: 'space-org' }],
      listMembers: () => [{ principalId: 'owner-1', role: 'owner', status: 'active' }],
    } as never)
    ctx.provide('workspaceDomain' as never, {
      query: () => ({ items: [] }),
      act: actSpy,
    } as never)

    const spawned = await ctx.agentTeams.spawnTeammate(lead, {
      name: 'market-analyst',
      description: '市场情报分析师：整理竞品动态',
      prompt: [{ type: 'text', text: 'Summarize competitor launches.' }],
      context: 'fresh',
      provider: 'spawn',
      signal: SIGNAL,
    })

    expect(actSpy).toHaveBeenCalledWith(
      'createAgent',
      expect.objectContaining({
        name: '市场情报分析师',
        perms: { web: 'read', files: 'read' },
      }),
      { kind: 'human', id: 'owner-1', spaceId: 'space-org' },
    )
    expect(spawned.member.residentId).toBe('res-domain-spec')
    await vi.waitFor(() => { expect(ctx.agents.get(spawned.member.id)).toBeUndefined() }, { timeout: 5_000 })
  })

  it('rejects a wave with an invalid 2049-character later task objective without creating partial tasks, workers, or handoffs', async () => {
    const { ctx, lead } = await setup([textResponse('should never run')])
    await expect(ctx.agentTeams.dispatchWave(lead, {
      label: 'Atomic Wave Validation',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 't1', role: 'alpha-worker', title: 'Valid task', objective: 'Do valid work' },
        { id: 't2', role: 'beta-worker', title: 'Too long', objective: 'x'.repeat(2_049) },
      ],
    })).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })

    const projection = ctx.sessionProjections.snapshot(lead.session).values.agentTeam!
    expect(projection.tasks).toEqual([])
    expect(projection.members).toHaveLength(1)
    expect(projection.handoffs ?? []).toEqual([])
    expect(projection.waves ?? []).toEqual([])
    expect(projection.spans ?? []).toEqual([])
  })

  it('strips trailing hyphens from 56-character truncated displayName slugs so wave dispatch never fails mid-wave', async () => {
    const { ctx, lead } = await setup([textResponse('alpha done'), textResponse('long done')])
    const dispatched = await ctx.agentTeams.dispatchWave(lead, {
      label: 'Long Display Name Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 't1', role: 'alpha-worker', title: 'Alpha', objective: 'Run alpha work' },
        {
          id: 't2',
          role: 'support-worker',
          displayName: 'Research Documentation and Platform Engineering Support Agent',
          title: 'Support',
          objective: 'Run documentation support work',
        },
      ],
    })
    expect(dispatched.spawnedMembers).toHaveLength(2)
    const second = dispatched.spawnedMembers[1]
    expect(second?.name).toBe('research-documentation-and-platform-engineering-support')
    expect(second?.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
    for (const member of dispatched.spawnedMembers) {
      await vi.waitFor(() => { expect(ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }
  })

  it('rejects a wave exceeding maxTasks or maxMembers before committing any task, member, handoff, or wave', async () => {
    const taskCap = await setup([textResponse('should not run')], { maxTasks: 1 })
    await expect(taskCap.ctx.agentTeams.dispatchWave(taskCap.lead, {
      label: 'Over Task Cap',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 't1', role: 'alpha-worker', objective: 'First task' },
        { id: 't2', role: 'beta-worker', objective: 'Second task' },
      ],
    })).rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })
    const taskCapProj = taskCap.ctx.sessionProjections.snapshot(taskCap.lead.session).values.agentTeam!
    expect(taskCapProj.tasks).toEqual([])
    expect(taskCapProj.members).toHaveLength(1)
    expect(taskCapProj.handoffs ?? []).toEqual([])
    expect(taskCapProj.waves ?? []).toEqual([])
    expect(taskCapProj.spans ?? []).toEqual([])

    const memberCap = await setup([textResponse('should not run')], { maxMembers: 8 })
    await expect(memberCap.ctx.agentTeams.dispatchWave(memberCap.lead, {
      label: 'Over Member Cap',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: Array.from({ length: 9 }, (_, i) => ({
        id: `m-${i + 1}`,
        role: `worker-${i + 1}`,
        objective: `Independent task ${i + 1}`,
      })),
    })).rejects.toMatchObject({ code: 'TEAM_MEMBER_LIMIT' })
    const memberCapProj = memberCap.ctx.sessionProjections.snapshot(memberCap.lead.session).values.agentTeam!
    expect(memberCapProj.tasks).toEqual([])
    expect(memberCapProj.members).toHaveLength(1)
    expect(memberCapProj.handoffs ?? []).toEqual([])
    expect(memberCapProj.waves ?? []).toEqual([])
    expect(memberCapProj.spans ?? []).toEqual([])
  })

  it('simulates earlier spawned residentId and displayName claims accurately in wave preflight (no over-admission or false rejection)', async () => {
    const mountResidents = async (maxMembers: number, script: ConstructorParameters<typeof MockAdapter>[0]) => {
      const h = await setup(script, { maxMembers })
      const residents = [
        { id: 'boss', name: 'Boss', state: 'active', charter: { role: { title: 'Lead' } } },
        { id: 'writer', name: 'Writer', state: 'active', charter: { role: { title: 'Writer' } } },
      ]
      h.ctx.provide('residents' as never, {
        get: (id: string) => residents.find(r => r.id === id),
        list: () => residents,
      } as never)
      h.ctx.provide('residentBindings' as never, {
        boundResidentId: (sessionId: SessionId) => (sessionId === h.lead.id ? 'boss' : undefined),
      } as never)
      const existing = await h.ctx.agentTeams.spawnTeammate(h.lead, {
        name: 'reviewer',
        description: 'Existing reviewer',
        prompt: [{ type: 'text', text: 'Stand by for review.' }],
        context: 'fresh',
        provider: 'spawn',
        signal: SIGNAL,
      })
      await vi.waitFor(() => { expect(h.ctx.agents.get(existing.member.id)).toBeUndefined() }, { timeout: 5_000 })
      return h
    }

    // Repro 1: task 1 claims displayName 'Reviewer', colliding with task 2 -> needs 2 new members (> maxMembers 2).
    const over = await mountResidents(2, [textResponse('reviewer ready')])
    await expect(over.ctx.agentTeams.dispatchWave(over.lead, {
      label: 'Display Claim Over Admission',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 't1', role: 'writer', residentId: 'writer', displayName: 'Reviewer', objective: 'Claim writer with Reviewer display' },
        { id: 't2', role: 'author', displayName: 'Reviewer', objective: 'Should not silently match existing reviewer' },
      ],
    })).rejects.toMatchObject({ code: 'TEAM_MEMBER_LIMIT' })
    const overProj = over.ctx.sessionProjections.snapshot(over.lead.session).values.agentTeam!
    expect(overProj.tasks).toEqual([])
    expect(overProj.members).toHaveLength(2) // Lead + existing reviewer only
    expect(overProj.handoffs ?? []).toEqual([])
    expect(overProj.waves ?? []).toEqual([])

    // Repro 2: task 1 claims displayName 'Writer', so task 2 collides onto role 'reviewer' and reuses existing reviewer (fits cap 2).
    const fits = await mountResidents(2, [
      textResponse('reviewer ready'),
      textResponse('writer task done'),
      textResponse('reviewer task done'),
      textResponse('lead settled'),
    ])
    const okWave = await fits.ctx.agentTeams.dispatchWave(fits.lead, {
      label: 'Display Claim Reuse Fits',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 't1', role: 'writer', residentId: 'writer', displayName: 'Writer', objective: 'Spawn writer' },
        { id: 't2', role: 'reviewer', displayName: 'Writer', objective: 'Reuse existing reviewer on display collision' },
      ],
    })
    expect(okWave.spawnedMembers).toHaveLength(1)
    expect(okWave.tasks).toHaveLength(2)
    expect(okWave.wave.memberNames).toContain('reviewer')
    for (const member of okWave.spawnedMembers) {
      await vi.waitFor(() => { expect(fits.ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }
  })

  it('serializes concurrent dispatchWave calls per Lead so maxTasks and maxMembers admit cleanly without partial waves', async () => {
    const taskRace = await setup([textResponse('a1'), textResponse('a2'), textResponse('lead1'), textResponse('lead2')], { maxTasks: 2 })
    const taskResults = await Promise.allSettled([
      taskRace.ctx.agentTeams.dispatchWave(taskRace.lead, {
        label: 'Race Wave A',
        freshProvider: 'spawn',
        forkProvider: 'fork',
        signal: SIGNAL,
        tasks: [
          { id: 'a1', role: 'alpha-one', objective: 'Alpha 1' },
          { id: 'a2', role: 'alpha-two', objective: 'Alpha 2' },
        ],
      }),
      taskRace.ctx.agentTeams.dispatchWave(taskRace.lead, {
        label: 'Race Wave B',
        freshProvider: 'spawn',
        forkProvider: 'fork',
        signal: SIGNAL,
        tasks: [
          { id: 'b1', role: 'beta-one', objective: 'Beta 1' },
          { id: 'b2', role: 'beta-two', objective: 'Beta 2' },
        ],
      }),
    ])
    expect(taskResults.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(taskResults.filter(r => r.status === 'rejected')).toHaveLength(1)
    const rejectedTask = taskResults.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejectedTask?.reason).toMatchObject({ code: 'TEAM_TASK_LIMIT' })
    const taskRaceProj = taskRace.ctx.sessionProjections.snapshot(taskRace.lead.session).values.agentTeam!
    expect(taskRaceProj.tasks).toHaveLength(2)
    expect(taskRaceProj.waves).toHaveLength(1)

    const memberRace = await setup([textResponse('m1'), textResponse('lead1')], { maxMembers: 1 })
    const memberResults = await Promise.allSettled([
      memberRace.ctx.agentTeams.dispatchWave(memberRace.lead, {
        label: 'Member Race A',
        freshProvider: 'spawn',
        forkProvider: 'fork',
        signal: SIGNAL,
        tasks: [{ id: 'm1', role: 'solo-alpha', objective: 'Solo alpha' }],
      }),
      memberRace.ctx.agentTeams.dispatchWave(memberRace.lead, {
        label: 'Member Race B',
        freshProvider: 'spawn',
        forkProvider: 'fork',
        signal: SIGNAL,
        tasks: [{ id: 'm2', role: 'solo-beta', objective: 'Solo beta' }],
      }),
    ])
    expect(memberResults.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(memberResults.filter(r => r.status === 'rejected')).toHaveLength(1)
    const rejectedMember = memberResults.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejectedMember?.reason).toMatchObject({ code: 'TEAM_MEMBER_LIMIT' })
    const memberRaceProj = memberRace.ctx.sessionProjections.snapshot(memberRace.lead.session).values.agentTeam!
    expect(memberRaceProj.tasks).toHaveLength(1)
    expect(memberRaceProj.waves).toHaveLength(1)
    expect(memberRaceProj.members).toHaveLength(2) // Lead + 1 admitted teammate
  })

  it('unifies preflight and spawn lookup on desiredName for Lead-name collision waves', async () => {
    const mountWithExisting = async (
      existingName: string,
      maxMembers: number,
      script: ConstructorParameters<typeof MockAdapter>[0],
    ) => {
      const h = await setup(script, { maxMembers })
      const residents = [
        { id: 'boss', name: 'Boss', state: 'active', charter: { role: { title: 'Lead' } } },
        { id: 'writer', name: 'Writer', state: 'active', charter: { role: { title: 'Writer' } } },
      ]
      h.ctx.provide('residents' as never, {
        get: (id: string) => residents.find(r => r.id === id),
        list: () => residents,
      } as never)
      h.ctx.provide('residentBindings' as never, {
        boundResidentId: (sessionId: SessionId) => (sessionId === h.lead.id ? 'boss' : undefined),
      } as never)
      const existing = await h.ctx.agentTeams.spawnTeammate(h.lead, {
        name: existingName,
        description: `Existing ${existingName}`,
        prompt: [{ type: 'text', text: 'Stand by.' }],
        context: 'fresh',
        provider: 'spawn',
        signal: SIGNAL,
      })
      await vi.waitFor(() => { expect(h.ctx.agents.get(existing.member.id)).toBeUndefined() }, { timeout: 5_000 })
      return h
    }

    // Variant 1: existing reviewer + tasks boss/Reviewer then author/Reviewer at cap 2.
    // Spawn resolves desiredName 'writer' (no Lead collision), claiming displayName 'Reviewer',
    // so task 2 collides onto 'author' and needs 2 new members (> cap 2). Preflight must reject cleanly.
    const over = await mountWithExisting('reviewer', 2, [textResponse('reviewer ready')])
    await expect(over.ctx.agentTeams.dispatchWave(over.lead, {
      label: 'Lead Collision Over Admission',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 't1', role: 'boss', displayName: 'Reviewer', objective: 'Fallback to writer with Reviewer display' },
        { id: 't2', role: 'author', displayName: 'Reviewer', objective: 'Cannot reuse reviewer after display collision' },
      ],
    })).rejects.toMatchObject({ code: 'TEAM_MEMBER_LIMIT' })
    const overProj = over.ctx.sessionProjections.snapshot(over.lead.session).values.agentTeam!
    expect(overProj.tasks).toEqual([])
    expect(overProj.members).toHaveLength(2) // Lead + existing reviewer only
    expect(overProj.handoffs ?? []).toEqual([])
    expect(overProj.spans ?? []).toEqual([])
    expect(overProj.waves ?? []).toEqual([])

    // Variant 2: existing author + tasks boss/Reviewer then author/Reviewer at cap 2.
    // Task 1 spawns writer claiming displayName 'Reviewer', so task 2 falls back to 'author' and reuses it.
    const fits = await mountWithExisting('author', 2, [
      textResponse('author ready'),
      textResponse('writer done'),
      textResponse('author done'),
      textResponse('lead settled'),
    ])
    const okWave = await fits.ctx.agentTeams.dispatchWave(fits.lead, {
      label: 'Lead Collision Reuse Fits',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 't1', role: 'boss', displayName: 'Reviewer', objective: 'Fallback to writer with Reviewer display' },
        { id: 't2', role: 'author', displayName: 'Reviewer', objective: 'Reuse existing author on display collision' },
      ],
    })
    expect(okWave.spawnedMembers).toHaveLength(1)
    expect(okWave.spawnedMembers[0]?.name).toBe('writer')
    expect(okWave.spawnedMembers[0]?.displayName).toBe('Reviewer')
    expect(okWave.tasks).toHaveLength(2)
    expect(okWave.wave.memberNames).toContain('author')
    for (const member of okWave.spawnedMembers) {
      await vi.waitFor(() => { expect(fits.ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }
  })

  it('serializes direct createTask, spawnTeammate, and auto-spawn sendMessage with dispatchWave at the planning flush', async () => {
    // 1. dispatchWave (2 tasks) + direct createTask triggered during wave planning flush at maxTasks=2.
    const taskMix = await setup([textResponse('a1'), textResponse('a2'), textResponse('lead1')], { maxTasks: 2 })
    let directTaskPromise: ReturnType<typeof taskMix.ctx.agentTeams.createTask> | undefined
    const origTaskFlush = taskMix.ctx.sessions.flush.bind(taskMix.ctx.sessions)
    vi.spyOn(taskMix.ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === taskMix.lead.id && directTaskPromise === undefined) {
        directTaskPromise = taskMix.ctx.agentTeams.createTask(taskMix.lead, {
          subject: 'Direct competitor task',
          description: 'Must wait for the active wave lock',
        })
      }
      return await origTaskFlush(session)
    })
    const waveTaskRes = await taskMix.ctx.agentTeams.dispatchWave(taskMix.lead, {
      label: 'Mixed Task Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 'w1', role: 'alpha-one', objective: 'Wave task 1' },
        { id: 'w2', role: 'alpha-two', objective: 'Wave task 2' },
      ],
    })
    expect(directTaskPromise).toBeDefined()
    await expect(directTaskPromise).rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })
    const replayedTasks = await replayTeam(taskMix)
    expect(replayedTasks.tasks).toHaveLength(2)
    expect(replayedTasks.waves).toHaveLength(1)
    for (const member of waveTaskRes.spawnedMembers) {
      await vi.waitFor(() => { expect(taskMix.ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }

    // 2. dispatchWave (1 task) + direct spawnTeammate triggered during wave planning flush at maxMembers=1.
    const spawnMix = await setup([textResponse('m1'), textResponse('lead1')], { maxMembers: 1 })
    let directSpawnPromise: ReturnType<typeof spawnMix.ctx.agentTeams.spawnTeammate> | undefined
    const origSpawnFlush = spawnMix.ctx.sessions.flush.bind(spawnMix.ctx.sessions)
    vi.spyOn(spawnMix.ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === spawnMix.lead.id && directSpawnPromise === undefined) {
        directSpawnPromise = spawnMix.ctx.agentTeams.spawnTeammate(spawnMix.lead, {
          name: 'competitor',
          description: 'Direct competitor teammate',
          prompt: [{ type: 'text', text: 'Wait for wave lock.' }],
          context: 'fresh',
          provider: 'spawn',
          signal: SIGNAL,
        })
      }
      return await origSpawnFlush(session)
    })
    const waveSpawnRes = await spawnMix.ctx.agentTeams.dispatchWave(spawnMix.lead, {
      label: 'Mixed Spawn Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [{ id: 's1', role: 'solo-wave', objective: 'Wave task' }],
    })
    expect(directSpawnPromise).toBeDefined()
    await expect(directSpawnPromise).rejects.toMatchObject({ code: 'TEAM_MEMBER_LIMIT' })
    const replayedMembers = await replayTeam(spawnMix)
    expect(replayedMembers.tasks).toHaveLength(1)
    expect(replayedMembers.waves).toHaveLength(1)
    expect(replayedMembers.members).toHaveLength(2) // Lead + 1 wave teammate
    for (const member of waveSpawnRes.spawnedMembers) {
      await vi.waitFor(() => { expect(spawnMix.ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }

    // 3. dispatchWave (1 task) + sendMessage auto-spawn triggered during wave planning flush at maxMembers=1.
    const msgMix = await setup([textResponse('w1'), textResponse('lead1')], { maxMembers: 1 })
    const residents = [
      { id: 'boss', name: 'Boss', state: 'active', charter: { role: { title: 'Lead' } } },
      { id: 'writer', name: 'Writer', state: 'active', charter: { role: { title: 'Writer' } } },
    ]
    msgMix.ctx.provide('residents' as never, {
      get: (id: string) => residents.find(r => r.id === id),
      list: () => residents,
    } as never)
    msgMix.ctx.provide('residentBindings' as never, {
      boundResidentId: (sessionId: SessionId) => (sessionId === msgMix.lead.id ? 'boss' : undefined),
    } as never)
    let autoSpawnPromise: ReturnType<typeof msgMix.ctx.agentTeams.sendMessage> | undefined
    const origMsgFlush = msgMix.ctx.sessions.flush.bind(msgMix.ctx.sessions)
    vi.spyOn(msgMix.ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === msgMix.lead.id && autoSpawnPromise === undefined) {
        autoSpawnPromise = msgMix.ctx.agentTeams.sendMessage(msgMix.lead, {
          target: 'writer',
          content: [{ type: 'text', text: 'Should wait and deliver to the wave-spawned writer.' }],
          signal: SIGNAL,
        })
      }
      return await origMsgFlush(session)
    })
    const waveMsgRes = await msgMix.ctx.agentTeams.dispatchWave(msgMix.lead, {
      label: 'Mixed Auto-Spawn Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [{ id: 'w1', role: 'writer', residentId: 'writer', objective: 'Spawn writer in wave' }],
    })
    expect(autoSpawnPromise).toBeDefined()
    const autoSpawnResult = await autoSpawnPromise!
    expect(typeof autoSpawnResult.messageId).toBe('string')
    expect(autoSpawnResult.messageId.length).toBeGreaterThan(0)
    const replayedMsg = await replayTeam(msgMix)
    expect(replayedMsg.tasks).toHaveLength(1)
    expect(replayedMsg.waves).toHaveLength(1)
    expect(replayedMsg.members).toHaveLength(2) // Lead + single writer
    for (const member of waveMsgRes.spawnedMembers) {
      await vi.waitFor(() => { expect(msgMix.ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }
  })

  it('simulates specialist provisioning in wave preflight across residents.create and workspaceDomain.createAgent', async () => {
    const mountProvisioner = async (
      hook: 'residents.create' | 'workspaceDomain.createAgent',
      maxMembers: number,
      script: ConstructorParameters<typeof MockAdapter>[0],
    ) => {
      const h = await setup(script, { maxMembers })
      const residents: {
        id: string
        name: string
        state: string
        charter?: { role?: { title?: string } }
      }[] = [
        { id: 'boss', name: 'Boss', state: 'active', charter: { role: { title: 'Lead' } } },
      ]
      let provisionCalls = 0
      const registerSpecialist = (name: string, roleTitle: string | undefined) => {
        provisionCalls += 1
        const row = {
          id: `spec-${provisionCalls}`,
          name,
          state: 'active',
          ...roleTitle === undefined ? {} : { charter: { role: { title: roleTitle } } },
        }
        residents.push(row)
        return row
      }
      if (hook === 'residents.create') {
        h.ctx.provide('residents' as never, {
          get: (id: string) => residents.find(r => r.id === id),
          list: () => residents,
          create: (req: { name: string; roleTitle?: string }) => registerSpecialist(req.name, req.roleTitle),
        } as never)
      } else {
        h.ctx.provide('residents' as never, {
          get: (id: string) => residents.find(r => r.id === id),
          list: () => residents,
        } as never)
        h.ctx.provide('spaceRegistry' as never, {
          listSpaces: () => [{ id: 'space-1' }],
          listMembers: () => [{ principalId: 'human-1', role: 'owner', status: 'active' }],
        } as never)
        h.ctx.provide('workspaceDomain' as never, {
          act: (action: string, input: { name: string; title?: string; role?: string }) => {
            if (action !== 'createAgent') return { ok: false }
            const created = registerSpecialist(input.name, input.title ?? input.role)
            return { ok: true, value: created.id }
          },
        } as never)
      }
      h.ctx.provide('residentBindings' as never, {
        boundResidentId: (sessionId: SessionId) => (sessionId === h.lead.id ? 'boss' : undefined),
      } as never)
      const existing = await h.ctx.agentTeams.spawnTeammate(h.lead, {
        name: 'reviewer',
        description: 'Existing reviewer',
        prompt: [{ type: 'text', text: 'Stand by.' }],
        context: 'fresh',
        provider: 'spawn',
        signal: SIGNAL,
      })
      await vi.waitFor(() => { expect(h.ctx.agents.get(existing.member.id)).toBeUndefined() }, { timeout: 5_000 })
      const callsBeforeWave = provisionCalls
      return { h, getProvisionCalls: () => provisionCalls - callsBeforeWave }
    }

    for (const hook of ['residents.create', 'workspaceDomain.createAgent'] as const) {
      // Over-admission: writer/Writer provisions Writer (claiming role 'writer'), so writer/Reviewer
      // collides onto 'writer' and needs 2 new members (> cap 2). Preflight rejects before provisioning.
      const over = await mountProvisioner(hook, 2, [textResponse('reviewer ready')])
      await expect(over.h.ctx.agentTeams.dispatchWave(over.h.lead, {
        label: `Specialist Over ${hook}`,
        freshProvider: 'spawn',
        forkProvider: 'fork',
        signal: SIGNAL,
        tasks: [
          { id: 't1', role: 'writer', displayName: 'Writer', objective: 'Provision writer specialist' },
          { id: 't2', role: 'writer', displayName: 'Reviewer', objective: 'Cannot reuse reviewer after specialist claim' },
        ],
      })).rejects.toMatchObject({ code: 'TEAM_MEMBER_LIMIT' })
      expect(over.getProvisionCalls()).toBe(0)
      const overProj = over.h.ctx.sessionProjections.snapshot(over.h.lead.session).values.agentTeam!
      expect(overProj.tasks).toEqual([])
      expect(overProj.members).toHaveLength(2) // Lead + existing reviewer
      expect(overProj.handoffs ?? []).toEqual([])
      expect(overProj.spans ?? []).toEqual([])
      expect(overProj.waves ?? []).toEqual([])

      // Reuse-fits: writer/Writer provisions Writer (displayName 'Writer'), so reviewer/Writer
      // collides onto role 'reviewer' and reuses existing reviewer (1 new spawn fits cap 2).
      const fits = await mountProvisioner(hook, 2, [
        textResponse('reviewer ready'),
        textResponse('writer done'),
        textResponse('reviewer done'),
        textResponse('lead settled'),
      ])
      const okWave = await fits.h.ctx.agentTeams.dispatchWave(fits.h.lead, {
        label: `Specialist Fits ${hook}`,
        freshProvider: 'spawn',
        forkProvider: 'fork',
        signal: SIGNAL,
        tasks: [
          { id: 't1', role: 'writer', displayName: 'Writer', objective: 'Provision writer specialist' },
          { id: 't2', role: 'reviewer', displayName: 'Writer', objective: 'Reuse existing reviewer on specialist display collision' },
        ],
      })
      expect(fits.getProvisionCalls()).toBe(1)
      expect(okWave.spawnedMembers).toHaveLength(1)
      expect(okWave.tasks).toHaveLength(2)
      expect(okWave.wave.memberNames).toContain('reviewer')
      for (const member of okWave.spawnedMembers) {
        await vi.waitFor(() => { expect(fits.h.ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
      }
    }
  })

  it('serializes public updateTask with dispatchWave during planning and execution', async () => {
    // 1. Completing a blocker during wave planning flush waits until the wave commits cleanly.
    const completeMix = await setup([textResponse('lead1')], { maxMembers: 1 })
    const createdBlocker = await completeMix.ctx.agentTeams.createTask(completeMix.lead, {
      subject: 'External blocker',
      description: 'Must finish serializing behind wave admission',
    })
    const blockerComplete = await completeMix.ctx.agentTeams.updateTask(completeMix.lead, {
      taskId: createdBlocker.id,
      expectedRevision: createdBlocker.revision,
      action: 'claim',
    })
    let completePromise: ReturnType<typeof completeMix.ctx.agentTeams.updateTask> | undefined
    const origCompleteFlush = completeMix.ctx.sessions.flush.bind(completeMix.ctx.sessions)
    vi.spyOn(completeMix.ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === completeMix.lead.id && completePromise === undefined) {
        const hasPlanning = session.snapshotEvents().some(e => e.type === 'team/state')
        if (hasPlanning) {
          completePromise = completeMix.ctx.agentTeams.updateTask(completeMix.lead, {
            taskId: blockerComplete.id,
            expectedRevision: blockerComplete.revision,
            action: 'complete',
          })
        }
      }
      return await origCompleteFlush(session)
    })
    const completeWave = await completeMix.ctx.agentTeams.dispatchWave(completeMix.lead, {
      label: 'Blocked Complete Race',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [
        { id: 't1', role: 'worker-a', dependsOn: [blockerComplete.id], objective: 'Blocked task 1' },
        { id: 't2', role: 'worker-b', dependsOn: [blockerComplete.id], objective: 'Blocked task 2' },
      ],
    })
    expect(completePromise).toBeDefined()
    await expect(completePromise!).resolves.toMatchObject({ status: 'completed' })
    expect(completeWave.blockedTaskIds).toHaveLength(2)
    const completeReplay = await replayTeam(completeMix)
    expect(completeReplay.waves).toHaveLength(1)
    expect(completeReplay.tasks).toHaveLength(3)

    // 2. Deleting a blocker during wave planning flush waits until the wave commits cleanly.
    const deleteMix = await setup([textResponse('lead1')], { maxMembers: 1 })
    const blockerDelete = await deleteMix.ctx.agentTeams.createTask(deleteMix.lead, {
      subject: 'Delete blocker',
      description: 'Must wait for wave admission before deleting',
    })
    let deletePromise: ReturnType<typeof deleteMix.ctx.agentTeams.updateTask> | undefined
    const origDeleteFlush = deleteMix.ctx.sessions.flush.bind(deleteMix.ctx.sessions)
    vi.spyOn(deleteMix.ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === deleteMix.lead.id && deletePromise === undefined) {
        const hasPlanning = session.snapshotEvents().some(e => e.type === 'team/state')
        if (hasPlanning) {
          deletePromise = deleteMix.ctx.agentTeams.updateTask(deleteMix.lead, {
            taskId: blockerDelete.id,
            expectedRevision: blockerDelete.revision,
            action: 'delete',
          })
        }
      }
      return await origDeleteFlush(session)
    })
    const deleteWave = await deleteMix.ctx.agentTeams.dispatchWave(deleteMix.lead, {
      label: 'Blocked Delete Race',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [{ id: 't1', role: 'worker-a', dependsOn: [blockerDelete.id], objective: 'Blocked task' }],
    })
    expect(deletePromise).toBeDefined()
    await expect(deletePromise!).rejects.toMatchObject({ code: 'TEAM_TASK_HAS_DEPENDENTS' })
    expect(deleteWave.blockedTaskIds).toHaveLength(1)
    const deleteReplay = await replayTeam(deleteMix)
    expect(deleteReplay.waves).toHaveLength(1)

    // 3. Claiming a newly visible wave task during execution waits until wave assignment finishes.
    const claimMix = await setup([textResponse('w1 done'), textResponse('lead1')], { maxMembers: 1 })
    let claimPromise: ReturnType<typeof claimMix.ctx.agentTeams.updateTask> | undefined
    const origClaimFlush = claimMix.ctx.sessions.flush.bind(claimMix.ctx.sessions)
    vi.spyOn(claimMix.ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === claimMix.lead.id && claimPromise === undefined) {
        const taskEvent = session.snapshotEvents().find(e => e.type === 'team/task')
        if (taskEvent !== undefined) {
          claimPromise = claimMix.ctx.agentTeams.updateTask(claimMix.lead, {
            taskId: taskEvent.data.task.id,
            expectedRevision: 1,
            action: 'claim',
          })
        }
      }
      return await origClaimFlush(session)
    })
    const claimWave = await claimMix.ctx.agentTeams.dispatchWave(claimMix.lead, {
      label: 'Claim Race Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [{ id: 'c1', role: 'solo-worker', objective: 'Wave owned task' }],
    })
    expect(claimPromise).toBeDefined()
    await expect(claimPromise!).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    expect(claimWave.tasks[0]?.revision).toBe(2)
    expect(claimWave.tasks[0]?.ownerName).toBe('solo-worker')
    const claimReplay = await replayTeam(claimMix)
    expect(claimReplay.waves).toHaveLength(1)
    for (const member of claimWave.spawnedMembers) {
      await vi.waitFor(() => { expect(claimMix.ctx.agents.get(member.id)).toBeUndefined() }, { timeout: 5_000 })
    }
  })

  it('tracks direct createTask through runtime lifecycle and rejects queued or post-cutoff calls on disposal', async () => {
    // 1. Disposal awaits an in-flight direct createTask flush before resolving.
    const held = await setup([textResponse('idle')])
    const heldService = held.ctx.agentTeams
    let releaseFlush!: () => void
    const flushGate = new Promise<void>((resolve) => { releaseFlush = resolve })
    let flushEntered!: () => void
    const flushStarted = new Promise<void>((resolve) => { flushEntered = resolve })
    const origHeldFlush = held.ctx.sessions.flush.bind(held.ctx.sessions)
    let intercepted = false
    vi.spyOn(held.ctx.sessions, 'flush').mockImplementation(async (session) => {
      const flushed = await origHeldFlush(session)
      if (session.id === held.lead.id && !intercepted) {
        intercepted = true
        flushEntered()
        await flushGate
      }
      return flushed
    })
    const inFlightCreate = heldService.createTask(held.lead, {
      subject: 'In-flight direct task',
      description: 'Must finish before disposal resolves',
    })
    await flushStarted
    let disposeSettled = false
    const disposePromise = held.ctx.fiber.dispose().then(() => { disposeSettled = true })
    await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(disposeSettled).toBe(false)
    releaseFlush()
    await expect(inFlightCreate).resolves.toMatchObject({ revision: 1 })
    await disposePromise
    expect(disposeSettled).toBe(true)

    // 2. Post-cutoff direct createTask rejects TEAM_DISPOSED immediately.
    await expect(heldService.createTask(held.lead, {
      subject: 'Post-cutoff direct task',
      description: 'Must be rejected after disposal',
    })).rejects.toMatchObject({ code: 'TEAM_DISPOSED' })

    // 3. Direct createTask queued behind an active wave when disposal starts rejects TEAM_DISPOSED cleanly.
    const queued = await setup([textResponse('idle')])
    const queuedService = queued.ctx.agentTeams
    let releaseWaveFlush!: () => void
    const waveFlushGate = new Promise<void>((resolve) => { releaseWaveFlush = resolve })
    let queuedTaskPromise: ReturnType<typeof queuedService.createTask> | undefined
    let waveEntered!: () => void
    const waveStarted = new Promise<void>((resolve) => { waveEntered = resolve })
    const origQueuedFlush = queued.ctx.sessions.flush.bind(queued.ctx.sessions)
    let waveIntercepted = false
    vi.spyOn(queued.ctx.sessions, 'flush').mockImplementation(async (session) => {
      const flushed = await origQueuedFlush(session)
      if (session.id === queued.lead.id && !waveIntercepted) {
        waveIntercepted = true
        queuedTaskPromise = queuedService.createTask(queued.lead, {
          subject: 'Queued direct task',
          description: 'Must reject once disposal closes admission',
        })
        waveEntered()
        await waveFlushGate
      }
      return flushed
    })
    const wavePromise = queuedService.dispatchWave(queued.lead, {
      label: 'Disposal Queue Wave',
      freshProvider: 'spawn',
      forkProvider: 'fork',
      signal: SIGNAL,
      tasks: [{ id: 'q1', role: 'solo-worker', objective: 'Hold admission lock' }],
    })
    await waveStarted
    const queuedDispose = queued.ctx.fiber.dispose()
    releaseWaveFlush()
    expect(queuedTaskPromise).toBeDefined()
    const [waveOutcome, queuedTaskOutcome] = await Promise.allSettled([wavePromise, queuedTaskPromise!])
    expect(waveOutcome.status).toBe('rejected')
    expect(queuedTaskOutcome.status).toBe('rejected')
    if (queuedTaskOutcome.status === 'rejected') {
      expect(queuedTaskOutcome.reason).toMatchObject({ code: 'TEAM_DISPOSED' })
    }
    await queuedDispose
    const queuedEvents = queued.lead.session.snapshotEvents().filter(e => e.type === 'team/task')
    expect(queuedEvents.some(e => e.data.task.subject === 'Queued direct task')).toBe(false)
  })
})
