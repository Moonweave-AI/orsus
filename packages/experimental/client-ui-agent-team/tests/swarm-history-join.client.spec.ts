/** Recorded team history joined with the live team: ids, tasks of several teams, and pages limited to some agents. */
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  TeamHandoffId, TeamProjection, TeamSpanId, TeamTaskId, TeamWaveId,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { EMPTY_ORG_SNAPSHOT, type OrgSnapshot } from '../src/client/org-swarm-store.ts'
import { buildMissionGraph } from '../src/client/cluster-graph-queue.ts'
import type { ClusterAgentItem, ClusterMissionGroup } from '../src/client/cluster-types.ts'
import { resolveAgentWork, traceRows } from '../src/client/cluster-work.ts'
import { deriveUnifiedSwarmModel, mergeSwarmHistoryIntoModel } from '../src/client/swarm-data.ts'
import {
  EMPTY_SWARM_TIMELINE_STATE,
  type SwarmHistorySpanRecord,
  type SwarmHistoryTaskEventRecord,
  type SwarmTimelineState,
} from '../src/client/swarm-timeline-store.ts'

const t = makeTranslate(en)
const LEAD = 'ses-lead' as SessionId
const WORKER = 'ses-worker' as SessionId
const TASK = 'task-1' as TeamTaskId

