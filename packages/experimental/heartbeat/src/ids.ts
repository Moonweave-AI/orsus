/**
 * Heartbeat constants and branded ids.
 * @module @moonweaveai/orsus-experimental-heartbeat/ids
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'

/**
 * The five built-in agenda classes in priority order. A tick lists higher-priority classes first and a full tick drops
 * the items of the lowest classes first.
 */
export const DEFAULT_AGENDA_CLASSES = ['check', 'prepare', 'maintain', 'learn', 'reflect'] as const

/** Alias for {@link DEFAULT_AGENDA_CLASSES} preserved for existing callers. */
export const AGENDA_CLASSES = DEFAULT_AGENDA_CLASSES

/** One of the five built-in {@link DEFAULT_AGENDA_CLASSES}. */
export type DefaultAgendaClass = (typeof DEFAULT_AGENDA_CLASSES)[number]

/**
 * Heartbeat agenda class identifier: any of the five built-in classes (`check`, `prepare`, `maintain`, `learn`, `reflect`)
 * or a registered custom lowercase kebab-case class name (such as `'audit'` or `'curate'`).
 */
export type AgendaClass = DefaultAgendaClass | (string & {})

/** Strict lowercase kebab-case pattern enforced for custom agenda class names. */
export const AGENDA_CLASS_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u

/**
 * Check whether a string is a valid non-empty lowercase kebab-case agenda class identifier.
 * @param value - candidate agenda class name.
 * @returns `true` when `value` matches {@link AGENDA_CLASS_PATTERN}.
 */
export function isValidAgendaClass(value: string): boolean {
  return AGENDA_CLASS_PATTERN.test(value)
}

/** Final assistant text that acknowledges a tick silently, and the `reason` of a tick that needed no model. */
export const NOTHING_TO_REPORT = 'nothing-to-report'

/** Canonical silent acknowledgement tokens treated as clean no-ops after stripping markdown and whitespace. */
export const SILENT_ACK_TOKENS = ['HEARTBEAT_OK', 'NO_REPLY', 'nothing-to-report'] as const

/** Virtual target id used in zero-config personal proactive mode when no Resident is configured. */
export const PERSONAL_AGENT_ID: ResidentId = ResidentId('personal-proactive')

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

/** Identifies one event accepted by the proactive event bus. */
export type ProactiveEventId = Branded<'ProactiveEventId'>

/**
 * Brand a proactive event id.
 * @param value - unique event id string.
 * @returns the same string with its compile-time brand.
 */
export function ProactiveEventId(value: string): ProactiveEventId {
  return value as ProactiveEventId
}

/** Identifies one isolated asynchronous background task managed by {@link BackgroundTaskCoordinator}. */
export type AsyncTaskId = Branded<'AsyncTaskId'>

/**
 * Brand an asynchronous background task id.
 * @param value - unique task id string.
 * @returns the same string with its compile-time brand.
 */
export function AsyncTaskId(value: string): AsyncTaskId {
  return value as AsyncTaskId
}

/** Charter duty that the "Works on its own" setting of an agent writes. */
export const WORKS_ALONE_DUTY_ID = 'works-alone'

/** A reply that starts with this asks a person for something; only such replies reach the Inbox. */
export const NEEDS_PERSON_PREFIX = 'NEEDS YOU:'
