/** Words for a refused or failed command of the Apps & MCP pages, and the field of the connect dialog it concerns. */

import type { CustomizeT } from '../locales.ts'
import type { AppsFailure } from './source.ts'
import type { DirectoryKey } from './locales.ts'

const REASONS: Readonly<Record<string, DirectoryKey>> = {
  'signed-out': 'fail.signed-out',
  'forbidden': 'fail.forbidden',
  'not-found': 'fail.not-found',
  'rate-limited': 'fail.rate-limited',
  'unreachable': 'fail.unreachable',
  'server-error': 'fail.server-error',
  'rejected': 'fail.rejected',
  'bad-answer': 'fail.bad-answer',
  'paid-refused': 'fail.paid-refused',
  'not-allowed': 'fail.not-allowed',
  'unknown': 'fail.unknown',
  'invalid-input': 'fail.invalid-input',
  'cancelled': 'fail.cancelled',
  'expired': 'fail.expired',
  'transport': 'fail.transport',
  'no-python': 'fail.no-python',
  'no-uv': 'fail.no-uv',
  'proxy': 'fail.proxy',
  'signin-refused': 'fail.signin-refused',
}

/** A reason as `integrations/<reason>` spells it, without the code prefix some Hosts keep. */
function normalize(reason: string): string {
  return reason.toLowerCase().replace(/^integration_/, '').replace(/_/g, '-')
}

const RAW_PATTERNS: readonly (readonly [RegExp, DirectoryKey])[] = [
  [/\[ORSUS_COLAB_SIGN_IN\]/, 'fail.colab-signed-out'],
  [/\[ORSUS_COLAB_UNSUPPORTED\]/, 'fail.colab-unsupported'],
  [/\[ORSUS_COLAB_DOWNLOAD\]/, 'fail.colab-download'],
  [/\[ORSUS_COLAB_NO_PYTHON\]/, 'fail.colab-no-python'],
  [/\[ORSUS_COLAB_NETWORK\]/, 'fail.colab-network'],
  [/\[ORSUS_COLAB_SIGNED_OUT\]/, 'fail.colab-signed-out'],
  [/\[ORSUS_COLAB_BAD_CODE\]/, 'fail.colab-bad-code'],
  [/\[ORSUS_COLAB_DENIED\]/, 'fail.colab-denied'],
  [/\[ORSUS_COLAB_NO_CCU\]/, 'fail.colab-no-ccu'],
  [/\[ORSUS_COLAB_ACCELERATOR\]/, 'fail.colab-accelerator'],
  [/\[ORSUS_COLAB_CAPACITY\]/, 'fail.colab-capacity'],
  [/\[ORSUS_COLAB_GONE\]/, 'fail.colab-gone'],
  [/\[ORSUS_COLAB_STILL_RUNNING\]/, 'fail.colab-still-running'],
  [/\[ORSUS_COLAB_UNREADABLE\]/, 'fail.colab-unreadable'],
  [/\[ORSUS_MCP_NO_PYTHON\]|no\s+python|python3?['"`]?\s+not\s+found/i, 'fail.no-python'],
  [/\[ORSUS_MCP_NO_UV\]|uvx?['"`]?\s+not\s+found|missing\s+uv\b/i, 'fail.no-uv'],
  [/\[ORSUS_MCP_(?:UNREACHABLE|TIMEOUT)\]/, 'fail.unreachable'],
  [/\[ORSUS_MCP_PROXY_ERROR\]|socksio|socks5?h?:\/\/|proxy\s+(?:error|refused|unreachable|connect)/i, 'fail.proxy'],
  [/access_denied|user_denied|sign[- ]?in\s+refused|consent\s+refused/i, 'fail.signin-refused'],
  [/browser\s+closed|sign[- ]?in\s+cancelled|flow\s+cancelled|aborted\s+by\s+user/i, 'fail.cancelled'],
  [/invalid_grant|token\s+expired|sign[- ]?in\s+expired|http\s*401|\bunauthorized\b/i, 'fail.signed-out'],
  [/UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT)|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|fetch\s+failed|socket\s+hang\s+up|ERR_TLS|CERT_/i, 'fail.unreachable'],
  [/\bENOENT\b|\bEACCES\b|\bEPERM\b|spawn\s+\S+\s+ENOENT/i, 'fail.local-program-missing'],
]

const LOOKS_RAW_TECHNICAL = new RegExp(
  '\\[[A-Z0-9_]{5,}\\]|UND_ERR_|ECONN|ENOTFOUND|ETIMEDOUT|ENOENT|EACCES'
  + '|\\bat\\s+\\S+:\\d+:\\d+|TypeError:|RangeError:|SyntaxError:|\\bError:\\s'
  + '|\\bHTTP\\s+\\d{3}\\b|\\bstatus\\s*(?:code)?\\s*[:=]?\\s*\\d{3}\\b',
  'i',
)

/**
 * Translate raw runtime, network, proxy, or Colab error text into one plain localized sentence.
 * Clean human-readable messages that contain no raw error codes or stack frames pass through unchanged.
 * @param t - translator.
 * @param raw - raw error text from a Host or subprocess, or undefined.
 * @param fallbackKey - dictionary key used when raw text is empty or opaque technical output.
 * @returns one plain localized sentence.
 */
export function plainErrorSentence(
  t: CustomizeT,
  raw: string | undefined,
  fallbackKey: DirectoryKey = 'fail.generic',
): string {
  const trimmed = raw?.trim() ?? ''
  if (trimmed === '') return t(fallbackKey)
  for (const [pattern, key] of RAW_PATTERNS) {
    if (pattern.test(trimmed)) return t(key)
  }
  const firstLine = trimmed.split(/\r?\n/, 1)[0]?.trim() ?? ''
  if (firstLine === '' || LOOKS_RAW_TECHNICAL.test(trimmed)) return t(fallbackKey)
  return firstLine
}

/**
 * Say what happened and what to do in one plain localized sentence.
 * @param t - translator.
 * @param failure - reason and Host message.
 * @returns the sentence; never raw error codes, socket tags, or stack traces.
 */
export function failureText(t: CustomizeT, failure: Pick<AppsFailure, 'reason' | 'message'>): string {
  const message = failure.message.trim()
  if (message !== '') {
    for (const [pattern, key] of RAW_PATTERNS) {
      if (pattern.test(message)) return t(key)
    }
  }
  const key = REASONS[normalize(failure.reason)]
  if (key === 'fail.invalid-input' && message !== '') return plainErrorSentence(t, message, 'fail.invalid-input')
  if (key === 'fail.unreachable' && message !== '') {
    const firstLine = message.split(/\r?\n/, 1)[0]?.trim() ?? ''
    if (firstLine !== '' && !LOOKS_RAW_TECHNICAL.test(message)) return firstLine
    return t('fail.unreachable')
  }
  if (key !== undefined) return t(key)
  return plainErrorSentence(t, message, 'fail.generic')
}

/**
 * The field a failed sign-in concerns.
 * @param failure - reason and Host message.
 * @returns the server address, the sign-in value, or neither.
 */
export function failureField(failure: Pick<AppsFailure, 'reason' | 'message'>): 'address' | 'secret' | 'general' {
  const reason = normalize(failure.reason)
  if (reason === 'signed-out' || reason === 'forbidden') return 'secret'
  if (reason === 'unreachable' || reason === 'not-found' || reason === 'bad-answer') return 'address'
  return reason === 'invalid-input' && /address|url/i.test(failure.message) ? 'address' : 'general'
}
