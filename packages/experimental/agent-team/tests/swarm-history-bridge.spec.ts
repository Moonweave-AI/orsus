/** Tests for P1-22: Agent Teams forwarding team/wave, team/span, team/handoff, team/state, and team/task into mounted ctx.swarmHistory. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/orsus-session'
import { TeamJournal } from '../src/journal.ts'
import { TeamHandoffId, TeamId, TeamSpanId, TeamTaskId, TeamWaveId } from '../src/types.ts'

const hosts: Context[] = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map(ctx => ctx.fiber.dispose()))
})

describe('P1-22: TeamJournal forwards Team telemetry into ctx.swarmHistory', () => {
  it('pushes team/wave, team/span, team/handoff, team/state, and team/task to ctx.swarmHistory with resolved spaceId', async () => {
    const ctx = new Context()
    hosts.push(ctx)

    const recorded: Array<{ spaceId: string; sessionId: string; type: string; data: unknown }> = []
    ctx.provide('sessions' as never, { flush: vi.fn().mockResolvedValue(undefined) } as never)
    ctx.provide('spaceRegistry' as never, { listSpaces: () => [{ id: 'space-team-1', deleted: false }] } as never)
    ctx.provide('swarmHistory' as never, {
      recordTeamEvent: (input: { spaceId: string; sessionId: string; type: string; data: unknown }) => {
        recorded.push(input)
      },
    } as never)

    const leadId = SessionId('lead-swarm-1')
    const appended: Array<{ type: string; data: unknown }> = []
    const root = {
      id: leadId,
      session: {
        id: leadId,
        header: { spaceId: 'space-team-1' },
        append: (type: string, data: unknown) => { appended.push({ type, data }) },
      },
    } as never

    const teamId = TeamId('team-1')
    const journal = new TeamJournal(ctx, () => undefined)
    await journal.appendAndFlush(root, 'team/wave', {
      version: 2,
      teamId,
      wave: {
        id: TeamWaveId('w-1'),
        label: 'Wave 1',
        status: 'running',
        taskIds: [TeamTaskId('t-1')],
        memberNames: ['worker-1'],
        parentAgent: 'lead',
        startedAt: 1000,
      },
    })
    await journal.appendAndFlush(root, 'team/span', {
      version: 2,
      teamId,
      span: {
        id: TeamSpanId('sp-1'),
        agentId: 'worker-1',
        agentName: 'worker-1',
        kind: 'worker',
        label: 'Analyze',
        startMs: 1000,
        endMs: 1500,
        tokenIn: 50,
        tokenOut: 25,
        status: 'ok',
        depth: 1,
      },
    })
    await journal.appendAndFlush(root, 'team/handoff', {
      version: 2,
      teamId,
      handoff: {
        id: TeamHandoffId('ho-1'),
        fromAgent: 'lead',
        toAgent: 'worker-1',
        timestamp: 1010,
        packet: {
          objective: 'Analyze logs',
          constraints: [],
          keyFacts: [],
          artifactPaths: [],
          tokenBudget: 1000,
          compressionRatio: 0.4,
        },
        taskId: TeamTaskId('t-1'),
      },
    })
    await journal.appendAndFlush(root, 'team/state', {
      version: 2,
      teamId,
      transition: {
        agentName: 'worker-1',
        from: 'idle',
        to: 'executing',
        timestamp: 1020,
        reason: 'dispatched',
      },
    })
    await journal.appendAndFlush(root, 'team/task', {
      version: 2,
      teamId,
      task: {
        id: TeamTaskId('t-1'),
        revision: 1,
        subject: 'Analyze logs',
        description: 'Check error spikes',
        status: 'in_progress',
        blockedBy: [],
        writeScopes: [],
      },
    })

    expect(appended).toHaveLength(5)
    expect(recorded.map(item => [item.spaceId, item.sessionId, item.type])).toEqual([
      ['space-team-1', leadId, 'team/wave'],
      ['space-team-1', leadId, 'team/span'],
      ['space-team-1', leadId, 'team/handoff'],
      ['space-team-1', leadId, 'team/state'],
      ['space-team-1', leadId, 'team/task'],
    ])
  })
})
