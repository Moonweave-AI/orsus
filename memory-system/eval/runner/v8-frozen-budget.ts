/** Cloud spend reservations for one frozen V8 history. */

import type { FetchLike } from '@moonweaveai/orsus-experimental-memory-models'

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions'
const MAX_PROMPT_TOKENS = 1_047_576
const MAX_OUTPUT_TOKENS = 8_192
const INPUT_RATE = 0.4 / 1_000_000
const OUTPUT_RATE = 1.6 / 1_000_000
const RESERVATION_USD = MAX_PROMPT_TOKENS * INPUT_RATE + MAX_OUTPUT_TOKENS * OUTPUT_RATE

function usageAmount(payload: unknown): number | undefined {
  if (typeof payload !== 'object' || payload === null || !('usage' in payload)) return undefined
  const { usage } = payload
  if (typeof usage !== 'object' || usage === null || !('prompt_tokens' in usage) || !('completion_tokens' in usage)) return undefined
  const { prompt_tokens: prompt, completion_tokens: completion } = usage
  if (typeof prompt !== 'number' || typeof completion !== 'number' || !Number.isSafeInteger(prompt) || !Number.isSafeInteger(completion)
    || prompt < 0 || prompt > MAX_PROMPT_TOKENS || completion < 0 || completion > MAX_OUTPUT_TOKENS) return undefined
  return prompt * INPUT_RATE + completion * OUTPUT_RATE
}

/** Reserve a worst-case amount before every cloud dispatch and release only observed unused funds.
 * @param limitUsd - Frozen per-history cloud allowance.
 * @returns A gateway transport and its settled/ambiguous spend status.
 */
export function createV8FrozenBudget(limitUsd: number): {
  readonly fetchImpl: FetchLike
  readonly snapshot: () => { readonly accounted_usd: number; readonly outcome_unknown: boolean; readonly admission_refused: boolean }
} {
  if (!Number.isFinite(limitUsd) || limitUsd < 0) throw new Error('Invalid frozen history allowance')
  let accounted = 0
  let unknown = false
  let refused = false
  const fetchImpl: FetchLike = async (url, init) => {
    const endpoint = new URL(url)
    if (endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1') return globalThis.fetch(url, init)
    if (url !== OPENAI_URL || unknown || accounted + RESERVATION_USD > limitUsd) {
      refused = true
      throw new Error('Frozen history could not reserve a paid model request')
    }
    accounted += RESERVATION_USD
    try {
      const response = await globalThis.fetch(url, init)
      const usage = response.ok ? usageAmount(await response.clone().json()) : undefined
      if (usage === undefined) unknown = true
      else accounted += usage - RESERVATION_USD
      return response
    } catch (error) {
      unknown = true
      throw error
    }
  }
  return { fetchImpl, snapshot: () => ({ accounted_usd: accounted, outcome_unknown: unknown, admission_refused: refused }) }
}
