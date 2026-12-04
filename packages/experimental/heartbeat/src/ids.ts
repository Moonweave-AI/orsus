/**
 * Heartbeat constants and branded ids.
 * @module @moonweaveai/dsh-experimental-heartbeat/ids
 */

import type { Branded } from '@moonweaveai/dsh-brand'

/**
 * The five agenda classes in priority order. A tick lists higher-priority classes first and a full tick drops
 * the items of the lowest classes first.
 */
export const AGENDA_CLASSES = ['check', 'prepare', 'maintain', 'learn', 'reflect'] as const

/** One of {@link AGENDA_CLASSES}. */
export type AgendaClass = (typeof AGENDA_CLASSES)[number]

/** Final assistant text that acknowledges a tick silently, and the `reason` of a tick that needed no model. */
export const NOTHING_TO_REPORT = 'nothing-to-report'

/** Identifies one tick: `<resident>:<epoch milliseconds of the beat>`. */
export type HeartbeatTickId = Branded<'HeartbeatTickId'>

/**
 * Brand a tick id.
 * @param value - tick id string minted from the resident and the beat time.
 * @returns the same string with its compile-time brand.
 */
export function HeartbeatTickId(value: string): HeartbeatTickId {
  return value as HeartbeatTickId
}
