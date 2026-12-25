/** Narrowing readers for the JSON payloads of declarative widgets. */

/** A parsed JSON object. */
export type JsonRecord = Record<string, unknown>

/**
 * Whether a value is a JSON object.
 * @param value - parsed JSON.
 * @returns true for a non-null, non-array object.
 */
export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read a string with visible content.
 * @param value - parsed JSON.
 * @returns the trimmed string, or undefined when empty or not a string.
 */
export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Read a finite number.
 * @param value - parsed JSON.
 * @returns the number, or undefined.
 */
export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Read a boolean.
 * @param value - parsed JSON.
 * @returns the boolean, or undefined.
 */
export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

/**
 * Read the strings with visible content of an array.
 * @param value - parsed JSON.
 * @returns the trimmed strings, or undefined when there is none.
 */
export function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() !== '') out.push(item.trim())
  }
  return out.length > 0 ? out : undefined
}

/**
 * Accept only an absolute `http:` or `https:` URL without embedded userinfo credentials.
 * @param raw - URL from the payload.
 * @returns the normalized URL, or undefined for credentialed URLs, any other scheme, or a relative or malformed value.
 */
export function safeHttpUrl(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.username !== '' || parsed.password !== '') return undefined
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined
  } catch (_malformed: unknown) {
    // Reject relative, malformed, and non-HTTP(S) schemes.
    return undefined
  }
}
