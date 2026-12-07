/**
 * Silent suppression protocol for heartbeat replies: strips markdown framing and whitespace, recognizing
 * `HEARTBEAT_OK`, `NO_REPLY`, and `nothing-to-report` (case-insensitive) as clean no-ops that never wake the user.
 * @module @moonweaveai/orsus-experimental-heartbeat/suppression
 */

import { SILENT_ACK_TOKENS } from './ids.ts'

const NORMALIZED_TOKENS: ReadonlySet<string> = new Set(SILENT_ACK_TOKENS.map(token => token.toLowerCase()))

/**
 * Strip surrounding whitespace, markdown code fences, inline code ticks, emphasis markers, blockquote/heading prefixes,
 * and trailing sentence punctuation so silent-acknowledgement tokens compare reliably.
 * @param text - raw assistant reply text.
 * @returns canonical lowercase token candidate.
 */
export function normalizeSilentReply(text: string): string {
  let current = text.trim()
  const fenced = /^```[^\n]*\n([\s\S]*?)\n```$/u.exec(current)
  if (fenced?.[1] !== undefined) current = fenced[1].trim()
  current = current
    .replace(/^(?:>\s*)+/gu, '')
    .replace(/^#{1,6}\s+/u, '')
    .replace(/^[-*+]\s+/u, '')
    .trim()
  let previous = ''
  while (current !== previous) {
    previous = current
    current = current
      .replace(/^`+([\s\S]*?)`+$/u, '$1')
      .replace(/^\*{1,3}([\s\S]*?)\*{1,3}$/u, '$1')
      .replace(/^_{1,3}([\s\S]*?)_{1,3}$/u, '$1')
      .replace(/^["'“”‘’]+([\s\S]*?)["'“”‘’]+$/u, '$1')
      .trim()
  }
  current = current.replace(/[.!。！]+$/u, '').trim()
  return current.toLowerCase()
}

/**
 * Decide whether a heartbeat turn reply is a silent acknowledgement that must be folded without notifying the user.
 * @param text - raw assistant reply text.
 * @returns `true` when the normalized reply matches `HEARTBEAT_OK`, `NO_REPLY`, `nothing-to-report`, or is blank.
 */
export function isSilentHeartbeatReply(text: string): boolean {
  const normalized = normalizeSilentReply(text)
  return normalized === '' || NORMALIZED_TOKENS.has(normalized)
}
