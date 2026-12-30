/**
 * Resource metering of running environments: CPU seconds, GPU seconds, and disk are sampled from the
 * provider on an interval and handed to a usage sink under the owner's account.
 * @module @moonweaveai/orsus-experimental-environment/metering
 */

import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { EnvironmentUsageSink } from './host-types.ts'
import type { EnvironmentId } from './ids.ts'
import type { EnvironmentOwner, EnvironmentStats, EnvironmentUsageOwner } from './types.ts'

/**
 * Map an environment owner to the budget account owner that pays for it. Residents and projects pay
 * under their own kind. Session and human owners have no budget account kind and are not metered.
 * @param owner - environment owner.
 * @returns the account owner, or `undefined` when the owner is not metered.
 */
export function usageOwnerOf(owner: EnvironmentOwner): EnvironmentUsageOwner | undefined {
  switch (owner.kind) {
    case 'resident':
    case 'project':
      return { kind: owner.kind, ref: owner.id }
    case 'session':
    case 'human':
    case 'ssh-profile':
      return undefined
    /* v8 ignore next 2 -- closed EnvironmentOwner union. */
    default:
      return assertNever(owner, 'EnvironmentOwner')
  }
}

/** Collaborators of {@link EnvironmentMeter}. */
export interface EnvironmentMeterDeps {
  /** Clock owning the sampling timer. */
  readonly clock: Clock
  /** Receives each sample. */
  readonly sink: EnvironmentUsageSink
  /** Milliseconds between samples of every tracked environment. */
  readonly intervalMs: number
  /** Reads provider statistics of one environment, or `undefined` when it cannot be read. */
  readonly stats: (id: EnvironmentId) => Promise<EnvironmentStats>
  /** Resolves the owner of an environment. */
  readonly ownerOf: (id: EnvironmentId) => EnvironmentOwner
  /** Registers an operation the service awaits before it finishes disposing. */
  readonly track: (operation: Promise<unknown>) => void
  /** Logs a contained failure. */
  readonly warn: (message: string, error: unknown) => void
}

interface Baseline {
  cpuSeconds: number
  gpuSeconds: number
}

/**
 * Samples tracked environments. The first sample of an environment sets its baseline and charges
 * nothing; later samples charge the counter difference, and a counter that went backwards (the
 * provider restarted its instance) charges its new value.
 */
export class EnvironmentMeter {
  private readonly baselines = new Map<EnvironmentId, Baseline | undefined>()
  private readonly chains = new Map<EnvironmentId, Promise<void>>()
  private timer: TimerHandle | undefined
  private disposed = false

  /** @param deps - service-supplied collaborators. */
  constructor(private readonly deps: EnvironmentMeterDeps) {}

  /**
   * Start sampling an environment that is running.
   * @param id - environment id.
   */
  track(id: EnvironmentId): void {
    if (this.disposed || this.baselines.has(id) || usageOwnerOf(this.deps.ownerOf(id)) === undefined) return
    this.baselines.set(id, undefined)
    this.deps.track(this.sample(id))
    this.arm()
  }

  /**
   * Take a last sample and stop sampling; call it before the environment stops.
   * @param id - environment id.
   * @returns resolution once the sample is recorded or has failed.
   */
  async flush(id: EnvironmentId): Promise<void> {
    if (!this.baselines.has(id)) return
    await this.sample(id)
    this.baselines.delete(id)
    this.clearWhenIdle()
  }

  /** Stop the timer and forget every environment. */
  dispose(): void {
    this.disposed = true
    this.baselines.clear()
    this.clearWhenIdle()
  }

  private arm(): void {
    if (this.timer !== undefined || this.disposed) return
    this.timer = this.deps.clock.setTimeout(() => {
      this.timer = undefined
      for (const id of this.baselines.keys()) this.deps.track(this.sample(id))
      this.arm()
    }, this.deps.intervalMs)
  }

  private clearWhenIdle(): void {
    if (this.baselines.size > 0 || this.timer === undefined) return
    this.deps.clock.clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Samples one environment after any earlier sample of it, so two samples never charge the same interval. */
  private sample(id: EnvironmentId): Promise<void> {
    const next = (this.chains.get(id) ?? Promise.resolve()).then(() => this.sampleOnce(id))
    this.chains.set(id, next)
    void next.then(() => { if (this.chains.get(id) === next) this.chains.delete(id) })
    return next
  }

  private async sampleOnce(id: EnvironmentId): Promise<void> {
    if (!this.baselines.has(id)) return
    try {
      const stats = await this.deps.stats(id)
      // The environment may have been flushed or the meter disposed while the provider answered.
      if (!this.baselines.has(id)) return
      const previous = this.baselines.get(id)
      const gpuSeconds = stats.gpuSeconds ?? 0
      this.baselines.set(id, { cpuSeconds: stats.cpuSeconds, gpuSeconds })
      const owner = usageOwnerOf(this.deps.ownerOf(id))
      if (previous === undefined || owner === undefined) return
      await this.deps.sink.recordEnvironmentUsage({
        owner,
        environmentId: id,
        at: this.deps.clock.now().getTime(),
        cpuSeconds: delta(previous.cpuSeconds, stats.cpuSeconds),
        gpuSeconds: delta(previous.gpuSeconds, gpuSeconds),
        ...(stats.diskMiB === undefined ? {} : { diskMiB: stats.diskMiB }),
      })
    } catch (error: unknown) {
      this.deps.warn(`Could not meter environment '${id}'.`, error)
    }
  }
}

function delta(previous: number, current: number): number {
  return current >= previous ? current - previous : current
}
