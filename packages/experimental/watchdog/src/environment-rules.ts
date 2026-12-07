/**
 * Watchdog rules over environment samples: runaway CPU or disk, crash loops, and egress floods.
 * Every function is pure; the runner supplies the observed rate and duration.
 * @module @moonweaveai/cantilune-experimental-watchdog/environment-rules
 */

import type { TargetedRuleResult } from './rules.ts'
import type { WatchdogEnvironmentSample } from './types.ts'

/** Limits of the environment rules; the monitor Config validates each one. */
export interface EnvironmentThresholds {
  /** CPU cores an environment may use on average before the rate counts as runaway. */
  readonly cpuCores: number
  /** Seconds the rate must stay above `cpuCores` before the rule trips. */
  readonly cpuSustainedSeconds: number
  /** Disk in MiB above which an environment counts as runaway. */
  readonly diskMiB: number
  /** Unexpected instance exits inside the window at which an environment counts as crash looping. */
  readonly crashLoopRestarts: number
  /** Egress requests inside the window at which an environment counts as flooding. */
  readonly egressRequests: number
  /** Denied egress requests inside the window at which an environment counts as flooding. */
  readonly egressDenied: number
  /** Window, in minutes, of the restart and egress counts. */
  readonly windowMinutes: number
}

function tripped(rule: string, sample: WatchdogEnvironmentSample, evidence: TargetedRuleResult['evidence']): TargetedRuleResult {
  return {
    triggered: true,
    rule,
    action: 'suspend-environment',
    target: sample.environmentId,
    evidence: { environmentId: sample.environmentId, ownerKind: sample.ownerKind, ...evidence },
  }
}

/**
 * Evaluate sustained CPU use.
 * @param sample - the environment's latest sample.
 * @param cores - average cores used since the previous sample.
 * @param overSeconds - seconds the rate has stayed above the limit, zero when it is not above.
 * @param thresholds - environment limits.
 * @returns the tripped result, or undefined.
 */
export function evaluateEnvironmentCpu(
  sample: WatchdogEnvironmentSample,
  cores: number,
  overSeconds: number,
  thresholds: EnvironmentThresholds,
): TargetedRuleResult | undefined {
  if (cores <= thresholds.cpuCores || overSeconds < thresholds.cpuSustainedSeconds) return undefined
  return tripped('environment-cpu-runaway', sample, {
    cores: Math.round(cores * 100) / 100, limitCores: thresholds.cpuCores, overSeconds: Math.floor(overSeconds),
    sustainedSeconds: thresholds.cpuSustainedSeconds,
  })
}

/**
 * Evaluate disk use.
 * @param sample - the environment's latest sample.
 * @param thresholds - environment limits.
 * @returns the tripped result, or undefined; an unmeasured disk never trips.
 */
export function evaluateEnvironmentDisk(
  sample: WatchdogEnvironmentSample,
  thresholds: EnvironmentThresholds,
): TargetedRuleResult | undefined {
  if (sample.diskMiB === null || sample.diskMiB <= thresholds.diskMiB) return undefined
  return tripped('environment-disk-runaway', sample, { diskMiB: sample.diskMiB, limitMiB: thresholds.diskMiB })
}

/**
 * Evaluate unexpected instance exits inside the window.
 * @param sample - the environment's latest sample.
 * @param thresholds - environment limits.
 * @returns the tripped result, or undefined.
 */
export function evaluateEnvironmentCrashLoop(
  sample: WatchdogEnvironmentSample,
  thresholds: EnvironmentThresholds,
): TargetedRuleResult | undefined {
  if (sample.restarts < thresholds.crashLoopRestarts) return undefined
  return tripped('environment-crash-loop', sample, {
    restarts: sample.restarts, limit: thresholds.crashLoopRestarts, windowMinutes: thresholds.windowMinutes,
  })
}

/**
 * Evaluate egress volume and denials inside the window.
 * @param sample - the environment's latest sample.
 * @param thresholds - environment limits.
 * @returns the tripped result, or undefined.
 */
export function evaluateEnvironmentEgressFlood(
  sample: WatchdogEnvironmentSample,
  thresholds: EnvironmentThresholds,
): TargetedRuleResult | undefined {
  if (sample.egressRequests < thresholds.egressRequests && sample.egressDenied < thresholds.egressDenied) return undefined
  return tripped('environment-egress-flood', sample, {
    egressRequests: sample.egressRequests, egressDenied: sample.egressDenied,
    requestLimit: thresholds.egressRequests, deniedLimit: thresholds.egressDenied, windowMinutes: thresholds.windowMinutes,
  })
}
