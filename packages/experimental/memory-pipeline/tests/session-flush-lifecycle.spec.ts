/**
 * Fake-clock unit tests for MM-2 Session close and idle retain flush lifecycle:
 * validated config fields, idle flush window, timer reset on new activity, Session close flush,
 * per-Session in-flight deduplication + trailing coalescing, non-blocking error/deadline containment
 * into `EngineDoctorReport.retainFlush`, and clean timer/teardown quiescence on dispose.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ResidentId, type EngineFlushSessionResult, type MemoryScope } from '@moonweaveai/orsus-experimental-memory'
import { SessionId, SessionStore } from '@moonweaveai/orsus-session'
import { resolvePipelineConfig } from '../src/config.ts'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import {
  SessionFlushLifecycleController,
  type RetainFlushTimerHandle,
  type RetainFlushTimerHost,
} from '../src/session-flush-lifecycle.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const activeContexts = new Set<Context>()

afterEach(async () => {
  for (const ctx of [...activeContexts].reverse()) await ctx.fiber.dispose()
  activeContexts.clear()
})

interface ScheduledTimer {
  readonly id: number
  readonly runAt: number
  readonly callback: () => void
  cancelled: boolean
}

/** Deterministic fake timer host that advances virtual time explicitly without mutating global timers. */
class FakeFlushTimerHost implements RetainFlushTimerHost {
  private currentMs = Date.parse('2026-11-15T12:00:00.000Z')
  private nextId = 1
  private readonly timers = new Map<number, ScheduledTimer>()

  now(): number {
    return this.currentMs
  }

  pendingCount(): number {
    let count = 0
    for (const entry of this.timers.values()) {
      if (!entry.cancelled) count += 1
    }
    return count
  }

  setTimeout(callback: () => void, delayMs: number): RetainFlushTimerHandle {
    const id = this.nextId++
    this.timers.set(id, { id, runAt: this.currentMs + Math.max(0, delayMs), callback, cancelled: false })
    return id as never
  }

  clearTimeout(handle: RetainFlushTimerHandle): void {
    const id = Number(handle)
    const entry = this.timers.get(id)
    if (entry !== undefined) {
      entry.cancelled = true
      this.timers.delete(id)
    }
  }

