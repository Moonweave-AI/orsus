/**
 * Masking of the credentials that are recognizable inside free text, such as an error message.
 *
 * @module @moonweaveai/orsus-util-values/secret-text
 */

/** Stands in for a secret value. */
export const HIDDEN_VALUE = '••••••'

/** Password of a `scheme://user:password@host` address. */
const URL_PASSWORD = /(:\/\/[^\s/:@"]*:)[^\s/"]+@/gu

/** Sole user part of a `http(s)://token@host` address, which web services read as a credential. */
const URL_TOKEN_USER = /(\bhttps?:\/\/)[^\s/:@"?#]+@/giu

/** Query parameter of an address whose name says it carries a credential. */
const URL_SECRET_PARAMETER = /([?&#][\w.-]*(?:key|token|secret|password|passwd|pwd|auth|signature|sig|jwt|credential)=)[^&#\s"']+/giu

/** Password field of a `key=value;key=value` or space-separated connection string. */
const CONNECTION_PASSWORD = /((?:^|[;\s])(?:password|pwd)\s*=\s*)[^;\s"']+/giu

/** Credential line of a package registry configuration, such as `//host/:_authToken=value`. */
const REGISTRY_CREDENTIAL = /(\b_(?:authToken|auth|password)["']?\s*[=:]\s*["']?)[^\s"',;]+/giu

/** Credential after an HTTP authentication scheme. */
const AUTH_SCHEME = /\b(Bearer|Basic)(\s+)[\w.~+/=-]{8,}/giu

/** Published token formats, recognizable wherever they stand. */
const KNOWN_TOKENS = [
  /\b(?:sk-[\w-]{16,}|glpat-[\w-]{20,}|AIza[\w-]{35}|AKIA[0-9A-Z]{16})\b/gu,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|npm_[A-Za-z0-9]{36}|xox[abprs]-[A-Za-z0-9-]{10,})\b/gu,
  /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}\b/gu,
]

/**
 * Hide the credential that follows an HTTP authentication scheme.
 * @param text - free text.
 * @returns the text with each `Bearer` or `Basic` value hidden.
 */
export function hideAuthorizationValues(text: string): string {
  return text.replace(AUTH_SCHEME, `$1$2${HIDDEN_VALUE}`)
}

/**
 * Hide the credentials that are recognizable inside any text.
 * @param text - free text.
 * @returns the text without address credentials, connection and registry passwords, authentication values, and
 * published token formats.
 */
export function hideTextSecrets(text: string): string {
  const hidden = hideAuthorizationValues(text
    .replace(URL_PASSWORD, `$1${HIDDEN_VALUE}@`)
    .replace(URL_TOKEN_USER, `$1${HIDDEN_VALUE}@`)
    .replace(CONNECTION_PASSWORD, `$1${HIDDEN_VALUE}`)
    .replace(REGISTRY_CREDENTIAL, `$1${HIDDEN_VALUE}`)
    .replace(URL_SECRET_PARAMETER, `$1${HIDDEN_VALUE}`))
  return KNOWN_TOKENS.reduce((left, token) => left.replace(token, HIDDEN_VALUE), hidden)
}
