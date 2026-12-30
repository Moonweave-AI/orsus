/** Shared setup of the browser runtime tests: a fake browser, a temporary workspace, and resolved settings. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { Config, resolveConfig } from '../../src/config.ts'
import { PROFILE_POLICY } from '../../src/policy.ts'
import { EnvironmentBrowser } from '../../src/chromium.ts'
import { FakeBrowser } from './fake-browser.ts'
import { fakeWorld, type FakeWorld } from './fake-world.ts'

/** A started fake browser, workspace, and the settings that point the runtime at them. */
export interface Rig {
  readonly browser: FakeBrowser
  readonly dir: string
  readonly config: Readonly<Config>
  readonly policyPath: string
  readonly world: FakeWorld
  /** Remove everything the rig created. */
  dispose(): Promise<void>
}

/**
 * Start a fake browser and temporary workspace.
 * @param overrides - settings that replace the test defaults.
 * @returns the rig; dispose it after the test.
 */
export async function createRig(overrides: Partial<Config> = {}): Promise<Rig> {
  const browser = new FakeBrowser()
  const port = await browser.listen()
  const dir = await mkdtemp(join(tmpdir(), 'browser-env-'))
  const config = resolveConfig(Config({
    chromiumCommand: 'fake-chromium', cdpPort: port, pollIntervalMs: 5, startTimeoutMs: 2000, stopGraceMs: 500,
    profileDir: '/tmp/browser-profile', ...overrides,
  }))
  // The image carries the policy; the runtime only reads it.
  const policyDir = join(dir, 'policies')
  const policyPath = join(policyDir, config.policyFileName)
  await mkdir(policyDir, { recursive: true })
  await writeFile(policyPath, JSON.stringify(PROFILE_POLICY))
  const world = fakeWorld(dir)
  return {
    browser, dir, config, policyPath, world,
    dispose: async () => { await browser.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) },
  }
}

/**
 * Start an environment browser in a rig.
 * @param rig - test rig.
 * @param signal - cancels startup.
 * @returns the ready browser.
 */
export function startBrowser(rig: Rig, signal: AbortSignal = new AbortController().signal): Promise<EnvironmentBrowser> {
  return EnvironmentBrowser.start(rig.world.world, rig.config, systemClock, signal)
}
