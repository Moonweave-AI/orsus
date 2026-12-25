/**
 * Replace the secret values of an action input, for requests that wait for approval.
 * Names, commands, flags, and addresses stay readable, so an approver can judge the request.
 * @module @moonweaveai/orsus-experimental-workspace-people/secret-input
 */

import { HIDDEN_VALUE, hideAuthorizationValues, hideTextSecrets } from '@moonweaveai/orsus-util-values'

export { HIDDEN_VALUE, hideTextSecrets }

/** Fields of an MCP server configuration whose values may be secrets. */
const SECRET_RECORDS = new Set(['env', 'headers'])

/** Flag or variable names whose value is a credential. */
const SECRET_NAMES = [
  /(?:api|access|private|secret|client)[-_.]?key/iu,
  /(?:^|[-_.])(?:key|pwd|pat|auth|pass(?:phrase)?|jwt|apikey)$/iu,
  /session[-_.]?(?:id|key)/iu,
  /secret|token(?!s)|passw(?:or)?d|authorization|credential|cookie|bearer/iu,
]

/** Ending of a name that says the value locates or describes a credential instead of being one. */
const LOCATOR_NAME = /[-_.](?:file|path|url|uri|dir|type|endpoint)$/iu

/** One command-line word, keeping quoted parts together. */
const COMMAND_WORD = /(?:[^\s"']+|"[^"]*"|'[^']*')+/gu

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Hide the values of a header or environment record.
 * @param record - names and values.
 * @returns the same names, each with the hidden value.
 */
export function hideValues(record: Readonly<Record<string, unknown>>): Record<string, string> {
  return Object.fromEntries(Object.keys(record).map(name => [name, HIDDEN_VALUE]))
}

/**
 * Whether a flag or field name says that its value is a credential; camel case counts as separate words.
 * @param name - name without leading dashes.
 */
function namesSecret(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/gu, '$1-$2')
  return SECRET_NAMES.some(pattern => pattern.test(words)) && !LOCATOR_NAME.test(words)
}

/** Hide the value of a `Name: value` header argument. */
function hideHeader(header: string): string {
  const colon = header.indexOf(':')
  return colon < 0 ? HIDDEN_VALUE : `${header.slice(0, colon)}: ${HIDDEN_VALUE}`
}

/** Hide a `NAME=value` assignment of an environment variable or a secret name, as `env` values are hidden. */
function hideAssignment(word: string): string {
  const [, name, value] = /^([A-Za-z_][\w.-]*)=(.*)$/su.exec(word) ?? []
  if (name === undefined || value === undefined || value === '') return hideTextSecrets(word)
  return /^[A-Z_][A-Z0-9_]*$/u.test(name) || namesSecret(name) ? `${name}=${HIDDEN_VALUE}` : hideTextSecrets(word)
}

/** Hide the password of a `user:password` argument. */
function hideUserPassword(pair: string): string {
  const colon = pair.indexOf(':')
  return colon < 0 || pair.includes('://') ? hideTextSecrets(pair) : `${pair.slice(0, colon)}:${HIDDEN_VALUE}`
}

/** Hide the secrets of an argument that is not a flag: an inline JSON document, an assignment, or plain text. */
function hideOperand(word: string): string {
  if (word.startsWith('{') || word.startsWith('[')) {
    try {
      return JSON.stringify(hideInConfiguration(JSON.parse(word)))
    } catch (_notJson) {
      // Not a JSON document, so it is read as plain text below.
    }
  }
  return hideAssignment(word)
}

/** Mask the words of one command in order, so the word after a secret flag is recognized. */
function argumentMasker(): (argument: string) => string {
  let expected: 'secret' | 'header' | 'user' | undefined
  return (argument) => {
    const [, quote = '', body = argument] = /^(["'])(.*)\1$/su.exec(argument) ?? []
    const pending = expected
    expected = undefined
    const quoted = (text: string): string => `${quote}${text}${quote}`
    if (pending !== undefined && !body.startsWith('-')) {
      return quoted(pending === 'header' ? hideHeader(body) : pending === 'user' ? hideUserPassword(body) : HIDDEN_VALUE)
    }
    if (!body.startsWith('-')) return quoted(hideOperand(body))
    const equals = body.indexOf('=')
    const flag = equals < 0 ? body : body.slice(0, equals)
    const header = flag === '-H' || flag === '--header'
    const user = flag === '-u' || flag === '--user'
    const secret = namesSecret(flag.replace(/^-+/u, '')) && !flag.startsWith('--no-')
    if (equals < 0) {
      if (header) expected = 'header'
      else if (user) expected = 'user'
      else if (secret) expected = 'secret'
      return argument
    }
    const value = body.slice(equals + 1)
    const shown = header ? hideHeader(value) : user ? hideUserPassword(value) : secret ? HIDDEN_VALUE : hideOperand(value)
    return quoted(`${flag}=${shown}`)
  }
}

/**
 * Hide the secret values of a program's argument list, reading each flag together with the value after it.
 * @param args - arguments as the program receives them.
 * @returns the same list with secret values hidden.
 */
export function hideArguments(args: readonly string[]): string[] {
  const mask = argumentMasker()
  return args.map(mask)
}

function hideArgumentList(args: readonly unknown[]): unknown[] {
  const mask = argumentMasker()
  return args.map(argument => typeof argument === 'string' ? mask(argument) : hideInConfiguration(argument))
}

function hideCommandLine(line: string): string {
  // The second pass finds an authentication value that an unquoted header spreads over several words.
  return hideAuthorizationValues(line.replace(COMMAND_WORD, argumentMasker()))
}

function hideInConfiguration(value: unknown): unknown {
  if (typeof value === 'string') return hideTextSecrets(value)
  if (Array.isArray(value)) return value.map(hideInConfiguration)
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => {
    if (SECRET_RECORDS.has(name) && isRecord(entry)) return [name, hideValues(entry)]
    if (name === 'args' && Array.isArray(entry)) return [name, hideArgumentList(entry)]
    if (name === 'command' && typeof entry === 'string') return [name, hideCommandLine(entry)]
    // `auth` also names the sign-in mode of a connector, which is not a secret.
    if (typeof entry === 'string' && entry !== '' && namesSecret(name) && !['oauth', 'apikey', 'local'].includes(entry)) return [name, HIDDEN_VALUE]
    return [name, hideInConfiguration(entry)]
  }))
}

/**
 * Hide the secret values of an extension source: an address, a package name, a command line, or MCP server
 * configuration as JSON.
 * @param source - source text.
 * @returns the text without address credentials, secret arguments, `env` values, and `headers` values.
 */
export function hideSourceSecrets(source: string): string {
  if (source.trimStart().startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(source)
    } catch (_invalidJson) {
      // The text cannot be read field by field, so none of it is shown. The action itself reports the invalid JSON.
      return HIDDEN_VALUE
    }
    return JSON.stringify(hideInConfiguration(parsed))
  }
  return hideCommandLine(source)
}

