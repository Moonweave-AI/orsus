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
  'space-path': 'fail.space-path',
  'unsafe-colab-pypi': 'fail.unsafe-colab-pypi',
  'colab-no-ccu': 'fail.colab-no-ccu',
  'colab-reclaimed': 'fail.colab-reclaimed',
  'colab-drive-missing': 'fail.colab-drive-missing',
  'signin-refused': 'fail.signin-refused',
}

/** A reason as `integrations/<reason>` spells it, without the code prefix some Hosts keep. */
function normalize(reason: string): string {
  return reason.toLowerCase().replace(/^integration_/, '').replace(/_/g, '-')
}

const RAW_PATTERNS: readonly (readonly [RegExp, DirectoryKey])[] = [
  [/\[ORSUS_MCP_UNSAFE_COLAB_PYPI\]|unrelated\s+pypi.*colab-mcp/i, 'fail.unsafe-colab-pypi'],
  [/\[ORSUS_MCP_NO_PYTHON\]|no\s+python|python3?['"`]?\s+not\s+found/i, 'fail.no-python'],
  [/\[ORSUS_MCP_NO_UV\]|uvx?['"`]?\s+not\s+found|missing\s+uv\b/i, 'fail.no-uv'],
  [/\[ORSUS_MCP_SPACE_PATH\]|path.*spaces.*launch/i, 'fail.space-path'],
  [/\[ORSUS_MCP_PROXY_ERROR\]|127\.0\.0\.1:7890|socksio|socks5?h?:\/\/|proxy\s+(?:error|refused|unreachable|connect)/i, 'fail.proxy'],
  [/\[ORSUS_COLAB_NO_CCU\]|no\s+compute\s+units|zero\s+compute\s+units|ccu\s+(?:balance\s+is\s+0|exhausted|depleted)/i, 'fail.colab-no-ccu'],
  [/\[ORSUS_COLAB_RUNTIME_RECLAIMED\]|runtime\s+(?:reclaimed|taken\s+away|disconnected\s+by\s+colab|unassigned)/i, 'fail.colab-reclaimed'],
  [/\[ORSUS_COLAB_DRIVE_NOT_GRANTED\]|drive\s+(?:permission|scope)\s+(?:not\s+ticked|missing|denied|not\s+granted)/i, 'fail.colab-drive-missing'],
  [/access_denied|user_denied|sign[- ]?in\s+refused|consent\s+refused/i, 'fail.signin-refused'],
  [/browser\s+closed|sign[- ]?in\s+cancelled|flow\s+cancelled|aborted\s+by\s+user/i, 'fail.cancelled'],
  [/invalid_grant|token\s+expired|sign[- ]?in\s+expired|http\s*401|\bunauthorized\b/i, 'fail.signed-out'],
  [/UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT)|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|fetch\s+failed|socket\s+hang\s+up|ERR_TLS|CERT_/i, 'fail.unreachable'],
  [/\bENOENT\b|\bEACCES\b|\bEPERM\b|spawn\s+\S+\s+ENOENT/i, 'fail.local-program-missing'],
]

const LOOKS_RAW_TECHNICAL = new RegExp(
  '\\[[A-Z0-9_]{5,}\\]|UND_ERR_|ECONN|ENOTFOUND|ETIMEDOUT|ENOENT|EACCES'
  + '|\\bat\\s+\\S+:\\d+:\\d+|TypeError:|RangeError:|SyntaxError:|\\bError:\\s',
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
