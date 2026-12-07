/**
 * In-process registry of supervised Chromium instances running inside environments, so browser and desktop
 * consumers attach to the same supervised browser instance rather than launching competing browsers.
 * @module @moonweaveai/cantilune-experimental-environment/supervised-browser
 */

import type { EnvironmentId } from './ids.ts'
import type { EnvironmentOwner, EnvironmentSupervisedBrowser } from './types.ts'

function scopeKey(environmentId: EnvironmentId, owner: EnvironmentOwner | undefined): string {
  return owner === undefined ? environmentId : `${environmentId}::${owner.kind}:${owner.id}`
}

/**
 * Tracks active {@link EnvironmentSupervisedBrowser} handles keyed by `(environmentId, owner)`.
 */
export class SupervisedBrowserRegistry {
  private readonly entries = new Map<string, EnvironmentSupervisedBrowser>()

  /**
   * Register a supervised Chromium instance for its `(environmentId, owner)` scope.
   * @param browser - live supervised browser handle.
   * @returns an idempotent disposer that removes only this registration.
   */
  register(browser: EnvironmentSupervisedBrowser): () => void {
    const key = scopeKey(browser.environmentId, browser.owner)
    this.entries.set(key, browser)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.entries.get(key) === browser) this.entries.delete(key)
    }
  }

  /**
   * Look up the live supervised browser for an environment and optional owner.
   * When `owner` is supplied, matches that exact `(environmentId, owner)` scope; otherwise returns an ownerless
   * entry for `environmentId` first or the first live registered browser for `environmentId`.
   * @param environmentId - target environment id.
   * @param owner - optional owner/resident scope.
   * @returns the matching live supervised browser, or `undefined` when none is registered or alive.
   */
  get(environmentId: EnvironmentId, owner?: EnvironmentOwner): EnvironmentSupervisedBrowser | undefined {
    const exact = this.entries.get(scopeKey(environmentId, owner))
    if (exact?.alive === true) return exact
    if (owner !== undefined) return undefined
    for (const candidate of this.entries.values()) {
      if (candidate.environmentId === environmentId && candidate.alive) return candidate
    }
    return undefined
  }

  /**
   * List all live supervised browsers registered for `environmentId`.
   * @param environmentId - target environment id.
   * @returns live supervised browser handles for the environment.
   */
  list(environmentId: EnvironmentId): readonly EnvironmentSupervisedBrowser[] {
    const results: EnvironmentSupervisedBrowser[] = []
    for (const candidate of this.entries.values()) {
      if (candidate.environmentId === environmentId && candidate.alive) results.push(candidate)
    }
    return results
  }

  /** Remove all registered supervised browser entries. */
  dispose(): void {
    this.entries.clear()
  }
}
