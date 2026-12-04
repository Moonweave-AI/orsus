/**
 * Per-environment counters of restarts and egress requests, bucketed by minute so memory stays bounded.
 * @module @moonweaveai/dsh-experimental-watchdog/environment-activity
 */

/** Longest window a read may ask for; buckets older than this are dropped. */
export const MAX_ACTIVITY_WINDOW_MINUTES = 1440

const MINUTE_MS = 60_000

interface Bucket {
  restarts: number
  egressRequests: number
  egressDenied: number
}

/** Counts of one environment inside a window. */
export interface ActivityCounts {
  readonly restarts: number
  readonly egressRequests: number
  readonly egressDenied: number
}

/** Minute-bucketed activity of every environment the Host has seen. */
export class EnvironmentActivity {
  private readonly buckets = new Map<string, Map<number, Bucket>>()

  /**
   * Count one resume of an environment.
   * @param environmentId - environment that resumed.
   * @param at - epoch milliseconds of the resume.
   */
  recordRestart(environmentId: string, at: number): void {
    this.bucketOf(environmentId, at).restarts += 1
  }

  /**
   * Count one egress request of an environment.
   * @param environmentId - environment that made the request.
   * @param at - epoch milliseconds of the decision.
   * @param denied - whether policy denied it.
   */
  recordEgress(environmentId: string, at: number, denied: boolean): void {
    const bucket = this.bucketOf(environmentId, at)
    bucket.egressRequests += 1
    if (denied) bucket.egressDenied += 1
  }

  /**
   * Sum an environment's counters inside a window ending now.
   * @param environmentId - environment to read.
   * @param now - epoch milliseconds of the read.
   * @param windowMinutes - window length, at most {@link MAX_ACTIVITY_WINDOW_MINUTES}.
   * @returns the counts; zero for an environment with no activity.
   */
  counts(environmentId: string, now: number, windowMinutes: number): ActivityCounts {
    const since = now - windowMinutes * MINUTE_MS
    let restarts = 0
    let egressRequests = 0
    let egressDenied = 0
    for (const [minute, bucket] of this.buckets.get(environmentId) ?? []) {
      if ((minute + 1) * MINUTE_MS <= since) continue
      restarts += bucket.restarts
      egressRequests += bucket.egressRequests
      egressDenied += bucket.egressDenied
    }
    return { restarts, egressRequests, egressDenied }
  }

  /**
   * Drop everything remembered about an environment.
   * @param environmentId - environment that no longer exists.
   */
  forget(environmentId: string): void {
    this.buckets.delete(environmentId)
  }

  private bucketOf(environmentId: string, at: number): Bucket {
    const minute = Math.floor(at / MINUTE_MS)
    const minutes = this.buckets.get(environmentId) ?? new Map<number, Bucket>()
    this.buckets.set(environmentId, minutes)
    for (const old of minutes.keys()) {
      if (old < minute - MAX_ACTIVITY_WINDOW_MINUTES) minutes.delete(old)
    }
    const bucket = minutes.get(minute) ?? { restarts: 0, egressRequests: 0, egressDenied: 0 }
    minutes.set(minute, bucket)
    return bucket
  }
}
