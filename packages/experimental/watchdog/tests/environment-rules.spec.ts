import { describe, expect, it } from 'vitest'
import {
  evaluateEnvironmentCpu, evaluateEnvironmentCrashLoop, evaluateEnvironmentDisk, evaluateEnvironmentEgressFlood,
  type EnvironmentThresholds,
} from '../src/environment-rules.ts'
import { EnvironmentActivity, MAX_ACTIVITY_WINDOW_MINUTES } from '../src/environment-activity.ts'
import type { WatchdogEnvironmentSample } from '../src/types.ts'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'

const thresholds: EnvironmentThresholds = {
  cpuCores: 2, cpuSustainedSeconds: 120, diskMiB: 1000, crashLoopRestarts: 3, egressRequests: 50, egressDenied: 10, windowMinutes: 10,
}
const sample = (overrides: Partial<WatchdogEnvironmentSample> = {}): WatchdogEnvironmentSample => ({
  environmentId: EnvironmentId('env-1'), ownerKind: 'resident', cpuSeconds: 0, diskMiB: 10, restarts: 0, egressRequests: 0, egressDenied: 0, ...overrides,
})

describe('environment rules', () => {
  it('trips CPU only when the rate is above the limit for the sustained time', () => {
    expect(evaluateEnvironmentCpu(sample(), 2, 500, thresholds)).toBeUndefined()
    expect(evaluateEnvironmentCpu(sample(), 3, 119, thresholds)).toBeUndefined()
    expect(evaluateEnvironmentCpu(sample(), 3.456, 120, thresholds)).toEqual({
      triggered: true, rule: 'environment-cpu-runaway', action: 'suspend-environment', target: 'env-1',
      evidence: {
        environmentId: EnvironmentId('env-1'), ownerKind: 'resident', cores: 3.46, limitCores: 2, overSeconds: 120, sustainedSeconds: 120,
      },
    })
  })

  it('trips disk above the limit and never for an unmeasured disk', () => {
    expect(evaluateEnvironmentDisk(sample({ diskMiB: 1000 }), thresholds)).toBeUndefined()
    expect(evaluateEnvironmentDisk(sample({ diskMiB: null }), thresholds)).toBeUndefined()
    expect(evaluateEnvironmentDisk(sample({ diskMiB: 1001 }), thresholds)).toMatchObject({
      rule: 'environment-disk-runaway', evidence: { diskMiB: 1001, limitMiB: 1000 },
    })
  })

  it('trips a crash loop at the restart limit', () => {
    expect(evaluateEnvironmentCrashLoop(sample({ restarts: 2 }), thresholds)).toBeUndefined()
    expect(evaluateEnvironmentCrashLoop(sample({ restarts: 3 }), thresholds)).toMatchObject({
      rule: 'environment-crash-loop', evidence: { restarts: 3, limit: 3, windowMinutes: 10 },
    })
  })

  it('trips an egress flood on either request volume or denials', () => {
    expect(evaluateEnvironmentEgressFlood(sample({ egressRequests: 49, egressDenied: 9 }), thresholds)).toBeUndefined()
    expect(evaluateEnvironmentEgressFlood(sample({ egressRequests: 50 }), thresholds)).toMatchObject({ rule: 'environment-egress-flood' })
    expect(evaluateEnvironmentEgressFlood(sample({ egressDenied: 10 }), thresholds)).toMatchObject({
      evidence: { egressDenied: 10, deniedLimit: 10 },
    })
  })
})

describe('EnvironmentActivity', () => {
  const MIN = 60_000
  const T0 = 1_700_000_000_000

  it('counts exits and egress inside the window and leaves older events out', () => {
    const activity = new EnvironmentActivity()
    activity.recordExit(EnvironmentId('e'), T0)
    activity.recordEgress(EnvironmentId('e'), T0 + 5 * MIN, true)
    activity.recordEgress(EnvironmentId('e'), T0 + 5 * MIN, false)
    expect(activity.counts(EnvironmentId('e'), T0 + 6 * MIN, 10)).toEqual({ restarts: 1, egressRequests: 2, egressDenied: 1 })
    expect(activity.counts(EnvironmentId('e'), T0 + 12 * MIN, 10)).toEqual({ restarts: 0, egressRequests: 2, egressDenied: 1 })
    expect(activity.counts(EnvironmentId('other'), T0, 10)).toEqual({ restarts: 0, egressRequests: 0, egressDenied: 0 })
  })

  it('drops buckets older than the longest window and forgets a destroyed environment', () => {
    const activity = new EnvironmentActivity()
    activity.recordExit(EnvironmentId('e'), T0)
    activity.recordExit(EnvironmentId('e'), T0 + (MAX_ACTIVITY_WINDOW_MINUTES + 2) * MIN)
    expect(activity.counts(EnvironmentId('e'), T0 + (MAX_ACTIVITY_WINDOW_MINUTES + 2) * MIN, MAX_ACTIVITY_WINDOW_MINUTES).restarts).toBe(1)
    activity.forget(EnvironmentId('e'))
    expect(activity.counts(EnvironmentId('e'), T0 + (MAX_ACTIVITY_WINDOW_MINUTES + 2) * MIN, MAX_ACTIVITY_WINDOW_MINUTES).restarts).toBe(0)
  })
})
