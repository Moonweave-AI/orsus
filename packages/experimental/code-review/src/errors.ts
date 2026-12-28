/**
 * Typed failures of code review. Every failure carries the text a person reads, in both languages.
 * @module @moonweaveai/orsus-experimental-code-review/errors
 */

import { HarnessError } from '@moonweaveai/orsus-llm'
import type { IntegrationProblem, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { proxyRouteFor } from '@moonweaveai/orsus-http-proxy'

/**
 * Stable failure codes.
 *
 * - `CODE_REVIEW_UNKNOWN`: no source or review has that address, or the actor may not see it.
 * - `CODE_REVIEW_UNAVAILABLE`: the product or the account cannot do this.
 * - `CODE_REVIEW_HEAD_MOVED`: the branch changed after the actor looked at it.
 * - `CODE_REVIEW_CONFLICT`: the merge conflicts; `files` lists where.
 * - `CODE_REVIEW_INVALID`: the request is not valid.
 * - `CODE_REVIEW_DIRTY`: a checkout with changes would have to change.
 * - `CODE_REVIEW_FAILED`: the server or Git refused or did not answer.
 */
export type CodeReviewErrorCode =
  | 'CODE_REVIEW_UNKNOWN'
  | 'CODE_REVIEW_UNAVAILABLE'
  | 'CODE_REVIEW_HEAD_MOVED'
  | 'CODE_REVIEW_CONFLICT'
  | 'CODE_REVIEW_INVALID'
  | 'CODE_REVIEW_DIRTY'
  | 'CODE_REVIEW_FAILED'

/** Facts beside the message. */
export interface CodeReviewErrorOptions extends ErrorOptions {
  /** Files of a merge conflict. */
  readonly files?: readonly string[]
  /** Why a server call failed. */
  readonly problem?: IntegrationProblem
}

/** Typed failure of code review. The English text is the message; neither holds a credential or an answer of a server. */
export class CodeReviewError extends HarnessError {
  declare readonly code: CodeReviewErrorCode
  /** Text for people. */
  readonly text: LocalText
  /** Files of a merge conflict. */
  readonly files: readonly string[]
  /** Why a server call failed. */
  readonly problem: IntegrationProblem | undefined

  /**
   * @param code - stable code.
   * @param text - what happened and what to do.
   * @param options - facts and the causal error.
   */
  constructor(code: CodeReviewErrorCode, text: LocalText, options: CodeReviewErrorOptions = {}) {
    super(text.en, code, options)
    this.text = text
    this.files = options.files ?? []
    this.problem = options.problem
  }
}

/**
 * Create the error raised when the branch head changed after the actor inspected the review.
 * @returns a `CODE_REVIEW_HEAD_MOVED` error with bilingual guidance.
 */
export function headMoved(): CodeReviewError {
  return new CodeReviewError('CODE_REVIEW_HEAD_MOVED', {
    en: 'This branch changed after you looked at it. Open the review again, read the new changes, and repeat the action.',
    zh: '该分支在你查看之后发生了变化。请重新打开评审，阅读新的改动后再执行操作。',
  })
}

const PROBLEMS: Readonly<Record<IntegrationProblem, LocalText>> = {
  'signed-out': { en: 'The sign-in of this code server is no longer valid. Sign in again under Plugins.', zh: '该代码服务器的登录已失效。请在“插件”中重新登录。' },
  'forbidden': { en: 'The account has no permission for this on the code server.', zh: '该账户在代码服务器上没有执行此操作的权限。' },
  'not-found': { en: 'The code server does not have this, or the account cannot see it.', zh: '代码服务器上没有该内容，或该账户无权查看。' },
  'rate-limited': { en: 'The code server asks to slow down. Try again in a few minutes.', zh: '代码服务器要求放慢请求。请几分钟后再试。' },
  'unreachable': { en: 'The code server could not be reached. Check the network and the server address.', zh: '无法连接代码服务器。请检查网络和服务器地址。' },
  'server-error': { en: 'The code server reported an internal failure. Try again later.', zh: '代码服务器报告内部错误。请稍后再试。' },
  'rejected': { en: 'The code server refused the request. Check the review on the server.', zh: '代码服务器拒绝了请求。请在服务器上检查该评审。' },
  'bad-answer': { en: 'The code server answered in a format Orsus does not know. Check the server version.', zh: '代码服务器返回了 Orsus 无法识别的内容。请检查服务器版本。' },
}

const MAX_CAUSES = 4

/** The system or fetch code of the first cause that names one; a deadline reports its name. */
function networkCode(error: unknown): string {
  let current = error
  for (let depth = 0; depth < MAX_CAUSES && current instanceof Error; depth += 1) {
    if (current.name === 'TimeoutError') return 'ETIMEDOUT'
    if ('code' in current && typeof current.code === 'string' && !current.code.startsWith('INTEGRATION_')) return current.code
    current = current.cause
  }
  return ''
}

/** Say why a server was not reached, naming the host, the cause and the proxy in use. */
function unreachable(error: unknown, baseUrl: string): LocalText {
  const url = new URL(baseUrl)
  const code = networkCode(error)
  const reason: LocalText = code === 'ENOTFOUND' || code === 'EAI_AGAIN'
    ? { en: `The address ${url.host} could not be resolved. Check the network connection.`, zh: `无法解析 ${url.host} 的地址。请检查网络连接。` }
    : /TIMEDOUT|TIMEOUT/u.test(code)
      ? { en: `${url.host} did not answer in time. Check the network connection.`, zh: `${url.host} 响应超时。请检查网络连接。` }
      : /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/u.test(code)
        ? { en: `The certificate of ${url.host} is not trusted (${code}).`, zh: `${url.host} 的证书不受信任（${code}）。` }
        : {
          en: `The connection to ${url.host} failed${code === '' ? '' : ` (${code})`}. Check the network and the server address.`,
          zh: `无法连接 ${url.host}${code === '' ? '' : `（${code}）`}。请检查网络和服务器地址。`,
        }
  const route = proxyRouteFor(url)
  const broken = /^(?:UND_ERR_SOCKET|ECONNRESET|ECONNABORTED|EPIPE)/u.test(code)
  if (!route.proxied) {
    return broken
      ? {
        en: `The connection to ${url.host} was closed several times, usually by a VPN app or the network. Your sign-in is still valid. Try again in a moment or switch the VPN server.`,
        zh: `到 ${url.host} 的连接多次被中断，通常是 VPN 软件或网络造成的。你的登录仍然有效。请稍后重试，或切换 VPN 节点。`,
      }
      : reason
  }
  // The host alone: a proxy address may carry a password.
  const proxy = new URL(route.proxy).host
  if (code === 'ECONNREFUSED') {
    return {
      en: `The proxy ${proxy} set on this computer is not running. Start the proxy app or switch the proxy off in the system settings.`,
      zh: `本机设置的代理 ${proxy} 没有运行。请启动代理软件，或在系统设置中关闭代理。`,
    }
  }
  if (broken) {
    return {
      en: `The proxy ${proxy} closed the connection to ${url.host} several times. Your sign-in is still valid. Switch to another server in the proxy app and try again.`,
      zh: `代理 ${proxy} 多次中断了到 ${url.host} 的连接。你的登录仍然有效。请在代理软件中切换节点后重试。`,
    }
  }
  return {
    en: `${reason.en} The request went through the proxy ${proxy}.`,
    zh: `${reason.zh}请求经由代理 ${proxy} 发出。`,
  }
}

/**
 * Turn a failure of the connected app into a code review failure; other errors are returned unchanged.
 * @param error - the failure.
 * @param baseUrl - server address of the connection, so that an unreachable server is named with its cause.
 * @returns the failure to throw.
 */
export function asReviewError(error: unknown, baseUrl?: string): unknown {
  // Separately bundled providers can carry their own class. Use the stable code and a known problem key.
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string'
    || !error.code.startsWith('INTEGRATION_') || error.code === 'INTEGRATION_CANCELLED') return error
  if (error.code === 'INTEGRATION_UNKNOWN') {
    return new CodeReviewError('CODE_REVIEW_UNKNOWN', {
      en: 'This code server is not connected any more. Connect it under Plugins.',
      zh: '该代码服务器已不再连接。请在“插件”中重新连接。',
    }, { cause: error })
  }
  const problem = 'problem' in error && typeof error.problem === 'string' && Object.hasOwn(PROBLEMS, error.problem)
    ? error.problem as IntegrationProblem
    : 'rejected'
  const text = problem === 'unreachable' && baseUrl !== undefined ? unreachable(error, baseUrl) : PROBLEMS[problem]
  return new CodeReviewError('CODE_REVIEW_FAILED', text, { cause: error, problem })
}
