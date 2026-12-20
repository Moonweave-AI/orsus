/**
 * Keyless recorded-session fixture exercising host full-screen takeover end-to-end:
 * opens a host screen session (`screen/opened`), mounts `computer-use-host-screen` and
 * `HostScreenTakeoverCoordinator` over a deterministic fake clock and pre-encoded PNG frames,
 * injects a genuine mid-drag person mouse move crossing `thresholdPx` (`40 px`) that cancels
 * remaining Tier-3 drag steps and calls `releaseHeldInputs()`, auto-resumes after `resumeAfterMs`
 * (`2500 ms`) of stillness logging `computer/takeover` (`target: 'host'`, `reason: 'mouse'`),
 * surfaces the logged model-visible takeover notice so the model takes a fresh `cua.screenshot`
 * before clicking Apply, and closes cleanly (`screen/closed`).
 */

import { Buffer } from 'node:buffer'
import type { Context } from '@moonweaveai/cordis'
import type { Clock, ClockCallback, TimerHandle } from '@moonweaveai/orsus-util-time'
import type { ScreenSessionHandle } from '../../../packages/experimental/screen-session/src/index.ts'
import type { DriverCaptureOptions, DriverCaptureResult, DriverInputAction, DriverInputReceipt, ReleasedHeldInputs } from '../../../packages/experimental/computer-use-host-screen/src/index.ts'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { normalizeTimerDelay } = await loadFixtureModule('packages/util/time/src/index.ts') as typeof import('@moonweaveai/orsus-util-time')
const { default: ComputerUseRegistry } = await loadFixtureModule('packages/computer-use/computer-use/src/index.ts') as typeof import('../../../packages/computer-use/computer-use/src/index.ts')
const { Config: ScreenSessionConfig, createScreenSessionPlugin, DisplayId } = await loadFixtureModule('packages/experimental/screen-session/src/index.ts') as typeof import('../../../packages/experimental/screen-session/src/index.ts')
const { createHostScreenPlugin, FakeHostScreenDriver } = await loadFixtureModule('packages/experimental/computer-use-host-screen/src/index.ts') as typeof import('../../../packages/experimental/computer-use-host-screen/src/index.ts')
export const name = 'screen-session-takeover-fixture'

// Fixed 160x100 PNG frames keep SHA-256 attachment hashes byte-identical across macOS and Linux CI.
const FRAME_BEFORE_TAKEOVER_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAsklEQVR42u3RAQkAAAgEsY9hDCPZP4U1RAaX4Jbq0eNiAWABFmABFmABFmDAAizAAizAAizAgAVYgAVYgAVYgAUYsAALsAALsAALMGABFmABFmABFmDAAizAAizAAizAAgxYgAVYgAVYgAUYsAALsAALsAALMGAXAAuwAAuwAAuwAAMWYAEWYAEWYAEGLMACLMACLMACLMCABViABViABViAAQuwAAuwAAuwAAMWYAHWvRbCegZoNikDdgAAAABJRU5ErkJggg=='
const FRAME_AFTER_TAKEOVER_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAsklEQVR42u3RQQ0AAAjEsJOCFCTh/4UNQppMwZqa1uNiAWABFmABFmABFmDAAizAAizAAizAgAVYgAVYgAVYgAUYsAALsAALsAALMGABFmABFmABFmDAAizAAizAAizAAgxYgAVYgAVYgAUYsAALsAALsAALMGAXAAuwAAuwAAuwAAMWYAEWYAEWYAEGLMACLMACLMACLMCABViABViABViAAQuwAAuwAAuwAAMWYAHWvRaTu8rvd8RXuAAAAABJRU5ErkJggg=='

interface ScheduledFixtureTimer {
  readonly handle: TimerHandle
  readonly callback: ClockCallback
  dueAt: number
  readonly intervalMs: number | undefined
  active: boolean
}

class DeterministicFixtureClock implements Clock {
  private currentMs: number
  private readonly timers = new Map<TimerHandle, ScheduledFixtureTimer>()

  constructor(initialMs: number) {
    this.currentMs = initialMs
  }

  now(): Date {
    return new Date(this.currentMs)
  }

