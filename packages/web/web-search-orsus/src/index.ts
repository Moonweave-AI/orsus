/**
 * Register an Orsus-backed provider in `ctx.web`. It calls the Anthropic-compatible Messages API
 * with native `web_search_20250305`. A search initiated by a Session on the Orsus account route
 * authenticates with the account token when the account service allows the search endpoint;
 * every other search reuses `ORSUS_API_KEY`. The provider does not reuse `ORSUS_BASE_URL`;
 * auxiliary search has its own endpoint configuration.
 * @module @moonweaveai/orsus-web-search-orsus
 */
import type { Volatile } from '@moonweaveai/cordis'

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/orsus-agent'
import { credentialRef } from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-account'
import { launchEnvironmentOf } from '@moonweaveai/orsus-launch-environment'
import type {} from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-web'
import {
  OrsusSearchProvider,
  ORSUS_DEFAULT_API_VERSION,
  ORSUS_DEFAULT_BASE_URL,
  ORSUS_DEFAULT_MAX_TOKENS,
  ORSUS_DEFAULT_MAX_USES,
  ORSUS_DEFAULT_MODEL,
} from './provider.ts'
import type { OrsusSearchProviderOptions } from './provider.ts'

export {
  OrsusSearchProvider,
  ORSUS_DEFAULT_API_VERSION,
  ORSUS_DEFAULT_BASE_URL,
  ORSUS_DEFAULT_MAX_TOKENS,
  ORSUS_DEFAULT_MAX_USES,
  ORSUS_DEFAULT_MODEL,
  ORSUS_PROVIDER_ID,
} from './provider.ts'
export type { OrsusSearchLlmRequest, OrsusSearchProviderOptions } from './provider.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-orsus'

/** The web seam this provider registers into. */
export const inject = ['web']

const DEFAULT_API_KEY_ENV = 'ORSUS_API_KEY'

/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Literal Orsus API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey: Volatile<string | undefined>
  /** Credential reference resolved for each search; defaults to `ORSUS_API_KEY`. */
  apiKeyEnv: Volatile<string>
  /** Anthropic-compatible endpoint base; `/messages` is appended. */
  baseURL: Volatile<string | undefined>
  /** Upstream Messages model identifier, passed through unchanged. Defaults to `deepseek-flash`. */
  model: Volatile<string>
  /** `anthropic-version` header value. Defaults to `2023-06-01`. */
  apiVersion: Volatile<string>
  /** Upper bound on generated tokens for the Messages request. Defaults to 4096. */
  maxTokens: Volatile<number>
  /** Maximum `web_search` server-tool uses per request. Defaults to 5. */
  maxUses: Volatile<number>
}

export const Config = z.object({
  apiKey: z.string().role('secret').volatile(),
  apiKeyEnv: z.string().role('credential-ref').default(DEFAULT_API_KEY_ENV).volatile(),
  // Declared here rather than only at the use site: a configuration surface
  // renders the resolved section, so a default the schema does not carry reads
  // there as no value at all.
  baseURL: z.string().volatile(),
  model: z.string().default(ORSUS_DEFAULT_MODEL).volatile(),
  apiVersion: z.string().default(ORSUS_DEFAULT_API_VERSION).volatile(),
  maxTokens: z.number().step(1).min(1).default(ORSUS_DEFAULT_MAX_TOKENS).volatile(),
  maxUses: z.number().step(1).min(1).default(ORSUS_DEFAULT_MAX_USES).volatile(),
})

/**
 * Auxiliary-search endpoint, independent of the conversation adapter's
 * `$ORSUS_BASE_URL` and selected protocol.
 */
const SEARCH_BASE_URL_ENV = 'ORSUS_SEARCH_BASE_URL'

/** Provider route id `orsus-llm-orsus-account` registers; `request/context` events record it per Session. */
const ACCOUNT_PROVIDER = 'orsus-account'

/** Settings namespace carrying this provider's endpoint, model, and key reference. */
export const WEB_SEARCH_ORSUS_SETTINGS_NAMESPACE = 'web-search-orsus'

/**
 * Project one resolved section into the options the provider serves its next
 * search with. Environment fallbacks stay here rather than in the provider:
 * every value it reads is already fully defaulted.
 * @param ctx - plugin context supplying the credential and environment planes.
 * @param config - the currently authoritative section.
 * @returns options for one search.
 */
function resolveOptions(
  ctx: Context, config: { [K in keyof Config]: ReturnType<Config[K]['get']> },
): OrsusSearchProviderOptions {
  const apiKeyEnv = credentialRef(config.apiKeyEnv)
  const literalApiKey = config.apiKey !== undefined && config.apiKey.length > 0
    ? config.apiKey
    : undefined
  return {
    ...literalApiKey === undefined ? {} : { apiKey: literalApiKey },
    resolveAccountToken: async (endpoint) => {
      // The latest request context names the route that served the model
      // request which called this search, as account sign-out reads it.
      const provider = ctx.get('agents')?.currentInitiator()?.session.requestContext()?.provider
      if (provider !== ACCOUNT_PROVIDER) return undefined
      return await ctx.get('orsusAccount')?.resolveToken(endpoint)
    },
    resolveApiKey: async () => {
      const credentials = ctx.get('credentials')
      if (credentials !== undefined) return (await credentials.resolve(apiKeyEnv))?.value
      // Without the seam the environment is the whole credential plane.
      const ambient = launchEnvironmentOf(ctx).get(apiKeyEnv)
      return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined
    },
    apiKeyEnv,
    baseURL: config.baseURL
      ?? launchEnvironmentOf(ctx).get(SEARCH_BASE_URL_ENV)?.value
      ?? ORSUS_DEFAULT_BASE_URL,
    model: config.model,
    apiVersion: config.apiVersion,
    maxTokens: config.maxTokens,
    maxUses: config.maxUses,
    recordRequest: (request) => {
      ctx.get('agents')?.currentInitiator()?.session.append(
        'web/cantilune-search-llm-request',
        request,
      )
    },
  }
}

/** Register the Orsus search provider with `ctx.web`. */
export function apply(ctx: Context, config: Config): void {
  ctx.web.registerSearchProvider(new OrsusSearchProvider(() => resolveOptions(ctx, {
    apiKey: config.apiKey.get(), apiKeyEnv: config.apiKeyEnv.get(), baseURL: config.baseURL.get(), model: config.model.get(),
    apiVersion: config.apiVersion.get(), maxTokens: config.maxTokens.get(), maxUses: config.maxUses.get(),
  })))
}
