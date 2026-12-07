/** Reviewed workload constants of the organization benchmarks; importing this module has no side effects. */

import type { CronWindow } from '@moonweaveai/cantilune-experimental-resident/types'

/** Trigger events delivered per admission sample. */
export const ADMISSION_EVENT_COUNT = 1000
/** Residents the admission events spread over; the last one is inside quiet hours for the whole run. */
export const ADMISSION_RESIDENT_COUNT = 8
/** Fake time before an admission event, longer than every duty cooldown. */
export const EVENT_SPACING_MS = 10_000
/** Fake time before an event that repeats its predecessor's dedupe key, inside the duty cooldown. */
export const REPEAT_SPACING_MS = 500
/** Deliveries in the head and tail windows of the ledger-growth check. */
export const GROWTH_WINDOW = 100
/** Quiet hours covering 10:00 to 20:00 UTC every day, which contains the whole simulated run. */
export const QUIET_HOURS: readonly CronWindow[] = [{ cron: '0 10 * * *', durationMinutes: 600 }]

/** Residents with a heartbeat. */
export const HEARTBEAT_RESIDENT_COUNT = 24
/** Simulated hours of idle heartbeats. */
export const HEARTBEAT_HOURS = 24
/** Seed of the heartbeat jitter source. */
export const HEARTBEAT_SEED = 20_261_111

/** Threads of the bus fan-out phase, each with {@link BUS_THREAD_SIZE} residents. */
export const BUS_THREAD_COUNT = 100
/** Residents per fan-out thread. */
export const BUS_THREAD_SIZE = 4
/** Envelopes sent in the fan-out phase; every ordered resident pair stays below the hourly pair limit. */
export const BUS_FANOUT_SENDS = 2000
/** Sends from one resident to one other in the limit phase; the plugin default admits 30 per hour. */
export const BUS_HOT_PAIR_SENDS = 100
/** Reply chains in the hop phase. */
export const BUS_CHAIN_COUNT = 50
/** Residents per chain; with the default hop limit of 6, the send to the ninth escalates. */
export const BUS_CHAIN_LENGTH = 9
/** Sends in the head and tail windows of the fan-out growth check. */
export const BUS_GROWTH_WINDOW = 200
