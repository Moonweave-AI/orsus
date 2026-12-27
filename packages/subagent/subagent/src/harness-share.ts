/**
 * What a worker is given when the member allows it to read the conversation it belongs to: what people wrote and
 * what the agent answered, without reasoning, tool calls, tool results, system text or secrets, and no more than a
 * fixed number of characters from the newest end.
 *
 * @module @moonweaveai/orsus-subagent/harness-share
 */

import type { Message } from '@moonweaveai/orsus-llm'
import { personText } from './harness-conversation.ts'

const HIDDEN = '[hidden]'

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
  /\b(?:sk|rk)-[A-Za-z0-9_-]{16,}/gu,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abeoprs]|npm|hf)[-_][A-Za-z0-9_-]{16,}/gu,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
  /\bAIza[0-9A-Za-z_-]{30,}/gu,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/gu,
  /\bBearer\s+[a-z0-9._~+/=-]{12,}/giu,
]
/** `name = value` and `name: value`, also with the Chinese words for password and key. */
const SECRET_NAMES = '(?:api|access)[_-]?key|token|secret|passwd|password|pwd|authorization|密码|口令|密钥'
const ASSIGNED = new RegExp(`((?:${SECRET_NAMES})["']?\\s*(?:[:=：]|\\bis\\b|是)\\s*["']?)[^\\s"',;，。]{4,}`, 'giu')
const URL_LOGIN = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/giu

/**
 * Remove credentials from text before a CLI agent of another provider reads it.
 * @param text - conversation text.
 * @returns the text with keys, tokens, passwords and URL sign-ins replaced.
 */
export function hideSecrets(text: string): string {
  let out = text
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, HIDDEN)
  return out.replace(URL_LOGIN, `$1${HIDDEN}@`).replace(ASSIGNED, `$1${HIDDEN}`)
}

/** The conversation text handed to a worker. */
export interface SharedConversation {
  readonly text: string
  /** Messages included, completely or in part. */
  readonly messages: number
}

function visibleLine(message: Message): string | undefined {
  if (message.role === 'assistant') {
    const text = message.content.map(block => block.type === 'text' ? block.text : '').join('').trim()
    return text === '' ? undefined : `Agent: ${text}`
  }
  if (message.role !== 'user') return undefined
  const said = personText(message)?.text.trim()
  return said === undefined || said === '' ? undefined : `Person: ${said}`
}

/**
 * Prepare the readable part of a Session for a CLI agent.
 * @param messages - the Session's messages, oldest first.
 * @param maxChars - most characters to hand over.
 * @returns the newest readable part, or `undefined` when there is nothing to read.
 */
export function readableConversation(messages: readonly Message[], maxChars: number): SharedConversation | undefined {
  const lines: string[] = []
  let size = 0
  for (let index = messages.length - 1; index >= 0 && size < maxChars; index -= 1) {
    const line = visibleLine(messages[index] as Message)
    if (line === undefined) continue
    const safe = hideSecrets(line)
    const left = maxChars - size
    lines.unshift(safe.length > left ? `…${safe.slice(safe.length - left)}` : safe)
    size += safe.length + 2
  }
  return lines.length === 0 ? undefined : { text: lines.join('\n\n'), messages: lines.length }
}
