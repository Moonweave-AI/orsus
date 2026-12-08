/**
 * Named autonomy vectors: complete autonomy matrices over every action class that people pick by name.
 * @module @moonweaveai/orsus-experimental-resident/src/autonomy-vectors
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
  'external-send': 2, 'merge-deploy': 2, 'spend': 2, 'workforce': 2,
}

/**
 * Autonomy matrices of the named vectors. Each level is at or below {@link AUTONOMY_CAPS}, so every vector is a
 * valid charter matrix, and no vector drops to L0/L1.
 *
 * - `ask` (Ask for approval): local reads run directly (L4); workspace/domain writes, tasks, human messaging,
 *   workforce changes, external sends, merges/deploys, and spend require in-flight confirmation (L2).
 * - `auto` / `ask-for-sensitive` (Approve for me): routine reads, non-protected workspace edits, tasks, and
 *   messaging run automatically (L4); external sends, merges/deploys, spend, workforce mutations, and destructive
 *   operations pause for human confirmation (L2).
 * - `full` (Full access): unrestricted non-blocking execution without approval prompts across reads, workspace edits,
 *   messaging, external sends, merges, and workforce changes (L4); `spend` stays at the charter cap L2 while Full
 *   access enforcement bypasses approval prompts.
 */
export const AUTONOMY_VECTORS: Readonly<Record<AutonomyVectorName, Readonly<Record<ActionClass, AutonomyLevel>>>> = {
  'ask': {
    'read': 4, 'write-domain': 2, 'task': 2, 'message-agent': 3, 'message-human': 2,
    'external-send': 2, 'merge-deploy': 2, 'spend': 2, 'workforce': 2,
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

/**
 * Whether a charter's autonomy matrix matches the canonical `auto` ("Approve for me") vector,
 * where deterministic Tier 0/1 risk-policy allowances run directly without unnecessary `level === 2` prompts.
 * @param autonomy - a charter's autonomy matrix.
 * @returns `true` when the matrix equals `AUTONOMY_VECTORS.auto`.
 */
export function isAutoAutonomyMatrix(autonomy: Readonly<Record<ActionClass, AutonomyLevel>>): boolean {
  const vector = autonomyVectorOf(autonomy)
  return vector === 'auto' || vector === 'ask-for-sensitive'
}