  setTimeout(callback: ClockCallback, delayMs: number): TimerHandle {
    const normalized = normalizeTimerDelay(delayMs)
    const handle: TimerHandle = {}
    this.timers.set(handle, {
      handle,
      callback,
      dueAt: this.currentMs + normalized,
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
    const normalized = normalizeTimerDelay(delayMs)
    const handle: TimerHandle = {}
    this.timers.set(handle, {
      handle,
      callback,
      dueAt: this.currentMs + normalized,
      intervalMs: normalized,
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
      let next: ScheduledFixtureTimer | undefined
      for (const timer of this.timers.values()) {
        if (!timer.active || timer.dueAt > targetMs) continue
        if (next === undefined || timer.dueAt < next.dueAt) {
          next = timer
        }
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

class TakeoverSnapshotDriver extends FakeHostScreenDriver {
  readonly completedDragSteps: number[] = []
  readonly releasedDuringTakeover: ReleasedHeldInputs[] = []
  private captures = 0
  private injectedTakeover = false
  private onMidDragTakeover: (() => void) | undefined

  private readonly clock: DeterministicFixtureClock

  constructor(clock: DeterministicFixtureClock) {
    super({
      displays: [{
        id: DisplayId('display-1'),
        name: 'Fixture Primary Display',
        bounds: { x: 0, y: 0, width: 160, height: 100 },
        scaleFactor: 1,
        primary: true,
      }],
      now: () => clock.now().getTime(),
    })
    this.clock = clock
  }

  setMidDragTakeoverHandler(handler: () => void): void {
    this.onMidDragTakeover = handler
  }

  override captureDisplay(options?: DriverCaptureOptions): Promise<DriverCaptureResult> {
    options?.signal?.throwIfAborted()
    this.captures += 1
    const raw = Buffer.from(
      this.captures === 1 ? FRAME_BEFORE_TAKEOVER_PNG_BASE64 : FRAME_AFTER_TAKEOVER_PNG_BASE64,
      'base64',
    )
    return Promise.resolve({
      displayId: DisplayId('display-1'),
      bytes: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      mimeType: 'image/png',
      pixelWidth: 160,
      pixelHeight: 100,
      scaleFactor: 1,
      bounds: { x: 0, y: 0, width: 160, height: 100 },
      capturedAt: this.clock.now().getTime(),
    })
  }

  override async dispatchInput(
    displayId: Parameters<FakeHostScreenDriver['dispatchInput']>[0],
    action: DriverInputAction,
    signal?: AbortSignal,
  ): Promise<DriverInputReceipt> {
    if (action.kind === 'drag' && !this.injectedTakeover) {
      this.injectedTakeover = true
      const totalSteps = action.steps ?? 6
      this.setHeldInputs([action.mouseButton ?? 'left'], [55])
      for (let step = 1; step <= totalSteps; step += 1) {
        signal?.throwIfAborted()
        this.completedDragSteps.push(step)
        if (step === 2) {
          // Genuine untagged person pointer movement (> 40 px) triggers immediate pause + releaseHeldInputs().
          this.emitRawMonitorEvent({ kind: 'pointer-move', dx: 45, dy: 0 }, '0x0')
          this.onMidDragTakeover?.()
        }
        await Promise.resolve()
        signal?.throwIfAborted()
      }
      this.setHeldInputs([], [])
    }
    return await super.dispatchInput(displayId, action, signal)
  }

  override async releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs> {
    const released = await super.releaseHeldInputs(signal)
    this.releasedDuringTakeover.push(released)
    return released
  }
}

async function waitForGrantedHostLease(
  check: () => boolean,
  maxMicrotaskRounds = 32,
): Promise<void> {
  for (let round = 0; round < maxMicrotaskRounds; round += 1) {
    if (check()) return
    await Promise.resolve()
  }
  throw new Error('Timed out waiting for host InputLease to finish draining into granted phase.')
}

/**
 * Mount `ComputerUseRegistry`, `ctx.screenSession`, `computer-use-host-screen` (with its
 * automatic `HostScreenTakeoverCoordinator`), and the deterministic takeover lifecycle hooks.
 * @param ctx - Host Cordis context.
 */
export async function apply(ctx: Context): Promise<void> {
  const clock = new DeterministicFixtureClock(Date.UTC(2026, 11, 16, 12, 0, 0))
  const driver = new TakeoverSnapshotDriver(clock)
  const handles = new Map<string, ScreenSessionHandle>()

  if (ctx.get('computerUse') === undefined) {
    await ctx.plugin(ComputerUseRegistry)
  }
  await ctx.plugin(createScreenSessionPlugin({ clock }), ScreenSessionConfig({
    takeover: {
      thresholdPx: 40,
      resumeAfterMs: 2500,
    },
  }))
  await ctx.plugin(createHostScreenPlugin({ driver, clock }), {
    captureFormat: 'png',
    dragSteps: 6,
  })

  await ctx.plugin({
    name: 'screen-session-takeover-wire',
    inject: ['screenSession'],
    apply: (inner: Context) => {
      driver.setMidDragTakeoverHandler(() => {
        // After the interrupted Tier-3 drag drains its shared host guard, simulate the person
        // moving the mouse for 500 ms and then staying still for 2500 ms (total 3000 ms) so
        // stillness auto-resume fires and logs `computer/takeover` (`phase: 'returned'`).
        queueMicrotask(() => {
          void (async () => {
            const active = inner.screenSession.list().find(s => s.state.kind === 'paused')
            if (active === undefined) return
            await waitForGrantedHostLease(
              () => inner.screenSession.activeHostInputLease(active.id)?.phase === 'granted',
            )
            if (!driver.releasedDuringTakeover.some(r => r.releasedButtons.includes('left') && r.releasedModifiers.includes(55))) {
              throw new Error('Expected releaseHeldInputs() to release held left mouse button and modifier 55 on takeover.')
            }
            if (driver.completedDragSteps.length !== 2) {
              throw new Error(`Expected mid-drag cancellation after 2 steps, got ${String(driver.completedDragSteps.length)}.`)
            }
            await clock.advance(500)
            driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 12, dy: 0 }, '0x0')
            await clock.advance(2500)
          })()
        })
      })

      inner.effect(() => [
        inner.on('agent/pre-step', async ({ agent }, next) => {
          if (!handles.has(agent.session.id)) {
            const spec = inner.screenSession.resolve({
              session: agent.session.id,
              modelRoute: {
                provider: 'orsus-official',
                model: 'orsus-v4-flash',
                inputModalities: ['text', 'image'],
              },
            })
            const handle = await inner.screenSession.open(spec, { kind: 'human', id: 'person-1' })
            inner.screenSession.startWorking(handle.id, { label: 'Operating host desktop' })
            handles.set(agent.session.id, handle)
          }
          return next()
        }),
        inner.on('agent/turn-stopping', ({ agent }) => {
          const handle = handles.get(agent.session.id)
          if (handle !== undefined && inner.screenSession.get(handle.id)?.state.kind !== 'finished') {
            inner.screenSession.markInputVerified(handle.id)
            inner.screenSession.finish(
              handle.id,
              'done',
              'Recovered cleanly after person mouse takeover, re-inspected the screen, and clicked Apply.',
            )
          }
        }),
      ], 'screen-session-takeover.lifecycle')
    },
  })
}
