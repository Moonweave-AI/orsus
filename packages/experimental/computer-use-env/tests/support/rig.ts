/** Shared setup: scripted worlds, a fake clock, and a pool over them. */
import { createFakeClock, type FakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { WorldOpener } from '@moonweaveai/dsh-experimental-browser-use-env'
import { Config, resolveConfig, type ResolvedConfig } from '../../src/config.ts'
import { DesktopPool } from '../../src/desktop.ts'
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
 * @returns the rig.
 */
export function createRig(overrides: Partial<Config> = {}): Rig {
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
  const pool = new DesktopPool(open, config, clock, (message) => { warnings.push(message) })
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
