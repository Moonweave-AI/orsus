/**
 * Isolated plain-Node worker measuring host screen takeover latency (`PF-1`):
 * from genuine non-synthetic person-input arrival at `FakeHostScreenDriver` through
 * `HostScreenTakeoverCoordinator` forwarding, `ScreenSessionService.personInput()` state
 * transition, shared host `InputLease` acquisition, in-flight `Tier3SequenceGate` cancellation,
 * `driver.releaseHeldInputs()` settlement, and shared host guard drain.
 */

import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import { Context } from '@moonweaveai/cordis'
import {
  FakeHostScreenDriver,
  HostScreenTakeoverCoordinator,
} from '@moonweaveai/orsus-experimental-computer-use-host-screen'
import {
  Config as ScreenSessionConfig,
  createScreenSessionPlugin,
  DisplayId,
  FakeDisplayProvider,
  type PersonInput,
} from '@moonweaveai/orsus-experimental-screen-session'
import Sessions, { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import {
  normalizeTimerDelay,
  type Clock,
  type ClockCallback,
  type TimerHandle,
} from '@moonweaveai/orsus-util-time'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import {
  SCREEN_TAKEOVER_GROWTH_WINDOW,
  SCREEN_TAKEOVER_ITERATIONS,
  SCREEN_TAKEOVER_WARMUP_ITERATIONS,
  summarizeLatencies,
  thousandths,
  type LatencySummary,
} from './budgets.ts'

/** Structured report emitted on stdout by one isolated worker run. */
export interface ScreenTakeoverWorkerReport {
  /** Number of measured takeover cycles completed. */
  readonly iterations: number
  /** Synthetic-tagged monitor events ignored without triggering pause. */
  readonly syntheticIgnored: number
  /** Sub-threshold pointer moves ignored without triggering pause. */
  readonly subThresholdIgnored: number
  /** Takeovers triggered by crossing `thresholdPx` pointer travel. */
  readonly mouseCrossings: number
  /** Takeovers triggered immediately by mouse button press. */
  readonly buttonPresses: number
  /** Takeovers triggered immediately by keyboard press. */
  readonly keyPresses: number
  /** Active `Tier3SequenceGate` handles cancelled synchronously on takeover. */
  readonly gatesCancelled: number
  /** Held-input release cycles verified to clear button `left` and modifier `55`. */
  readonly heldInputReleases: number
  /** Total `computer/takeover` Session events persisted across warm-up and measured cycles. */
  readonly takeoverEventsLogged: number
  /** Per-takeover wall-clock latency summary in milliseconds. */
  readonly latencyMs: LatencySummary
  /** Median latency of the first {@link SCREEN_TAKEOVER_GROWTH_WINDOW} measured takeovers. */
  readonly headMedianMs: number
  /** Median latency of the last {@link SCREEN_TAKEOVER_GROWTH_WINDOW} measured takeovers. */
  readonly tailMedianMs: number
  /** Sum of wall-clock milliseconds spent inside the 200 measured takeover windows. */
  readonly totalTakeoverWallMs: number
  /** Process CPU milliseconds consumed inside the 200 measured takeover windows. */
  readonly totalTakeoverCpuMs: number
  /** Whole-process peak resident set size in megabytes. */
  readonly peakRssMb: number
}

const SYNTHETIC_TAG = '0x4f525355535f4355'
const THRESHOLD_PX = 40
const RESUME_AFTER_MS = 2500

interface ScheduledTimer {
  readonly handle: TimerHandle
  readonly callback: ClockCallback
  dueAt: number
  readonly intervalMs: number | undefined
  active: boolean
}

class WorkerFakeClock implements Clock {
  private currentMs: number
  private readonly timers = new Map<TimerHandle, ScheduledTimer>()

  constructor(initialMs: number) {
    this.currentMs = initialMs
  }

  now(): Date {
    return new Date(this.currentMs)
  }

  setTimeout(callback: ClockCallback, delayMs: number): TimerHandle {
    const handle: TimerHandle = {}
    this.timers.set(handle, {
      handle,
      callback,
      dueAt: this.currentMs + normalizeTimerDelay(delayMs),
      intervalMs: undefined,
      active: true,
    })
    return handle
  }

  clearTimeout(handle: TimerHandle): void {
    const timer = this.timers.get(handle)
    if (timer === undefined) return
    timer.active = false
    this.timers.delete(handle)
  }

  setInterval(callback: ClockCallback, delayMs: number): TimerHandle {
    const intervalMs = normalizeTimerDelay(delayMs)
    const handle: TimerHandle = {}
    this.timers.set(handle, {
      handle,
      callback,
      dueAt: this.currentMs + intervalMs,
      intervalMs,
      active: true,
    })
    return handle
  }

  clearInterval(handle: TimerHandle): void {
    this.clearTimeout(handle)
  }

  async advance(ms: number): Promise<void> {
    const targetMs = this.currentMs + ms
    for (;;) {
      let next: ScheduledTimer | undefined
      for (const timer of this.timers.values()) {
        if (!timer.active || timer.dueAt > targetMs) continue
        if (next === undefined || timer.dueAt < next.dueAt) next = timer
      }
      if (next === undefined) break
      this.currentMs = next.dueAt
      if (next.intervalMs === undefined) {
        next.active = false
        this.timers.delete(next.handle)
      } else {
        next.dueAt += next.intervalMs
      }
      await next.callback()
    }
    this.currentMs = targetMs
  }
}

function verifyBuiltPackages(): void {
  const require = createRequire(import.meta.url)
  assertBuiltBenchmarkRuntime(import.meta.url, {
    '@moonweaveai/orsus-experimental-screen-session': require.resolve('@moonweaveai/orsus-experimental-screen-session'),
    '@moonweaveai/orsus-experimental-computer-use-host-screen': require.resolve('@moonweaveai/orsus-experimental-computer-use-host-screen'),
    '@moonweaveai/orsus-experimental-environment': require.resolve('@moonweaveai/orsus-experimental-environment'),
  })
}

function triggerEventFor(index: number): { readonly kind: 'mouse-cross' | 'button' | 'key'; readonly event: PersonInput } {
  const slot = index % 3
  if (slot === 0) {
    // Follows a 15 px sub-threshold move, so dx: 25 reaches exactly 40 px (thresholdPx).
    return { kind: 'mouse-cross', event: { kind: 'pointer-move', dx: 25, dy: 0 } }
  }
  if (slot === 1) {
    return { kind: 'button', event: { kind: 'pointer-button', button: 'left', pressed: true } }
  }
  return { kind: 'key', event: { kind: 'key', key: 'Escape', pressed: true } }
}

async function runWorker(): Promise<ScreenTakeoverWorkerReport> {
  verifyBuiltPackages()

  const ctx = new Context()
  const clock = new WorkerFakeClock(Date.UTC(2026, 11, 16, 12, 0, 0))
  const driver = new FakeHostScreenDriver({
    displays: [{
      id: DisplayId('display-1'),
      name: 'Benchmark Display',
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      scaleFactor: 2,
      primary: true,
    }],
    syntheticEventTag: SYNTHETIC_TAG,
    now: () => clock.now().getTime(),
  })

  try {
    await ctx.plugin(Sessions)
    await ctx.plugin(createScreenSessionPlugin({ clock }), ScreenSessionConfig({
      takeover: {
        thresholdPx: THRESHOLD_PX,
        resumeAfterMs: RESUME_AFTER_MS,
      },
    }))
    ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))

    const coordinator = new HostScreenTakeoverCoordinator({
      screenSession: ctx.screenSession,
      hostScreen: {
        subscribePersonInput: handler => driver.subscribePersonInput(handler),
        releaseHeldInputs: signal => driver.releaseHeldInputs(signal),
      },
    })
    const disposeCoordinator = coordinator.mount(ctx)

    try {
      const session = ctx.sessions.create(SessionId('bench-host-takeover'))
      const spec = ctx.screenSession.resolve({ session: session.id })
      const handle = await ctx.screenSession.open(spec, { kind: 'human', id: 'bench-person' })
      ctx.screenSession.startWorking(handle.id, { label: 'Running Tier-3 drag' })

      const executeCycle = async (
        index: number,
        record: boolean,
      ): Promise<{ readonly wallMs: number; readonly cpuMs: number; readonly triggerKind: 'mouse-cross' | 'button' | 'key' }> => {
        const sharedGuard = ctx.screenSession.acquireHostInputGuard(handle.id, {
          provider: 'computer-use-host-screen',
          holderId: session.id,
        })
        const gate = coordinator.beginTier3Sequence(handle.id, 'drag')
        driver.setHeldInputs(['left'], [55])

        // Distractors before genuine trigger MUST NOT pause or block input.
        if (driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 120, dy: 0 }, SYNTHETIC_TAG)) {
          throw new Error('Synthetic-tagged monitor event unexpectedly passed person-input filter.')
        }
        if (!driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 15, dy: 0 }, '0x0')) {
          throw new Error('Sub-threshold person pointer move was unexpectedly filtered out.')
        }
        if (ctx.screenSession.get(handle.id)?.state.kind !== 'working') {
          throw new Error('Sub-threshold pointer move unexpectedly paused screen session.')
        }

        const trigger = triggerEventFor(index)
        const cpuBefore = record ? process.cpuUsage() : undefined
        const startedAt = performance.now()

        if (!driver.emitRawMonitorEvent(trigger.event, '0x0')) {
          throw new Error('Genuine person monitor event was unexpectedly filtered out.')
        }

        const pausedSnapshot = ctx.screenSession.get(handle.id)
        if (pausedSnapshot?.state.kind !== 'paused') {
          throw new Error(`Expected screen session paused synchronously, got "${String(pausedSnapshot?.state.kind)}".`)
        }
        if (!ctx.screenSession.isHostInputBlocked(handle.id)) {
          throw new Error('Expected host InputLease to block agent input synchronously on takeover.')
        }
        if (!gate.cancelled || !gate.signal.aborted) {
          throw new Error('Expected active Tier3SequenceGate to cancel synchronously on takeover.')
        }

        const released = await gate.ensureReleased()
        if (released === undefined || !released.releasedButtons.includes('left') || !released.releasedModifiers.includes(55)) {
          throw new Error(`Expected releaseHeldInputs() to clear held button 'left' and modifier 55, got ${JSON.stringify(released)}.`)
        }
        sharedGuard.release()
        gate.finish()

        const wallMs = performance.now() - startedAt
        const cpuDelta = cpuBefore === undefined ? undefined : process.cpuUsage(cpuBefore)
        const cpuMs = cpuDelta === undefined ? 0 : (cpuDelta.user + cpuDelta.system) / 1000

        if (ctx.screenSession.activeHostInputLease(handle.id)?.phase !== 'granted') {
          throw new Error('Expected host InputLease to enter granted phase immediately after shared guard release.')
        }

        // Advance fake clock outside the timed takeover window to return cleanly to working state.
        await clock.advance(RESUME_AFTER_MS)
        if (ctx.screenSession.get(handle.id)?.state.kind !== 'working') {
          throw new Error('Expected stillness timer to auto-resume screen session back to working.')
        }

        return { wallMs, cpuMs, triggerKind: trigger.kind }
      }

      for (let i = 0; i < SCREEN_TAKEOVER_WARMUP_ITERATIONS; i += 1) {
        await executeCycle(i, false)
      }

      const latencies: number[] = []
      let syntheticIgnored = 0
      let subThresholdIgnored = 0
      let mouseCrossings = 0
      let buttonPresses = 0
      let keyPresses = 0
      let gatesCancelled = 0
      let heldInputReleases = 0
      let totalTakeoverWallMs = 0
      let totalTakeoverCpuMs = 0

      for (let i = 0; i < SCREEN_TAKEOVER_ITERATIONS; i += 1) {
        const result = await executeCycle(i, true)
        latencies.push(result.wallMs)
        totalTakeoverWallMs += result.wallMs
        totalTakeoverCpuMs += result.cpuMs
        syntheticIgnored += 1
        subThresholdIgnored += 1
        gatesCancelled += 1
        heldInputReleases += 1
        if (result.triggerKind === 'mouse-cross') mouseCrossings += 1
        else if (result.triggerKind === 'button') buttonPresses += 1
        else keyPresses += 1
      }

      let takeoverEventsLogged = 0
      for (let seq = 0; seq < session.seq; seq += 1) {
        const ev = session.eventAt(SessionSeq(seq)) as { readonly type: string } | undefined
        if (ev?.type === 'computer/takeover') takeoverEventsLogged += 1
      }

      const window = Math.min(SCREEN_TAKEOVER_GROWTH_WINDOW, latencies.length)
      return {
        iterations: latencies.length,
        syntheticIgnored,
        subThresholdIgnored,
        mouseCrossings,
        buttonPresses,
        keyPresses,
        gatesCancelled,
        heldInputReleases,
        takeoverEventsLogged,
        latencyMs: summarizeLatencies(latencies),
        headMedianMs: summarizeLatencies(latencies.slice(0, window)).p50,
        tailMedianMs: summarizeLatencies(latencies.slice(-window)).p50,
        totalTakeoverWallMs: thousandths(totalTakeoverWallMs),
        totalTakeoverCpuMs: thousandths(totalTakeoverCpuMs),
        peakRssMb: Math.round(process.resourceUsage().maxRSS / 102.4) / 10,
      }
    } finally {
      disposeCoordinator()
    }
  } finally {
    await ctx.fiber.dispose()
    await driver.dispose()
  }
}

const report = await runWorker()
console.log(JSON.stringify(report))
