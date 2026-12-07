import { describe, expect, it } from 'vitest'
import {
  CantiluneSearchProvider,
  CANTILUNE_DEFAULT_API_VERSION,
  CANTILUNE_DEFAULT_BASE_URL,
  CANTILUNE_DEFAULT_MAX_TOKENS,
  CANTILUNE_DEFAULT_MAX_USES,
  CANTILUNE_DEFAULT_MODEL,
} from '@moonweaveai/cantilune-web-search-cantilune'

/** Construct the provider over a fixed options value; production passes a live thunk. */
import type { CantiluneSearchProviderOptions } from '@moonweaveai/cantilune-web-search-cantilune'

const searchProvider = (options: CantiluneSearchProviderOptions): CantiluneSearchProvider =>
  new CantiluneSearchProvider(() => options)

/**
 * Disabled real-API probe for the Cantilune search provider. The live endpoint
 * can complete without structured source blocks, so this is not a reliable
 * merge signal. Its body remains because mocks cannot confirm the wire shape.
 */
const apiKey = process.env.CANTILUNE_API_KEY
const maybe = apiKey !== undefined && apiKey.length > 0 ? describe : describe.skip

maybe('CantiluneSearchProvider real API', () => {
  it.skip('returns citeable sources for a live query via native web_search', async () => {
    const provider = searchProvider({
      apiKey: apiKey!,
      baseURL: process.env.CANTILUNE_SEARCH_BASE_URL ?? CANTILUNE_DEFAULT_BASE_URL,
      model: process.env.CANTILUNE_SEARCH_MODEL ?? CANTILUNE_DEFAULT_MODEL,
      apiVersion: CANTILUNE_DEFAULT_API_VERSION,
      maxTokens: CANTILUNE_DEFAULT_MAX_TOKENS,
      maxUses: CANTILUNE_DEFAULT_MAX_USES,
    })
    const result = await provider.search({ query: 'What is Cantilune?', maxResults: 5 })
    expect(result.sources.length).toBeGreaterThan(0)
    for (const source of result.sources) expect(source.url).toMatch(/^https?:\/\//)
  }, 60_000)
})
