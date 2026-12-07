/**
 * Narrowing of the optional `egress` service to the gateway the provider attaches environments to.
 * @module @moonweaveai/cantilune-experimental-environment-docker/egress
 */

import type { EgressSeam } from './types.ts'

/**
 * Narrow a value read from the Cordis service store to an egress gateway.
 * @param value - the `egress` service, or `undefined` when none is mounted.
 * @returns whether `value` has the `attach` method of {@link EgressSeam}.
 */
export function isEgressSeam(value: unknown): value is EgressSeam {
  return typeof value === 'object' && value !== null && 'attach' in value && typeof value.attach === 'function'
}
