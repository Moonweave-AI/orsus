/**
 * Host credential gateway (including credentialed git remotes), non-intercepting SNI/DNS forward proxy,
 * per-environment egress policy store (`egress_policy`), taint switching, and audit stream
 * mounted on `ctx.egress`.
 * @module @moonweaveai/orsus-experimental-environment-egress
 */

import { tmpdir } from 'node:os'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-storage-domain'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { Config, resolveEgressSpec } from './config.ts'
import { openEgressHostDomain, openEgressPolicyDomain } from './schema.ts'
import type { HostNetwork } from './host-route.ts'
import { EgressServiceImpl } from './service.ts'
import type { AddressConnector, DnsResolver, EgressHostFacts, UpstreamDialer } from './types.ts'

export { Config, type ConfigInput } from './config.ts'
export { EgressError, toEgressErrorPayload, type EgressErrorOptions, type EgressErrorPayload } from './errors.ts'
export type * from './types.ts'
export type { HostNetwork } from './host-route.ts'

/** Cordis plugin name. */
export const name = 'environment-egress'

/** Services required before `ctx.egress` mounts. */
export const inject = ['storageDomain', 'credentials']

/** Same-process dependencies accepted by {@link createEnvironmentEgressPlugin}. */
export interface EnvironmentEgressPluginOptions {
  /** Clock owning audit and policy timestamps; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Host environment facts read once at load; defaults to `XDG_RUNTIME_DIR` and `os.tmpdir()`. */
  readonly host?: EgressHostFacts | undefined
  /** Optional custom gateway upstream TCP dialer for loopback tests. */
  readonly dialUpstream?: UpstreamDialer | undefined
  /** Optional custom resolved-address connector for forward-proxy loopback tests. */
  readonly connectAddress?: AddressConnector | undefined
  /** Optional custom DNS resolver for loopback tests. */
  readonly dnsResolver?: DnsResolver | undefined
  /** Operating system whose proxy and VPN settings are followed; defaults to this process's Host. */
  readonly network?: HostNetwork | undefined
}

/** Cordis plugin object providing `ctx.egress`. */
export interface EnvironmentEgressPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Open the `egress_policy` domain, register credential usage reporting, and mount `ctx.egress`.
   * @param ctx - Host Cordis context with `storageDomain` and `credentials`.
   * @param config - validated plugin configuration.
   * @returns resolution once `ctx.egress` is provided.
   * @throws Error when the configuration is invalid, before anything registers.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the egress plugin over explicit same-process dependencies; the module itself is
 * the plugin over the production defaults.
 * @param options - clock, Host facts, and optional loopback test seams.
 * @returns Cordis plugin object.
 */
export function createEnvironmentEgressPlugin(options: EnvironmentEgressPluginOptions): EnvironmentEgressPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Open the `egress_policy` domain, register credential usage reporting, and mount `ctx.egress`.
 * @param ctx - Host Cordis context with `storageDomain` and `credentials`.
 * @param config - validated plugin configuration.
 * @returns resolution once `ctx.egress` is provided.
 * @throws Error when the configuration is invalid, before anything registers.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, {})
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: EnvironmentEgressPluginOptions): Promise<void> {
  const host: EgressHostFacts = options.host ?? {
    runtimeDir: process.env.XDG_RUNTIME_DIR,
    tmpDir: tmpdir(),
    uid: process.geteuid?.(),
  }
  const spec = resolveEgressSpec(config, host)
  const domain = await openEgressPolicyDomain(ctx.storageDomain)
  const hostDomain = await openEgressHostDomain(ctx.storageDomain)
  const service = new EgressServiceImpl({
    ctx,
    domain,
    hostDomain,
    network: options.network,
    credentials: ctx.credentials,
    spec,
    clock: options.clock ?? systemClock,
    dialUpstream: options.dialUpstream,
    connectAddress: options.connectAddress,
    dnsResolver: options.dnsResolver,
  })

  try {
    service.initialize()

    // Cordis runs yielded disposers in reverse: withdraw `ctx.egress` first, then the usage reporter,
    // then dispose active listeners/sockets and close the `egress_policy` domain last.
    ctx.effect(function* () {
      yield async () => {
        await service.dispose()
        await domain.close()
        await hostDomain.close()
      }
      yield ctx.credentials.registerUsageReporter({
        report: () => service.credentialUsage(),
      })
      yield ctx.provide('egress', service)
    }, 'environment-egress.service')
  } catch (error: unknown) {
    await service.dispose()
    await domain.close()
    await hostDomain.close()
    throw error
  }
}
