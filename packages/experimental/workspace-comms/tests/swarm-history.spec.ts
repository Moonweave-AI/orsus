/**
 * Integration tests for P1-17A (domain-inbox-feed auto-settle) and P1-22 (durable SwarmHistoryStore,
 * never-evicted collab waves, unified ingestion, tenant isolation, LOD histogram & 100k-span pagination).
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { EntityId, type CollabWaveSnapshot, type WorkspaceEntity } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session/types'
import {
  swarmHistoryDomainSpec,
  SwarmHistoryStore,
  type SwarmTimelineResult,
  type SwarmTeamEventInput,
} from '../src/index.ts'
import { lookupCollabCoordinator } from '../src/mission-scheduler.ts'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
const extraCtxs: Context[] = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose()))
  await Promise.all(extraCtxs.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}

function makeWave(spaceId: string, idx: number, status: CollabWaveSnapshot['status'] = 'done'): CollabWaveSnapshot {
  const start = 1_700_000_000_000 + idx * 10_000
  return {
    waveId: `wave-${idx}`,
    spaceId,
    threadId: `chn-${idx % 5}`,
    sourceKind: 'group',
    sourceId: `chn-${idx % 5}`,
    sourceLabel: `Room ${idx % 5}`,
    mode: 'parallel-split',
    coordinatorAgentId: 'scout',
    summary: `Wave summary ${idx}`,
    synthesisMode: 'per-member',
    status,
    steps: [
      {
        stepId: 's1',
        title: `Slice A #${idx}`,
        assignee: { kind: 'agent', resident: 'scout' },
        assigneeName: 'Scout',
        objective: `Investigate part A of ${idx}`,
        dependsOn: [],
        status: status === 'done' ? 'done' : status === 'failed' ? 'failed' : 'running',
        startedAt: start,
        ...(status === 'done' || status === 'failed' ? { endedAt: start + 2_500 } : {}),
      },
      {
        stepId: 's2',
        title: `Slice B #${idx}`,
        assignee: { kind: 'agent', resident: 'maker' },
        assigneeName: 'Maker',
        objective: `Synthesize ${idx}`,
        dependsOn: ['s1'],
        status: status === 'done' ? 'done' : 'todo',
        ...(status === 'done' ? { startedAt: start + 2_500, endedAt: start + 5_000 } : {}),
      },
    ],
    createdAt: start,
    updatedAt: start + 5_000,
  }
}

describe('domain-inbox-feed item kinds', () => {
  it('posts a created task as a brief, whatever state it starts in, and a later block as a proposal', async () => {
    const h = await fixture()
    const tasks = new Map<string, WorkspaceEntity>()
    h.domain.registerKind('task', { list: () => ({ items: [...tasks.values()], nextCursor: null }), get: id => tasks.get(String(id)) })
    const { z } = await import('zod')
    for (const name of ['createTask', 'updateTask']) {
      h.domain.registerAction(name, {
        authority: 'routine',
        input: z.object({ id: z.string() }),
        plan: input => ({
          target: { kind: 'task', id: EntityId(input.id) },
          text: { key: 'task.changed' },
          apply: () => {
            const rev = (tasks.get(input.id)?.rev ?? 0) + 1
            tasks.set(input.id, { id: EntityId(input.id), rev, title: input.id, status: 'blocked' })
            return Promise.resolve({ value: null, patches: [{ kind: 'task', id: EntityId(input.id), rev, op: 'put' }] })
          },
        }),
      })
    }
    const scout = { kind: 'agent' as const, id: 'scout', spaceId: h.space.id }
    const posted = () => h.inbox.list(h.owner, undefined, { limit: 20 }).items.map(item => [item.kind, item.basis.trigger])
    await h.domain.act('createTask', { id: 'fresh' }, scout)
    await h.settle()
    expect(posted()).toEqual([['brief', 'task:fresh:1']])
    await h.domain.act('updateTask', { id: 'fresh' }, scout)
    await h.settle()
    expect(posted()).toContainEqual(['proposal', 'task:fresh:2'])
    const [first] = h.inbox.list(h.owner, undefined, { limit: 20 }).items.filter(item => item.basis.trigger === 'task:fresh:1')
    expect(first?.activity).toMatchObject({ verb: 'taskCreated', title: 'fresh' })
    expect(first?.title).toContain('fresh')
  })
})

const CHANGES: readonly (readonly [op: string, kind: string, entity: Readonly<Record<string, unknown>>, item: string, verb: string])[] = [
  ['updateTask', 'task', { status: 'done', priority: 'high', description: 'Cut over' }, 'brief', 'taskCompleted'],
  ['updateTask', 'task', { status: 'review', summary: 'Look' }, 'proposal', 'taskReview'],
  ['updateTask', 'task', { status: 'doing', blocked: true }, 'proposal', 'taskBlocked'],
  ['updateTask', 'task', { status: 'doing' }, 'brief', 'taskUpdated'],
  ['createProject', 'project', { name: 'Apollo', status: 'active', description: 'Moon' }, 'brief', 'projectCreated'],
  ['updateProject', 'project', { health: 'off', summary: 'Late' }, 'proposal', 'projectAtRisk'],
  ['updateProject', 'project', { health: 'risk' }, 'proposal', 'projectAtRisk'],
  ['updateProject', 'project', { status: 'done' }, 'brief', 'projectCompleted'],
  ['updateProject', 'project', { status: 'completed' }, 'brief', 'projectCompleted'],
  ['updateProject', 'project', { status: 'active', health: 'on' }, 'brief', 'projectUpdated'],
  ['createMilestone', 'milestone', { name: 'Beta' }, 'brief', 'milestoneCreated'],
  ['updateMilestone', 'milestone', { name: 'Beta' }, 'brief', 'milestoneUpdated'],
  ['createBlock', 'block', { title: 'Review', notes: 'Room 2' }, 'reminder', 'eventAdded'],
  ['updateBlock', 'block', { title: 'Review', status: 'moved' }, 'reminder', 'eventUpdated'],
  ['createSchedule', 'schedule', { title: 'Digest', state: 'active', summary: 'Daily' }, 'reminder', 'scheduleCreated'],
  ['updateSchedule', 'schedule', { title: 'Digest', state: 'paused' }, 'reminder', 'scheduleUpdated'],
  ['createGoal', 'goal', { title: 'Grow', health: 'on' }, 'brief', 'goalCreated'],
  ['updateKeyResult', 'goal', { title: 'Grow', status: 'active' }, 'brief', 'keyResultUpdated'],
  ['checkIn', 'goal', { title: 'Grow', summary: 'Halfway' }, 'brief', 'goalCheckIn'],
  ['updateGoal', 'goal', { title: 'Grow', description: 'Users' }, 'brief', 'goalUpdated'],
]

describe('domain-inbox-feed notices', () => {
  it('tells every active person what an agent changed on tasks, projects, the calendar, and goals', async () => {
    const h = await fixture()
    const { z } = await import('zod')
    const rows = new Map<string, WorkspaceEntity>()
    for (const kind of new Set(CHANGES.map(change => change[1]))) {
      h.domain.registerKind(kind, { list: () => ({ items: [], nextCursor: null }), get: id => rows.get(String(id)) })
    }
    for (const op of new Set(CHANGES.map(change => change[0]))) {
      h.domain.registerAction(op, {
        authority: 'routine',
        input: z.object({ id: z.string(), kind: z.string(), fields: z.record(z.string(), z.unknown()) }),
        plan: input => ({
          target: { kind: input.kind, id: EntityId(input.id) },
          text: { key: 'task.changed' },
          apply: () => {
            const id = EntityId(input.id)
            rows.set(input.id, { id, rev: 1, ...input.fields })
            return Promise.resolve({ value: null, patches: [{ kind: input.kind, id, rev: 1, op: 'put' }] })
          },
        }),
      })
    }
    const scout = { kind: 'agent' as const, id: 'scout', spaceId: h.space.id }
    for (const [index, [op, kind, fields]] of CHANGES.entries()) {
      await h.domain.act(op, { id: `row-${index}`, kind, fields }, scout)
      await h.settle()
    }
    const items = h.inbox.items.filter(item => item.section === 'work-updates')
    expect(items.map(item => [item.kind, item.activity?.verb])).toEqual(CHANGES.map(change => [change[3], change[4]]))
    expect(items[0]).toMatchObject({
      activity: { actor: 'Scout', title: 'task row-0', meta: { status: 'done', priority: 'high', summary: 'Cut over' } },
      body: 'Scout · Completed task: "task row-0"\nStatus: done · Priority: high · Cut over',
      to: [h.owner, h.member, h.third],
    })
    expect(items[5]?.body).toBe('Scout · Project at risk: "project row-5"\nHealth: off · Late')
    expect(items[10]).toMatchObject({ title: 'Created milestone: Beta', body: 'Scout · Created milestone: "Beta"' })
    expect(items[16]?.activity?.meta).toEqual({ status: 'on' })
  })
})

describe('P1-17A: domain-inbox-feed auto-settles stale task review/blocked proposals', () => {
  it('auto-settles an open "Task ready for review" proposal inbox item when the task leaves review for done or progress', async () => {
    const h = await fixture()

    // Register a minimal fake 'task' kind in workspaceDomain so domain-inbox-feed can project task entities.
    const tasks = new Map<string, WorkspaceEntity>()
    h.domain.registerKind('task', {
      descriptor: {
        summary: 'Test task kind',
        searchableFields: ['title'],
        summarize: entity => ({
          title: typeof entity['title'] === 'string' ? entity['title'] : String(entity.id),
          href: `orsus://task/${String(entity.id)}`,
        }),
      },
      list: () => ({ items: [...tasks.values()], nextCursor: null }),
      get: id => tasks.get(String(id)),
    })

    // 1. Open "任务待验收" proposal posted by an agent when a task enters 'review'.
    const taskId = EntityId('task-review-1')
    tasks.set(String(taskId), {
      id: taskId,
      rev: 1,
      title: 'Ship search index',
      status: 'review',
      assignee: 'scout',
      lastBy: 'scout',
      summary: 'Ready for review',
    })
    const reviewProposal = await h.inbox.post({
      kind: 'proposal',
      from: { kind: 'agent', resident: ResidentId('scout') },
      to: [h.owner],
      title: 'Task ready for review: Ship search index',
      body: 'Ready for review',
      section: 'work-updates',
      spaceId: h.space.id,
      basis: { trigger: `task:${String(taskId)}:1` },
      review: { taskId: String(taskId), spaceId: h.space.id },
    })
    expect(h.inbox.get(reviewProposal.id)?.state).toBe('open')

    // 2. Human drags task directly to 'done' on the Projects board -> proposal auto-settles immediately!
    tasks.set(String(taskId), {
      id: taskId,
      rev: 2,
      title: 'Ship search index',
      status: 'done',
      assignee: 'scout',
      lastBy: h.owner,
    })
    h.domain.announce(h.space.id, [{ kind: 'task', id: taskId, rev: 2, op: 'put' }])
    await h.settle()

    expect(h.inbox.get(reviewProposal.id)?.state).toBe('approved')

    // 3. Task enters 'blocked' (with trigger-matched proposal) then is canceled -> proposal auto-settles as 'rejected'.
    const blockedId = EntityId('task-blocked-2')
    tasks.set(String(blockedId), {
      id: blockedId,
      rev: 1,
      title: 'Migrate legacy auth',
      status: 'blocked',
      assignee: 'maker',
      lastBy: 'maker',
    })
    const blockedProposal = await h.inbox.post({
      kind: 'proposal',
      from: { kind: 'agent', resident: ResidentId('maker') },
      to: [h.owner],
      title: 'Task blocked: Migrate legacy auth',
      body: 'Blocked on credentials',
      section: 'work-updates',
      spaceId: h.space.id,
      basis: { trigger: `task:${String(blockedId)}:1` },
    })
    expect(blockedProposal.state).toBe('open')

    tasks.set(String(blockedId), {
      id: blockedId,
      rev: 2,
      title: 'Migrate legacy auth',
      status: 'canceled',
      assignee: 'maker',
      lastBy: h.owner,
    })
    h.domain.announce(h.space.id, [{ kind: 'task', id: blockedId, rev: 2, op: 'put' }])
    await h.settle()

    expect(h.inbox.get(blockedProposal.id)?.state).toBe('rejected')
  })

  it('posts a single deduplicated inbox item addressed to all active humans on agent task creation', async () => {
    const h = await fixture()
    await h.registry.inviteMember(h.space.id, null, 'Co-owner', 'member', 'test-pass-12345')
    const tasks = new Map<string, WorkspaceEntity>()
    h.domain.registerKind('task', {
      descriptor: {
        summary: 'Test task kind',
        searchableFields: ['title'],
        summarize: entity => ({
          title: typeof entity['title'] === 'string' ? entity['title'] : String(entity.id),
          href: `orsus://task/${String(entity.id)}`,
        }),
      },
      list: () => ({ items: [...tasks.values()], nextCursor: null }),
      get: id => tasks.get(String(id)),
    })
    h.domain.registerAction('createTask', {
      authority: 'routine',
      actionClass: 'task',
      kind: 'task',
      area: 'work',
      summary: 'Create test task',
      input: { safeParse: (raw: unknown) => ({ success: true as const, data: raw as { id: string; title: string } }) },
      plan: (input: { id: string; title: string }) => ({
        text: { key: 'task.created', params: { title: input.title } },
        target: { kind: 'task', id: EntityId(input.id), label: input.title },
        apply: () => {
          tasks.set(input.id, { id: EntityId(input.id), rev: 1, title: input.title, status: 'todo' })
          return {
            value: { id: input.id },
            patches: [{ kind: 'task', id: EntityId(input.id), op: 'put', rev: 1 }],
          }
        },
      }),
    } as never)

    await h.domain.act('createTask', { id: 'T-1', title: 'Smoke test installer' }, { kind: 'agent', id: 'scout', spaceId: h.space.id })
    await h.settle()

    const matching = h.inbox.list(h.owner, undefined, { limit: 20 }).items.filter(item => item.title.includes('Smoke test installer'))
    expect(matching).toHaveLength(1)
    expect(matching[0]?.to.length).toBeGreaterThanOrEqual(2)
  })
})

describe('P1-22: Durable SwarmHistoryStore & querySwarmTimeline', () => {
  it('groups work-session steps and tool names under one timed turn without copying arguments or results', async () => {
    const ctx = new Context()
    extraCtxs.push(ctx)
    await mountMemoryStorageDomain(ctx)
    const store = new SwarmHistoryStore(await ctx.storageDomain.open(swarmHistoryDomainSpec))
    const work = { spaceId: 'space-n', sessionId: 's', agentId: 'a', agentName: 'Atlas', title: 'Build' }
    const record = (time: number, type: string, data: object): void => {
      store.recordSessionActivity(work, { type, time, data: { turn: 1, ...data } } as never)
    }
    record(1000, 'turn/start', {})
    record(1010, 'step/start', { step: 1 })
    record(1020, 'tool/call', { step: 1, callId: 'c', name: 'Read', arguments: 'private payload' })
    record(1030, 'tool/result', { step: 1, message: { toolCallId: 'c', isError: true, content: 'private payload' } })
    record(1040, 'step/end', { step: 1 })
    record(1050, 'turn/end', { reason: { kind: 'completed' } })
    const { spans } = store.querySwarmTimeline({ spaceId: work.spaceId })
    expect(spans).toHaveLength(3)
    expect(spans.find(span => span.kind === 'run')).toMatchObject({ durationMs: 50, status: 'ok' })
    expect(spans.find(span => span.kind === 'tool')).toMatchObject({
      durationMs: 10, label: 'Read', status: 'error', parentSpanId: 'turn:s:1:step:1',
    })
    expect(JSON.stringify(spans)).not.toContain('private payload')
    expect(store.querySwarmTimeline({ spaceId: 'another' }).spans).toHaveLength(0)
    await store.close()
  })

  it('pages from the newest records back to the oldest when asked, each table at its own pace', async () => {
    const ctx = new Context()
    extraCtxs.push(ctx)
    await mountMemoryStorageDomain(ctx)
    const store = new SwarmHistoryStore(await ctx.storageDomain.open(swarmHistoryDomainSpec))
    const at = (index: number): number => 1_000 + index * 10
    for (let i = 0; i < 25; i += 1) {
      store.recordTeamEvent({
        spaceId: 'space-n', sessionId: 'ses-1', type: 'team/span',
        data: { id: `s${String(i).padStart(2, '0')}`, agentId: 'a', agentName: 'a', kind: 'worker', label: 's', startMs: at(i), endMs: at(i) + 5 },
      })
    }
    for (let i = 0; i < 3; i += 1) {
      store.recordTeamEvent({
        spaceId: 'space-n', sessionId: 'ses-1', type: 'team/handoff',
        data: { id: `h${i}`, fromAgent: 'lead', toAgent: 'a', timestamp: at(i), packet: { objective: 'o' } },
      })
    }
    const pages: string[][] = []
    const handoffs: number[] = []
    let cursor: string | undefined
    do {
      const page = store.querySwarmTimeline({ spaceId: 'space-n', limit: 10, order: 'newest', cursor })
      pages.push(page.spans.map(entry => entry.id.slice(-3)))
      handoffs.push(page.handoffs.length)
      cursor = page.nextCursor ?? undefined
    } while (cursor !== undefined && pages.length < 9)
    expect(pages.map(page => [page[0], page.at(-1), page.length])).toEqual([['s15', 's24', 10], ['s05', 's14', 10], ['s00', 's04', 5]])
    expect(handoffs).toEqual([3, 0, 0])
    // A window keeps its bounds, and the default still starts with the oldest.
    expect(store.querySwarmTimeline({ spaceId: 'space-n', limit: 2, order: 'newest', fromMs: at(3), toMs: at(8) }).spans.map(entry => entry.id.slice(-3)))
      .toEqual(['s07', 's08'])
    expect(store.querySwarmTimeline({ spaceId: 'space-n', limit: 2 }).spans.map(entry => entry.id.slice(-3))).toEqual(['s00', 's01'])
    await store.close()
  })

  it('records live session events, which carry the entity inside the team envelope', async () => {
    const ctx = new Context()
    extraCtxs.push(ctx)
    await mountMemoryStorageDomain(ctx)
    const store = new SwarmHistoryStore(await ctx.storageDomain.open(swarmHistoryDomainSpec))
    const record = (type: SwarmTeamEventInput['type'], entity: Readonly<Record<string, unknown>>): void => {
      store.recordTeamEvent({ spaceId: 'space-a', sessionId: 'ses-1', type, data: { version: 2, teamId: 'team-9', ...entity }, timestamp: 5_000 })
    }
    record('team/wave', { wave: { id: 'w', label: 'Wave', status: 'running', startedAt: 1_000 } })
    record('team/span', { span: { id: 's', agentId: 'ses-2', agentName: 'nova', kind: 'worker', label: 'Work', startMs: 1_000, endMs: 2_000, tokenIn: 7 } })
    record('team/handoff', { handoff: { id: 'h', fromAgent: 'lead', toAgent: 'nova', timestamp: 1_100, packet: { objective: 'Do it' } } })
    record('team/state', { transition: { agentName: 'nova', from: 'idle', to: 'executing', timestamp: 1_200 } })
    record('team/task', { task: { id: 'task-1', revision: 3, subject: 'Write', status: 'in_progress' } })
    record('team/insight', { insight: { id: 'i', authorAgent: 'nova', kind: 'risk', summary: 'Careful', timestamp: 1_300 } })
    const found = store.querySwarmTimeline({ spaceId: 'space-a' })
    expect(found.waves).toMatchObject([{ id: 'team:ses-1:w', label: 'Wave', teamId: 'team-9' }])
    expect(found.spans.map(entry => entry.id).sort()).toEqual(['team:ses-1:insight:i', 'team:ses-1:s'])
    expect(found.handoffs).toMatchObject([{ objective: 'Do it', toAgent: 'nova' }])
    expect(found.stateTransitions).toMatchObject([{ agentName: 'nova', to: 'executing' }])
    expect(found.taskEvents).toMatchObject([{ taskId: 'task-1', revision: 3, subject: 'Write' }])
    await store.close()
  })

  it('persists waves, spans, handoffs, transitions, and task events across storage reopen and never deletes completed waves', async () => {
    const ctx = new Context()
    extraCtxs.push(ctx)
    await mountMemoryStorageDomain(ctx)

    const domain1 = await ctx.storageDomain.open(swarmHistoryDomainSpec)
    const store1 = new SwarmHistoryStore(domain1)

    // Record 210 completed collab waves (exceeding legacy MAX_STORED_WAVES = 200) -> NONE are deleted!
    for (let i = 1; i <= 210; i += 1) {
      store1.recordCollabWave(makeWave('space-a', i, i % 10 === 0 ? 'failed' : 'done'))
    }
    store1.recordCollabWave(makeWave('space-b', 1, 'done'))
    store1.recordTeamEvent({
      spaceId: 'space-a',
      sessionId: 'ses-lead-1',
      type: 'team/wave',
      data: { id: 'tw-1', label: 'Team Wave 1', status: 'completed', taskIds: ['t-1'], memberNames: ['Alpha'], parentAgent: 'lead', startedAt: 1_700_000_000_500, endedAt: 1_700_000_002_500 },
    })
    store1.recordTeamEvent({
      spaceId: 'space-a',
      sessionId: 'ses-lead-1',
      type: 'team/span',
      data: { id: 'sp-1', agentId: 'a-1', agentName: 'Alpha', kind: 'worker', label: 'Analyze logs', startMs: 1_700_000_000_600, endMs: 1_700_000_001_600, tokenIn: 400, tokenOut: 250, status: 'ok', depth: 1 },
    })
    store1.recordTeamEvent({
      spaceId: 'space-a',
      sessionId: 'ses-lead-1',
      type: 'team/handoff',
      data: { id: 'ho-1', fromAgent: 'lead', toAgent: 'Alpha', timestamp: 1_700_000_000_550, packet: { objective: 'Audit logs', constraints: [], keyFacts: [], artifactPaths: ['a.log'], tokenBudget: 2000, compressionRatio: 0.5 }, taskId: 't-1' },
    })
    store1.recordTeamEvent({
      spaceId: 'space-a',
      sessionId: 'ses-lead-1',
      type: 'team/state',
      data: { agentName: 'Alpha', from: 'idle', to: 'executing', timestamp: 1_700_000_000_600, reason: 'claimed t-1' },
    })
    store1.recordTeamEvent({
      spaceId: 'space-a',
      sessionId: 'ses-lead-1',
      type: 'team/task',
      data: { id: 't-1', revision: 1, subject: 'Audit logs', status: 'in_progress', ownerId: 'a-1', blockedBy: [], writeScopes: ['logs/'] },
      timestamp: 1_700_000_000_580,
    })

    // A step that never started is recorded with its wave and draws no span.
    store1.recordCollabWave(makeWave('space-c', 1, 'running'))
    expect(store1.querySwarmTimeline({ spaceId: 'space-c' }).totalSpans).toBe(1)

    await store1.close()

    // Reopen over the exact same storage backend -> everything survives intact!
    const domain2 = await ctx.storageDomain.open(swarmHistoryDomainSpec)
    const store2 = new SwarmHistoryStore(domain2)

    expect(store2.listCollabWaves('space-a')).toHaveLength(210)
    expect(store2.listCollabWaves('space-b')).toHaveLength(1)
    expect(store2.persistedWaveCount('space-a')).toBe(211) // 210 collab + 1 team wave

    const resA = store2.querySwarmTimeline({ spaceId: 'space-a', limit: 50 })
    expect(resA.totalWaves).toBe(211)
    // The 21 failed waves hold one step that never started.
    expect(resA.totalSpans).toBe(210 * 2 - 21 + 1)
    expect(resA.spans).toHaveLength(50)
    expect(resA.nextCursor).not.toBeNull()

    // Tenant isolation: Space B sees only Space B's 1 wave and 2 spans.
    const resB = store2.querySwarmTimeline({ spaceId: 'space-b' })
    expect(resB.totalWaves).toBe(1)
    expect(resB.totalSpans).toBe(2)

    // Walk all cursor pages for Space A and ensure zero duplicates and exact total count.
    const collectedSpanIds = new Set<string>()
    let cursor: string | undefined
    for (let guard = 0; guard < 20; guard += 1) {
      const page = store2.querySwarmTimeline({ spaceId: 'space-a', limit: 60, cursor })
      for (const span of page.spans) collectedSpanIds.add(span.id)
      if (page.nextCursor === null) break
      cursor = page.nextCursor
    }
    expect(collectedSpanIds.size).toBe(210 * 2 - 21 + 1)
    await store2.close()
  })

  it('ingests team events, agent-bus envelopes, work runs, and collab waves via workspace-comms and enforces Space isolation on querySwarmTimeline action', async () => {
    const h = await fixture()

    // 1. Ingest agent-team events via session/event on a session bound to Scout (in h.space.id).
    const sesId = SessionId('ses-team-1')
    const fakeSession = { id: sesId, header: { spaceId: h.space.id } } as never
    h.ctx.emit('session/event', fakeSession, {
      seq: 1,
      ts: '2026-01-01T00:00:00.000Z',
      type: 'team/wave',
      data: { id: 'w-live', label: 'Live Wave', status: 'running', taskIds: [], memberNames: ['Scout'], parentAgent: 'lead', startedAt: 1000 },
    } as never)
    h.ctx.emit('session/event', fakeSession, {
      seq: 2,
      ts: '2026-01-01T00:00:01.000Z',
      type: 'team/span',
      data: { id: 's-live', agentId: 'scout', agentName: 'Scout', kind: 'worker', label: 'Scan repo', startMs: 1000, endMs: 2000, tokenIn: 120, tokenOut: 80, status: 'ok', depth: 1 },
    } as never)

    // 2. Ingest an agent-bus envelope between Scout and Maker.
    const thread = await h.ctx.agentBus.openThread(
      { kind: 'agent', resident: ResidentId('scout') },
      { topic: 'Sync', participants: [{ kind: 'agent', resident: ResidentId('scout') }, { kind: 'agent', resident: ResidentId('maker') }], budgetRef: 'b-1' },
    )
    await h.ctx.agentBus.send(
      { kind: 'agent', resident: ResidentId('scout') },
      { threadId: thread.id, to: { kind: 'agent', resident: ResidentId('maker') }, act: 'request', content: 'Please benchmark timeline' },
    )

    // 3. Ingest a workspace 'run' entity patch.
    const runs = new Map<string, WorkspaceEntity>()
    runs.set('run-1', {
      id: EntityId('run-1'),
      rev: 1,
      title: 'Nightly build',
      status: 'done',
      agent: 'maker',
      startedAt: 3000,
      endedAt: 4500,
    })
    h.domain.registerKind('run', {
      descriptor: {
        summary: 'Test run kind',
        searchableFields: ['title'],
        summarize: entity => ({
          title: typeof entity['title'] === 'string' ? entity['title'] : String(entity.id),
          href: `orsus://run/${String(entity.id)}`,
        }),
      },
      list: () => ({ items: [...runs.values()], nextCursor: null }),
      get: id => runs.get(String(id)),
    })
    h.domain.announce(h.space.id, [{ kind: 'run', id: EntityId('run-1'), rev: 1, op: 'put' }])

    // 4. Query via declarative workspaceDomain action `querySwarmTimeline`.
    const okResult = await h.act(h.human(h.owner), 'querySwarmTimeline', {
      fromMs: 0,
      toMs: 10_000_000_000_000,
      limit: 50,
    })
    expect(okResult.ok).toBe(true)
    if (!okResult.ok) return
    const readTimeline = (value: unknown): SwarmTimelineResult => value as SwarmTimelineResult
    const timeline = readTimeline(okResult.value)
    expect(timeline.spaceId).toBe(h.space.id)
    expect(timeline.totalWaves).toBeGreaterThanOrEqual(1)
    expect(timeline.spans.some(s => s.source === 'team' && s.label === 'Scan repo')).toBe(true)
    expect(timeline.spans.some(s => s.source === 'bus')).toBe(true)
    expect(timeline.spans.some(s => s.source === 'work-run' && s.label === 'Nightly build')).toBe(true)
    expect(timeline.handoffs.some(ho => ho.source === 'bus')).toBe(true)

    // Cross-Space query attempt is refused loudly!
    const refused = await h.act(h.human(h.owner), 'querySwarmTimeline', { spaceId: h.other.id })
    expect(refused).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'swarm.space-mismatch' } })

    // Foreign Space actor sees empty timeline (zero leakage).
    const otherRes = await h.act(h.human(h.stranger, h.other.id), 'querySwarmTimeline', {})
    expect(otherRes.ok).toBe(true)
    if (otherRes.ok) {
      expect(readTimeline(otherRes.value).totalSpans).toBe(0)
    }
  })

  it('ends a wave together with the work run that started it', async () => {
    const h = await fixture()
    const runs = new Map<string, WorkspaceEntity>()
    h.domain.registerKind('run', {
      descriptor: {
        summary: 'Test run kind',
        searchableFields: ['title'],
        summarize: entity => ({ title: String(entity.id), href: `orsus://run/${String(entity.id)}` }),
      },
      list: () => ({ items: [...runs.values()], nextCursor: null }),
      get: id => runs.get(String(id)),
    })
    const coordinator = lookupCollabCoordinator(h.domain)!
    const now = Date.now()
    const put = (id: string, fields: Record<string, unknown>) => {
      const rev = (runs.get(id)?.rev ?? 0) + 1
      runs.set(id, { ...runs.get(id), ...fields, id: EntityId(id), rev })
      h.domain.announce(h.space.id, [{ kind: 'run', id: EntityId(id), rev, op: 'put' }])
    }
    const start = async (id: string, session: string) => {
      put(id, { title: id, status: 'running', agent: 'scout', task: `task-${id}`, session, startedAt: now })
      return await coordinator.executeWorkNode({
        spaceId: h.space.id, sourceKind: 'task', sourceId: `task-${id}`, sourceLabel: id, title: id, objective: id, threadId: session,
        author: { kind: 'human', principal: h.owner }, assignees: [{ kind: 'agent', resident: 'scout' }], leadAgentId: 'scout',
      })
    }
    const waveOf = (waveId: string) => h.ctx.swarmHistory.listCollabWaves(h.space.id).find(wave => wave.waveId === waveId)
    const spanOf = (id: string) => h.ctx.swarmHistory.querySwarmTimeline({ spaceId: h.space.id, limit: 200 }).spans
      .find(span => span.id === `run:${id}`)

    put('planned', { title: 'Later', status: 'planned', agent: 'scout', startedAt: now })
    expect(spanOf('planned')).toBeUndefined()

    const stopped = await start('stopped', 'session-1')
    const other = await start('other', 'session-2')
    expect(waveOf(stopped.waveId)).toMatchObject({ status: 'running', steps: [{ status: 'running' }] })
    put('stopped', { status: 'stopped' })
    expect(waveOf(stopped.waveId)).toMatchObject({ status: 'stopped', steps: [{ status: 'stopped', endedAt: expect.any(Number) as number }] })
    expect(spanOf('stopped')).toMatchObject({ status: 'stopped', endMs: waveOf(stopped.waveId)?.steps[0]?.endedAt, sessionId: 'session-1' })
    expect(waveOf(other.waveId)).toMatchObject({ status: 'running' })
    expect(coordinator.activeWaveForThread('session-1')).toBeUndefined()

    put('other', { status: 'done', result: { endedAt: now + 50, summary: 'Report written.', files: [] } })
    expect(waveOf(other.waveId)).toMatchObject({ status: 'done', steps: [{ status: 'done', endedAt: now + 50, resultSummary: 'Report written.' }] })
    expect(spanOf('other')).toMatchObject({ status: 'ok', endMs: now + 50 })

    // Waves an earlier process left open: one belongs to a finished run, one to nothing that can go on.
    const left = (waveId: string, sourceId: string) => {
      h.ctx.swarmHistory.recordCollabWave({
        ...waveOf(other.waveId)!, waveId, sourceId, threadId: sourceId, status: 'running', createdAt: now, updatedAt: now + 5,
        steps: waveOf(other.waveId)!.steps.map(({ endedAt: _endedAt, ...step }) => ({ ...step, status: 'running' as const })),
      })
    }
    left('left-done', 'old-task')
    left('left-open', 'lost-task')
    const run = { spaceId: h.space.id, sourceId: 'old-task', threadId: 'old-task', startedAt: now - 10 }
    coordinator.endInterruptedWaves(h.space.id, [
      { ...run, status: 'done', endedAt: now + 40 }, { ...run, status: 'stopped', startedAt: now - 20 },
    ])
    expect(waveOf('left-done')).toMatchObject({ status: 'done', updatedAt: now + 40, steps: [{ status: 'done', endedAt: now + 40 }] })
    expect(waveOf('left-open')).toMatchObject({ status: 'stopped', updatedAt: now + 5, steps: [{ status: 'stopped', endedAt: now + 5 }] })
  })

  it('downsamples 100,000+ historical spans into bounded LOD buckets and paginates in milliseconds', async () => {
    const ctx = new Context()
    extraCtxs.push(ctx)
    await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(swarmHistoryDomainSpec)
    const store = new SwarmHistoryStore(domain)

    const TOTAL = 100_000
    const baseMs = 1_700_000_000_000
    // Populate 100,000 spans across a 10-hour window using recordTeamEvent (in-memory index + batched write).
    for (let i = 0; i < TOTAL; i += 1) {
      store.recordTeamEvent({
        spaceId: 'space-scale',
        sessionId: 'ses-scale',
        type: 'team/span',
        data: {
          id: `sp-${i}`,
          agentId: `agent-${i % 8}`,
          agentName: `Agent ${i % 8}`,
          kind: 'worker',
          label: `Step ${i}`,
          startMs: baseMs + i * 360,
          endMs: baseMs + i * 360 + 180,
          tokenIn: 10,
          tokenOut: 5,
          status: i % 100 === 0 ? 'error' : 'ok',
          depth: 1,
        },
      })
    }

    const t0 = performance.now()
    const page = store.querySwarmTimeline({
      spaceId: 'space-scale',
      fromMs: baseMs,
      toMs: baseMs + TOTAL * 360,
      bucketMs: 360_000, // 100 buckets over 10 hours
      limit: 100,
    })
    const elapsedMs = performance.now() - t0

    expect(page.totalSpans).toBe(TOTAL)
    expect(page.earliestMs).toBe(baseMs)
    expect(page.spans).toHaveLength(100)
    expect(page.nextCursor).not.toBeNull()
    expect(page.buckets.length).toBeGreaterThanOrEqual(100)
    expect(page.buckets.length).toBeLessThanOrEqual(500)
    expect(page.buckets[0]).toMatchObject({
      activeAgents: 8,
      spanCount: 1000,
      tokenCount: 15_000,
      errorCount: 10,
    })
    // Must stay far below frame-freeze thresholds even on 100,000 spans.
    expect(elapsedMs).toBeLessThan(1500)
  })

  it('backfills all 5 legacy SQLite tables idempotently, ingests team/insight & harness runs, filters by sessionId/teamId, and paginates >650 handoffs without truncation', async () => {
    const ctx = new Context()
    extraCtxs.push(ctx)
    await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(swarmHistoryDomainSpec)
    const store = new SwarmHistoryStore(domain)

    // 1. Mock SQLite database carrying all 5 historical tables.
    const fakeTables: Readonly<Record<string, readonly { readonly key: string; readonly value: string }[]>> = {
      u_session_projcache_sessions: [{
        key: 'ses-legacy-team',
        value: JSON.stringify({
          identity: { cwd: '/home/.orsus/workspaces/space-hist', createdAt: '2026-01-02T00:00:00.000Z' },
          rows: {
            agentTeam: {
              value: {
                teamId: 'team-alpha',
                waves: [{ id: 'w-hist', label: 'Legacy Wave', status: 'completed', startedAt: 1000, endedAt: 2000 }],
                spans: [{ id: 'sp-hist', agentId: 'a1', agentName: 'Alpha', kind: 'worker', label: 'Scan', startMs: 1100, endMs: 1800, tokenIn: 50, tokenOut: 30, status: 'ok', depth: 1 }],
                insights: [{ id: 'ins-1', key: 'k1', kind: 'fact', summary: 'Found bottleneck', authorAgent: 'Alpha', timestamp: 1500 }],
              },
            },
            subagents: {
              value: [{ id: 'sub-1', name: 'SubWorker', status: 'completed', startedAt: 1200, endedAt: 1600 }],
            },
          },
        }),
      }],
      u_workspace_comms_session: [{
        key: 'ws-1',
        value: JSON.stringify({ id: 'ws-1', spaceId: 'space-hist', title: 'Work Session 1', agent: 'scout', sessionId: 'ses-work-1', created: 2000, closedAt: 3000 }),
      }],
      u_chat_message_message: [{
        key: 'msg-1',
        value: JSON.stringify({
          id: 'msg-1',
          channelId: 'ch-1',
          author: { kind: 'agent', resident: 'scout' },
          content: 'Completed analysis',
          createdAt: 3500,
          runs: [{ resident: 'scout', sessionId: 'ses-work-1', via: 'direct' }],
        }),
      }],
      u_bus_envelope_envelope: [{
        key: 'env-1',
        value: JSON.stringify({
          id: 'env-1',
          threadId: 'th-1',
          from: { kind: 'agent', resident: 'scout' },
          to: { kind: 'agent', resident: 'maker' },
          act: 'handoff',
          content: 'Take over build',
          refs: [],
          hop: 1,
          budgetRef: 'b1',
          createdAt: 4000,
          delivery: { receipts: [], charges: [{ sessionId: 's', turn: 1, step: 1, tokens: 42 }] },
        }),
      }],
      u_workspace_work_run: [{
        key: 'run-1',
        value: JSON.stringify({ id: 'run-1', spaceId: 'space-hist', agent: 'maker', title: 'CI Run', status: 'done', startedAt: 5000, rev: 1 }),
      }],
    }
    const mockDb = {
      prepare(sql: string) {
        return {
          all() {
            if (sql.includes('sqlite_master')) {
              return Object.keys(fakeTables).map(name => ({ name }))
            }
            const match = /FROM "([^"]+)"/u.exec(sql)
            return match?.[1] === undefined ? [] : (fakeTables[match[1]] ?? [])
          },
        }
      },
    }

    const firstPass = store.backfillFromSqliteDatabase(mockDb, {
      resolveSpaceId: () => 'space-hist',
      resolveName: id => `Name(${id})`,
    })
    expect(firstPass.wavesAdded).toBe(1)
    expect(firstPass.spansAdded).toBeGreaterThanOrEqual(7) // sp-hist, ins-1, sub-1, ws-1, chat-run, bus, work-run
    expect(firstPass.handoffsAdded).toBe(1)

    // Repeated startup backfill is strictly idempotent (zero duplicates added).
    const secondPass = store.backfillFromSqliteDatabase(mockDb, { resolveSpaceId: () => 'space-hist' })
    expect(secondPass).toEqual({ wavesAdded: 0, spansAdded: 0, handoffsAdded: 0, transitionsAdded: 0, tasksAdded: 0 })

    // 2. Persist HarnessScheduler run (including fan-out wave) and team/insight event.
    store.recordHarnessRun('space-hist', {
      runId: 'hrun-1',
      fanOutId: 'fan-1',
      harnessId: 'codex',
      label: 'Benchmark PR',
      status: 'completed',
      createdAt: 6000,
      startedAt: 6100,
      endedAt: 6900,
      sessionId: 'ses-harness-1',
      teamId: 'team-beta',
      telemetry: { inputTokens: 100, outputTokens: 50, durationMs: 800 },
    })
    store.recordTeamEvent({
      spaceId: 'space-hist',
      sessionId: 'ses-legacy-team',
      teamId: 'team-alpha',
      type: 'team/insight',
      data: { teamId: 'team-alpha', insight: { id: 'ins-2', kind: 'decision', summary: 'Use binary search', authorAgent: 'Lead', timestamp: 7000 } },
    })

    // 3. Filter querySwarmTimeline by sessionId and teamId.
    const alphaOnly = store.querySwarmTimeline({ spaceId: 'space-hist', teamId: 'team-alpha' })
    expect(alphaOnly.spans.some(s => s.kind === 'insight' && s.label.includes('Use binary search'))).toBe(true)
    expect(alphaOnly.spans.every(s => s.teamId === 'team-alpha')).toBe(true)

    const harnessOnly = store.querySwarmTimeline({ spaceId: 'space-hist', sessionId: 'ses-harness-1' })
    expect(harnessOnly.spans).toHaveLength(1)
    expect(harnessOnly.spans[0]?.source).toBe('harness')
    expect(harnessOnly.waves).toHaveLength(1)
    const nobody = store.querySwarmTimeline({ spaceId: 'space-hist', sessionId: 'ses-unknown' })
    expect([nobody.spans, nobody.waves, nobody.handoffs]).toEqual([[], [], []])

    // 4. Cross-table pagination cursor bug regression: 5 spans + 650 handoffs with limit=200 must walk all 650 handoffs!
    for (let i = 0; i < 650; i += 1) {
      store.recordTeamEvent({
        spaceId: 'space-cursor',
        sessionId: 'ses-cur',
        type: 'team/handoff',
        data: { id: `ho-${i}`, fromAgent: 'lead', toAgent: 'worker', timestamp: 10_000 + i, packet: { objective: `Task ${i}` } },
      })
    }
    for (let i = 0; i < 5; i += 1) {
      store.recordTeamEvent({
        spaceId: 'space-cursor',
        sessionId: 'ses-cur',
        type: 'team/span',
        data: { id: `sp-${i}`, agentId: 'w', agentName: 'Worker', kind: 'worker', label: `Span ${i}`, startMs: 10_000 + i, endMs: 10_050 + i, tokenIn: 1, tokenOut: 1, status: 'ok', depth: 0 },
      })
    }
    const seenHandoffs = new Set<string>()
    const seenSpans = new Set<string>()
    let cursor: string | undefined
    for (let pages = 0; pages < 10; pages += 1) {
      const page = store.querySwarmTimeline({ spaceId: 'space-cursor', limit: 200, cursor })
      for (const ho of page.handoffs) {
        expect(seenHandoffs.has(ho.id)).toBe(false)
        seenHandoffs.add(ho.id)
      }
      for (const sp of page.spans) {
        expect(seenSpans.has(sp.id)).toBe(false)
        seenSpans.add(sp.id)
      }
      if (page.nextCursor === null) break
      cursor = page.nextCursor
    }
    expect(seenSpans.size).toBe(5)
    expect(seenHandoffs.size).toBe(650)

    await store.close()
  })
})
