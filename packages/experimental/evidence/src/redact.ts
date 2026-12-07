/**
 * Redaction of credential-like values in run commands.
 * @module @moonweaveai/cantilune-experimental-evidence/redact
 */

/** Replacement written in place of a credential-like value. */
export const REDACTED = '[REDACTED]'

const USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi
// Published token formats; these are fixed protocol shapes, not deployment choices.
const KNOWN_TOKEN = new RegExp(
  String.raw`\b(?:sk-[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b`,
  'g',
)
const ASSIGNMENT = /(^|[\s;&|(])(-{0,2}[A-Za-z][A-Za-z0-9_.-]*)=("[^"]*"|'[^']*'|[^\s;&|)]*)/g
const FLAG_VALUE = /(^|\s)(--[A-Za-z][A-Za-z0-9_.-]*)(\s+)("[^"]*"|'[^']*'|[^\s-][^\s]*)/g

function normalize(name: string): string {
  return name.toLowerCase().replace(/[-.]/g, '_').replace(/^_+/, '')
}

/**
 * Build a predicate that recognizes credential-like argument and variable names.
 * @param names - lowercase names such as `token` or `api_key`; a name matches when it equals an entry or starts or
 *   ends with it at an underscore or hyphen boundary.
 * @returns a predicate over an argument or variable name; leading dashes are ignored.
 */
export function sensitiveNameMatcher(names: readonly string[]): (name: string) => boolean {
  const entries = names.map(normalize)
  return (name) => {
    const candidate = normalize(name)
    return entries.some(entry => candidate === entry || candidate.endsWith(`_${entry}`) || candidate.startsWith(`${entry}_`))
  }
}

/**
 * Replace credential-like values in a command line with {@link REDACTED}: URL user info, `Bearer` and `Basic`
 * credentials, published token formats, `NAME=value` assignments and `--flag value` pairs whose name matches.
 * @param command - command line as the caller wrote it.
 * @param isSensitiveName - predicate from {@link sensitiveNameMatcher}.
 * @returns the command with credential-like values replaced; equal to `command` when nothing matched.
 */
export function redactCommand(command: string, isSensitiveName: (name: string) => boolean): string {
  return command
    .replace(USERINFO, `$1${REDACTED}@`)
    .replace(AUTH_SCHEME, `$1 ${REDACTED}`)
    .replace(KNOWN_TOKEN, REDACTED)
    .replace(ASSIGNMENT, (whole, lead: string, name: string) => (isSensitiveName(name) ? `${lead}${name}=${REDACTED}` : whole))
    .replace(FLAG_VALUE, (whole, lead: string, flag: string, space: string) => (isSensitiveName(flag) ? `${lead}${flag}${space}${REDACTED}` : whole))
}
