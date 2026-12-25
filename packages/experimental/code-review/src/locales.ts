/**
 * English and Simplified Chinese copy for code-review authority checks and tool validation failures.
 * @module @moonweaveai/orsus-experimental-code-review/locales
 */

import type { LocalText } from './views.ts'

/** Simplified Chinese copy and key source. */
export const codeReviewZh = {
  'error.mixedCommentTarget': '评论不能同时指定讨论串和文件行位置。请只选择其中一种。',
  'error.approvalChanged': '内容在批准后发生了变化，或此调用没有批准记录。请重新阅读评审后再次调用。',
  'error.starterNotActive': '发起此会话的成员已无权访问当前空间。',
  'error.sessionRequired': '修改评审需要在可由成员审批的会话中执行。',
  'error.approvalTooLong': '内容过长，无法完整展示以供审批。请分段发送。',
  'error.approvalReadFailed': '无法读取待审批内容，未执行任何修改。',
} as const

/** Locale keys of the code-review package. */
export type CodeReviewLocaleKey = keyof typeof codeReviewZh

/** English copy paired with {@link codeReviewZh}. */
export const codeReviewEn: Readonly<Record<CodeReviewLocaleKey, string>> = {
  'error.mixedCommentTarget': 'A comment cannot target both a thread and a file line. Pass either thread or file line fields.',
  'error.approvalChanged': 'The content changed after approval, or no approval was recorded for this call. Read the review again and repeat the call.',
  'error.starterNotActive': 'The member who started this Session no longer has active access in this Space.',
  'error.sessionRequired': 'A change to a review needs a Session that a person can approve in.',
  'error.approvalTooLong': 'The content is too long to show a person for approval. Send it in smaller parts.',
  'error.approvalReadFailed': 'The content could not be read for approval, so nothing is changed.',
}

function interpolate(template: string, params: Readonly<Record<string, string>> | undefined): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/gu, (_match, key: string) => params[key] ?? '')
}

/**
 * Format a bilingual code-review message.
 * @param key - message key.
 * @param params - placeholder values.
 * @returns English and Simplified Chinese text.
 */
export function reviewLocalText(
  key: CodeReviewLocaleKey,
  params?: Readonly<Record<string, string>>,
): LocalText {
  return {
    en: interpolate(codeReviewEn[key], params),
    zh: interpolate(codeReviewZh[key], params),
  }
}
