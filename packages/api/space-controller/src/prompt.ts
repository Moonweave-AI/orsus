/**
 * Text admitted with an @-mention.
 * The page title, highlight, and comment are data. The closing sentence is fixed.
 * @module @moonweaveai/cantilune-api-space-controller/src/prompt
 */

/** Fixed closing sentence of a mention prompt. */
export const REPLY_CLOSING = 'Reply in the conversation. The reply is also stored on the page comment.'

/** Fixed sentence used when the agent has no grant to read the page body. */
export const BODY_WITHHELD = 'Page text is withheld because this agent has no grant on the page.'

/** Fields copied into one mention prompt. */
export interface CommentPromptInput {
  /** Page title. */
  readonly pageTitle: string
  /** Highlight the comment is pinned to. */
  readonly anchor: string
  /** Comment body, including the @-mention. */
  readonly body: string
  /** Page text the agent is allowed to read, or null when it is withheld. */
  readonly pageText: string | null
}

/**
 * Build the user message for one @-mention.
 * @param input - page, highlight, comment, and optional page text.
 * @returns the prompt text.
 */
export function commentPrompt(input: CommentPromptInput): string {
  const page = input.pageText === null ? BODY_WITHHELD : `Page text:\n${input.pageText}`
  return [`Page: ${input.pageTitle}`, `Highlight: ${input.anchor}`, page, `Comment:\n${input.body}`, REPLY_CLOSING].join('\n\n')
}

/** One derived message the reply reader understands. */
export interface ReplyMessage {
  readonly role: string
  readonly content: readonly { readonly type: string; readonly text?: string }[]
}

/**
 * Text of the latest non-empty assistant message.
 * @param messages - derived session messages, oldest first.
 * @returns trimmed text, or null when the session has none.
 */
export function assistantReplyText(messages: readonly ReplyMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined || message.role !== 'assistant') continue
    const text = message.content.flatMap(part => part.type === 'text' && part.text !== undefined ? [part.text] : []).join('')
    const trimmed = text.trim()
    if (trimmed.length > 0) return trimmed
  }
  return null
}
