/**
 * Typed failures of code review. Every failure carries the text a person reads, in both languages.
 * @module @moonweaveai/orsus-experimental-code-review/errors
 */

import { HarnessError } from '@moonweaveai/orsus-llm'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { IntegrationProblem, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'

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

/**
 * Turn a failure of the connected app into a code review failure; other errors are returned unchanged.
 * @param error - the failure.
 * @returns the failure to throw.
 */
export function asReviewError(error: unknown): unknown {
  if (!(error instanceof IntegrationError) || error.code === 'INTEGRATION_CANCELLED') return error
  if (error.code === 'INTEGRATION_UNKNOWN') {
    return new CodeReviewError('CODE_REVIEW_UNKNOWN', {
      en: 'This code server is not connected any more. Connect it under Plugins.',
      zh: '该代码服务器已不再连接。请在“插件”中重新连接。',
    }, { cause: error })
  }
  const problem = error.problem ?? 'rejected'
  return new CodeReviewError('CODE_REVIEW_FAILED', PROBLEMS[problem], { cause: error, problem })
}