/**
 * Short name of an extension source for titles and activity records.
 * @param source - source text.
 * @returns `MCP JSON` for a pasted configuration, otherwise the first 64 characters without an address password.
 */
export function sourceLabel(source: string): string {
  const text = source.trim()
  return text.startsWith('{') ? 'MCP JSON' : hideSourceSecrets(text).slice(0, 64)
}

/** Input fields that may hold secret values, in any combination. */
interface SecretFields {
  readonly secret?: string | undefined
  readonly args?: readonly string[] | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly source?: string | undefined
  readonly json?: string | undefined
  readonly spec?: string | undefined
  readonly target?: string | undefined
}

/**
 * Replace the secret values of an action input.
 * @param input - validated input of a credential or extension action.
 * @returns a copy with the hidden values; absent fields stay absent.
 */
export function withoutSecrets<I extends SecretFields>(input: I): I {
  return {
    ...input,
    ...input.secret === undefined ? {} : { secret: HIDDEN_VALUE },
    ...input.args === undefined ? {} : { args: hideArguments(input.args) },
    ...input.env === undefined ? {} : { env: hideValues(input.env) },
    ...input.headers === undefined ? {} : { headers: hideValues(input.headers) },
    ...input.source === undefined ? {} : { source: hideSourceSecrets(input.source) },
    ...input.json === undefined ? {} : { json: hideSourceSecrets(input.json) },
    ...input.spec === undefined ? {} : { spec: hideSourceSecrets(input.spec) },
    ...input.target === undefined ? {} : { target: hideSourceSecrets(input.target) },
  }
}

/**
 * Whether an input carries the placeholder of a hidden value, as a configuration copied from a list or an
 * approval does. Saving it would replace the real value with the placeholder.
 * @param input - validated input of an action that writes a configuration.
 * @returns true when any configuration field contains {@link HIDDEN_VALUE}.
 */
export function carriesHiddenValue(input: SecretFields): boolean {
  const { args, env, headers, source, json, spec, target } = input
  return JSON.stringify([args, env, headers, source, json, spec, target]).includes(HIDDEN_VALUE)
}
