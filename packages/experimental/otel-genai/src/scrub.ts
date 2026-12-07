/**
 * Removal of credentials and Host paths from content that an operator chose to export.
 * @module @moonweaveai/cantilune-experimental-otel-genai/scrub
 */

/** Replacement for a removed credential value. */
export const REDACTED_CREDENTIAL = '[redacted-credential]'

/** Replacement for a removed Host path. */
export const REDACTED_HOST_PATH = '[host-path]'

/** Suffix that marks content cut at the configured length. */
export const TRUNCATION_MARK = '...[truncated]'

const SECRET_KEY = String.raw`(?:api[_-]?key|secret|token|passw(?:or)?d|authorization|credential|private[_-]?key|access[_-]?key)`

/** Credential patterns, applied in order; each replaces its whole match. */
const CREDENTIALS: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED_CREDENTIAL],
  [/\b(?:Bearer|Basic)\s+[a-z0-9._~+/=-]{8,}/gi, REDACTED_CREDENTIAL],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, REDACTED_CREDENTIAL],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, REDACTED_CREDENTIAL],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED_CREDENTIAL],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED_CREDENTIAL],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED_CREDENTIAL],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, REDACTED_CREDENTIAL],
  [/(?<=:\/\/)[^/\s:@]+:[^/\s@]+(?=@)/g, REDACTED_CREDENTIAL],
  // `name=value`, `name: value`, and JSON `"name": "value"` assignments of secret-named fields.
  [new RegExp(String.raw`(["']?[\w.-]*${SECRET_KEY}[\w.-]*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}]+)`, 'gi'), `$1${REDACTED_CREDENTIAL}`],
]

/** Host path patterns, applied in order; each replaces its whole match. */
const HOST_PATHS: readonly RegExp[] = [
  /\bfile:\/\/[^\s"'`<>|*?]*/gi,
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'`<>|*?]*/g,
  /\\\\[\w.$-]+\\[^\s"'`<>|*?]*/g,
  /(?<![\w:/.~-])~\/[^\s"'`<>|*?]*/g,
  /(?<![\p{L}\p{N}\p{M}_:/.-])\/(?:[\p{L}\p{N}\p{M}_.@+-]+\/)+[\p{L}\p{N}\p{M}_.@+-]*/gu,
]

/**
 * Remove credentials and Host paths from one captured string and bound its length.
 * Matching is pattern-based: a credential without a recognizable prefix or field name is not detected,
 * which is why content capture stays off unless an operator enables it.
 * @param text - captured prompt, completion, tool argument, or tool result text.
 * @param maxChars - maximum length of the result before the truncation mark.
 * @returns the scrubbed text, cut at `maxChars` code units when longer; a cut never splits a surrogate pair.
 */
export function scrubCaptured(text: string, maxChars: number): string {
  let scrubbed = text
  for (const [pattern, replacement] of CREDENTIALS) scrubbed = scrubbed.replace(pattern, replacement)
  for (const pattern of HOST_PATHS) scrubbed = scrubbed.replace(pattern, REDACTED_HOST_PATH)
  if (scrubbed.length <= maxChars) return scrubbed
  const lastKept = scrubbed.charCodeAt(maxChars - 1)
  const cut = lastKept >= 0xD800 && lastKept <= 0xDBFF ? maxChars - 1 : maxChars
  return `${scrubbed.slice(0, cut)}${TRUNCATION_MARK}`
}
