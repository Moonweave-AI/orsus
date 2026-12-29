/**
 * Request size against model capacity: an estimate of what a request costs, the answer length that
 * still fits beside it, and the figures a provider names when it rejects a request as too large.
 * @module @moonweaveai/orsus-llm/context-limits
 */

import type { ContentBlock, RequestMessage, ToolSchema } from './types.ts'

/** Answer length asked for when a model declares its output limit and nothing else chose one. */
export const DEFAULT_ANSWER_TOKENS = 32_768

/** Shortest answer worth asking for; a request that cannot hold it needs less history. */
export const MIN_ANSWER_TOKENS = 1_024

/** Characters of Latin script, digits, and punctuation that cost about one token. */
const NARROW_CHARS_PER_TOKEN = 3.5

/** Price of one image; providers charge by pixels, which the request does not carry. */
const IMAGE_TOKENS = 1_600

/** Role and block framing of one message or block. */
const FRAMING_TOKENS = 4

/** Tokens of one Chinese, Japanese, or Korean character or full-width mark. */
const CJK_CHAR_TOKENS = 0.6

/** Characters from the CJK radicals block upward; those outside {@link CJK_CHARS} cost about one token each. */
const WIDE_CHARS = /[\u2E80-\u{10FFFF}]/gu

/** CJK radicals, punctuation, kana and ideographs, Hangul syllables, compatibility and full-width forms. */
const CJK_CHARS = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{3FFFF}]/gu

/**
 * Estimate the tokens of one piece of text.
 * @param text - text as the model receives it.
 * @returns tokens, counting each CJK character as {@link CJK_CHAR_TOKENS} and each other wide symbol as one.
 */
export function estimateTextTokens(text: string): number {
  const wide = text.match(WIDE_CHARS)?.length ?? 0
  const cjk = text.match(CJK_CHARS)?.length ?? 0
  return Math.ceil((text.length - wide) / NARROW_CHARS_PER_TOKEN + cjk * CJK_CHAR_TOKENS) + wide - cjk
}

function blockTokens(block: ContentBlock): number {
  switch (block.type) {
    case 'text':
    case 'reasoning': return estimateTextTokens(block.text) + FRAMING_TOKENS
    case 'tool-call': return estimateTextTokens(block.name) + estimateTextTokens(block.arguments) + FRAMING_TOKENS
    case 'image': return IMAGE_TOKENS
    default: return estimateTextTokens(JSON.stringify(block)) + FRAMING_TOKENS
  }
}

/**
 * Estimate the prompt tokens of one request: every message and every tool declaration sent in full.
 * @param messages - request messages in wire order.
 * @param tools - tool declarations of the request.
 * @returns estimated prompt tokens.
 */
export function estimateRequestTokens(
  messages: readonly RequestMessage[],
  tools: readonly ToolSchema[] | undefined,
): number {
  let tokens = 0
  for (const message of messages) {
    tokens += FRAMING_TOKENS
    for (const block of message.content) tokens += blockTokens(block)
  }
  for (const tool of tools ?? []) {
    if (tool.deferLoading !== true) tokens += estimateTextTokens(JSON.stringify(tool))
  }
  return tokens
}

/**
 * The answer length to ask for so that prompt and answer fit the model's window together.
 * @param requested - length already chosen; undefined leaves the request without one.
 * @param inputTokens - estimated prompt tokens.
 * @param contextWindow - window of the model; undefined leaves `requested` unchanged.
 * @param counted - whether `inputTokens` is corrected by a prompt size the provider counted.
 * @returns at most `requested`, lowered toward the free room. A counted estimate lowers it as far as
 * {@link MIN_ANSWER_TOKENS}; an uncounted one stops at an eighth of the window, at most {@link DEFAULT_ANSWER_TOKENS},
 * because it can be far too high. A request that is in fact too long is then rejected with exact figures.
 */
export function fitAnswerTokens(
  requested: number | undefined,
  inputTokens: number,
  contextWindow: number | undefined,
  counted: boolean,
): number | undefined {
  if (requested === undefined || contextWindow === undefined) return requested
  const margin = Math.min(Math.floor(contextWindow / 8), Math.max(MIN_ANSWER_TOKENS, Math.ceil(contextWindow * 0.02)))
  const usable = Math.min(DEFAULT_ANSWER_TOKENS, Math.max(MIN_ANSWER_TOKENS, Math.floor(contextWindow / 8)))
  return Math.min(requested, Math.max(counted ? MIN_ANSWER_TOKENS : usable, contextWindow - margin - inputTokens))
}

/** Figures a provider's rejection names. */
export interface ProviderLimits {
  /** Window the provider enforces. */
  readonly contextWindow?: number
  /** Prompt tokens the provider counted. */
  readonly inputTokens?: number
  /** Largest answer length the model accepts. */
  readonly maxOutputTokens?: number
}

const NUMBER = String.raw`([\d,]+)`

function figure(detail: string, patterns: readonly string[]): number | undefined {
  for (const pattern of patterns) {
    const found = new RegExp(pattern.replaceAll('N', NUMBER), 'i').exec(detail)?.[1]
    const value = found === undefined ? Number.NaN : Number(found.replaceAll(',', ''))
    if (Number.isSafeInteger(value) && value > 0) return value
  }
  return undefined
}

/**
 * Read the figures out of a provider's "too long" or "answer length too large" message, in the
 * wordings of OpenAI-compatible, Anthropic, Gemini, and DeepSeek services.
 * @param detail - failure message as the provider worded it.
 * @returns the figures the message names; absent ones are omitted.
 */
export function parseProviderLimits(detail: string): ProviderLimits {
  const contextWindow = figure(detail, [
    'maximum context length is N',
    'maximum context length of N',
    'context (?:window|length) (?:is|of) N',
    'exceed context limit: [\\d,]+ \\+ [\\d,]+ > N',
    'tokens > N maximum',
    'maximum number of tokens allowed \\(?N',
  ])
  const inputTokens = figure(detail, [
    '\\(N in the messages',
    'N of text input',
    'messages resulted in N',
    'prompt is too long: N',
    'exceed context limit: N \\+',
    'input token count \\(?N',
    'prompt (?:has|contains) N tokens',
  ])
  const maxOutputTokens = figure(detail, [
    'valid range of max_tokens is \\[1, ?N\\]',
    'max_tokens: [\\d,]+ > N',
    'supports at most N (?:completion|output) tokens',
  ])
  return {
    ...contextWindow === undefined ? {} : { contextWindow },
    ...inputTokens === undefined ? {} : { inputTokens },
    ...maxOutputTokens === undefined ? {} : { maxOutputTokens },
  }
}

/**
 * The shorter answer length that makes a rejected request acceptable as it is.
 * @param limits - figures of the rejection.
 * @param sent - answer length the rejected request asked for, when it named one.
 * @returns a length below `sent`, or undefined when only less history can help.
 */
export function retryAnswerTokens(limits: ProviderLimits, sent: number | undefined): number | undefined {
  const { contextWindow, inputTokens, maxOutputTokens } = limits
  let fitted: number | undefined
  if (maxOutputTokens !== undefined) {
    fitted = maxOutputTokens
  } else if (contextWindow !== undefined && inputTokens !== undefined) {
    const room = contextWindow - inputTokens - Math.max(256, Math.ceil(contextWindow * 0.005))
    if (room >= MIN_ANSWER_TOKENS) fitted = Math.min(room, sent ?? DEFAULT_ANSWER_TOKENS)
  }
  return fitted !== undefined && (sent === undefined || fitted < sent) ? fitted : undefined
}
