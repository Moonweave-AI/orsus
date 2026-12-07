/**
 * Defaulting of a charter `heartbeat` section into a {@link HeartbeatSpec}.
 * @module @moonweaveai/cantilune-experimental-heartbeat/resolve
 */

import type { CharterHeartbeat } from '@moonweaveai/cantilune-experimental-resident/types'
import { HeartbeatError } from './errors.ts'
import type { HeartbeatSpec } from './types.ts'

/** Plugin settings that fill the fields a charter section leaves out. */
export interface HeartbeatDefaults {
  readonly intervalMinutes: number
  readonly jitterMinutes: number
  readonly timeZone: string
  readonly idleBudgetShare: number
}

/**
 * Apply the plugin defaults to a charter section.
 * @param section - the resident's charter `heartbeat` section.
 * @param defaults - plugin settings for omitted fields.
 * @returns the spec with every field set.
 * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the interval and jitter that result do not satisfy `0 <= jitter < interval`.
 */
export function resolveHeartbeatSpec(section: CharterHeartbeat, defaults: HeartbeatDefaults): HeartbeatSpec {
  const intervalMinutes = section.intervalMinutes ?? defaults.intervalMinutes
  const jitterMinutes = section.jitterMinutes ?? defaults.jitterMinutes
  if (jitterMinutes >= intervalMinutes) {
    throw new HeartbeatError(
      `heartbeat jitterMinutes (${jitterMinutes}) must be below intervalMinutes (${intervalMinutes})`, 'HEARTBEAT_INVALID_SPEC',
    )
  }
  return {
    intervalMinutes,
    jitterMinutes,
    timeZone: section.timeZone ?? defaults.timeZone,
    ...section.activeHours === undefined ? {} : { activeHours: section.activeHours },
    quietHours: section.quietHours ?? [],
    checklist: section.checklist ?? [],
    idleBudgetShare: section.idleBudgetShare ?? defaults.idleBudgetShare,
  }
}
