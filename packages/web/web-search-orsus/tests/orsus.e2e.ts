import { describe, expect, it } from 'vitest'
import {
  OrsusSearchProvider,
  ORSUS_DEFAULT_API_VERSION,
  ORSUS_DEFAULT_BASE_URL,
  ORSUS_DEFAULT_MAX_TOKENS,
  ORSUS_DEFAULT_MAX_USES,
  ORSUS_DEFAULT_MODEL,
} from '@moonweaveai/orsus-web-search-orsus'

/** Construct the provider over a fixed options value; production passes a live thunk. */
import type { OrsusSearchProviderOptions } from '@moonweaveai/orsus-web-search-orsus'

const searchProvider = (options: OrsusSearchProviderOptions): OrsusSearchProvider =>
  new OrsusSearchProvider(() => options)

/**
 * Disabled real-API probe for the Orsus search provider. The live endpoint
 * can complete without structured source blocks, so this is not a reliable
 * merge signal. Its body remains because mocks cannot confirm the wire shape.
 */
const apiKey = process.env.ORSUS_API_KEY
const maybe = apiKey !== undefined && apiKey.length > 0 ? describe : describe.skip

maybe('OrsusSearchProvider real API', () => {
  it.skip('returns citeable sources for a live query via native web_search', async () => {
    const provider = searchProvider({
      apiKey: apiKey!,
      baseURL: process.env.ORSUS_SEARCH_BASE_URL ?? ORSUS_DEFAULT_BASE_URL,
      model: process.env.ORSUS_SEARCH_MODEL ?? ORSUS_DEFAULT_MODEL,
      apiVersion: ORSUS_DEFAULT_API_VERSION,
      maxTokens: ORSUS_DEFAULT_MAX_TOKENS,
      maxUses: ORSUS_DEFAULT_MAX_USES,
    })
    const result = await provider.search({ query: 'What is Orsus?', maxResults: 5 })
    expect(result.sources.length).toBeGreaterThan(0)
    for (const source of result.sources) expect(source.url).toMatch(/^https?:\/\//)
  }, 60_000)
})
