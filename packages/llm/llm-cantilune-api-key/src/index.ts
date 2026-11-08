/** API-key authentication and credential-gated discovery for the official Cantilune route. */
import type { Context } from '@moonweaveai/cordis'
import { assertUsableApiKey, LlmError } from '@moonweaveai/dsh-llm'
import type {} from '@moonweaveai/cordis-plugin-loader'
import { launchEnvironmentOf } from '@moonweaveai/dsh-launch-environment'
import { registerCantiluneProvider, catalogModelInfo } from '@moonweaveai/dsh-llm-cantilune'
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
  ctx.llm.registerConfigurableProviders([
    { provider: PROVIDER, displayName: 'DeepSeek', settingsNs: ctx.fiber.entry?.options.id ?? name, settingsPath: [] },
  ])
  registerCantiluneProvider(ctx, PROVIDER, {
    options, providerName: 'DeepSeek',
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
