import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { scopeOf } from '@moonweaveai/cantilune-scope'
import { SessionId } from '@moonweaveai/cantilune-session'
import * as JsonlSessionPersistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import SessionQueryEngine from '@moonweaveai/cantilune-session-query'
import SubagentService from '@moonweaveai/cantilune-subagent'
import * as SubagentFork from '@moonweaveai/cantilune-subagent-fork-in-process'
import * as SubagentSpawn from '@moonweaveai/cantilune-subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import TeamService from '../../agent-team/src/index.ts'
import * as toolTeam from '../src/index.ts'

const SIGNAL = new AbortController().signal
const roots: string[] = []
const contexts = new Set<Context>()
let callCounter = 0

class TestSessionQuery extends SessionQueryEngine {
  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('not used'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('not used'))
  }
}

afterEach(async () => {
  for (const ctx of contexts) await ctx.fiber.dispose()
  contexts.clear()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function setup(script: ConstructorParameters<typeof MockAdapter>[0]) {
  const ctx = new Context()
  contexts.add(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  const storageRoot = mkdtempSync(join(tmpdir(), 'dsh-swarm-tools-'))
  roots.push(storageRoot)
  await ctx.plugin(JsonlSessionPersistence, { root: storageRoot })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(SubagentFork, { providerName: 'fork' })
  await ctx.plugin(TeamService)
  await ctx.plugin(toolTeam)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const lead = await ctx.agentLoop.create(SessionId('swarm-tool-lead'), { provider: 'mock', model: 'mock' })
  return { ctx, lead, adapter }
}

function execute(ctx: Context, agent: Agent, name: string, args: unknown) {
  return ctx.tools.execute({
    callId: ToolCallId(`swarm-tool-${++callCounter}`),
    name,
    arguments: args,
    signal: SIGNAL,
    agent,
  })
}

function text(result: Awaited<ReturnType<typeof execute>>): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

describe('tool-agent-team swarm tools and effect attestations', () => {
  it('attests read/write effects for every registered Agent Teams and Swarm tool', async () => {
    const { ctx, lead } = await setup([])
    const scope = scopeOf(lead.ctx)
    const expectedEffects: Record<string, 'read' | 'write'> = {
      spawn_teammate: 'write',
      send_message: 'write',
      list_agents: 'read',
      wait_agent: 'read',
      interrupt_agent: 'write',
      team_task_create: 'write',
      team_task_list: 'read',
      team_task_get: 'read',
      team_task_update: 'write',
      dispatch_swarm_wave: 'write',
      handoff_teammate: 'write',
      record_team_insight: 'write',
      query_team_memory: 'read',
    }

    for (const [toolName, effect] of Object.entries(expectedEffects)) {
      const def = ctx.tools.get(toolName, scope)
      expect(def, `tool ${toolName} should be registered`).toBeDefined()
      expect(ctx.tools.attestedEffect(def!)).toEqual({
        plugin: '@moonweaveai/cantilune-experimental-tool-agent-team',
        effect,
        intrinsic: false,
      })
    }
  })

  it('executes dispatch_swarm_wave, handoff_teammate, record_team_insight, and query_team_memory end to end', async () => {
    const { ctx, lead } = await setup([textResponse('worker done'), textResponse('handoff ack')])

    const insightRes = await execute(ctx, lead, 'record_team_insight', {
      key: 'decision.isolated-contexts',
      kind: 'decision',
      summary: 'Workers receive compressed ContextPackets instead of raw parent history.',
      tags: ['context', 'swarm'],
      links_to: ['artifact.workbench'],
    })
    expect(insightRes.isError, text(insightRes)).toBe(false)
    expect(JSON.parse(text(insightRes))).toMatchObject({
      key: 'decision.isolated-contexts',
      kind: 'decision',
      revision: 1,
    })

    const memoryRes = await execute(ctx, lead, 'query_team_memory', { tag: 'swarm' })
    expect(memoryRes.isError, text(memoryRes)).toBe(false)
    expect((JSON.parse(text(memoryRes)) as { insights: readonly unknown[] }).insights).toHaveLength(1)

    const waveRes = await execute(ctx, lead, 'dispatch_swarm_wave', {
      label: 'Context Wave',
      tasks: [
        {
          id: 'w1',
          role: 'builder',
          objective: 'Implement swarm workbench views',
          write_scope: ['packages/client/swarm'],
          constraints: ['Use bilingual dictionaries only'],
          key_facts: ['15 views grouped into 3 tabs'],
          token_budget: 4000,
        },
        {
          id: 'w2',
          role: 'tester',
          objective: 'Verify all 15 views render',
          depends_on: ['w1'],
          write_scope: ['packages/client/swarm/tests'],
        },
      ],
    })
    expect(waveRes.isError, text(waveRes)).toBe(false)
    const wavePayload = JSON.parse(text(waveRes)) as {
      wave: { status: string }
      blockedTaskIds: string[]
      spawnedMembers: { target: string }[]
    }
    expect(wavePayload.wave.status).toBe('running')
    expect(wavePayload.spawnedMembers.map(member => member.target)).toEqual(['builder'])
    expect(wavePayload.blockedTaskIds).toHaveLength(1)

    const builder = ctx.agentTeams.listMembers(lead).find(member => member.name === 'builder')!
    await vi.waitFor(() => { expect(ctx.agents.get(builder.id)).toBeUndefined() }, { timeout: 5_000 })

    const handoffRes = await execute(ctx, lead, 'handoff_teammate', {
      target: 'builder',
      objective: 'Add unit tests for all 15 views',
      constraints: ['Zero hardcoded strings'],
      key_facts: ['Vitest jsdom suite is configured'],
      artifact_paths: ['packages/experimental/client-ui-agent-team/src/client/SwarmWorkbench.tsx'],
      dropped_noise_summary: 'Dropped 9 exploratory shell outputs',
    })
    expect(handoffRes.isError, text(handoffRes)).toBe(false)
    expect(JSON.parse(text(handoffRes))).toMatchObject({
      delivered: true,
      handoff: {
        fromAgent: 'lead',
        toAgent: 'builder',
      },
    })
    await vi.waitFor(() => { expect(ctx.agents.get(builder.id)).toBeUndefined() }, { timeout: 5_000 })
  })

  it('lists active Org Residents in team:policy excluding the Lead resident and passes resident_id/display_name through tools', async () => {
    const { ctx, lead } = await setup([textResponse('nova ack')])
    const fakeResidents = [
      { id: 'lead-coord', name: 'Coordinator Lead', state: 'active', charter: { role: { title: 'Team Coordinator' }, capabilities: { model: 'mock/mock' } } },
      { id: 'nova', name: 'Nova', state: 'active', charter: { role: { title: 'Principal Engineer' }, capabilities: { model: 'mock/mock' } } },
    ]
    ctx.provide('residents' as never, {
      get: (id: string) => fakeResidents.find(item => item.id === id),
      list: () => fakeResidents,
    } as never)
    ctx.provide('residentBindings' as never, {
      boundResidentId: (sessionId: SessionId) => (sessionId === lead.id ? 'lead-coord' : undefined),
    } as never)

    const leadScope = scopeOf(lead.ctx)
    const assembled = await ctx.systemPrompt.assemble(leadScope === undefined ? {} : { scope: leadScope })
    const policy = assembled.sections.find(section => section.name === 'team:policy')?.text ?? ''
    expect(policy).toContain('never spawning itself')
    expect(policy).not.toContain('- resident_id="lead-coord"')
    expect(policy).toContain('- resident_id="nova"')
    expect(policy).toContain('name="Nova"')
    expect(policy).toContain('role="Principal Engineer"')

    const spawned = await execute(ctx, lead, 'spawn_teammate', {
      name: 'nova',
      description: 'Principal Engineer',
      prompt: 'Audit schema compatibility',
      resident_id: 'nova',
      display_name: 'Nova',
    })
    expect(spawned.isError, text(spawned)).toBe(false)
    expect(JSON.parse(text(spawned))).toMatchObject({
      member: {
        target: 'nova',
        residentId: 'nova',
        displayName: 'Nova',
        roleTitle: 'Principal Engineer',
      },
    })
    const nova = ctx.agentTeams.listMembers(lead).find(member => member.name === 'nova')!
    await vi.waitFor(() => { expect(ctx.agents.get(nova.id)).toBeUndefined() }, { timeout: 5_000 })
  })
})
