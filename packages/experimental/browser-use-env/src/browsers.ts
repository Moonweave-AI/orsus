/** One browser per environment, shared by the Agents bound to it. @module */

import type { Clock } from '@moonweaveai/dsh-util-time'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { Config } from './config.ts'
import { EnvironmentBrowser } from './chromium.ts'
import { BrowserEnvironmentError } from './errors.ts'
import type { WorldOpener } from './world.ts'

/** A reference on a shared environment browser. */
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
}

/** A browser that never started has nothing to stop; its start failure reached the callers waiting for it. */
function neverStarted(): void {}

/** Starts a browser on first use of an environment and stops it with its last user. */
export class BrowserPool {
  private readonly entries = new Map<EnvironmentId, Entry>()
  private readonly stopping = new Set<Promise<void>>()
  private disposed = false

  /**
   * @param worlds - opens environment execution worlds.
   * @param config - resolved settings.
   * @param clock - clock owning readiness and stop timers.
   * @param warn - reports a background stop that failed; the pool has no caller left to throw to.
   */
  constructor(
    private readonly worlds: WorldOpener,
    private readonly config: Readonly<Config>,
    private readonly clock: Clock,
    private readonly warn: (message: string, error: unknown) => void,
  ) {}

  /**
   * Reference the environment's browser, starting it when no Agent is using one.
   * @param environmentId - environment to run in.
   * @param workspace - working directory inside it.
   * @param signal - stops this caller waiting; a start other callers wait for continues.
   * @returns the reference.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CLOSED` after disposal, or the start failures of {@link EnvironmentBrowser.start}.
   */
  async acquire(environmentId: EnvironmentId, workspace: string, signal: AbortSignal): Promise<BrowserHandle> {
    if (this.disposed) throw new BrowserEnvironmentError('The browser runtime is closed.', 'BROWSER_ENV_CLOSED')
    signal.throwIfAborted()
    let entry = this.entries.get(environmentId)
    if (entry === undefined) {
      const abort = new AbortController()
      entry = {
        count: 0, abort,
        start: this.worlds({ environmentId, workspace, signal: abort.signal })
          .then(world => EnvironmentBrowser.start(world, this.config, this.clock, abort.signal)),
      }
      this.entries.set(environmentId, entry)
      const started = entry
      started.start.then(
        (browser) => {
          void browser.ended.then(() => {
            // A released or replaced entry already has its stop in flight.
            if (this.entries.get(environmentId) !== started) return
            this.entries.delete(environmentId)
            this.track(browser.stop())
          })
        },
        () => { if (this.entries.get(environmentId) === started) this.entries.delete(environmentId) },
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
      if (this.entries.get(environmentId) === held) this.entries.delete(environmentId)
      held.abort.abort()
      this.track(held.start.then(browser => browser.stop(), neverStarted))
    }
    try {
      const browser = await new Promise<EnvironmentBrowser>((resolve, reject) => {
        const aborted = (): void => { reject(signal.reason as Error) }
        signal.addEventListener('abort', aborted, { once: true })
        held.start.then(resolve, reject).finally(() => { signal.removeEventListener('abort', aborted) })
      })
      return { browser, release }
    } catch (error) {
      release()
      throw error
    }
  }

  /**
   * Stop every browser and refuse further acquisitions.
   * @returns resolution once no browser process, relay, or lease remains.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    for (const entry of this.entries.values()) {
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
