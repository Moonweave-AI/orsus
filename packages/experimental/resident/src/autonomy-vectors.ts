/**
 * Named autonomy vectors: complete autonomy matrices over every action class that people pick by name.
 * @module @moonweaveai/cantilune-experimental-resident/src/autonomy-vectors
 */

import { ACTION_CLASSES, type ActionClass, type AutonomyLevel } from './types.ts'

/** Canonical 3-mode permission choices shared across agents and sessions. */
export const AUTONOMY_MODES = ['ask', 'auto', 'full'] as const

/** One of the three canonical permission modes: Ask every time (`ask`), Auto (`auto`), or Full access (`full`). */
export type AutonomyMode = (typeof AUTONOMY_MODES)[number]

/** Names of the autonomy vectors, including the legacy `ask-for-sensitive` alias for `auto`. */
export const AUTONOMY_VECTOR_NAMES = ['ask', 'auto', 'ask-for-sensitive', 'full'] as const

/** One of {@link AUTONOMY_VECTOR_NAMES}. */
export type AutonomyVectorName = (typeof AUTONOMY_VECTOR_NAMES)[number]

const AUTO_MATRIX: Readonly<Record<ActionClass, AutonomyLevel>> = {
  'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 4,
  'external-send': 2, 'merge-deploy': 2, 'spend': 2, 'workforce': 4,
}

/**
 * Autonomy matrices of the named vectors. Each level is at or below {@link AUTONOMY_CAPS}, so every vector is a
 * valid charter matrix, and no vector drops to L0/L1.
 *
 * - `ask` (Ask for approval): internal workspace reads/edits and routine domain actions run directly; editing
 *   external files, using the internet, and risky actions ask in-flight (`workforce: 3` keeps the vector distinct
 *   from `auto` for lossless round-tripping in {@link autonomyVectorOf}).
 * - `auto` / `ask-for-sensitive` (Approve for me): routine reads, internal workspace edits, web/feed/scholar reads,
 *   normal local commands, and routine domain actions run automatically; only detected risky actions ask in-flight.
 * - `full` (Full access): unrestricted non-blocking execution without approval prompts across reads, workspace edits,
 *   messaging, external sends, merges, and workforce changes (L4); `spend` stays at the charter cap L2 while Full
 *   access enforcement bypasses approval prompts.
 */
export const AUTONOMY_VECTORS: Readonly<Record<AutonomyVectorName, Readonly<Record<ActionClass, AutonomyLevel>>>> = {
  'ask': {
    'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 4,
    'external-send': 2, 'merge-deploy': 2, 'spend': 2, 'workforce': 3,
  },
  'auto': AUTO_MATRIX,
  'ask-for-sensitive': AUTO_MATRIX,
  'full': {
    'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 4,
    'external-send': 4, 'merge-deploy': 4, 'spend': 2, 'workforce': 4,
  },
}

const LEGACY_MODE_MAP: Readonly<Record<string, AutonomyMode>> = {
  'ask': 'ask',
  'ask-every-time': 'ask',
  'ask-first': 'ask',
  'request-review': 'ask',
  'manual': 'ask',
  'supervised': 'ask',
  'careful': 'ask',
  'l1': 'ask',
  'read-only': 'ask',
  'auto': 'auto',
  'ask-for-sensitive': 'auto',
  'auto-accept-edits': 'auto',
  'default': 'auto',
  'guided': 'auto',
  'balanced': 'auto',
  'l2': 'auto',
  'workspace-write': 'auto',
  'full': 'full',
  'full-access': 'full',
  'full-auto': 'full',
  'autonomous': 'full',
  'bypass': 'full',
  'turbo': 'full',
  'hands-off': 'full',
  'l3': 'full',
  'l4': 'full',
  'danger-full-access': 'full',
}

/**
 * Normalize a canonical or legacy persisted autonomy string into one of the three unified modes.
 * @param value - stored or user-supplied mode name.
 * @returns `'ask'`, `'auto'`, or `'full'`, or undefined when unrecognized or empty.
 */
export function normalizeAutonomyMode(value: string | null | undefined): AutonomyMode | undefined {
  if (value === undefined || value === null) return undefined
  const key = value.trim().toLowerCase()
  return key === '' ? undefined : LEGACY_MODE_MAP[key]
}

/**
 * Name the vector a matrix equals. Canonical names (`ask`, `auto`, `full`) take precedence over legacy aliases.
 * @param autonomy - a charter's autonomy matrix.
 * @returns the vector name, or undefined when the matrix is custom.
 */
export function autonomyVectorOf(autonomy: Readonly<Record<ActionClass, AutonomyLevel>>): AutonomyVectorName | undefined {
  return AUTONOMY_VECTOR_NAMES.find(name => ACTION_CLASSES.every(action => AUTONOMY_VECTORS[name][action] === autonomy[action]))
}
