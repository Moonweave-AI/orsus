/**
 * Keyless recorded-session fixture exercising CU-13 teach-vs-do end-to-end:
 * opens a host screen session in `ready` state on `agent/created` so Turn 1 receives the
 * `screen-session:teach-or-do` system prompt section, runs a Turn 1 teach flow (`cua.screenshot`
 * followed by `cua.annotate` with numbered marks and zero OS input dispatches), verifies
 * `ctx.screenSession` enters `teaching` with the configured 20 s mark lifetime timer, then
 * transitions cleanly via `continueFromTeaching()` on `"Do it, and email it to Yuki."` into
 * Turn 2 `working` on the same bound Session reusing the annotated target coordinates.
 */

import { Buffer } from 'node:buffer'
import type { Context } from '@moonweaveai/cordis'
import type { Clock, ClockCallback, TimerHandle } from '@moonweaveai/orsus-util-time'
import type { ScreenSessionHandle } from '../../../packages/experimental/screen-session/src/index.ts'
import type { DriverCaptureOptions, DriverCaptureResult } from '../../../packages/experimental/computer-use-host-screen/src/index.ts'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { createUserMessage } = await loadFixtureModule('packages/llm/llm/src/index.ts') as typeof import('@moonweaveai/orsus-llm')
const { normalizeTimerDelay } = await loadFixtureModule('packages/util/time/src/index.ts') as typeof import('@moonweaveai/orsus-util-time')
const { default: ComputerUseRegistry } = await loadFixtureModule('packages/computer-use/computer-use/src/index.ts') as typeof import('../../../packages/computer-use/computer-use/src/index.ts')
const { Config: ScreenSessionConfig, createScreenSessionPlugin, DisplayId } = await loadFixtureModule('packages/experimental/screen-session/src/index.ts') as typeof import('../../../packages/experimental/screen-session/src/index.ts')
const { createHostScreenPlugin, FakeHostScreenDriver } = await loadFixtureModule('packages/experimental/computer-use-host-screen/src/index.ts') as typeof import('../../../packages/experimental/computer-use-host-screen/src/index.ts')
export const name = 'screen-session-teach-fixture'

// Fixed 160x100 PNG fixture keeps SHA-256 attachment hashes byte-identical across macOS and Linux CI.
const TEACH_SCREEN_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAsklEQVR42u3RAQkAAAgEsY9hDCPZP4U1RAaX4Jbq0eNiAWABFmABFmABFmDAAizAAizAAizAgAVYgAVYgAVYgAUYsAALsAALsAALMGABFmABFmABFmDAAizAAizAAizAAgxYgAVYgAVYgAUYsAALsAALsAALMGAXAAuwAAuwAAuwAAMWYAEWYAEWYAEGLMACLMACLMACLMCABViABViABViAAQuwAAuwAAuwAAMWYAHWvRbCegZoNikDdgAAAABJRU5ErkJggg=='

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
}

class TeachSnapshotDriver extends FakeHostScreenDriver {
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

  override captureDisplay(options?: DriverCaptureOptions): Promise<DriverCaptureResult> {
    options?.signal?.throwIfAborted()
    const raw = Buffer.from(TEACH_SCREEN_PNG_BASE64, 'base64')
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
}

/**
 * Mount `ComputerUseRegistry`, `ctx.screenSession`, `computer-use-host-screen`, and the
 * deterministic teach -> `"Do it, and …"` lifecycle hooks for `screen-session-teach`.
 * @param ctx - Host Cordis context.
 */
export async function apply(ctx: Context): Promise<void> {
  const clock = new DeterministicFixtureClock(Date.UTC(2026, 11, 16, 14, 0, 0))
  const driver = new TeachSnapshotDriver(clock)
  const handles = new Map<string, ScreenSessionHandle>()
  const followUpQueued = new Set<string>()

  if (ctx.get('computerUse') === undefined) {
    await ctx.plugin(ComputerUseRegistry)
  }
  await ctx.plugin(createScreenSessionPlugin({ clock }), ScreenSessionConfig({
    teachMarkLifetimeMs: 20_000,
  }))
  await ctx.plugin(createHostScreenPlugin({ driver, clock }), {
    captureFormat: 'png',
  })

  await ctx.plugin({
    name: 'screen-session-teach-wire',
    inject: ['screenSession'],
    apply: (inner: Context) => {
      inner.effect(() => [
        inner.on('agent/created', async ({ agent }) => {
          if (handles.has(agent.session.id)) return
          const spec = inner.screenSession.resolve({
            session: agent.session.id,
            modelRoute: {
              provider: 'orsus-official',
              model: 'orsus-v4-flash',
              inputModalities: ['text', 'image'],
            },
          })
          // Open in `ready` state before Turn 1 prompt assembly so `screen-session:teach-or-do` is included.
          const handle = await inner.screenSession.open(spec, { kind: 'human', id: 'person-1' })
          handles.set(agent.session.id, handle)
        }),
        inner.on('agent/turn-stopping', ({ agent }) => {
          const handle = handles.get(agent.session.id)
          if (handle === undefined) return
          const snap = inner.screenSession.get(handle.id)
          if (snap === undefined || snap.state.kind === 'finished') return

          if (!followUpQueued.has(agent.session.id)) {
            if (snap.state.kind !== 'teaching') {
              throw new Error(`Expected Turn 1 teach flow to end in "teaching", got "${snap.state.kind}".`)
            }
            if (snap.state.marks.length !== 2) {
              throw new Error(`Expected 2 numbered teach marks after cua.annotate, got ${String(snap.state.marks.length)}.`)
            }
            if (snap.teachMarksExpiresAt !== clock.now().getTime() + 20_000) {
              throw new Error(`Expected 20 s teach mark lifetime, got ${String(snap.teachMarksExpiresAt)}.`)
            }
            if (driver.dispatchedInputs.length !== 0) {
              throw new Error(`Teach turn must dispatch zero OS inputs, got ${String(driver.dispatchedInputs.length)}.`)
            }

            followUpQueued.add(agent.session.id)
            const followUpText = 'Do it, and email it to Yuki.'
            const transition = inner.screenSession.continueFromTeaching(handle.id, { followUp: followUpText })
            if (transition.reusedMarks.length !== 2 || transition.state.kind !== 'working') {
              throw new Error('Expected continueFromTeaching() to return both marks and transition into working.')
            }
            agent.inbox.append('next-turn', createUserMessage({
              content: [{ type: 'text', text: followUpText }],
              source: { kind: 'user' },
            }))
            return
          }

          if (driver.dispatchedInputs.length !== 2) {
            throw new Error(`Expected Turn 2 do flow to dispatch 2 click inputs, got ${String(driver.dispatchedInputs.length)}.`)
          }
          inner.screenSession.markInputVerified(handle.id)
          inner.screenSession.finish(
            handle.id,
            'done',
            'Taught export steps with numbered annotate marks and executed the follow-up on the same session.',
          )
        }),
      ], 'screen-session-teach.lifecycle')
    },
  })
}
