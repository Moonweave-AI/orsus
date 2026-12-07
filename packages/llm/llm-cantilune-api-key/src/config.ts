/** API-key configuration resolved together with one Messages endpoint generation. */
import type { Volatile } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { credentialRef, type CredentialRef } from '@moonweaveai/cantilune-credentials'
import type { LaunchEnvironmentSnapshot } from '@moonweaveai/cantilune-launch-environment'
import { cantiluneConfigFields, type Config as ProtocolConfig, plainOptions as protocolOptions, resolveAdapterOptions as resolveProtocolOptions } from '@moonweaveai/cantilune-llm-cantilune'
import type { Options as ProtocolOptions, CantiluneConnectionOptions } from '@moonweaveai/cantilune-llm-cantilune'

const modelsTimeout = z.number().step(1).min(1).max(2_147_483_647).default(5_000)

/** Messages configuration with a per-request API-key reference. */
export interface Config extends ProtocolConfig {
  /** Credential reference resolved per request; defaults to CANTILUNE_API_KEY. */
  apiKeyEnv: Volatile<string>
  /** Deadline in milliseconds for an explicit model listing test. */
  modelsTimeoutMs: Volatile<number>
}
export const Config = z.object({
  ...cantiluneConfigFields,
  apiKeyEnv: z.string().role('credential-ref').default('CANTILUNE_API_KEY').volatile(),
  modelsTimeoutMs: modelsTimeout.volatile(),
})
/** Plain deployment inputs for the API-key provider. */
export type Options = ProtocolOptions & { apiKeyEnv?: string; modelsTimeoutMs?: number }
/** Endpoint and credential reference captured from the same configuration generation. */
export interface ResolvedCantiluneOptions extends CantiluneConnectionOptions {
  /** Credential reference used only for this connection snapshot. */
  apiKeyEnv: CredentialRef
  /** Connection test deadline in milliseconds. */
  modelsTimeoutMs: number
}
/** Read one validated provider configuration.
 * @param config - live plugin configuration.
 * @returns detached resolver inputs.
 */
export function plainOptions(config: Config): Options {
  return { ...protocolOptions(config), apiKeyEnv: config.apiKeyEnv.get(), modelsTimeoutMs: config.modelsTimeoutMs.get() }
}
/** Resolve API-key and protocol settings together.
 * @param config - raw deployment settings.
 * @param environment - application launch environment.
 * @returns validated endpoint facts and the matching credential reference.
 */
export function resolveAdapterOptions(config: Options, environment?: LaunchEnvironmentSnapshot): ResolvedCantiluneOptions {
  return {
    ...resolveProtocolOptions(config, environment),
    apiKeyEnv: credentialRef(config.apiKeyEnv ?? 'CANTILUNE_API_KEY'),
    modelsTimeoutMs: modelsTimeout(config.modelsTimeoutMs),
  }
}
