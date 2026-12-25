import { describe, expect, it } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { EMPTY_ORG_SNAPSHOT, type OrgSnapshot } from '../src/client/org-swarm-store.ts'
import type { SwarmAgentNode, SwarmViewModel } from '../src/client/swarm-data.ts'
import type { ClusterTimelineSegment } from '../src/client/cluster-types.ts'
import { deriveClusterView } from '../src/client/cluster-model.ts'
import {
  agentRuns, instantOfDayHour, laneSegments, missionTasks, openRequestOf, placeSegments, recordedSteps, resolveAgentWork, traceRows,
  type LaneSegmentInput,
} from '../src/client/cluster-work.ts'

const NOW = new Date(2026, 11, 24, 15, 0).getTime()
const MIN = 60_000
const TODAY = Math.floor(Date.UTC(2026, 11, 24) / 86_400_000)

const agent = (id: string, inActiveSwarm = false): SwarmAgentNode =>
  ({ id: `node-${id}`, residentId: id, name: id, displayName: id, inActiveSwarm } as SwarmAgentNode)
const model = (waves: Partial<SwarmViewModel['waves'][number]>[] = [], taskIds: string[] = []): SwarmViewModel =>
  ({ waves: waves.map(wave => ({ taskIds: [], ...wave })), tasks: taskIds.map(id => ({ id })) } as never)
const org = (extra: Partial<OrgSnapshot>): OrgSnapshot => ({
  ...EMPTY_ORG_SNAPSHOT,
  projects: [{ id: 'p-a', name: 'Ship Orsus', status: 'active', lead: 'mei' }, { id: 'p-b', name: 'Finance', status: 'active' }],
  ...extra,
})

describe('resolveAgentWork', () => {
  it('names the mission after the project of the run that is going on, not after an older run', () => {
    const work = resolveAgentWork(agent('atlas'), org({
      runs: [
        { id: 'r-old', title: 'October expenses', agent: 'atlas', status: 'done', project: 'p-b', startedAt: NOW - 90 * MIN, endedAt: NOW - 80 * MIN },
        { id: 'r-now', title: 'Login timeout', agent: 'atlas', status: 'running', project: 'p-a', startedAt: NOW - 5 * MIN },
      ],
    }), undefined, model([{ id: 'w-1' as never, label: 'Another mission', memberNames: ['quill'], parentAgent: 'lead' }]), undefined, undefined)
    expect(work.mission).toMatchObject({ key: 'project:p-a', title: 'Ship Orsus', projectId: 'p-a', ownerId: 'mei' })
    expect(work.currentRun?.id).toBe('r-now')
  })

  it('uses the task and project an open request belongs to', () => {
    const work = resolveAgentWork(agent('quill'), org({
      tasks: [{ id: 'T-9', title: 'Send the invoice', status: 'todo', assignee: 'quill', project: 'p-b' }],
    }), { id: 'in-1', kind: 'approval', title: 'Send it?', status: 'open', agent: 'quill', task: 'T-9' }, model(), undefined, undefined)
    expect(work.task?.id).toBe('T-9')
    expect(work.mission.title).toBe('Finance')
  })

  it('takes the wave an agent-team member works in, and falls back to the Session title', () => {
    const waves = [
      { id: 'w-1' as never, label: 'First', memberNames: ['atlas'], parentAgent: 'lead', status: 'completed' as const },
      { id: 'w-2' as never, label: 'Second', memberNames: ['atlas', 'nova'], parentAgent: 'lead', status: 'running' as const, taskIds: ['t-1' as never] },
    ]
    const runs = [{ id: 'r-1', title: 'Run', agent: 'atlas', status: 'running', project: 'p-a' }]
    expect(resolveAgentWork(agent('atlas', true), org({ runs }), undefined, model(waves, ['t-1']), undefined, undefined).mission.title).toBe('Second')
    expect(resolveAgentWork(agent('atlas', true), org({ runs }), undefined, model(waves), undefined, undefined).mission.title).toBe('Ship Orsus')
    expect(resolveAgentWork(agent('atlas', true), org({}), undefined, model(waves), undefined, undefined).mission.title).toBe('Second')
    expect(resolveAgentWork(agent('sage'), org({}), undefined, model(waves), 's-1' as SessionId, 'Weekly digest').mission)
      .toEqual({ key: 'session:s-1', title: 'Weekly digest', icon: 'chat' })
  })
})

