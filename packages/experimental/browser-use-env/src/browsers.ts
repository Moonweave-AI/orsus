/** Per-(environment, owner) supervised Chromium pool shared across turns and browser/desktop views. @module */

import type { Clock } from '@moonweaveai/orsus-util-time'
import type {
  EnvironmentId,
  EnvironmentOwner,
  EnvironmentSupervisedBrowser,
} from '@moonweaveai/orsus-experimental-environment'
import type { Config } from './config.ts'
import { EnvironmentBrowser } from './chromium.ts'
import { BrowserEnvironmentError } from './errors.ts'
import type { WorldOpener } from './world.ts'

/** Registers a live supervised browser handle on the environment and returns its disposer. */
export type SupervisedBrowserRegistration = (browser: EnvironmentSupervisedBrowser) => () => void

/**
 * Format an owner scope string for per-resident supervision keys.
 * @param owner - owning principal, or `undefined` when unscoped.
 * @returns `<kind>:<id>`, or `undefined` when `owner` is absent.
 */
export function ownerScopeKey(owner?: EnvironmentOwner): string | undefined {
  return owner === undefined ? undefined : `${owner.kind}:${owner.id}`
}

/**
 * Derive the pool supervision key for `(environmentId, owner)`.
 * Distinct residents never share a browser process, profile, or cookie jar.
 * @param environmentId - target environment id.
 * @param owner - owning principal, or `undefined` when shared across an ownerless environment.
 * @returns stable supervision key.
 */
export function browserScopeKey(environmentId: EnvironmentId, owner?: EnvironmentOwner): string {
  const scope = ownerScopeKey(owner)
  return scope === undefined ? environmentId : `${environmentId}::${scope}`
}

/** A reference on a supervised environment browser. */
export interface BrowserHandle {
  /** The running browser. */
  readonly browser: EnvironmentBrowser
  /**
   * Drop this reference; the browser stops in the background with its last reference. Idempotent.
   */
  release(): void
}

interface Entry {
  count: number
  readonly abort: AbortController
  readonly start: Promise<EnvironmentBrowser>
  unregister: (() => void) | undefined
}

/** A browser that never started has nothing to stop; its start failure reached the callers waiting for it. */
function neverStarted(): void {}

/** Starts a supervised browser on first use of an `(environmentId, owner)` scope and stops it with its last user. */
export class BrowserPool {
  private readonly entries = new Map<string, Entry>()
  private readonly stopping = new Set<Promise<void>>()
  private disposed = false

  /**
   * @param worlds - opens environment execution worlds.
   * @param config - resolved settings.
   * @param clock - clock owning readiness and stop timers.
   * @param warn - reports a background stop that failed; the pool has no caller left to throw to.
   * @param registerSupervisedBrowser - optional callback publishing live supervised browser handles to the environment.
   */
  constructor(
    private readonly worlds: WorldOpener,
    private readonly config: Readonly<Config>,
    private readonly clock: Clock,
    private readonly warn: (message: string, error: unknown) => void,
    private readonly registerSupervisedBrowser?: SupervisedBrowserRegistration,
  ) {}