  async advanceBy(ms: number): Promise<void> {
    const target = this.currentMs + ms
    for (;;) {
      let next: ScheduledTimer | undefined
      for (const entry of this.timers.values()) {
        if (entry.cancelled || entry.runAt > target) continue
        if (next === undefined || entry.runAt < next.runAt || (entry.runAt === next.runAt && entry.id < next.id)) {
          next = entry
        }
      }
      if (next === undefined) break
      this.currentMs = next.runAt
      this.timers.delete(next.id)
      next.callback()
      await flushMicrotasks()
    }
    this.currentMs = target
    await flushMicrotasks()
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

function emptyFlushResult(scope: MemoryScope, sessionId: string): EngineFlushSessionResult {
  return {
    scope,
    sessionId,
    memcellsCount: 1,
    addedFactsCount: 1,
    updatedFactsCount: 0,
    extendedFactsCount: 0,
    invalidatedFactsCount: 0,
    unresolvedTransitionCount: 0,
    sessionUnresolvedTransitionCount: 0,
    retainProjection: { status: 'complete' },
  }
}

async function createSessionContext() {
  const ctx = new Context()
  activeContexts.add(ctx)
  await ctx.plugin(SessionStore)
  return ctx
}

function openSession(ctx: Context, id: SessionId) {
  const session = ctx.sessions.prepare(id)
  const close = ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  return { session, close }
}

describe('MM-2 retain flush configuration validation', () => {
  it('validates retain.idle_flush_ms and retain.flush_deadline_ms with zero hardcoded magic bypasses', () => {
    const defaults = resolvePipelineConfig()
    expect(defaults.retain.idle_flush_ms).toBe(30_000)
    expect(defaults.retain.flush_deadline_ms).toBe(30_000)

    const disabled = resolvePipelineConfig({ retain: { idle_flush_ms: 0, flush_deadline_ms: 500 } })
    expect(disabled.retain.idle_flush_ms).toBe(0)
    expect(disabled.retain.flush_deadline_ms).toBe(500)

    expect(() => resolvePipelineConfig({ retain: { idle_flush_ms: -1 } })).toThrow('retain.idle_flush_ms must be an integer >= 0')
    expect(() => resolvePipelineConfig({ retain: { idle_flush_ms: 1.5 } })).toThrow('retain.idle_flush_ms must be an integer >= 0')
    expect(() => resolvePipelineConfig({ retain: { flush_deadline_ms: 99 } })).toThrow('retain.flush_deadline_ms must be an integer >= 100')
  })

  it('rejects invalid idleFlushMs / flushDeadlineMs passed to applyMemoryPipelineBridge', () => {
    const { pipeline } = createTestPipeline()
    const ctx = new Context()
    expect(() => { applyMemoryPipelineBridge(ctx, { pipeline, idleFlushMs: -5 }) }).toThrow('retain.idle_flush_ms')
    expect(() => { applyMemoryPipelineBridge(ctx, { pipeline, flushDeadlineMs: 50 }) }).toThrow('retain.flush_deadline_ms')
  })
})

describe('turns that an earlier process left unprocessed (fake clock)', () => {
  const scope: MemoryScope = { layer: 'space', id: 'home' }
  const setup = async (options: {
    readonly pending: () => Promise<readonly { readonly namespace: 'team:home'; readonly sessionId: string }[]>
    readonly outcome?: (sessionId: string) => EngineFlushSessionResult['derivationFailure']
    readonly limit?: number
  }) => {
    const ctx = await createSessionContext()
    const clock = new FakeFlushTimerHost()
    const flushed: string[] = []
    const listPendingSessions = vi.fn(options.pending)
    const reportWarning = vi.fn()
    const controller = new SessionFlushLifecycleController({
      idleFlushMs: 5_000, flushDeadlineMs: 2_000, retryMs: 60_000, maxTrackedSessions: 32,
      resumeSessionLimit: options.limit ?? 3, listPendingSessions,
      executeFlush: async (_resident, sessionId) => {
        flushed.push(sessionId)
        const derivationFailure = options.outcome?.(sessionId)
        return { ...emptyFlushResult(scope, sessionId), ...(derivationFailure === undefined ? {} : { derivationFailure }) }
      },
      listObservedNamespaces: () => [], namespaceToScope: () => scope, reportWarning, timerHost: clock,
    })
    controller.attach(ctx)
    return { ctx, clock, flushed, listPendingSessions, reportWarning, controller }
  }
  const sessions = (...ids: string[]) => async () => ids.map(sessionId => ({ namespace: 'team:home' as const, sessionId }))

  it('processes them in order after the idle delay, except in a session that is at work', async () => {
    const { ctx, clock, flushed, listPendingSessions, controller } = await setup({ pending: sessions('new', 'busy', 'old') })
    ctx.sessions.create(SessionId('busy')).append('turn/start', { turn: 1 })
    await clock.advanceBy(4_999)
    expect(listPendingSessions).not.toHaveBeenCalled()
    await clock.advanceBy(1)
    await vi.waitFor(() => { expect(flushed).toEqual(['new', 'old']) })
    expect(listPendingSessions.mock.calls).toEqual([[3]])
    await controller.dispose()
  })

  it('goes on after an answer that cannot be used, and stops when the model cannot be reached', async () => {
    const { clock, flushed, controller } = await setup({
      pending: sessions('unusable', 'unreachable', 'later'),
      outcome: id => id === 'later' ? undefined : { code: id === 'unusable' ? 'MODEL_OUTPUT_REJECTED' : 'MODEL_UNAVAILABLE', seqStart: 1, seqEnd: 1 },
    })
    await clock.advanceBy(5_000)
    await vi.waitFor(() => { expect(controller.getActiveFailures()).toHaveLength(2) })
    await flushMicrotasks()
    expect(flushed).toEqual(['unusable', 'unreachable'])
    await controller.dispose()
  })

  it('does nothing when switched off or stopped, and reports a list that cannot be read', async () => {
    const off = await setup({ pending: sessions('a'), limit: 0 })
    await off.clock.advanceBy(60_000)
    expect(off.listPendingSessions).not.toHaveBeenCalled()
    await off.controller.dispose()
    const stopped = await setup({ pending: sessions('a') })
    await stopped.controller.dispose()
    await stopped.clock.advanceBy(60_000)
    expect(stopped.listPendingSessions).not.toHaveBeenCalled()
    const unreadable = await setup({ pending: () => Promise.reject(new Error('disk error')) })
    await unreadable.clock.advanceBy(5_000)
    expect(unreadable.reportWarning).toHaveBeenCalledWith(expect.stringContaining('could not be listed'), expect.objectContaining({ message: 'disk error' }))
    expect(unreadable.flushed).toEqual([])
    await unreadable.controller.dispose()
  })
})

describe('MM-2 SessionFlushLifecycleController (fake clock)', () => {
  it('triggers idle flush after idleFlushMs following turn/end and resets timer on new activity', async () => {
    const ctx = await createSessionContext()
    const clock = new FakeFlushTimerHost()
    const flushed: { readonly resident: ResidentId; readonly sessionId: string; readonly scope: MemoryScope }[] = []
    const resident = ResidentId('alice')
    const scope: MemoryScope = { layer: 'agent', id: resident }

    const controller = new SessionFlushLifecycleController({
      idleFlushMs: 5_000,
      flushDeadlineMs: 2_000,
      retryMs: 1_000,
      maxTrackedSessions: 32,
      executeFlush: async (res, sid, sc) => {
        flushed.push({ resident: res, sessionId: sid, scope: sc })
        return emptyFlushResult(sc, sid)
      },
      resumeSessionLimit: 0,
      listPendingSessions: async () => [],
      listObservedNamespaces: () => [],
      namespaceToScope: () => scope,
      reportWarning: () => {},
      timerHost: clock,
    })
    controller.attach(ctx)

    const session = ctx.sessions.create(SessionId('sess-idle-1'))
    controller.noteSessionTarget(session.id, resident, scope)

    session.append('turn/start', { turn: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // 4999ms is before idle window -> must not flush yet.
    await clock.advanceBy(4_999)
    expect(flushed).toHaveLength(0)

    // New activity resets/cancels the idle timer!
    session.append('turn/start', { turn: 2 })
    await clock.advanceBy(5_000)
    expect(flushed).toHaveLength(0)

    // Complete turn 2 -> idle window starts fresh.
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await clock.advanceBy(4_999)
    expect(flushed).toHaveLength(0)

    await clock.advanceBy(1)
    expect(flushed).toEqual([{ resident, sessionId: 'sess-idle-1', scope }])
    expect(controller.getHealthComponent()).toMatchObject({ ready: true, degraded: false })

    await controller.dispose()
  })

  it('triggers immediate non-blocking flush on Session close and cancels any pending idle timer', async () => {
    const ctx = await createSessionContext()
    const clock = new FakeFlushTimerHost()
    const resident = ResidentId('alice')
    const scope: MemoryScope = { layer: 'agent', id: resident }
    let releaseFlush!: () => void
    const flushCalls: string[] = []

    const controller = new SessionFlushLifecycleController({
      idleFlushMs: 10_000,
      flushDeadlineMs: 5_000,
      retryMs: 1_000,
      maxTrackedSessions: 32,
      executeFlush: async (_res, sid, sc) => {
        flushCalls.push(sid)
        await new Promise<void>((resolve) => { releaseFlush = resolve })
        return emptyFlushResult(sc, sid)
      },
      resumeSessionLimit: 0,
      listPendingSessions: async () => [],
      listObservedNamespaces: () => [],
      namespaceToScope: () => scope,
      reportWarning: () => {},
      timerHost: clock,
    })
    controller.attach(ctx)

    const { session, close } = openSession(ctx, SessionId('sess-close-1'))
    controller.noteSessionTarget(session.id, resident, scope)
    session.append('turn/start', { turn: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(clock.pendingCount()).toBe(1)

    // Closing the Session must return synchronously (non-blocking) and kick off flush immediately.
    close()
    await flushMicrotasks()
    expect(flushCalls).toEqual(['sess-close-1'])

    // Advancing past the original idle window must NOT schedule a second flush.
    await clock.advanceBy(2_000)
    expect(flushCalls).toEqual(['sess-close-1'])

    releaseFlush()
    await controller.waitForIdle()
    expect(flushCalls).toEqual(['sess-close-1'])
    expect(clock.pendingCount()).toBe(0)

    await controller.dispose()
  })

  it('deduplicates concurrent flushes per Session and runs one trailing flush if new observations arrive mid-flush', async () => {
    const ctx = await createSessionContext()
    const clock = new FakeFlushTimerHost()
    const resident = ResidentId('alice')
    const scope: MemoryScope = { layer: 'agent', id: resident }
    const gates: (() => void)[] = []

    const controller = new SessionFlushLifecycleController({
      idleFlushMs: 1_000,
      flushDeadlineMs: 5_000,
      retryMs: 1_000,
      maxTrackedSessions: 32,
      executeFlush: async (_res, sid, sc) => {
        await new Promise<void>((resolve) => { gates.push(resolve) })
        return emptyFlushResult(sc, sid)
      },
      resumeSessionLimit: 0,
      listPendingSessions: async () => [],
      listObservedNamespaces: () => [],
      namespaceToScope: () => scope,
      reportWarning: () => {},
      timerHost: clock,
    })
    controller.attach(ctx)

    const { session, close } = openSession(ctx, SessionId('sess-dedup-1'))
    controller.noteSessionTarget(session.id, resident, scope)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await clock.advanceBy(1_000)
    expect(gates).toHaveLength(1)

    // Closing while idle flush is in-flight deduplicates without launching a duplicate concurrent flush.
    close()
    await flushMicrotasks()
    expect(gates).toHaveLength(1)

    // New observations arriving while in-flight coalesce into exactly one trailing flush.
    controller.noteSessionTarget(session.id, resident, scope, true)
    controller.noteSessionTarget(session.id, resident, scope, true)
    expect(gates).toHaveLength(1)

    gates[0]?.()
    await flushMicrotasks()
    expect(gates).toHaveLength(2)

    gates[1]?.()
    await controller.waitForIdle()
    expect(gates).toHaveLength(2)

    await controller.dispose()
  })

  function retrying(flush: () => EngineFlushSessionResult | Promise<EngineFlushSessionResult>) {
    const clock = new FakeFlushTimerHost()
    const flushedAt: number[] = []
    const start = clock.now()
    const scope: MemoryScope = { layer: 'agent', id: ResidentId('alice') }
    const controller = new SessionFlushLifecycleController({
      idleFlushMs: 1_000,
      flushDeadlineMs: 500,
      retryMs: 2_000,
      maxTrackedSessions: 32,
      executeFlush: async () => {
        flushedAt.push(clock.now() - start)
        return flush()
      },
      resumeSessionLimit: 0,
      listPendingSessions: async () => [],
      listObservedNamespaces: () => [],
      namespaceToScope: () => scope,
      reportWarning: () => {},
      timerHost: clock,
    })
    const saved = emptyFlushResult(scope, 'chat')
    const unavailable: EngineFlushSessionResult = {
      ...saved, derivationFailure: { code: 'MODEL_UNAVAILABLE', seqStart: 1, seqEnd: 1 },
    }
    const speak = () => { controller.noteSessionTarget('chat', ResidentId('alice'), scope, true) }
    return { clock, controller, flushedAt, saved, unavailable, speak }
  }

  it('repeats a flush the model could not serve, waiting twice as long after each failure, until it succeeds', async () => {
    let online = false
    const f = retrying(() => online ? f.saved : f.unavailable)
    f.speak()
    await f.clock.advanceBy(1_000 + 2_000 + 4_000)
    expect(f.flushedAt).toEqual([1_000, 3_000, 7_000])
    expect(f.controller.getHealthComponent().degraded).toBe(true)
    online = true
    await f.clock.advanceBy(8_000)
    expect(f.flushedAt).toEqual([1_000, 3_000, 7_000, 15_000])
    expect(f.controller.getHealthComponent().degraded).toBe(false)
    expect(f.clock.pendingCount()).toBe(0)
    online = false
    f.speak()
    await f.clock.advanceBy(1_000 + 2_000)
    expect(f.flushedAt.slice(4)).toEqual([16_000, 18_000])
    await f.controller.dispose()
    expect(f.clock.pendingCount()).toBe(0)
  })

  it('does not repeat a flush without a configured model', async () => {
    const f = retrying(() => ({ ...f.saved, derivationFailure: { code: 'LLM_NOT_CONFIGURED', seqStart: 1, seqEnd: 1 } }))
    f.speak()
    await f.clock.advanceBy(60_000)
    expect(f.flushedAt).toEqual([1_000])
  })

  it('stops the repetition when a manual flush succeeds', async () => {
    const f = retrying(() => f.unavailable)
    f.speak()
    await f.clock.advanceBy(1_000)
    f.controller.recordManualFlushOutcome({ layer: 'agent', id: ResidentId('alice') }, 'chat', f.saved)
    await f.clock.advanceBy(60_000)
    expect(f.flushedAt).toEqual([1_000])
  })

  it('leaves the repetition to the end of a turn that is active when it is due', async () => {
    const ctx = await createSessionContext()
    const f = retrying(() => f.unavailable)
    f.controller.attach(ctx)
    const { session } = openSession(ctx, SessionId('chat'))
    f.speak()
    await f.clock.advanceBy(1_000)
    session.append('turn/start', { turn: 1 })
    await f.clock.advanceBy(10_000)
    expect(f.flushedAt).toEqual([1_000])
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await f.clock.advanceBy(1_000)
    expect(f.flushedAt).toEqual([1_000, 12_000])
    await f.controller.dispose()
  })

  it('takes over the result of a flush that outlasts its wait budget', async () => {
    let finish: (result: EngineFlushSessionResult) => void = () => {}
    const f = retrying(() => new Promise((resolve) => { finish = resolve }))
    f.speak()
    await f.clock.advanceBy(1_500)
    expect(f.controller.getHealthComponent().detail).toContain('timed out')
    finish(f.unavailable)
    await f.clock.advanceBy(0)
    await f.clock.advanceBy(2_000)
    expect(f.flushedAt).toEqual([1_000, 3_500])
    finish(f.saved)
    await f.clock.advanceBy(0)
    expect(f.controller.getHealthComponent().degraded).toBe(false)
  })

  it('keeps the timeout report when the late flush fails', async () => {
    let fail: (reason: Error) => void = () => {}
    const f = retrying(() => new Promise((_resolve, reject) => { fail = reject }))
    f.speak()
    await f.clock.advanceBy(1_500)
    fail(new Error('connection lost'))
    await f.clock.advanceBy(10_000)
    expect(f.controller.getHealthComponent().detail).toContain('timed out')
    expect(f.flushedAt).toEqual([1_000])
  })

  it('schedules no attempt for a result that arrives after disposal', async () => {
    let finish: (result: EngineFlushSessionResult) => void = () => {}
    const f = retrying(() => new Promise((resolve) => { finish = resolve }))
    f.speak()
    await f.clock.advanceBy(1_500)
    await f.controller.dispose()
    finish(f.unavailable)
    await f.clock.advanceBy(10_000)
    expect(f.flushedAt).toEqual([1_000])
  })

  it('contains flush errors and deadline timeouts into doctor health diagnostics and clears on recovery', async () => {
    const ctx = await createSessionContext()
    const clock = new FakeFlushTimerHost()
    const { pipeline } = createTestPipeline()
    const resident = ResidentId('alice')
    const principal = makePrincipal('default', [`agent_private:${resident}`])
    const warnings: string[] = []
    vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message))
    })

    let mode: 'throw' | 'hang' | 'deferred' | 'ok' = 'throw'
    vi.spyOn(pipeline, 'flushSession').mockImplementation(async (_p, input) => {
      if (mode === 'throw') throw new Error('writer backend offline')
      if (mode === 'hang') return new Promise(() => {})
      return {
        ...(mode === 'deferred' ? { derivation_failure: { code: 'MODEL_UNAVAILABLE', seq_start: 1, seq_end: 1 } as const } : {}),
        namespace: input.namespace,
        session_id: input.session_id,
        memcells: [],
        added_facts: [],
        updated_facts: [],
        extended_facts: [],
        invalidated_fact_ids: [],
        unresolved_transition_count: 0,
        unresolved_transition_windows: [],
        session_unresolved_transition_count: 0,
        edges_created: 0,
        edges_invalidated: 0,
        model_run_ids: [],
        write_parallel_windows: 0,
        episodes_committed: 0,
      }
    })

    applyMemoryPipelineBridge(ctx, {
      pipeline,
      tenantId: 'default',
      idleFlushMs: 1_000,
      flushDeadlineMs: 500,
      flushTimerHost: clock,
    })

    const { session, close } = openSession(ctx, SessionId('sess-health-1'))
    await pipeline.ingest(principal, {
      idempotency_key: 'health-obs-1',
      namespace: `agent_private:${resident}`,
      session_id: session.id,
      source_id: 'chat',
      source_event_id: 'e1',
      speaker_id: 'user',
      speaker_role: 'user',
      content: 'Health diagnostic test observation.',
    })

    // 1. Thrown error is contained and degrades doctor.retainFlush without failing turn/end.
    expect(() => session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })).not.toThrow()
    await clock.advanceBy(1_000)

    const failedDoctor = await ctx.memoryEngine?.runDoctor?.()
    expect(failedDoctor?.status).toBe('degraded')
    expect(failedDoctor?.retainFlush).toMatchObject({
      ready: false,
      degraded: true,
    })
    expect(failedDoctor?.retainFlush?.detail).toContain('writer backend offline')
    expect(warnings.some(msg => msg.includes('writer backend offline'))).toBe(true)

    // 2. Hanging flush hits configured flushDeadlineMs and reports timeout in doctor.retainFlush.
    mode = 'hang'
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await clock.advanceBy(1_000)
    await clock.advanceBy(500)

    const timeoutDoctor = await ctx.memoryEngine?.runDoctor?.()
    expect(timeoutDoctor?.status).toBe('degraded')
    expect(timeoutDoctor?.retainFlush?.ready).toBe(false)
    expect(timeoutDoctor?.retainFlush?.detail).toContain('timed out after 500ms')

    mode = 'deferred'
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    await clock.advanceBy(1_000)
    await flushMicrotasks()
    expect((await ctx.memoryEngine?.runDoctor?.())?.retainFlush?.detail)
      .toContain('deferred derivation (MODEL_UNAVAILABLE)')

    // 3. Subsequent successful flush clears degraded health back to ready.
    mode = 'ok'
    close()
    await flushMicrotasks()

    const recoveredDoctor = await ctx.memoryEngine?.runDoctor?.()
    expect(recoveredDoctor?.status).toBe('ready')
    expect(recoveredDoctor?.retainFlush).toMatchObject({
      ready: true,
      degraded: false,
    })
  })

  it('cancels pending idle timers and awaits in-flight flushes before storage closes on dispose', async () => {
    const ctx = await createSessionContext()
    const clock = new FakeFlushTimerHost()
    const { pipeline } = createTestPipeline()
    const resident = ResidentId('alice')
    const principal = makePrincipal('default', [`agent_private:${resident}`])
    const order: string[] = []
    const finishers: (() => void)[] = []

    vi.spyOn(pipeline, 'flushSession').mockImplementation(async (_p, input) => {
      order.push(`flush-start:${input.session_id}`)
      await new Promise<void>((resolve) => { finishers.push(resolve) })
      order.push(`flush-end:${input.session_id}`)
      return {
        namespace: input.namespace,
        session_id: input.session_id,
        memcells: [],
        added_facts: [],
        updated_facts: [],
        extended_facts: [],
        invalidated_fact_ids: [],
        unresolved_transition_count: 0,
        unresolved_transition_windows: [],
        session_unresolved_transition_count: 0,
        edges_created: 0,
        edges_invalidated: 0,
        model_run_ids: [],
        write_parallel_windows: 0,
        episodes_committed: 0,
      }
    })

    const bridgeFork = ctx.plugin(applyMemoryPipelineBridge, {
      pipeline,
      tenantId: 'default',
      idleFlushMs: 2_000,
      flushDeadlineMs: 5_000,
      flushTimerHost: clock,
      onDispose: () => {
        order.push('storage-closed')
      },
    })

    const activeSession = ctx.sessions.create(SessionId('sess-inflight'))
    const pendingSession = ctx.sessions.create(SessionId('sess-pending'))
    for (const sid of [activeSession.id, pendingSession.id]) {
      await pipeline.ingest(principal, {
        idempotency_key: `obs-${sid}`,
        namespace: `agent_private:${resident}`,
        session_id: sid,
        source_id: 'chat',
        source_event_id: `e-${sid}`,
        speaker_id: 'user',
        speaker_role: 'user',
        content: `Observation for ${sid}`,
      })
    }

    // Start in-flight flush on activeSession and arm pending idle timer on pendingSession.
    activeSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await clock.advanceBy(2_000)
    expect(order).toEqual(['flush-start:sess-inflight'])

    pendingSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(clock.pendingCount()).toBeGreaterThanOrEqual(1)

    // Disposing the memory bridge cancels pendingSession's idle timer and waits for activeSession before closing storage.
    const disposing = bridgeFork.dispose()
    await flushMicrotasks()
    expect(order).toEqual(['flush-start:sess-inflight'])

    for (const finish of finishers) finish()
    await disposing

    expect(order).toEqual(['flush-start:sess-inflight', 'flush-end:sess-inflight', 'storage-closed'])

    // Advancing clock after dispose must fire ZERO timers.
    await clock.advanceBy(10_000)
    expect(order).toEqual(['flush-start:sess-inflight', 'flush-end:sess-inflight', 'storage-closed'])
    expect(clock.pendingCount()).toBe(0)
  })
})

