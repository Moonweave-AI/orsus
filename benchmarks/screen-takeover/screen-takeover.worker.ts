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
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  createHostScreenPlugin,
  createWindowsHostScreenDriver,
  FakeHostScreenDriver,
  HostScreenTakeoverCoordinator,
  hwndKey,
  resolveConfig,
  WDA_NONE,
  WIN32_INTEGRITY_LEVELS,
  type WindowsCapturedFrame,
  type WindowsHwnd,
  type WindowsMonitorInfo,
  type WindowsNativeBackend,
  type WindowsScreenWindow,
} from '@moonweaveai/orsus-experimental-computer-use-host-screen'
import {
  Config as ScreenSessionConfig,
  createScreenSessionPlugin,
  DisplayId,
  FakeDisplayProvider,
  type DisplayBounds,
  type PersonInput,
} from '@moonweaveai/orsus-experimental-screen-session'
import { createUserMessage, ToolCallId } from '@moonweaveai/orsus-llm'
import Sessions, { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import {
  normalizeTimerDelay,
  type Clock,
  type ClockCallback,
  type TimerHandle,
} from '@moonweaveai/orsus-util-time'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import {
  SCREEN_ENGINE_SUBCASE_ITERATIONS,
  SCREEN_TAKEOVER_GROWTH_WINDOW,
  SCREEN_TAKEOVER_ITERATIONS,
  SCREEN_TAKEOVER_WARMUP_ITERATIONS,
  summarizeLatencies,
  thousandths,
  type LatencySummary,
} from './budgets.ts'

/** Sub-report measuring steer insertion to blocked pending action (`0` post-steer dispatches). */
export interface SteerToBlockSubReport {
  readonly iterations: number
  readonly postSteerDispatches: number
  readonly latencyMs: LatencySummary
  readonly totalWallMs: number
  readonly totalCpuMs: number
}

/** Sub-report measuring approval settlement (`allowed-once`) through target re-inspection to first input dispatch. */
export interface ApprovalToFirstInputSubReport {
  readonly iterations: number
  readonly targetChangedBlocked: number
  readonly latencyMs: LatencySummary
  readonly totalWallMs: number
  readonly totalCpuMs: number
}

/** Sub-report measuring Windows early-ending region observation (`[40, 80, 160, 400]` ms checkpoints). */
export interface ObservationWaitSubReport {
  readonly iterations: number
  readonly earlyExitVirtualMs: number
  readonly fullCapVirtualMs: number
  readonly regionCapturesOnly: boolean
  readonly latencyMs: LatencySummary
  readonly totalWallMs: number
  readonly totalCpuMs: number
}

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
  /** Steer-to-block sub-benchmark metrics. */
  readonly steerToBlock: SteerToBlockSubReport
  /** Approval-to-first-input sub-benchmark metrics. */
  readonly approvalToFirstInput: ApprovalToFirstInputSubReport
  /** Early-ending Windows post-input observation sub-benchmark metrics. */
  readonly observationWait: ObservationWaitSubReport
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

function provideMinimalComputerUseRegistry(ctx: Context): void {
  const providers = new Map<string, { readonly name: string; readonly scope: string; readonly priority: number; readonly execute?: unknown }>()
  let slotClaimed = false
  ctx.provide('computerUse' as never, {
    register(name: string, entry: { readonly scope: string; readonly priority?: number; readonly execute?: unknown }) {
      const record = { name, scope: entry.scope, priority: entry.priority ?? 0, execute: entry.execute }
      providers.set(name, record)
      return () => { providers.delete(name) }
    },
    claimToolSlot(claim: () => () => void) {
      if (slotClaimed) return () => {}
      slotClaimed = true
      const release = claim()
      return () => {
        slotClaimed = false
        release()
      }
    },
    resolveFor() {
      let best: { readonly name: string; readonly scope: string; readonly priority: number; readonly execute?: unknown } | undefined
      for (const item of providers.values()) {
        if (best === undefined || item.priority > best.priority) best = item
      }
      return best
    },
    list() {
      return [...providers.values()]
    },
  } as never)
}

async function measureSteerAndApprovalPaths(): Promise<{
  readonly steerToBlock: SteerToBlockSubReport
  readonly approvalToFirstInput: ApprovalToFirstInputSubReport
}> {
  const ctx = new Context()
  const clock = new WorkerFakeClock(Date.UTC(2026, 11, 16, 13, 0, 0))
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
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
    provideMinimalComputerUseRegistry(ctx)

    let pendingDecision: {
      resolve: (outcome: 'allowed-once') => void
      signal: AbortSignal | undefined
    } | undefined
    let onApprovalEntered: (() => void) | undefined

    ctx.provide('approval' as never, {
      request: (req: { readonly signal?: AbortSignal }) => new Promise<'allowed-once'>((resolve, reject) => {
        const onAbort = (): void => {
          reject(req.signal?.reason instanceof Error ? req.signal.reason : new Error('Approval aborted'))
        }
        if (req.signal?.aborted) {
          onAbort()
          return
        }
        req.signal?.addEventListener('abort', onAbort, { once: true })
        pendingDecision = {
          signal: req.signal,
          resolve: (outcome) => {
            req.signal?.removeEventListener('abort', onAbort)
            resolve(outcome)
          },
        }
        onApprovalEntered?.()
      }),
    } as never)

    ctx.on('cua/before-action' as never, (async (_action: object, next: () => Promise<{ readonly kind: string }>) => {
      await next()
      return {
        kind: 'ask',
        approval: {
          reason: 'Benchmark approval gate',
          riskTier: 2,
        },
      }
    }) as never)

    await ctx.plugin(createHostScreenPlugin({ driver, clock }), {})
    const handle = await ctx.agents.create({
      sessionId: SessionId('bench-engine-session'),
      agentOptions: { provider: 'fixture', model: 'vision' },
    })
    const agent = handle.agent
    const emitter = ctx as Context & { emit(name: string, payload: unknown): void }

    let callSeq = 0
    const invokePressKey = () => ctx.tools.execute({
      agent,
      signal: new AbortController().signal,
      callId: ToolCallId(`bench-cua-${++callSeq}`),
      name: 'cua',
      arguments: { method: 'pressKey', params: { key: 'Return', intent: 'submit' } },
    })

    const runSteerCycle = async (record: boolean): Promise<{ readonly wallMs: number; readonly cpuMs: number; readonly postSteerDispatches: number }> => {
      agent.inbox.clear()
      driver.setFocusedTarget({
        app: { pid: 4100, bundleId: 'com.bench.Mail', name: 'Mail' },
        role: 'AXButton',
        title: 'Send',
        isSecureField: false,
      })
      emitter.emit('agent/assistant-stream', { agent, frame: { type: 'start' } })
      const entered = new Promise<void>((resolve) => { onApprovalEntered = resolve })
      const callPromise = invokePressKey()
      await entered
      onApprovalEntered = undefined

      const dispatchesBefore = driver.dispatchedInputs.length
      const cpuBefore = record ? process.cpuUsage() : undefined
      const startedAt = performance.now()

      agent.inject(createUserMessage({
        content: [{ type: 'text', text: 'Wait, do not send that email' }],
        source: { kind: 'user' },
      }))
      const result = await callPromise

      const wallMs = performance.now() - startedAt
      const cpuDelta = cpuBefore === undefined ? undefined : process.cpuUsage(cpuBefore)
      const cpuMs = cpuDelta === undefined ? 0 : (cpuDelta.user + cpuDelta.system) / 1000
      agent.inbox.clear()

      if (!result.isError) {
        throw new Error('Expected steered pending CUA action to fail without dispatching.')
      }
      return {
        wallMs,
        cpuMs,
        postSteerDispatches: driver.dispatchedInputs.length - dispatchesBefore,
      }
    }

    const runApprovalCycle = async (
      record: boolean,
      mutateTargetDuringWait: boolean,
    ): Promise<{ readonly wallMs: number; readonly cpuMs: number; readonly dispatchedDelta: number; readonly isError: boolean }> => {
      agent.inbox.clear()
      driver.setFocusedTarget({
        app: { pid: 4100, bundleId: 'com.bench.Mail', name: 'Mail' },
        role: 'AXButton',
        title: 'Send to Alice',
        isSecureField: false,
      })
      emitter.emit('agent/assistant-stream', { agent, frame: { type: 'start' } })
      const entered = new Promise<void>((resolve) => { onApprovalEntered = resolve })
      const callPromise = invokePressKey()
      await entered
      onApprovalEntered = undefined

      if (mutateTargetDuringWait) {
        driver.setFocusedTarget({
          app: { pid: 4100, bundleId: 'com.bench.Mail', name: 'Mail' },
          role: 'AXButton',
          title: 'Send to Mallory',
          isSecureField: false,
        })
      }

      const activeDecision = pendingDecision
      pendingDecision = undefined
      if (activeDecision === undefined) {
        throw new Error('Expected pending approval request.')
      }

      const dispatchesBefore = driver.dispatchedInputs.length
      const cpuBefore = record ? process.cpuUsage() : undefined
      const startedAt = performance.now()

      activeDecision.resolve('allowed-once')
      const result = await callPromise

      const wallMs = performance.now() - startedAt
      const cpuDelta = cpuBefore === undefined ? undefined : process.cpuUsage(cpuBefore)
      const cpuMs = cpuDelta === undefined ? 0 : (cpuDelta.user + cpuDelta.system) / 1000
      return {
        wallMs,
        cpuMs,
        dispatchedDelta: driver.dispatchedInputs.length - dispatchesBefore,
        isError: result.isError === true,
      }
    }

    for (let i = 0; i < SCREEN_TAKEOVER_WARMUP_ITERATIONS; i += 1) {
      await runSteerCycle(false)
      await runApprovalCycle(false, false)
    }

    const steerLatencies: number[] = []
    let postSteerDispatches = 0
    let steerWallMs = 0
    let steerCpuMs = 0
    for (let i = 0; i < SCREEN_ENGINE_SUBCASE_ITERATIONS; i += 1) {
      const sample = await runSteerCycle(true)
      steerLatencies.push(sample.wallMs)
      postSteerDispatches += sample.postSteerDispatches
      steerWallMs += sample.wallMs
      steerCpuMs += sample.cpuMs
    }

    const approvalLatencies: number[] = []
    let approvalWallMs = 0
    let approvalCpuMs = 0
    for (let i = 0; i < SCREEN_ENGINE_SUBCASE_ITERATIONS; i += 1) {
      const sample = await runApprovalCycle(true, false)
      if (sample.isError || sample.dispatchedDelta !== 1) {
        throw new Error(`Expected unchanged approved target to dispatch once, got delta=${String(sample.dispatchedDelta)} isError=${String(sample.isError)}.`)
      }
      approvalLatencies.push(sample.wallMs)
      approvalWallMs += sample.wallMs
      approvalCpuMs += sample.cpuMs
    }

    const swappedCheck = await runApprovalCycle(false, true)
    if (!swappedCheck.isError || swappedCheck.dispatchedDelta !== 0) {
      throw new Error('Expected mutated approval target to block dispatch via ACTION_TARGET_CHANGED.')
    }

    return {
      steerToBlock: {
        iterations: steerLatencies.length,
        postSteerDispatches,
        latencyMs: summarizeLatencies(steerLatencies),
        totalWallMs: thousandths(steerWallMs),
        totalCpuMs: thousandths(steerCpuMs),
      },
      approvalToFirstInput: {
        iterations: approvalLatencies.length,
        targetChangedBlocked: 1,
        latencyMs: summarizeLatencies(approvalLatencies),
        totalWallMs: thousandths(approvalWallMs),
        totalCpuMs: thousandths(approvalCpuMs),
      },
    }
  } finally {
    await ctx.fiber.dispose()
    await driver.dispose()
  }
}