  /**
   * Reference the supervised browser for `(environmentId, owner)`, starting it when none is running.
   * @param environmentId - environment to run in.
   * @param workspace - working directory inside it.
   * @param signal - stops this caller waiting; a start other callers wait for continues.
   * @param owner - optional owning principal (such as a resident) isolating browser supervision and profile path.
   * @returns the reference.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CLOSED` after disposal, or the start failures of {@link EnvironmentBrowser.start}.
   */
  async acquire(
    environmentId: EnvironmentId,
    workspace: string,
    signal: AbortSignal,
    owner?: EnvironmentOwner,
  ): Promise<BrowserHandle> {
    if (this.disposed) throw new BrowserEnvironmentError('The browser runtime is closed.', 'BROWSER_ENV_CLOSED')
    signal.throwIfAborted()
    const key = browserScopeKey(environmentId, owner)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let entry = this.entries.get(key)
      if (entry === undefined) {
        const abort = new AbortController()
        entry = {
          count: 0, abort,
          start: this.worlds({ environmentId, workspace, signal: abort.signal })
            .then(world => EnvironmentBrowser.start(world, this.config, this.clock, abort.signal, { owner })),
          unregister: undefined,
        }
        this.entries.set(key, entry)
        const started = entry
        started.start.then(
          (browser) => {
            if (this.entries.get(key) === started && this.registerSupervisedBrowser !== undefined) {
              started.unregister = this.registerSupervisedBrowser({
                environmentId,
                ...(owner === undefined ? {} : { owner }),
                profileDir: browser.profileDir,
                cdpPort: browser.cdpPort,
                ...(browser.display === undefined ? {} : { display: browser.display }),
                wsPath: browser.wsPath,
                get alive(): boolean { return browser.alive },
              })
            }
            void browser.ended.then(() => {
              started.unregister?.()
              started.unregister = undefined
              // A released or replaced entry already has its stop in flight.
              if (this.entries.get(key) !== started) return
              this.entries.delete(key)
              this.track(browser.stop())
            })
          },
          () => { if (this.entries.get(key) === started) this.entries.delete(key) },
        )
      }
      const held = entry
      held.count += 1
      let released = false
      const release = (): void => {
        if (released) return
        released = true
        held.count -= 1
        if (held.count > 0) return
        if (this.entries.get(key) === held) this.entries.delete(key)
        held.unregister?.()
        held.unregister = undefined
        held.abort.abort()
        this.track(held.start.then(browser => browser.stop(), neverStarted))
      }
      try {
        const browser = await new Promise<EnvironmentBrowser>((resolve, reject) => {
          const aborted = (): void => { reject(signal.reason as Error) }
          signal.addEventListener('abort', aborted, { once: true })
          held.start.then(resolve, reject).finally(() => { signal.removeEventListener('abort', aborted) })
        })
        if (!browser.alive && attempt === 0) {
          if (this.entries.get(key) === held) {
            this.entries.delete(key)
            held.unregister?.()
            held.unregister = undefined
            this.track(browser.stop())
          }
          release()
          continue
        }
        return { browser, release }
      } catch (error) {
        release()
        throw error
      }
    }
    /* v8 ignore next -- loop returns or throws within two attempts */
    throw new BrowserEnvironmentError('The browser exited before becoming usable.', 'BROWSER_ENV_START')
  }

  /**
   * Evict a known-dead or unresponsive browser entry from the pool so the next acquisition starts a fresh instance.
   * @param environmentId - environment owning the browser.
   * @param browser - dead browser instance to evict if still current.
   * @param owner - optional owning principal scoping the pool key.
   * @returns resolution once eviction and stop scheduling complete.
   */
  async invalidate(environmentId: EnvironmentId, browser: EnvironmentBrowser, owner?: EnvironmentOwner): Promise<void> {
    const key = browserScopeKey(environmentId, owner)
    const entry = this.entries.get(key)
    if (entry === undefined) return
    const current = await entry.start.catch(() => undefined)
    if (current !== browser || this.entries.get(key) !== entry) return
    this.entries.delete(key)
    entry.unregister?.()
    entry.unregister = undefined
    entry.abort.abort()
    this.track(browser.stop())
  }

  /**
   * Stop every browser and refuse further acquisitions.
   * @returns resolution once no browser process, relay, or lease remains.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    for (const entry of this.entries.values()) {
      entry.unregister?.()
      entry.unregister = undefined
      entry.abort.abort()
      this.track(entry.start.then(browser => browser.stop(), neverStarted))
    }
    this.entries.clear()
    await Promise.all([...this.stopping])
  }

  private track(operation: Promise<void>): void {
    const tracked = operation
      .catch((error: unknown) => { this.warn('An environment browser did not stop cleanly.', error) })
      .finally(() => { this.stopping.delete(tracked) })
    this.stopping.add(tracked)
  }
}
