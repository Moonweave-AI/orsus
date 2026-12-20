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
} from '../src/index.ts'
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

    await store1.close()

    // Reopen over the exact same storage backend -> everything survives intact!
    const domain2 = await ctx.storageDomain.open(swarmHistoryDomainSpec)
    const store2 = new SwarmHistoryStore(domain2)

    expect(store2.listCollabWaves('space-a')).toHaveLength(210)
    expect(store2.listCollabWaves('space-b')).toHaveLength(1)
    expect(store2.persistedWaveCount('space-a')).toBe(211) // 210 collab + 1 team wave

    const resA = store2.querySwarmTimeline({ spaceId: 'space-a', limit: 50 })
    expect(resA.totalWaves).toBe(211)
    expect(resA.totalSpans).toBe(210 * 2 + 1)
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
    expect(collectedSpanIds.size).toBe(210 * 2 + 1)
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