async function measureWindowsObservationWait(): Promise<ObservationWaitSubReport> {
  const clock = new WorkerFakeClock(Date.UTC(2026, 11, 16, 14, 0, 0))
  const targetHwnd: WindowsHwnd = 0x2001n
  const targetBounds: DisplayBounds = { x: 20, y: 30, width: 64, height: 48 }
  const monitor: WindowsMonitorInfo = {
    id: DisplayId('win-bench-1'),
    hmonitor: 0x10001n,
    name: '\\\\.\\DISPLAY1',
    pixelBounds: { x: 0, y: 0, width: 1920, height: 1080 },
    dpiX: 96,
    dpiY: 96,
    primary: true,
  }
  const targetWindow: WindowsScreenWindow = {
    hwnd: targetHwnd,
    pid: 9001,
    bounds: targetBounds,
    minimized: false,
    cloaked: false,
    seeThrough: false,
    clickThrough: false,
  }

  let shade = 10
  let pendingShade: number | undefined
  let regionCapturesOnly = true

  const backend: WindowsNativeBackend = {
    getWindowsBuildInfo: () => ({ major: 10, minor: 0, build: 22631, release: '10.0.22631' }),
    enumerateMonitors: async () => [monitor],
    getCursorPosition: async () => ({ x: 40, y: 50 }),
    listWindows: async () => [targetWindow],
    readWindowTree: async () => [],
    getWindowDisplayAffinity: async () => WDA_NONE,
    setWindowDisplayAffinity: async () => true,
    async captureMonitorFrame(_hmonitor, signal, region): Promise<WindowsCapturedFrame> {
      signal?.throwIfAborted()
      if (
        region === undefined
        || region.x !== targetBounds.x
        || region.y !== targetBounds.y
        || region.width !== targetBounds.width
        || region.height !== targetBounds.height
      ) {
        regionCapturesOnly = false
      }
      const w = region?.width ?? monitor.pixelBounds.width
      const h = region?.height ?? monitor.pixelBounds.height
      const bytes = new Uint8Array(w * h * 4)
      bytes.fill(shade)
      return { encoding: 'raw-rgba', bytes, pixelWidth: w, pixelHeight: h }
    },
    inspectElementAtPoint: async () => ({
      hwnd: targetHwnd,
      pid: 9001,
      processName: 'BenchApp.exe',
      controlType: 'ControlType.Button',
      name: 'Apply',
      isPassword: false,
      supportsInvokePattern: true,
    }),
    getFocusedElement: async () => ({ hwnd: targetHwnd, pid: 9001, isPassword: false }),
    windowFromPoint: async () => targetHwnd,
    getWindowClassName: async () => 'Button',
    getRootWindow: async hwnd => hwnd,
    setForegroundWindow: async () => {},
    getForegroundWindow: async () => targetHwnd,
    screenToClient: async (_hwnd, x, y) => ({ x, y }),
    getCurrentProcessToken: async () => ({ pid: 5000, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }),
    getWindowProcessToken: async hwnd => (
      hwndKey(hwnd) === hwndKey(targetHwnd)
        ? { pid: 9001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }
        : undefined
    ),
    uiaInvokeAtPoint: async () => {
      if (pendingShade !== undefined) {
        const nextShade = pendingShade
        // Change becomes visible by the first 40 ms checkpoint and remains stable at 80 ms.
        clock.setTimeout(() => { shade = nextShade }, 20)
      }
      return true
    },
    uiaSetValue: async () => false,
    postWindowMessages: async () => false,
    sendInputs: async records => records.length,
    isSessionLocked: async () => false,
    subscribeLowLevelInputHooks: () => () => {},
    subscribeDisplayNotifications: () => () => {},
  }

  const config = resolveConfig({
    windowChangeWaitMs: 400,
    windowChangeCheckpointsMs: [40, 80, 160],
  })
  const driver = createWindowsHostScreenDriver(config, {
    backend,
    clock,
    sleep: async (ms, signal) => {
      signal?.throwIfAborted()
      await clock.advance(ms)
    },
  })

  try {
    for (let i = 0; i < SCREEN_TAKEOVER_WARMUP_ITERATIONS; i += 1) {
      pendingShade = ((shade + 17) % 240) + 1
      await driver.dispatchInput(monitor.id, { kind: 'click', x: 40, y: 50 })
    }

    const latencies: number[] = []
    let totalWallMs = 0
    let totalCpuMs = 0
    let observedEarlyVirtualMs = 0

    for (let i = 0; i < SCREEN_ENGINE_SUBCASE_ITERATIONS; i += 1) {
      pendingShade = ((shade + 23) % 240) + 1
      const virtualBefore = clock.now().getTime()
      const cpuBefore = process.cpuUsage()
      const startedAt = performance.now()

      const receipt = await driver.dispatchInput(monitor.id, { kind: 'click', x: 40, y: 50 })

      const wallMs = performance.now() - startedAt
      const cpuDelta = process.cpuUsage(cpuBefore)
      const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000
      const virtualElapsed = clock.now().getTime() - virtualBefore

      if (receipt.note !== undefined) {
        throw new Error(`Expected settled window change without NO_CHANGE_NOTE, got "${receipt.note}".`)
      }
      observedEarlyVirtualMs = virtualElapsed
      latencies.push(wallMs)
      totalWallMs += wallMs
      totalCpuMs += cpuMs
    }

    pendingShade = undefined
    const capBefore = clock.now().getTime()
    const unchangedReceipt = await driver.dispatchInput(monitor.id, { kind: 'click', x: 40, y: 50 })
    const fullCapVirtualMs = clock.now().getTime() - capBefore
    if (unchangedReceipt.note === undefined) {
      throw new Error('Expected unchanged window to report NO_CHANGE_NOTE at full cap.')
    }

    return {
      iterations: latencies.length,
      earlyExitVirtualMs: observedEarlyVirtualMs,
      fullCapVirtualMs,
      regionCapturesOnly,
      latencyMs: summarizeLatencies(latencies),
      totalWallMs: thousandths(totalWallMs),
      totalCpuMs: thousandths(totalCpuMs),
    }
  } finally {
    await driver.dispose()
  }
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

      const subReports = await measureSteerAndApprovalPaths()
      const observationWait = await measureWindowsObservationWait()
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
        steerToBlock: subReports.steerToBlock,
        approvalToFirstInput: subReports.approvalToFirstInput,
        observationWait,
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