describe('turns waiting for the hourly model limit (fake clock)', () => {
  const scope: MemoryScope = { layer: 'space', id: 'home' }
  const setup = async () => {
    const ctx = await createSessionContext()
    const clock = new FakeFlushTimerHost()
    const state = { blockedMs: 600_000, runs: 0 }
    const controller = new SessionFlushLifecycleController({
      idleFlushMs: 5_000, flushDeadlineMs: 2_000, retryMs: 1_000, maxTrackedSessions: 8,
      resumeSessionLimit: 1, listPendingSessions: async () => [{ namespace: 'team:home', sessionId: 'waiting' }],
      modelBlockedForMs: () => state.blockedMs,
      executeFlush: async (_resident, sessionId) => {
        state.runs += 1
        const failure = state.blockedMs > 0 ? { derivationFailure: { code: 'MODEL_UNAVAILABLE' as const, seqStart: 1, seqEnd: 1 } } : {}
        return { ...emptyFlushResult(scope, sessionId), ...failure }
      },
      listObservedNamespaces: () => [], namespaceToScope: () => scope, reportWarning: () => {}, timerHost: clock,
    })
    controller.attach(ctx)
    await clock.advanceBy(5_000)
    await vi.waitFor(() => { expect(state.runs).toBe(1) })
    await flushMicrotasks()
    return { clock, state, controller }
  }

  it('keeps the health report ready, also after a flush the person asked for', async () => {
    const { state, controller } = await setup()
    expect(controller.getHealthComponent()).toMatchObject({ ready: true, degraded: false })
    const failed: EngineFlushSessionResult = {
      ...emptyFlushResult(scope, 'waiting'), derivationFailure: { code: 'MODEL_UNAVAILABLE', seqStart: 1, seqEnd: 1 },
    }
    controller.recordManualFlushOutcome(scope, 'waiting', failed)
    expect(controller.getActiveFailures()).toEqual([])
    // Without a used-up limit the same outcome is a fault.
    state.blockedMs = 0
    controller.recordManualFlushOutcome(scope, 'waiting', failed)
    expect(controller.getHealthComponent()).toMatchObject({ ready: false, degraded: true })
    await controller.dispose()
  })

  it('asks again when the limit frees up and not before', async () => {
    const { clock, state, controller } = await setup()
    await clock.advanceBy(599_000)
    expect(state.runs).toBe(1)
    state.blockedMs = 0
    await clock.advanceBy(1_000)
    await vi.waitFor(() => { expect(state.runs).toBe(2) })
    await controller.dispose()
  })

  it('asks at once when the person raises the limit', async () => {
    const { state, controller } = await setup()
    state.blockedMs = 0
    controller.retryNow()
    await vi.waitFor(() => { expect(state.runs).toBe(2) })
    await controller.dispose()
  })
})