const org: OrgSnapshot = {
  ...EMPTY_ORG_SNAPSHOT,
  connected: true,
  people: [
    { id: 'nova', kind: 'agent', name: 'Nova', status: 'active', roleId: 'r1' },
    { id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active', roleId: 'r2' },
  ],
  teams: [{ id: 'team-1', name: 'Core', purpose: '' }, { id: 'team-2', name: 'Docs', purpose: '' }, { id: 'team-3', name: 'Empty', purpose: '' }],
  roles: [
    { id: 'r1', name: 'Architect', team: 'team-1', desc: '', holder: 'nova' },
    { id: 'r2', name: 'Writer', team: 'team-2', desc: '', holder: 'atlas' },
  ],
}

const liveTeam: TeamProjection = {
  members: [
    { id: LEAD, name: 'lead', role: 'lead', phase: 'active' },
    { id: WORKER, name: 'worker', role: 'teammate', phase: 'active' },
  ],
  tasks: [{
    id: TASK, revision: 2, subject: 'Live task', description: '', status: 'in_progress', ownerName: 'worker',
    blockedBy: [], writeScopes: ['src/'], ready: true, writeScopeWarnings: [],
  }],
  waves: [{
    id: 'wave-1' as TeamWaveId, label: 'Live wave', status: 'running', taskIds: [TASK], memberNames: ['worker'],
    parentAgent: 'lead', startedAt: 1_000,
  }],
  spans: [{
    id: 'span-1' as TeamSpanId, agentId: WORKER, agentName: 'worker', kind: 'worker', label: 'Build', startMs: 1_000, endMs: 2_000,
    tokenIn: 100, tokenOut: 50, status: 'ok', depth: 0,
  }],
  handoffs: [{
    id: 'handoff-1' as TeamHandoffId, fromAgent: 'lead', toAgent: 'worker', timestamp: 1_100,
    packet: { objective: 'Build it', constraints: [], keyFacts: [], artifactPaths: [], tokenBudget: 0, compressionRatio: 0 },
  }],
  insights: [],
  stateTransitions: [],
}

function span(session: string, id: string, extra: Partial<SwarmHistorySpanRecord> = {}): SwarmHistorySpanRecord {
  return {
    id: `team:${session}:${id}`, spaceId: 'space-1', source: 'team', sessionId: session, agentId: session, agentName: 'lead',
    kind: 'worker', label: id, startMs: 1_000, endMs: 2_000, tokenIn: 100, tokenOut: 50, status: 'ok', depth: 0, ...extra,
  }
}

function task(session: string, taskId: string, extra: Partial<SwarmHistoryTaskEventRecord> = {}): SwarmHistoryTaskEventRecord {
  return {
    id: `team:${session}:task:${taskId}:r1`, spaceId: 'space-1', source: 'team', sessionId: session, taskId, revision: 1,
    subject: `${taskId} of ${session}`, status: 'in_progress', timestamp: 1_000, ...extra,
  }
}

function history(extra: Partial<SwarmTimelineState>): SwarmTimelineState {
  return { ...EMPTY_SWARM_TIMELINE_STATE, windowFromMs: 0, windowToMs: 10_000, ...extra }
}

const live = (options: { readonly filterTeamId?: string; readonly filterAgentIds?: readonly string[] } = {}) =>
  deriveUnifiedSwarmModel({ team: liveTeam, org, isPreview: false, t, ...options })

describe('recorded history joined with the live team', () => {
  it('counts an event once when it is both live and recorded', () => {
    const recorded = history({
      spans: [
        span(LEAD, 'span-1', { agentId: WORKER, agentName: 'worker' }),
        span(LEAD, 'span-2', { agentId: WORKER, agentName: 'worker', parentSpanId: `team:${LEAD}:span-1` }),
      ],
      waves: [{
        id: `team:${LEAD}:wave-1`, spaceId: 'space-1', source: 'team', sessionId: LEAD, label: 'Live wave', status: 'running',
        startedAt: 1_000, updatedAt: 1_000, taskIds: ['task-1'],
      }],
      handoffs: [{
        id: `team:${LEAD}:handoff-1`, spaceId: 'space-1', source: 'team', sessionId: LEAD, fromAgent: 'lead', toAgent: 'worker',
        timestamp: 1_100, objective: 'Build it',
      }],
    })
    const model = mergeSwarmHistoryIntoModel(live(), recorded, org)
    expect(model.spans.map(entry => entry.id)).toEqual(['span-1', 'span-2'])
    expect(model.spans[1]?.parentSpanId).toBe('span-1')
    expect(model.waves.map(entry => entry.id)).toEqual(['wave-1'])
    expect(model.handoffs.map(entry => entry.id)).toEqual(['handoff-1'])
    expect(model.totalTokens).toBe(300)
    expect(model.agents.find(agent => agent.id === WORKER)).toMatchObject({ tokenIn: 200, tokenOut: 100 })
  })

  it('keeps tasks and leads of different teams apart although their names repeat', () => {
    const recorded = history({
      spans: [span('ses-old', 'span-9')],
      waves: [{
        id: 'team:ses-old:wave-9', spaceId: 'space-1', source: 'team', sessionId: 'ses-old', label: 'Old wave', status: 'completed',
        startedAt: 500, updatedAt: 900, taskIds: ['task-1', 'task-2'],
      }],
      taskEvents: [
        task('ses-old', 'task-1', { revision: 7, ownerId: 'ses-old', writeScopes: ['src/'], timestamp: 900 }),
        task('ses-old', 'task-2', { blockedBy: ['task-1'], ownerId: 'ses-gone' }),
      ],
      stateTransitions: [{
        id: 'tr', spaceId: 'space-1', source: 'team', sessionId: 'ses-old', agentName: 'lead', from: 'idle', to: 'error', timestamp: 900,
      }],
    })
    const model = mergeSwarmHistoryIntoModel(live(), recorded, org)
    expect(model.tasks.find(entry => entry.id === 'task-1')?.subject).toBe('Live task')
    const old = model.tasks.filter(entry => entry.subject.endsWith('ses-old'))
    expect(old.map(entry => entry.id)).toEqual(['ses-old:task-1', 'ses-old:task-2'])
    expect(old[1]?.blockedBy).toEqual(['ses-old:task-1'])
    expect(model.waves.find(entry => entry.id === 'wave-9')?.taskIds).toEqual(old.map(entry => entry.id))
    // The other lead is an agent of its own; the live lead gets none of its tokens or tasks.
    expect(model.agents.find(agent => agent.id === LEAD)).toMatchObject({ tokenIn: 0, assignedTasks: [] })
    expect(model.agents.find(agent => agent.id === 'ses-old')).toMatchObject({ tokenIn: 100, assignedTasks: [{ id: 'ses-old:task-1' }] })
    expect(model.agents.some(agent => agent.id === 'ses-gone')).toBe(false)
    // Files of the old team do not collide with the live one.
    expect(model.conflictCount).toBe(0)
    expect(model.scopeMatrix).toHaveLength(1)

    // In a past window the old transition belongs to the old lead.
    const past = mergeSwarmHistoryIntoModel(live(), { ...recorded, preset: 'all' }, org)
    expect(past.agents.find(agent => agent.id === LEAD)?.machineState).not.toBe('error')
    expect(past.agents.find(agent => agent.id === 'ses-old')?.machineState).toBe('error')
  })

  it('names the owner of a recorded task as the agent and leaves other Sessions out of one Session', () => {
    const recorded = history({
      preset: 'all',
      spans: [span('ses-old', 'span-9')],
      taskEvents: [task(LEAD, 'task-1', { ownerId: WORKER }), task('ses-old', 'task-1')],
      handoffs: [{
        id: 'team:ses-old:handoff-9', spaceId: 'space-1', source: 'team', sessionId: 'ses-old', fromAgent: 'lead', toAgent: 'helper',
        timestamp: 1_000, objective: 'Old',
      }],
    })
    const model = mergeSwarmHistoryIntoModel(live(), recorded, org, { sessionId: LEAD })
    expect(model.tasks).toMatchObject([{ id: 'task-1', ownerName: 'worker' }])
    expect(model.agents.some(agent => agent.id === 'ses-old')).toBe(false)
    expect(model.handoffs.map(entry => entry.id)).toEqual(['handoff-1'])
  })

  it('adds neither agents nor tokens from outside the chosen team', () => {
    const recorded = history({
      spans: [
        span('ses-old', 'span-9'),
        { ...span('ses-a', 'span-a', { agentId: 'atlas', agentName: 'Atlas' }), source: 'collab', id: 'collab-a' },
        { ...span('ses-n', 'span-n', { agentId: 'nova', agentName: 'Nova' }), source: 'collab', id: 'collab-n' },
      ],
    })
    const model = mergeSwarmHistoryIntoModel(live({ filterTeamId: 'team-1' }), recorded, org, { agentsOnly: true })
    expect(model.agents.map(agent => agent.residentId)).toEqual(['nova'])
    expect(model.spans.map(entry => entry.id)).toEqual(['collab-n'])
    expect(model.totalTokens).toBe(150)
  })

  it('knows the open team although the chosen agents leave out its lead, and drops deleted tasks', () => {
    const recorded = history({
      spans: [span(LEAD, 'span-1', { agentId: WORKER, agentName: 'worker' })],
      handoffs: [{
        id: `team:${LEAD}:handoff-1`, spaceId: 'space-1', source: 'team', sessionId: LEAD, fromAgent: 'lead', toAgent: 'worker',
        timestamp: 1_100, objective: 'Build it',
      }],
      taskEvents: [
        task(LEAD, 'task-1', { ownerId: WORKER }),
        task(LEAD, 'task-2'),
        task(LEAD, 'task-2', { revision: 2, status: 'deleted', timestamp: 1_500 }),
      ],
    })
    const onlyWorker = live({ filterAgentIds: ['worker'] })
    expect(onlyWorker.agents.map(agent => agent.name)).toEqual(['worker'])
    const model = mergeSwarmHistoryIntoModel(onlyWorker, recorded, org, { agentsOnly: true, openSessionId: LEAD })
    expect(model.tasks.map(entry => entry.id)).toEqual(['task-1'])
    expect(model.handoffs.map(entry => entry.id)).toEqual(['handoff-1'])
    expect(model.agents[0]?.assignedTasks).toHaveLength(1)
  })

  it('gives records that name an agent only by role or name to the agent of their own team', () => {
    const recorded = history({
      preset: 'all',
      spans: [
        span('ses-old', 'insight-9', { agentId: 'lead', agentName: 'lead', label: 'Old insight' }),
        span('ses-old', 'insight-8', { agentId: 'worker', agentName: 'worker', label: 'Old worker insight', startMs: 1_050 }),
        span('ses-old', 'span-9', { agentId: 'ses-old-worker', agentName: 'worker', label: 'Old step', startMs: 1_060 }),
        span(LEAD, 'insight-1', { agentId: 'lead', agentName: 'lead', label: 'Own insight', startMs: 1_100 }),
      ],
      waves: [{
        id: 'team:ses-old:wave-9', spaceId: 'space-1', source: 'team', sessionId: 'ses-old', label: 'Old wave', status: 'running',
        startedAt: 5_000, updatedAt: 5_000, coordinatorAgentId: 'lead', memberNames: ['worker'], taskIds: ['task-1'],
      }],
      handoffs: [{
        id: 'team:ses-old:handoff-9', spaceId: 'space-1', source: 'team', sessionId: 'ses-old', fromAgent: 'lead', toAgent: 'worker',
        timestamp: 1_000, objective: 'Old',
      }],
      taskEvents: [task('ses-old', 'task-1', { ownerId: 'worker' })],
      stateTransitions: [{
        id: 'tr', spaceId: 'space-1', source: 'team', sessionId: LEAD, agentName: 'lead', from: 'idle', to: 'error', timestamp: 1_200,
      }],
    })
    const model = mergeSwarmHistoryIntoModel(live(), recorded, org)
    expect(model.agents.filter(agent => agent.otherTeam === true).map(agent => [agent.id, agent.name]))
      .toEqual([['ses-old', 'lead'], ['ses-old-worker', 'worker']])
    expect(model.agents.find(agent => agent.id === LEAD)?.machineState).toBe('error')
    expect(model.agents.find(agent => agent.id === WORKER)?.assignedTasks).toEqual([])
    expect(model.agents.find(agent => agent.id === 'ses-old-worker')?.assignedTasks).toHaveLength(1)
    expect(model.handoffs.find(entry => entry.id === 'handoff-9')?.ends).toEqual({ from: 'ses-old', to: 'ses-old-worker' })

    // The live worker stays in the wave of the live team, although the old wave started later and names a worker too.
    const missionOf = (id: string) => {
      const agent = model.agents.find(entry => entry.id === id)!
      return resolveAgentWork(agent, org, undefined, model, undefined, undefined).mission
    }
    expect(missionOf(WORKER)).toMatchObject({ title: 'Live wave' })
    expect(missionOf('ses-old-worker')).toMatchObject({ title: 'Old wave' })
    expect(traceRows({ ...model, agents: model.agents.map(agent => ({ ...agent, displayName: `${agent.name} of ${agent.id}` })) }, new Map())
      .map(row => [row.span.label, row.agentName])).toEqual([
      ['Old insight', 'lead of ses-old'], ['Build', `worker of ${WORKER}`], ['Old worker insight', 'worker of ses-old-worker'],
      ['Old step', 'worker of ses-old-worker'], ['Own insight', `lead of ${LEAD}`],
    ])
  })

  it('finds an Org agent in the records of another team by Session id and member name', () => {
    const recorded = history({
      preset: 'all',
      spans: [span('ses-old', 'span-9', { agentId: 'ses-old-atlas', agentName: 'Atlas' })],
      waves: [{
        id: 'team:ses-old:wave-9', spaceId: 'space-1', source: 'team', sessionId: 'ses-old', label: 'Old wave', status: 'running',
        startedAt: 5_000, updatedAt: 5_000, coordinatorAgentId: 'lead', memberNames: ['the-writer'],
      }],
      taskEvents: [task('ses-old', 'task-1', { ownerId: 'ses-old-atlas' })],
      stateTransitions: [{
        id: 'tr', spaceId: 'space-1', source: 'team', sessionId: 'ses-old', agentName: 'the-writer', from: 'idle', to: 'error', timestamp: 1_200,
      }],
    })
    const member = { id: 'ses-old-atlas' as SessionId, name: 'the-writer', displayName: 'Atlas', role: 'teammate' as const, phase: 'active' as const }
    const teams = [{ id: 'ses-old', team: { members: [member] } }]
    const model = mergeSwarmHistoryIntoModel(live(), recorded, org, { openSessionId: LEAD, teams })
    const atlas = model.agents.find(agent => agent.residentId === 'atlas')
    expect(model.agents.filter(agent => agent.displayName === 'Atlas')).toHaveLength(1)
    expect(atlas).toMatchObject({ machineState: 'error', assignedTasks: [{ id: 'ses-old:task-1', ownerName: atlas?.name }] })
    expect(model.waves.find(entry => entry.id === 'wave-9')?.agentIds).toEqual([atlas?.id])

    // Without the member list, the member name follows from the display name.
    const slugged = history({
      preset: 'all',
      spans: [span('ses-gone', 'span-9', { agentId: 'ses-gone-vera', agentName: 'Vera Chen' })],
      handoffs: [{
        id: 'team:ses-gone:handoff-9', spaceId: 'space-1', source: 'team', sessionId: 'ses-gone', fromAgent: 'lead', toAgent: 'vera-chen',
        timestamp: 1_000, objective: 'Old',
      }],
    })
    expect(mergeSwarmHistoryIntoModel(live(), slugged, org).handoffs.find(entry => entry.id === 'handoff-9')?.ends)
      .toEqual({ from: undefined, to: 'ses-gone-vera' })
  })

  it('shows a step of another team with the agent of that team', () => {
    const recorded = history({
      spans: [span('ses-old', 'span-9', { agentId: 'ses-old-worker', agentName: 'worker' })],
      waves: [{
        id: 'team:ses-old:wave-9', spaceId: 'space-1', source: 'team', sessionId: 'ses-old', label: 'Old wave', status: 'completed',
        startedAt: 500, updatedAt: 900, taskIds: ['task-1'],
      }],
      taskEvents: [task('ses-old', 'task-1', { ownerId: 'ses-old-worker' })],
    })
    const model = mergeSwarmHistoryIntoModel(live(), recorded, org, { openSessionId: LEAD })
    const agents = model.agents.map((agent): ClusterAgentItem => ({
      id: agent.id, name: agent.displayName, avatarSeed: agent.avatarSeed, state: 'free', paused: false, frozen: false, subtitle: '',
      segments: [], outputLines: [], steps: [], canStop: false, canPause: false,
    }))
    const mission: ClusterMissionGroup = {
      id: 'm', title: 'M', goalText: 'M', hue: 'sky', iconKind: 'rocket', doneSteps: 0, totalSteps: 1, agents: [], dependencies: [],
    }
    const mapOf = (waveId: string) => buildMissionGraph({ ...mission, waveId }, agents, model, org, t)
      .mapNodes.flatMap(node => node.agentId ?? [])
    expect(mapOf('wave-9')).toEqual(['ses-old-worker'])
    expect(mapOf('wave-1')).toEqual([WORKER])
  })

  it('sees two agents of the same name in different teams as two owners of a file', () => {
    const recorded = history({
      preset: 'all',
      spans: [span('ses-old', 'span-9', { agentId: 'ses-old-worker', agentName: 'worker' })],
      taskEvents: [
        task(LEAD, 'task-1', { ownerId: WORKER, writeScopes: ['src/'] }),
        task('ses-old', 'task-1', { ownerId: 'ses-old-worker', writeScopes: ['src/'] }),
      ],
    })
    const model = mergeSwarmHistoryIntoModel(live(), recorded, org, { openSessionId: LEAD })
    expect(model.scopeMatrix).toMatchObject([{ scope: 'src/', owners: ['worker', 'worker'], conflict: true }])
  })

  it('shows none of today\'s tasks before the first recorded one', () => {
    const early = history({ preset: 'all', playheadMs: 500, taskEvents: [task(LEAD, 'task-1')] })
    const model = mergeSwarmHistoryIntoModel(live(), early, org, { openSessionId: LEAD })
    expect(model.tasks).toEqual([])
    expect(model.scopeMatrix).toEqual([])
    expect(mergeSwarmHistoryIntoModel(live(), history({ preset: 'all', playheadMs: 500 }), org).tasks).toHaveLength(1)
  })

  it('follows a deletion before the next query, and shows no later task at an earlier time', () => {
    const recorded = history({
      taskEvents: [task(LEAD, 'task-7'), task('ses-old', 'task-7'), task(LEAD, 'task-1', { timestamp: 3_000 })],
    })
    expect(mergeSwarmHistoryIntoModel(live(), recorded, org, { openSessionId: LEAD }).tasks.map(entry => entry.id))
      .toEqual(['ses-old:task-7', 'task-1'])
    const past = history({
      preset: 'all', playheadMs: 2_000,
      taskEvents: [task(LEAD, 'task-7'), task(LEAD, 'task-7', { revision: 2, status: 'deleted', timestamp: 1_500 }), task(LEAD, 'task-1', { timestamp: 3_000 })],
    })
    expect(mergeSwarmHistoryIntoModel(live(), past, org, { openSessionId: LEAD }).tasks).toEqual([])
  })

  it('shows nobody for a chosen team without agents', () => {
    expect(live({ filterTeamId: 'team-3' }).agents).toEqual([])
    expect(live({ filterAgentIds: ['missing'] }).agents).toEqual([])
    expect(live().agents.length).toBeGreaterThan(2)
  })
})
