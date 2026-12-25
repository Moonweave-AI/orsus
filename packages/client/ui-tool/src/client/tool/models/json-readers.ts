/** Narrowing readers for tool arguments and result metadata, which arrive as unchecked JSON. */

/**
 * Whether a value is a JSON object.
 * @param value - parsed JSON.
 * @returns true for a non-null, non-array object.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read a string with visible content.
 * @param value - parsed JSON.
 * @returns the trimmed string, or undefined when it is empty or not a string.
 */
export function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}
