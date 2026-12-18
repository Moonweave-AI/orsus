/** Shared setup: scripted worlds, a fake clock, and a pool over them. */
import { createFakeClock, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import type { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type { WorldOpener } from '@moonweaveai/orsus-experimental-browser-use-env'
import { Config, resolveConfig, type ResolvedConfig } from '../../src/config.ts'
import { DesktopPool, type OwnedDisplay } from '../../src/desktop.ts'
import { fakeWorld, type FakeWorld } from './fake-world.ts'

/** Environment id used by the tests. */
export const ENVIRONMENT = 'env-1' as EnvironmentId

/** Pool, clock, and the worlds opened so far. */
export interface Rig {
  readonly clock: FakeClock
  readonly config: ResolvedConfig
  readonly pool: DesktopPool
  /** Worlds opened by the pool, in order. */
  readonly worlds: FakeWorld[]
  /** Background stop failures the pool reported. */
  readonly warnings: string[]
  /** Customizes each world right after it opens. */
  readonly hooks: { onWorld: (world: FakeWorld) => void }
}

/**
 * Build a rig.
 * @param overrides - settings that replace the test defaults.
 * @param display - the environment's own on-demand display; absent when the environment has none.
 * @returns the rig.
 */
export function createRig(overrides: Partial<Config> = {}, display?: OwnedDisplay): Rig {
  const clock = createFakeClock(new Date('2026-12-04T08:00:00.000Z'))
  const config = resolveConfig(Config({
    idleStopMs: 1000, startTimeoutMs: 1000, pollIntervalMs: 100, stopGraceMs: 200,
    commandTimeoutMs: 500, launchTimeoutMs: 600, ...overrides,
  }))
  const worlds: FakeWorld[] = []
  const warnings: string[] = []
  const hooks: Rig['hooks'] = { onWorld: () => {} }
  const open: WorldOpener = () => {
    const world = fakeWorld()
    hooks.onWorld(world)
    worlds.push(world)
    return Promise.resolve(world.world)
  }
  const pool = new DesktopPool(open, config, clock, (message) => { warnings.push(message) }, display)
  return { clock, config, pool, worlds, warnings, hooks }
}

/**
 * Advance the fake clock in poll-sized steps until a promise settles.
 * @param rig - rig owning the clock.
 * @param promise - promise to drive to completion.
 * @param step - milliseconds per advance.
 * @returns the promise's outcome.
 */
export async function drive<T>(rig: Pick<Rig, 'clock'>, promise: Promise<T>, step = 50): Promise<T> {
  let settled = false
  const outcome = promise.finally(() => { settled = true })
  void outcome.catch(() => {})
  for (let i = 0; i < 200 && !settled; i += 1) await rig.clock.advance(step)
  return await outcome
}

/** Fake of the environment's on-demand services: one X server at most, started by whichever user asks first. */
export interface FakeOwnedDisplay extends OwnedDisplay {
  /** X servers the environment runs now. */
  servers: number
  /** Services the image declares, in start order; empty means the image has none. */
  services: string[]
  /** Start time of the running services; each start of the environment display takes a new value. */
  startedAt: number | undefined
  /** Calls of `ensure` and `touch`. */
  readonly calls: { ensure: number; touch: number }
  /** Stops the environment's services, as the idle timer or a crashed service does. */
  stop(): void
}

/**
 * Build the fake environment display.
 * @param services - services the image declares.
 * @returns the fake; it models the single X server per display name.
 */
export function fakeOwnedDisplay(services: string[] = ['display', 'vnc', 'browser']): FakeOwnedDisplay {
  const fake: FakeOwnedDisplay = {
    servers: 0, services, startedAt: undefined, calls: { ensure: 0, touch: 0 },
    ensure: () => {
      fake.calls.ensure += 1
      if (fake.services.length === 0) return Promise.resolve(undefined)
      if (fake.servers === 0) fake.startedAt = (fake.startedAt ?? 0) + 1
      fake.servers = 1
      return Promise.resolve({ services: fake.services, startedAt: fake.startedAt })
    },
    running: () => fake.servers === 1,
    touch: () => { fake.calls.touch += 1 },
    stop: () => { fake.servers = 0 },
  }
  return fake
}
