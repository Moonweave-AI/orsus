/**
 * Provider usage counted against a bus thread.
 * @module @moonweaveai/cantilune-experimental-agent-bus/tokens
 */

import type { TokenUsage } from '@moonweaveai/cantilune-llm'

/**
 * Tokens to charge for one provider usage report.
 * `totalTokens` wins. Otherwise uncached input, output, and cache tokens are summed.
 * Reasoning tokens stay inside those totals when the provider reported them there.
 * @param usage - provider usage on an assistant step.
 * @returns a non-negative finite token count.
 */
export function billableTokens(usage: TokenUsage): number {
  const total = usage.totalTokens
    ?? usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  if (!Number.isFinite(total) || total <= 0) return 0
  return total
}
