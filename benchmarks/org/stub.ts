/** Partial service stubs for the benchmark hosts. */

/**
 * Build a service double that implements only the members a benchmark path calls.
 * @param parts - the implemented members.
 * @returns an object typed as the full service; members not in `parts` are absent and must not be reached.
 */
export function stub<Service extends object>(parts: Partial<Service>): Service {
  // `Object.create` returns `any`, which lets the partial object stand in for the full interface without an `unknown` cast.
  return Object.assign(Object.create(null), parts)
}
