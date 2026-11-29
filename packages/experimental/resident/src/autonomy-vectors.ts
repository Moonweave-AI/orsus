/**
 * Named autonomy vectors: complete autonomy matrices over every action class that people pick by name.
 * @module @moonweaveai/dsh-experimental-resident/src/autonomy-vectors
 */

import { ACTION_CLASSES, type ActionClass, type AutonomyLevel } from './types.ts'

/** Names of the autonomy vectors, from the one that asks most often to the one that asks least. */
export const AUTONOMY_VECTOR_NAMES = ['ask-for-sensitive', 'full'] as const

/** One of {@link AUTONOMY_VECTOR_NAMES}. */
export type AutonomyVectorName = (typeof AUTONOMY_VECTOR_NAMES)[number]

/**
 * Autonomy matrices of the named vectors. Each level is at or below {@link AUTONOMY_CAPS}, so every vector is a
 * valid charter matrix. `spend` stays at L0 in both: no vector lets an agent spend money.
 *
 * - `ask-for-sensitive`: routine work and reads run freely; messaging a human, sending outside, merging, and
 *   changing the workforce ask a member first.
 * - `full`: everything except spending runs, within each class's cap. External sends and merges still ask, and
 *   workforce changes run and are reported (L3).
 */
export const AUTONOMY_VECTORS: Readonly<Record<AutonomyVectorName, Readonly<Record<ActionClass, AutonomyLevel>>>> = {
  'ask-for-sensitive': {
    'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 2,
    'external-send': 2, 'merge-deploy': 2, 'spend': 0, 'workforce': 2,
  },
  'full': {
    'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 4,
    'external-send': 2, 'merge-deploy': 2, 'spend': 0, 'workforce': 3,
  },
}

/**
 * Name the vector a matrix equals.
 * @param autonomy - a charter's autonomy matrix.
 * @returns the vector name, or undefined when the matrix is custom.
 */
export function autonomyVectorOf(autonomy: Readonly<Record<ActionClass, AutonomyLevel>>): AutonomyVectorName | undefined {
  return AUTONOMY_VECTOR_NAMES.find(name => ACTION_CLASSES.every(action => AUTONOMY_VECTORS[name][action] === autonomy[action]))
}