describe('a mission opened from Messages', () => {
  const waves = [
    { id: 'w-1' as never, label: 'Weekly report', summary: 'Write the weekly report', parentAgent: 'lead', memberNames: ['atlas'],
      status: 'completed' as const, taskIds: ['t-1' as never, 't-2' as never] },
    { id: 'w-2' as never, label: 'Without steps', parentAgent: 'lead', memberNames: [], status: 'completed' as const },
  ]
  const steps = [
    { id: 't-1', subject: 'Collect figures', status: 'completed' }, { id: 't-2', subject: 'Write the text', status: 'completed', blockedBy: ['t-1'] },
    { id: 't-3', subject: 'Something else', status: 'in_progress' },
  ].map(step => ({ description: '', ownerName: 'atlas', blockedBy: [], writeScopes: [], ...step }))
  const viewOf = (selectedMissionId: string | null) => deriveClusterView({
    model: { waves: waves.map(wave => ({ taskIds: [], ...wave })), tasks: steps, agents: [], handoffs: [], owners: [], spans: [] },
    org: org({ people: [{ id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active' }], tasks: [{ id: 'T-1', title: 'Ship it', status: 'todo', assignee: 'atlas', project: 'p-a' }] }),
    fleet: { runs: [], fanOuts: [], harnesses: [] }, zoomWindow: '1h', statusFilter: 'all', selectedAgentId: null, selectedMissionId, queueOrder: [],
    sessionScoped: false, activeLeadSessionId: null, readOnly: false, nowMs: NOW, t: ((key: string) => key) as never,
    sessionProjections: {}, statusRunningById: {}, roster: null, activities: [],
  } as never)

  it('shows the finished steps of that mission, not those of another one', () => {
    const view = viewOf('wave:w-1')
    expect(view.selectedMission).toMatchObject({ title: 'Weekly report', doneSteps: 2, totalSteps: 2 })
    expect(view.mapNodes.map(node => node.title)).toEqual(['Write the weekly report', 'Collect figures', 'Write the text'])
    expect(viewOf('wave:w-2').mapNodes.map(node => node.title)).toEqual(['Without steps'])
  })

  it('shows an empty map for a mission without a record', () => {
    expect(viewOf('wave:gone').selectedMission).toBeUndefined()
    expect(viewOf('wave:gone').mapNodes).toEqual([])
  })
})

describe('handoff lines between lanes', () => {
  const worker = (id: string, name: string, displayName: string) => ({
    id, name, displayName, avatarSeed: id, role: 'teammate', status: 'running', machineState: 'executing', inActiveSwarm: true,
    assignedTasks: [], waitingItems: [], tokenIn: 0, tokenOut: 0,
  })
  const linesOf = (handoff: object) => deriveClusterView({
    model: {
      waves: [{ id: 'w-1', label: 'Wave', status: 'running', taskIds: [], parentAgent: 'lead', memberNames: ['writer', 'checker'] }],
      agents: [worker('s-1', 'writer', 'Vera Chen'), worker('s-2', 'checker', 'Fact checker')],
      handoffs: [{ id: 'h-1', fromAgent: 'writer', toAgent: 'checker', timestamp: NOW - MIN, ...handoff }],
      tasks: [], owners: [], spans: [],
    },
    org: org({}), fleet: { runs: [], fanOuts: [], harnesses: [], pendingApprovals: [] }, zoomWindow: '1h', statusFilter: 'all', selectedAgentId: null,
    selectedMissionId: null, queueOrder: [], sessionScoped: false, activeLeadSessionId: null, readOnly: false, nowMs: NOW,
    t: ((key: string) => key) as never, sessionProjections: {}, statusRunningById: {}, roster: null, activities: [],
  } as never).missions.flatMap(mission => mission.dependencies.map(line => [line.fromAgentId, line.toAgentId]))

  it('finds the agents by member name or by the ids that were looked up', () => {
    expect(linesOf({})).toEqual([['s-1', 's-2']])
    expect(linesOf({ fromAgent: 'lead', toAgent: 'lead', ends: { from: 's-2', to: 's-1' } })).toEqual([['s-2', 's-1']])
    // A handoff of another team with the same names draws no line here.
    expect(linesOf({ ends: { from: 'other-1', to: undefined } })).toEqual([])
  })
})

describe('openRequestOf', () => {
  const request = (id: string, extra: object = {}) =>
    ({ id, kind: 'approval' as const, title: id, status: 'open' as const, agent: 'scout', at: NOW, ...extra })
  const run = { id: 'r-1', title: 'Run', agent: 'scout', status: 'running', task: 'T-2', session: 's-2' }

  it('shows the request that holds up the run going on, also when an older one is still open', () => {
    const older = request('older', { at: NOW - 60 * MIN, task: 'T-1' })
    expect(openRequestOf([older, request('by-task', { task: 'T-2' })], run)?.id).toBe('by-task')
    expect(openRequestOf([older, request('by-session', { toolCall: { sessionId: 's-2' } })], run)?.id).toBe('by-session')
  })

  it('shows the newest open request otherwise, and never an answered one or a notice', () => {
    const inbox = [
      request('older', { at: NOW - 60 * MIN }), request('newer', { at: NOW - MIN }),
      request('answered', { status: 'allowed' }), request('notice', { kind: 'info' }), request('mention', { kind: 'mention' }),
    ]
    expect(openRequestOf(inbox, undefined)?.id).toBe('newer')
    expect(openRequestOf(inbox, run)?.id).toBe('newer')
    expect(openRequestOf(inbox.slice(2), run)).toBeUndefined()
  })
})

describe('recordedSteps', () => {
  it('joins the two records of one step, keeps one step going on, and keeps no end where none was recorded', () => {
    const span = (id: string, label: string, startMs: number, extra: object = {}): SwarmViewModel['spans'][number] =>
      ({ id, label, startMs, status: 'ok', ...extra } as never)
    expect(recordedSteps([
      span('b', 'Read the ticket', 1_100, { status: 'running' }),
      span('a', 'Read the ticket', 1_000, { endMs: 9_000 }),
      span('c', 'Run the tests', 10_000),
      span('d', 'Write the fix', 20_000, { status: 'running' }),
      span('e', 'Read the ticket', 60_000, { status: 'running' }),
    ])).toEqual([
      { id: 'a', label: 'Read the ticket', startMs: 1_000, endMs: 9_000, status: 'ok' },
      { id: 'c', label: 'Run the tests', startMs: 10_000, status: 'ok' },
      { id: 'd', label: 'Write the fix', startMs: 20_000, status: 'ok' },
      { id: 'e', label: 'Read the ticket', startMs: 60_000, status: 'running' },
    ])
  })
})

describe('agentRuns', () => {
  it('lists the runs of one agent, the newest first', () => {
    const runs = [
      { id: 'r-1', title: 'Old', agent: 'atlas', status: 'running', startedAt: 1 },
      { id: 'r-2', title: 'Other', agent: 'nova', status: 'running', startedAt: 3 },
      { id: 'r-3', title: 'New', agent: 'atlas', status: 'running', startedAt: 2 },
    ]
    expect(agentRuns(agent('atlas', false), org({ runs })).map(run => run.id)).toEqual(['r-3', 'r-1'])
  })
})

describe('traceRows', () => {
  it('shows a step as going on only for the latest one of a busy agent, and one row for a step recorded twice', () => {
    const agents = [{ id: 'a', name: 'scout', displayName: 'Scout' }, { id: 'b', name: 'atlas', displayName: 'Atlas' }]
    const spans = [
      { id: '1', agentId: 'x', agentName: 'Scout', label: 'Read', startMs: 1_000, status: 'running' },
      { id: '2', agentId: 'a', agentName: 'scout', label: 'Test', startMs: 9_000, status: 'running' },
      { id: '3', agentId: 'y', agentName: 'Scout', label: 'Test', startMs: 9_400, endMs: 12_400, durationMs: 3_000, status: 'ok' },
      { id: '4', agentId: 'b', agentName: 'atlas', label: 'Push', startMs: 5_000, status: 'running' },
      { id: '5', agentId: 'z', agentName: 'Someone', label: 'Old', startMs: 100, status: 'running' },
    ]
    const rows = traceRows({ agents, spans } as never, new Map([['a', 'working'], ['b', 'waiting']]))
    expect(rows.map(row => [row.agentName, row.span.label, row.now, row.durationMs])).toEqual([
      ['Scout', 'Read', undefined, undefined],
      ['Scout', 'Test', undefined, 3_000],
      ['Atlas', 'Push', 'waiting', undefined],
      ['Someone', 'Old', undefined, undefined],
    ])
  })
})

describe('laneSegments', () => {
  const lane = (extra: Partial<LaneSegmentInput>): readonly ClusterTimelineSegment[] => laneSegments({
    agent: agent('atlas'), work: { mission: { key: 'k', title: 'k', icon: 'folder' } }, runs: [], blocks: [], steps: [],
    working: false, waiting: false, waitingLabel: 'Your turn',
    windowStartMs: NOW - 60 * MIN, windowEndMs: NOW + 24 * MIN, nowMs: NOW, ...extra,
  })

  it('shows runs at their recorded times and ends the work where the wait for a person begins', () => {
    const segments = lane({
      waiting: true, waitingSince: NOW - 10 * MIN,
      runs: [{ id: 'r-1', title: 'Login timeout', agent: 'atlas', status: 'running', startedAt: NOW - 30 * MIN }],
    })
    expect(segments.map(s => [s.state, s.startMs - NOW, s.endMs - NOW])).toEqual([
      ['done', -30 * MIN, -10 * MIN],
      ['waiting', -10 * MIN, 0],
    ])
  })

  it('leaves out finished runs without an end, runs before the window, and invents no start', () => {
    expect(lane({ runs: [
      { id: 'r-1', title: 'No end', agent: 'atlas', status: 'stopped', startedAt: NOW - 30 * MIN },
      { id: 'r-2', title: 'Earlier', agent: 'atlas', status: 'done', startedAt: NOW - 300 * MIN, endedAt: NOW - 200 * MIN },
    ] })).toEqual([])
    expect(lane({ working: true, currentTitle: 'Reading' })).toMatchObject([{ label: 'Reading', startMs: NOW, endMs: NOW, state: 'running' }])
  })

  it('shows calendar runs that still lie ahead', () => {
    const block = { title: 'Smoke test', day: TODAY, who: 'atlas', kind: 'run', state: 'planned' }
    const segments = lane({ blocks: [
      { ...block, id: 'b-1', from: 15.25, to: 15.5 },
      { ...block, id: 'b-2', from: 14, to: 14.5 },
      { ...block, id: 'b-3', from: 15.25, to: 15.5, who: 'quill' },
      { ...block, id: 'b-4', from: 15.25, to: 15.5, state: 'canceled' },
    ] })
    expect(segments).toMatchObject([{ id: 'plan:b-1', state: 'planned', startMs: instantOfDayHour(TODAY, 15.25), endMs: NOW + 24 * MIN }])
    expect(instantOfDayHour(TODAY, 15)).toBe(NOW)
  })
})

describe('placeSegments', () => {
  it('joins neighbouring short runs into one card and keeps their recorded times', () => {
    const at = (id: string, start: number, end: number): ClusterTimelineSegment =>
      ({ id, label: id, startMs: NOW + start * MIN, endMs: NOW + end * MIN, state: 'done' })
    const runs = [at('a', -12, -11), at('b', -11, -10), at('c', -10, -9)]
    const placed = placeSegments(runs, NOW - 50 * MIN, NOW + 20 * MIN, NOW)
    expect(placed).toHaveLength(1)
    expect(placed[0]?.members).toEqual(runs)
    expect(placed[0]?.width).toBeGreaterThanOrEqual(13)
  })

  const seg = (id: string, start: number, end: number, state: ClusterTimelineSegment['state']): ClusterTimelineSegment =>
    ({ id, label: id, startMs: NOW + start * MIN, endMs: NOW + end * MIN, state })

  it('never overlaps segments and keeps past work left of the present', () => {
    const placed = placeSegments([
      seg('a', -20, -2, 'done'), seg('b', -2, -1, 'done'), seg('c', -1, 0, 'waiting'), seg('d', 1, 2, 'planned'), seg('e', 1.5, 10, 'planned'),
    ], NOW - 50 * MIN, NOW + 20 * MIN, NOW)
    expect(placed.map(p => p.segment.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    for (const [index, entry] of placed.entries()) {
      const before = placed[index - 1]
      if (before !== undefined) expect(entry.left).toBeGreaterThanOrEqual(before.left + before.width - 1e-9)
    }
    const nowPct = (50 / 70) * 100
    expect(placed[2]!.left + placed[2]!.width).toBeCloseTo(nowPct)
    expect(placed[3]!.left).toBeGreaterThanOrEqual(nowPct)
  })
})

describe('missionTasks', () => {
  it('keeps the present work of a project', () => {
    const task = { title: 't', project: 'p-a' }
    const kept = missionTasks(org({ tasks: [
      { ...task, id: '1', status: 'todo' }, { ...task, id: '2', status: 'done' }, { ...task, id: '3', status: 'backlog' },
      { ...task, id: '4', status: 'canceled' }, { ...task, id: '5', status: 'progress', trashed: true }, { ...task, id: '6', status: 'todo', project: 'p-b' },
    ] }), 'p-a')
    expect(kept.map(t => t.id)).toEqual(['1', '2'])
  })
})
