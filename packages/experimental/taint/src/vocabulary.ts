/**
 * Closed vocabularies of the taint package: trust levels, sink classes, sink policies, and observation reasons.
 * @module @moonweaveai/cantilune-experimental-taint/vocabulary
 */

/** Trust levels from most to least trusted; `verified` is the clean level after human-verified input. */
export const TAINT_LEVELS = ['verified', 'internal', 'untrusted'] as const

/** Sensitive operations whose execution under untrusted influence needs a decision. */
export const SINK_CLASSES = [
  'external-send',
  'external-write',
  'egress-widen',
  'credential-use',
  'capability-install',
  'environment-widen',
  'memory-write',
  'space-write-shared',
  'unclassified-tool',
] as const

/** What a sink call does while the turn carries untrusted influence. */
export const SINK_POLICIES = ['allow', 'approve', 'refuse'] as const

/** Why an observation lowered the taint level. */
export const TAINT_REASONS = ['result-rule', 'mcp', 'memory', 'file', 'labeler', 'producer', 'shell'] as const

/** Session record type that records one observation that lowered a Session's taint level. */
export const TAINT_OBSERVED_TYPE = 'plugin:taint/observed'
