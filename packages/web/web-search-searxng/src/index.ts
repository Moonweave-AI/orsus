/**
 * Register a SearXNG-backed provider in `ctx.web`. Each search is one
 * `GET /search?format=json` against the configured instance. No API key is sent.
 * @module @moonweaveai/cantilune-web-search-searxng
 */

import type { Context, Volatile } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/cantilune-web'
import {
  SearxngSearchProvider,
  resolveSearxngBaseURL,
} from './provider.ts'

export {
  SEARXNG_DEFAULT_BASE_URL,
  SEARXNG_PROVIDER_ID,
  SearxngSearchProvider,
  resolveSearxngBaseURL,
} from './provider.ts'
export type { SearxngSearchProviderOptions } from './provider.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-searxng'

/** The web seam this provider registers into. */
export const inject = ['web']

/** Plugin config. A blank `baseURL` uses {@link SEARXNG_DEFAULT_BASE_URL}. */
export interface Config {
  /** SearXNG instance origin. `/search` is appended. Blank uses the local default. */
  baseURL: Volatile<string | undefined>
}

export const Config = z.object({
  baseURL: z.string().volatile(),
})

/**
 * Register the SearXNG search provider. The base URL is read at each search.
 * @param ctx - context whose `web` service receives the provider.
 * @param config - the current settings section.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.web.registerSearchProvider(new SearxngSearchProvider(() => ({
    baseURL: resolveSearxngBaseURL(config.baseURL.get()),
  })))
}
