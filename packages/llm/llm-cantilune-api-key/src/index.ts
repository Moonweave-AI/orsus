/** API-key authentication and credential-gated discovery for the official Cantilune route. */
import type { Context } from '@moonweaveai/cordis'
import { assertUsableApiKey, LlmError } from '@moonweaveai/cantilune-llm'
import type {} from '@moonweaveai/cordis-plugin-loader'
import { launchEnvironmentOf } from '@moonweaveai/cantilune-launch-environment'
import { registerCantiluneProvider, catalogModelInfo, modelListingEndpoint, requestModelListing } from '@moonweaveai/cantilune-llm-cantilune'
import { Config, plainOptions, resolveAdapterOptions } from './config.ts'
import type { ResolvedCantiluneOptions } from './config.ts'

export { Config, plainOptions, resolveAdapterOptions } from './config.ts'
export type { Options, ResolvedCantiluneOptions } from './config.ts'
export const name = 'llm-cantilune-api-key'
export const inject = ['llm']

const PROVIDER = 'cantilune-official'

export function apply(ctx: Context, config: Config): void {
  const options = () => resolveAdapterOptions(plainOptions(config), launchEnvironmentOf(ctx))
  options()
  const resolveApiKey = async (connection: ResolvedCantiluneOptions): Promise<string> => {
    const ref = connection.apiKeyEnv
    const credentials = ctx.get('credentials')
    if (credentials !== undefined) {
      const hit = await credentials.resolve(ref)
      if (hit !== undefined) return assertUsableApiKey(hit.value, 'llm-cantilune', ref)
    } else {
      const ambient = launchEnvironmentOf(ctx).get(ref)
      if (ambient !== undefined && ambient.value.length > 0) return assertUsableApiKey(ambient.value, 'llm-cantilune', ref)
    }
    throw new LlmError(
      `llm-cantilune: no API key for provider route "${PROVIDER}"; store ${ref} through the credentials`
      + ` service (the web Models page writes it), or export ${ref} in the launching environment`,
      'MISSING_CREDENTIAL',
    )
  }
  const settingsNs = ctx.fiber.entry?.options.id ?? name
  ctx.llm.registerConfigurableProviders([
    { provider: PROVIDER, displayName: 'Cantilune Gateway', settingsNs, settingsPath: [], credentialRefs: [options().apiKeyEnv] },
  ])
  ctx.llm.registerModelDiscovery(settingsNs, async (request, signal) => {
    if (request.provider !== undefined && request.provider !== PROVIDER) {
      throw new LlmError('the DeepSeek API-key route cannot test this provider', 'INVALID_DISCOVERY')
    }
    const connection = options()
    if (request.networkOnly !== true) {
      return connection.models.map(model => catalogModelInfo(PROVIDER, model))
    }
    const endpoint = URL.parse(request.baseURL ?? connection.baseURL)
    if (endpoint === null || (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:')
      || endpoint.username !== '' || endpoint.password !== '' || endpoint.search !== '' || endpoint.hash !== '') {
      throw new LlmError('DeepSeek needs an HTTP(S) endpoint without credentials, a query, or a fragment', 'INVALID_DISCOVERY')
    }
    if (request.apiKey === undefined && endpoint.origin !== new URL(connection.baseURL).origin) {
      throw new LlmError('enter an API key to test a different DeepSeek endpoint', 'MISSING_CREDENTIAL')
    }
    const key = request.apiKey === undefined
      ? await resolveApiKey(connection)
      : assertUsableApiKey(request.apiKey, 'llm-cantilune', connection.apiKeyEnv)
    const timeout = AbortSignal.timeout(connection.modelsTimeoutMs)
    const listing = await requestModelListing(modelListingEndpoint(endpoint.href), { authorization: `Bearer ${key}` },
      signal === undefined ? timeout : AbortSignal.any([signal, timeout]))
    const listed = new Set(listing.entries.map(model => model.id))
    return connection.models.filter(model => listed.has(model.id)).map(model => catalogModelInfo(PROVIDER, model))
  })
  registerCantiluneProvider(ctx, PROVIDER, {
    options, providerName: 'Cantilune Gateway',
    resolveAuth: async connection => ({ headers: { 'x-api-key': await resolveApiKey(connection) } }),
    discoverModels: async (provider) => {
      const connection = options()
      try { await resolveApiKey(connection) }
      catch (error) {
        if (error instanceof LlmError && error.code === 'MISSING_CREDENTIAL') return []
        throw error
      }
      return connection.models.map(model => catalogModelInfo(provider, model))
    },
  })
}
