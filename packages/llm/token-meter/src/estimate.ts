/**
 * Fixed-density heuristic token pricing shared by the meter service and the
 * pure context-breakdown projection, so both surfaces price identical content
 * to identical numbers.
 *
 * @module @moonweaveai/orsus-token-meter/estimate
 */

import type { ContentBlock, Message } from '@moonweaveai/orsus-llm'
import type { EpochHeader } from '@moonweaveai/orsus-session'

/** Fixed text-density estimate used until exact tokenization is needed. */
export const CHARS_PER_TOKEN = 4

/** Characters from the CJK radicals block upward, which cost about one token each. */
const WIDE_CHARS = /[\u2E80-\u{10FFFF}]/gu

/**
 * Price one piece of text under the fixed density heuristic, counting each CJK character as a token.
 * @param text - text as the model receives it.
 * @returns heuristic tokens.
 */
export function estimateTextTokens(text: string): number {
  const wide = text.match(WIDE_CHARS)?.length ?? 0
  return Math.ceil((text.length - wide) / CHARS_PER_TOKEN) + wide
}

/** Per-block structural overhead for JSON framing and type tags. */
const BLOCK_OVERHEAD = 4

/** Role-field framing overhead added to every priced message. */
export const ROLE_OVERHEAD = 4

/**
 * Structural JSON price of one block outside the typed pricing arms: the
 * fixed heuristic for merge-extended blocks and for image references, whose
 * request price is route-owned rather than fixed. Image offload marks do not
 * change this reference-only heuristic; route pricing owns their placeholders.
 * @param block - block to price without mutation.
 * @returns heuristic tokens for the block's JSON structure.
 */
export function estimateStructuralBlock(block: ContentBlock): number {
  if (block.type === 'image') {
    const { offloaded: _offloaded, ...reference } = block
    return BLOCK_OVERHEAD + estimateTextTokens(JSON.stringify(reference))
  }
  return BLOCK_OVERHEAD + estimateTextTokens(JSON.stringify(block))
}

/**
 * Price content blocks recursively under the fixed density heuristic.
 * @param blocks - content blocks to price without mutation.
 * @returns heuristic tokens including per-block structural overhead.
 */
export function estimateContent(blocks: readonly ContentBlock[]): number {
  let tokens = 0
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
      case 'reasoning':
        tokens += estimateTextTokens(block.text) + BLOCK_OVERHEAD
        break
      case 'tool-call':
        tokens += estimateTextTokens(block.name)
          + estimateTextTokens(block.arguments)
          + BLOCK_OVERHEAD
        break
      default:
        // ContentBlockMap is merge-extensible; unknown blocks (and image
        // references, whose request price is route-owned) retain a
        // conservative structural JSON price under the fixed heuristic.
        tokens += estimateStructuralBlock(block)
    }
  }
  return tokens
}

/**
 * Price the rendered system prompt: the `system/message` surface node's text.
 * Adapters serialize the prompt as a plain string — a system-role message or
 * the request's system field — not as a typed content block, so the price is
 * text density plus role framing with no per-block overhead.
 * @param message - system-role message to price without mutation.
 * @returns heuristic system-prompt tokens; 0 for empty content ("no system prompt").
 */
export function estimateSystemMessage(message: Message): number {
  if (message.content.length === 0) return 0
  const text = message.content.map(block => (block.type === 'text' ? block.text : JSON.stringify(block))).join('')
  return estimateTextTokens(text) + ROLE_OVERHEAD
}

/**
 * Heuristically price one model-visible message.
 * @param message - message to price without mutation.
 * @returns content and role-framing tokens under the fixed heuristic; a
 *   system-role message prices as {@link estimateSystemMessage}.
 */
export function estimateMessage(message: Message): number {
  if (message.role === 'system') return estimateSystemMessage(message)
  return estimateContent(message.content) + ROLE_OVERHEAD
}

/**
 * Price one tool declaration on its own, for per-tool attribution.
 * @param tool - one tool of a canonical request envelope.
 * @returns heuristic schema tokens.
 */
export function estimateToolTokens(tool: NonNullable<EpochHeader['tools']>[number]): number {
  return estimateTextTokens(JSON.stringify(tool))
}

/**
 * Price the active tool-schema part of a canonical request envelope — the
 * envelope's only priced field, since the system prompt is a surface node.
 * Deferred tool declarations (`deferLoading: true`) are excluded until loaded.
 * @param header - canonical envelope, or undefined before any request.
 * @returns heuristic active tool-schema tokens; 0 when absent, empty, or all deferred.
 */
export function estimateToolsTokens(header: EpochHeader | undefined): number {
  const activeTools = header?.tools?.filter(tool => tool.deferLoading !== true)
  if (activeTools === undefined || activeTools.length === 0) return 0
  return estimateTextTokens(JSON.stringify(activeTools)) + BLOCK_OVERHEAD
}
