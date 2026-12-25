/** Deterministic JSON serialization with sorted object keys. */

/**
 * Serialize a JSON-compatible value so equal payloads produce identical strings. Absent object members are dropped.
 * @param value - JSON-compatible value.
 * @param reject - Build the caller's error for a non-finite number or for a value of another type, named by `type`.
 * @returns Canonical JSON string.
 */
export function canonicalJsonText(
  value: unknown, reject: (reason: 'non-finite' | 'unsupported', type: string) => Error,
): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean' || typeof value === 'number') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw reject('non-finite', 'number')
    return JSON.stringify(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJsonText(item, reject)).join(',')}]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJsonText(v, reject)}`).join(',')}}`
  }
  throw reject('unsupported', typeof value)
}
