/** Narrowing and decoding helpers shared by the feed parsers. Each variant keeps its own empty-value and error behavior. */

/**
 * Copy a plain object's own enumerable entries.
 * @param value - Untrusted parsed value.
 * @returns The copy, or undefined for null, arrays, and primitives.
 */
export function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

/**
 * Copy a plain object's own enumerable entries, substituting an empty record for any other value.
 * @param value - Untrusted parsed value.
 * @returns The copy, or an empty record.
 */
export function recordOrEmpty(value: unknown): Record<string, unknown> {
  return optionalRecord(value) ?? {}
}

/**
 * Read a trimmed string.
 * @param value - Untrusted parsed value.
 * @returns The trimmed string, or undefined for blank strings and non-strings.
 */
export function trimmedText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

/**
 * Read a string with whitespace runs collapsed to one space and the ends trimmed.
 * @param value - Untrusted parsed value.
 * @returns The collapsed string, or undefined for blank strings and non-strings.
 */
export function collapsedText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() || undefined : undefined
}

/**
 * Read a trimmed string, substituting an empty string for non-strings.
 * @param value - Untrusted parsed value.
 * @returns The trimmed or empty string.
 */
export function trimmedOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Parse JSON, replacing only syntax errors with the source's message.
 * @param body - JSON text.
 * @param message - Error message for malformed text.
 * @returns The parsed value.
 */
export function parseJsonBody(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

/**
 * Parse JSON, wrapping every parse failure in the source's message with the original as its cause.
 * @param body - JSON text.
 * @param message - Error message for malformed text.
 * @returns The parsed value.
 */
export function parseJsonBodyWithCause(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(message, { cause: error })
  }
}

/**
 * Decode the named quote, apostrophe, angle-bracket, and ampersand entities, then collapse whitespace.
 * @param value - HTML text fragment.
 * @returns The decoded, trimmed text.
 */
export function decodeCollapsedHtml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Decode numeric character references and the common named entities, keeping whitespace.
 * Numeric references outside the Unicode range stay literal.
 * @param value - HTML text fragment.
 * @returns The decoded text.
 */
export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (match, code: string) => {
      const point = Number(code)
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match
    })
    .replace(/&#x([0-9a-f]+);/gi, (match, code: string) => {
      const point = Number.parseInt(code, 16)
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match
    })
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

/**
 * Format a safe-integer millisecond timestamp between 1e12 and 1e13.
 * @param value - Untrusted timestamp.
 * @returns The ISO time, or undefined outside that range.
 */
export function isoFromMillis(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined
  if (value < 1_000_000_000_000 || value > 10_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

/**
 * Read a decimal identifier from a positive safe integer or a digit string.
 * @param value - Untrusted identifier.
 * @param min - Minimum digit count.
 * @param max - Maximum digit count.
 * @returns The digit string, or undefined when it does not fit.
 */
export function boundedDigits(value: unknown, min: number, max: number): string | undefined {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : trimmedText(value)
  if (!raw || raw.length < min || raw.length > max || !/^\d+$/.test(raw)) return undefined
  return raw
}

/**
 * Accept a credential-free HTTPS URL on a host or one of its subdomains.
 * @param value - Candidate URL.
 * @param hostname - Required host suffix.
 * @returns The normalized URL, or undefined when rejected.
 */
export function httpsUrlOnHost(value: string, hostname: string): string | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) return undefined
  if (url.hostname !== hostname && !url.hostname.endsWith(`.${hostname}`)) return undefined
  return url.href
}

/**
 * Parse an HTTPS URL that has no credentials and no explicit port.
 * @param value - Candidate URL.
 * @returns The parsed URL, or undefined when rejected.
 */
export function plainHttpsUrl(value: string): URL | undefined {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  return url
}

/**
 * Append a fixed path to a bare HTTPS site address.
 * @param input - Site address without credentials, port, query, or fragment.
 * @param path - Path appended below the site's own path.
 * @returns The joined URL, or undefined when the address is invalid.
 */
export function httpsSitePath(input: string, path: string): URL | undefined {
  const site = URL.parse(input)
  if (!site || site.protocol !== 'https:' || site.username || site.password || site.port || site.search || site.hash) return undefined
  site.pathname = `${site.pathname.replace(/\/+$/, '')}/${path}`
  return site
}

/**
 * Take the text between a start marker and the next end marker, including the start marker.
 * @param body - Source text.
 * @param startMark - Marker beginning the region.
 * @param endMark - Marker ending the region.
 * @param message - Error message when either marker is missing.
 * @returns The region.
 */
export function markedRegion(body: string, startMark: string, endMark: string, message: string): string {
  const start = body.indexOf(startMark)
  const end = start < 0 ? -1 : body.indexOf(endMark, start + startMark.length)
  if (start < 0 || end < 0) throw new Error(message)
  return body.slice(start, end)
}

/**
 * Strip tags, decode the apostrophe, quote, angle-bracket, no-break-space, and ampersand entities, then collapse whitespace.
 * @param value - HTML text fragment.
 * @returns The plain text.
 */
export function plainNbspText(value: string): string {
  return value.replace(/<[^>]+>/g, '')
    .replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Decode the quote, apostrophe, angle-bracket, and ampersand entities, then collapse whitespace.
 * @param value - Entity-encoded text.
 * @returns The plain text.
 */
export function decodeQuotedHtml(value: string): string {
  return value
    .replaceAll('&#034;', '"')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Read a positive integer identifier written as a number or a digit string.
 * @param value - Untrusted field value.
 * @param max - Longest accepted digit string; numbers are limited to safe integers instead.
 * @returns The identifier as a string, or undefined.
 */
export function positiveIdString(value: unknown, max = 16): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value) && value.length <= max) return value
  return undefined
}
