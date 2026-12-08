/**
 * Comprehensive tests for Capability 4 proactive heartbeat runtime:
 * - Multi-source ProactiveEventBus (messages, heartbeats, crons, hooks, webhooks)
 * - Ephemeral HeartbeatCycleScratchpad isolation
 * - Silent Suppression Protocol (`HEARTBEAT_OK`, `NO_REPLY`, `nothing-to-report`)
 * - Consecutive-failure & notification burst circuit breaker + exponential backoff + manual reset
 * - Zero-config personal proactive mode & default built-in agenda providers
 * - Cold-start read-only HeartbeatDreamer checkpoint persistence & Parent synthesizeIcebreaker
 * - Interruptible async multi-task isolation (`BackgroundTaskCoordinator`)
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session'
import {
  BackgroundTaskCoordinator,
  CircuitBreakerRegistry,
  computeCircuitBackoffMs,
  createDefaultAgendaProviders,
  HeartbeatCycleScratchpad,
  HeartbeatDreamer,
  HeartbeatError,
  isSilentHeartbeatReply,
  normalizeSilentReply,
  PERSONAL_AGENT_ID,
  ProactiveEventBus,
} from '../src/index.ts'
import { createRig, START } from './harness.ts'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('silent suppression protocol', () => {
  it('recognizes HEARTBEAT_OK, NO_REPLY, and nothing-to-report across case and markdown formatting', () => {
    for (const token of [
      'HEARTBEAT_OK',
      'heartbeat_ok',
      '  **HEARTBEAT_OK**  ',
      '`NO_REPLY`',
      '> no_reply.',
      'nothing-to-report',
      '  Nothing-To-Report!  ',
      '```text\nHEARTBEAT_OK\n```',
      '',
      '   \n\t  ',
    ]) {
      expect(isSilentHeartbeatReply(token), `token=${JSON.stringify(token)}`).toBe(true)
    }
    expect(normalizeSilentReply('  **HEARTBEAT_OK.** ')).toBe('heartbeat_ok')
  })

  it('never suppresses substantive model replies', () => {
    expect(isSilentHeartbeatReply('CI build failed on main branch')).toBe(false)
    expect(isSilentHeartbeatReply('HEARTBEAT_OK — actually one urgent task failed')).toBe(false)
    expect(isSilentHeartbeatReply('2 unread approvals require your decision')).toBe(false)
  })
})

describe('multi-source proactive event bus', () => {
  it('enqueues messages, heartbeats, crons, hooks, and webhooks in priority order with deduplication', async () => {
    const clock = createFakeClock(START)
    const changes = vi.fn()
    const bus = new ProactiveEventBus({
      clock,
      maxHistory: 50,
      dedupeWindowMs: 60_000,
      onChange: changes,
    })

    const e1 = await bus.enqueueEvent({
      source: 'heartbeat', sourceName: 'scheduler', kind: 'routine', summary: 'Check workspace', priority: 'low',
    })
    const e2 = await bus.enqueueEvent({
      source: 'webhook', sourceName: 'github', kind: 'ci.failed', summary: 'Build red', priority: 'urgent', dedupeKey: 'ci:42',
    })
    const e2Dup = await bus.enqueueEvent({
      source: 'webhook', sourceName: 'github', kind: 'ci.failed', summary: 'Build red', priority: 'urgent', dedupeKey: 'ci:42',
    })
    const e3 = await bus.enqueueEvent({
      source: 'cron', sourceName: 'daily', kind: 'digest', summary: 'Daily digest', priority: 'normal',
    })
    const e4 = await bus.enqueueEvent({
      source: 'hook', sourceName: 'git', kind: 'git.push', summary: 'Branch updated', priority: 'high',
    })
    const e5 = await bus.enqueueEvent({
      source: 'message', sourceName: 'telegram', kind: 'dm', summary: 'New message', priority: 'high',
    })

    expect(e2Dup.status).toBe('suppressed')
    expect(e2Dup.reason).toBe('duplicate')
    expect(changes).toHaveBeenCalled()

    const queued = bus.peekQueued()
    expect(queued[0]?.id).toBe(e2.id)
    expect(queued.map(item => `${item.source}:${item.kind}`)).toEqual(
      expect.arrayContaining(['webhook:ci.failed', 'cron:digest', 'hook:git.push', 'message:dm']),
    )

    const webhooks = bus.listRecentEvents({ source: 'webhook', status: 'queued' })
    expect(webhooks).toHaveLength(1)
    expect(webhooks[0]?.id).toBe(e2.id)
    expect(bus.listRecentEvents({ limit: 10 }).map(item => item.source)).toEqual(
      expect.arrayContaining(['heartbeat', 'webhook', 'cron', 'hook', 'message']),
    )
    expect(e1.source).toBe('heartbeat')
    expect(e3.source).toBe('cron')
    expect(e4.source).toBe('hook')
    expect(e5.source).toBe('message')
    bus.dispose()
  })

  it('starts registered event sources and stops them cleanly on disposal', async () => {
    const clock = createFakeClock(START)
    const bus = new ProactiveEventBus({ clock, maxHistory: 50, dedupeWindowMs: 60_000 })
    const stopped = vi.fn()
    let push!: (summary: string) => void
    const dispose = bus.registerEventSource({
      name: 'custom-hook',
      kind: 'hook',
      start: (emit) => {
        push = (summary) => {
          void emit({ source: 'hook', sourceName: 'custom-hook', kind: 'fs.change', summary })
        }
        return stopped
      },
    })
    push('README edited')
    await vi.waitFor(() => { expect(bus.listRecentEvents({ source: 'hook' })).toHaveLength(1) })
    dispose()
    dispose()
    expect(stopped).toHaveBeenCalledOnce()
    bus.dispose()
  })
})

describe('ephemeral heartbeat scratchpad and zero-config personal mode', () => {
  it('runs personal proactive cycles inside isolated ephemeral scratchpads and folds silent replies', async () => {
    const rig = await createRig()
    const defaults = createDefaultAgendaProviders({
      peekQueuedEvents: () => [],
      listCircuitBreakers: () => rig.service.listCircuitBreakers(),
      listUnconsumedDreamNotes: () => rig.service.listDreamNotes({ includeConsumed: false }),
      listAsyncTasks: () => rig.service.listAsyncTasks(),
    })
    const disposers = defaults.map(entry => rig.service.registerAgenda(entry.agendaClass, entry.provider))

    const idleCycle = await rig.service.runPersonalCycle()
    expect(idleCycle.outcome).toBe('nothing-to-report')
    expect(idleCycle.reason).toBe('empty-agenda')
    expect(idleCycle.scratchpad.closed).toBe(true)
    expect(idleCycle.scratchpad.closedAt).toBeDefined()
    expect(rig.service.activeScratchpads()).toHaveLength(0)
    expect(rig.service.lastScratchpad(PERSONAL_AGENT_ID)?.id).toBe(idleCycle.scratchpad.id)

    rig.service.registerAgenda('check', {
      name: 'workspace-check',
      collect: () => [{ kind: 'check', summary: '2 pending items', ref: 'inbox:pending' }],
    })
    await rig.clock.advance(1_000)
    const silentCycle = await rig.service.runPersonalCycle(undefined, () => '  **HEARTBEAT_OK**  ')
    expect(silentCycle.outcome).toBe('nothing-to-report')
    expect(silentCycle.reason).toBe('model-acknowledged')
    expect(silentCycle.scratchpad.entries.some(entry => entry.kind === 'model-reply')).toBe(true)

    await rig.clock.advance(1_000)
    const reportedCycle = await rig.service.runPersonalCycle(undefined, () => 'CI failed on PR #42')
    expect(reportedCycle.outcome).toBe('reported')
    expect(reportedCycle.reason).toBe('personal-cycle-reported')

    const allTicks = rig.service.allTicks({ limit: 10 })
    expect(allTicks).toHaveLength(3)
    expect(allTicks[0]?.state).toBe('reported')
    expect(allTicks[1]?.state).toBe('nothing-to-report')
    expect(allTicks[2]?.state).toBe('nothing-to-report')

    for (const dispose of disposers) dispose()
    const direct = new HeartbeatCycleScratchpad('c1', idleCycle.tickId, PERSONAL_AGENT_ID, 100)
    direct.append('observation', 'Local observation only', 120)
    expect(direct.close('nothing-to-report', 150).entries).toHaveLength(1)
  })
})

describe('circuit breaker and exponential backoff', () => {
  it('trips on consecutive failures with capped exponential backoff and resets cleanly', () => {
    let nowMs = 10_000
    const registry = new CircuitBreakerRegistry({
      failureThreshold: 2,
      baseBackoffMs: 1_000,
      maxBackoffMs: 8_000,
      burstLimit: 3,
      burstWindowMs: 60_000,
    })

    expect(computeCircuitBackoffMs(1, 1_000, 8_000)).toBe(1_000)
    expect(computeCircuitBackoffMs(3, 1_000, 8_000)).toBe(4_000)
    expect(computeCircuitBackoffMs(6, 1_000, 8_000)).toBe(8_000)

    registry.recordFailure('agent:a', nowMs)
    expect(registry.evaluate('agent:a', nowMs).open).toBe(false)

    const open1 = registry.recordFailure('agent:a', nowMs)
    expect(open1.state).toBe('open')
    expect(open1.backoffMs).toBe(1_000)
    expect(registry.evaluate('agent:a', nowMs).open).toBe(true)

    nowMs += 1_000
    expect(registry.evaluate('agent:a', nowMs).open).toBe(false)
    const open2 = registry.recordFailure('agent:a', nowMs)
    expect(open2.backoffMs).toBe(2_000)

    const reset = registry.reset('agent:a', nowMs)
    expect(reset.state).toBe('closed')
    expect(reset.consecutiveFailures).toBe(0)
    expect(registry.evaluate('agent:a', nowMs).open).toBe(false)

    registry.recordNotification('agent:spam', nowMs)
    registry.recordNotification('agent:spam', nowMs)
    registry.recordNotification('agent:spam', nowMs)
    const burst = registry.recordNotification('agent:spam', nowMs)
    expect(burst.state).toBe('open')
    expect(burst.reason).toBe('notification-burst')
  })
})

describe('cold-start dreamer and parent synthesis hook', () => {
  it('explores workspace read-only, persists versioned checkpoint notes, and synthesizes an icebreaker card', async () => {
    const workspaceRoot = await makeTempDir('orsus-dream-ws-')
    const notesDir = await makeTempDir('orsus-dream-notes-')
    await writeFile(join(workspaceRoot, 'package.json'), JSON.stringify({ name: 'demo-app', version: '1.0.0' }), 'utf8')
    await writeFile(join(workspaceRoot, 'README.md'), '# Demo Workspace\nDetails here.\n', 'utf8')

    const clock = createFakeClock(START)
    const dreamer = new HeartbeatDreamer({
      clock,
      notesDir,
      workspaceRoots: [workspaceRoot],
    })

    const disposeProvider = dreamer.registerContextProvider({
      name: 'inbox-peek',
      inspect: () => [{ source: 'inbox', finding: '1 open approval awaits review' }],
    })

    const note1 = await dreamer.runDreamCycle({ topic: 'cold-start' })
    expect(note1).toBeDefined()
    expect(note1?.revision).toBe(1)
    expect(note1?.findings.some(line => line.includes('demo-app'))).toBe(true)
    expect(note1?.findings.some(line => line.includes('1 open approval'))).toBe(true)
    expect(dreamer.getDreamStatus().unconsumedNotes).toBe(1)

    const blocked = await dreamer.synthesizeIcebreaker({ isOpportuneMoment: () => false })
    expect(blocked).toBeUndefined()
    expect(dreamer.getDreamStatus().unconsumedNotes).toBe(1)

    const card = await dreamer.synthesizeIcebreaker({
      isOpportuneMoment: () => true,
      thoughts: [{ id: 'th-1', topic: 'ci', summary: 'Tests on feature branch have 1 flake', effectiveScore: 0.85 }],
    })
    expect(card).toBeDefined()
    expect(card?.sourceNoteIds).toEqual([note1?.id])
    expect(card?.highlights.some(item => item.includes('flake'))).toBe(true)
    expect(dreamer.getDreamStatus().unconsumedNotes).toBe(0)
    expect(dreamer.getLatestIcebreaker()?.id).toBe(card?.id)

    await clock.advance(1_000)
    const note2 = await dreamer.runDreamCycle({
      topic: 'follow-up',
      extraFindings: [{ source: 'docs', finding: 'Docs updated' }],
    })
    expect(note2?.revision).toBe(2)
    expect(dreamer.listDreamNotes({ includeConsumed: true })).toHaveLength(2)
    disposeProvider()
  })

  it('suppresses raw cold-start and mechanical Workspace tasks debug fallbacks without LLM synthesis or actionable thoughts', async () => {
    const notesDir = await makeTempDir('orsus-dream-filter-')
    await writeFile(
      join(notesDir, '0001-dream-legacy.md'),
      '---\nid: legacy-1\nrevision: 1\ncreatedAt: 1000\nupdatedAt: 1000\ntopic: "cold-start"\nconsumed: false\nsources: []\n---\n\n# cold-start\n\nWorkspace tasks (6): T-1 · Workspace goals (1): test\n\n## Findings\n- Workspace tasks (6): T-1\n',
      'utf8',
    )
    const clock = createFakeClock(START)
    const dreamer = new HeartbeatDreamer({ clock, notesDir })
    // Legacy persisted cold-start debug note is ignored on load.
    expect(dreamer.listDreamNotes({ includeConsumed: true })).toHaveLength(0)

    // Raw mechanical inventory findings do not produce a note.
    const mechanical = await dreamer.runDreamCycle({
      topic: 'cold-start',
      extraFindings: [
        { source: 'workspace', finding: 'Workspace tasks (6): T-1, T-2' },
        { source: 'workspace', finding: 'Workspace goals (1): Ship S2' },
      ],
    })
    expect(mechanical).toBeUndefined()

    // Without an LLM synthesizer or actionable thoughts, synthesizeIcebreaker emits no mechanical fallback card.
    const note = await dreamer.runDreamCycle({
      topic: 'cold-start',
      extraFindings: [{ source: 'readme', finding: 'README heading: Cantilune' }],
    })
    expect(note).toBeDefined()
    expect(note?.topic).not.toBe('cold-start')
    const card = await dreamer.synthesizeIcebreaker({ isOpportuneMoment: () => true })
    expect(card).toBeUndefined()
  })
})

describe('interruptible async multi-task isolation', () => {
  it('isolates sub-sessions, enforces revision-guarded checkpoints, and pauses/resumes around user activity', () => {
    const clock = createFakeClock(START)
    const coordinator = new BackgroundTaskCoordinator(clock)
    const resident = ResidentId('scout')

    const task = coordinator.startAsyncTask({
      residentId: resident,
      title: 'Audit dependencies',
      scopeKey: 'repo:main',
      initialCheckpoint: { summary: 'Started scanning lockfile' },
      autoResumeOnIdle: true,
    })
    expect(task.state).toBe('running')
    expect(task.revision).toBe(1)
    expect(task.sessionId).not.toBe(SessionId('primary-chat'))

    const cp2 = coordinator.checkpointTask(task.id, {
      expectedRevision: 1,
      summary: 'Scanned 40 of 80 packages',
      data: { scanned: 40 },
      artifacts: [{ id: 'art-1', label: 'audit.md', kind: 'file', path: '/tmp/audit.md' }],
    })
    expect(cp2.revision).toBe(2)

    expect(() => coordinator.checkpointTask(task.id, {
      expectedRevision: 1,
      summary: 'Stale write',
    })).toThrow(HeartbeatError)

    const interrupted = coordinator.interruptForUserActivity({
      sessionId: SessionId('primary-chat'),
      residentId: resident,
    })
    expect(interrupted).toHaveLength(1)
    expect(interrupted[0]?.state).toBe('paused')
    expect(interrupted[0]?.pausedReason).toBe('user-activity')
    expect(interrupted[0]?.latestCheckpoint?.revision).toBe(2)

    const steered = coordinator.steerTask(task.id, 'Focus only on production dependencies')
    expect(steered.steeringNote).toBe('Focus only on production dependencies')

    const resumed = coordinator.resumeIdleTasks()
    expect(resumed).toHaveLength(1)
    expect(resumed[0]?.state).toBe('running')

    const completed = coordinator.completeTask(task.id, 'Completed dependency audit')
    expect(completed.state).toBe('completed')
    expect(completed.artifacts).toHaveLength(1)
  })

  it('tracks real subagent session lifecycle events, supports LLM icebreaker synthesis + delivery, and auto-schedules cold-start Dreamer', async () => {
    const workspaceRoot = await makeTempDir('orsus-auto-dream-ws-')
    const notesDir = await makeTempDir('orsus-auto-dream-notes-')
    await writeFile(join(workspaceRoot, 'package.json'), JSON.stringify({ name: 'cold-start-demo' }), 'utf8')

    const delivered: unknown[] = []
    const rig = await createRig({
      service: {
        dreamerNotesDir: notesDir,
        dreamerWorkspaceRoots: [workspaceRoot],
        dreamerAutoEnabled: true,
        dreamerInitialDelayMs: 500,
        dreamerIntervalMinutes: 10,
        dreamerLlmSynthesizer: async ({ notes }) => ({
          title: 'Cold-Start Summary',
          summary: `Discovered ${notes.length} note for cold-start-demo`,
        }),
        onDeliverIcebreaker: (card) => { delivered.push(card) },
        isOpportuneForDelivery: () => true,
      },
    })

    await rig.clock.advance(600)
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(1)
    })
    expect(rig.service.getLatestIcebreaker()).toMatchObject({
      title: 'Cold-Start Summary',
      summary: 'Discovered 1 note for cold-start-demo',
    })

    const subSession = { id: SessionId('subagent:audit-1'), append: vi.fn() } as never
    rig.service.observe(subSession, {
      type: 'user/message',
      seq: 1,
      data: { source: { kind: 'duty-trigger' }, content: [{ type: 'text', text: 'Audit workspace dependencies' }] },
    } as never)
    expect(rig.service.listAsyncTasks({ state: 'running' })).toHaveLength(1)

    rig.service.observe(subSession, {
      type: 'assistant/message',
      seq: 2,
      data: { message: { content: [{ type: 'text', text: 'Checked 24 workspace packages' }] } },
    } as never)
    expect(rig.service.listAsyncTasks()[0]?.latestCheckpoint?.summary).toContain('Checked 24 workspace packages')

    const paused = rig.service.reportUserActivity({ global: true, note: 'user-activity' })
    expect(paused).toHaveLength(1)
    expect(paused[0]?.state).toBe('paused')

    const resumed = rig.service.resumeIdleTasks()
    expect(resumed).toHaveLength(1)

    rig.service.observe(subSession, {
      type: 'turn/end',
      seq: 3,
      data: { reason: { kind: 'completed' } },
    } as never)
    expect(rig.service.listAsyncTasks({ state: 'completed' })).toHaveLength(1)
    rig.service.dispose()
  })
})
