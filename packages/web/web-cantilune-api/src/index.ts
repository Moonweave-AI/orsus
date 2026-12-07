/**
 * Register the Cantilune Search and Fetch APIs in `ctx.web` as `cantilune-search-api`
 * and `cantilune-fetch-api`. Each operation is one direct API request without an
 * auxiliary model request; both providers read this section's credential and API
 * base. `web.searchProvider` and `web.fetchProvider` select them. A Session on the
 * Cantilune account route authenticates with the account token when the account
 * service allows the endpoint; every other request uses the configured key.
 * @module @moonweaveai/cantilune-web-cantilune-api
 */
import type { Context, Volatile } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/cantilune-agent'
import type { Session } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-web'
import { CantiluneFetchApiProvider } from './fetch.ts'
import { CANTILUNE_DEFAULT_COUNT, CANTILUNE_WEB_API_BASE_URL, CantiluneSearchApiProvider } from './search.ts'
import { cantiluneWebAuth } from './transport.ts'

export { CANTILUNE_FETCH_API_PROVIDER_ID, CantiluneFetchApiProvider } from './fetch.ts'
export type { CantiluneFetchApiOptions } from './fetch.ts'
export {
  CANTILUNE_DEFAULT_COUNT, CANTILUNE_SEARCH_API_PROVIDER_ID, CANTILUNE_WEB_API_BASE_URL,
  CantiluneSearchApiProvider, mapSearchResponse,
} from './search.ts'
export type { CantiluneSearchApiOptions } from './search.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-cantilune-api'

/** The web seam both providers register into. */
export const inject = ['web']

/** Settings read by the next search or fetch without re-registering either provider. */
export interface Config {
  /** Literal Cantilune API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey: Volatile<string | undefined>
  /** Credential reference resolved for each operation; defaults to `CANTILUNE_API_KEY`. */
  apiKeyEnv: Volatile<string>
  /** API base including its path prefix; `/search` and `/fetch` are appended. */
  baseURL: Volatile<string>
  /** Search API results per search, from 1 through 50; a smaller request bound wins. Defaults to 10. */
  count: Volatile<number>
  /** Send the triggering user question, bounded to 128 characters, as `ori_question`. Defaults to true. */
  sendOriginalQuestion: Volatile<boolean>
}

export const Config = z.object({
  apiKey: z.string().role('secret').volatile(),
  apiKeyEnv: z.string().role('credential-ref').default('CANTILUNE_API_KEY').volatile(),
  baseURL: z.string().default(CANTILUNE_WEB_API_BASE_URL).volatile(),
  count: z.number().step(1).min(1).max(50).default(CANTILUNE_DEFAULT_COUNT).volatile(),
  sendOriginalQuestion: z.boolean().default(true).volatile(),
})

/**
 * Read the text of the latest human prompt, the question that triggered the
 * current turn. Injected user-role context carries another source kind.
 * @param session - the initiating Session, when the search runs inside one.
 * @returns the prompt's joined text blocks, or undefined without a prompt.
 */
function latestUserQuestion(session: Session | undefined): string | undefined {
  const prompt = session?.deriveMessages().findLast(message => message.role === 'user' && message.source.kind === 'user')
  if (prompt === undefined) return undefined
  return prompt.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/**
 * Register the Search API and Fetch API providers over one live settings section.
 * @param ctx - plugin context owning both registrations.
 * @param config - live settings, read once per operation.
 */
export function apply(ctx: Context, config: Config): void {
  const auth = () => cantiluneWebAuth(ctx, { apiKey: config.apiKey.get(), apiKeyEnv: config.apiKeyEnv.get() })
  ctx.web.registerSearchProvider(new CantiluneSearchApiProvider(() => ({
    ...auth(),
    baseURL: config.baseURL.get(),
    count: config.count.get(),
    ...config.sendOriginalQuestion.get() ? {
      originalQuestion: () => latestUserQuestion(ctx.get('agents')?.currentInitiator()?.session),
    } : {},
  })))
  ctx.web.registerFetchProvider(new CantiluneFetchApiProvider(() => ({ ...auth(), baseURL: config.baseURL.get() })))
}
