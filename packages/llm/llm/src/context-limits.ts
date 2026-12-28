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

/** Characters from the CJK radicals block upward cost about one token each. */
const WIDE_CHARS = /[\u2E80-\u{10FFFF}]/gu

/**
 * Estimate the tokens of one piece of text.
 * @param text - text as the model receives it.
 * @returns tokens, counting each CJK character or symbol as one.
 */
export function estimateTextTokens(text: string): number {
  const wide = text.match(WIDE_CHARS)?.length ?? 0
  return Math.ceil((text.length - wide) / NARROW_CHARS_PER_TOKEN) + wide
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
 * @returns at most `requested`, lowered toward the free room but not below {@link MIN_ANSWER_TOKENS}.
 */
export function fitAnswerTokens(
  requested: number | undefined,
  inputTokens: number,
  contextWindow: number | undefined,
): number | undefined {
  if (requested === undefined || contextWindow === undefined) return requested
  const margin = Math.min(Math.floor(contextWindow / 8), Math.max(MIN_ANSWER_TOKENS, Math.ceil(contextWindow * 0.02)))
  return Math.min(requested, Math.max(MIN_ANSWER_TOKENS, contextWindow - margin - inputTokens))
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
