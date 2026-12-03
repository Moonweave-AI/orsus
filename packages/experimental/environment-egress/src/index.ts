/**
 * Host credential gateway, `git` credential helper, non-intercepting SNI/DNS forward proxy,
 * per-environment egress policy store (`egress_policy`), taint switching, and audit stream
 * mounted on `ctx.egress`.
 * @module @moonweaveai/dsh-experimental-environment-egress
 */

import { tmpdir } from 'node:os'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-credentials'
import type {} from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-storage-domain'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import { Config, resolveEgressSpec } from './config.ts'
import { openEgressPolicyDomain } from './schema.ts'
import { EgressServiceImpl } from './service.ts'
import type { DnsResolver, EgressHostFacts, UpstreamDialer } from './types.ts'

export * from './config.ts'
export * from './dns.ts'
export * from './errors.ts'
export * from './forward-proxy.ts'
export * from './gateway.ts'
export * from './git-credential.ts'
export * from './policy.ts'
export * from './schema.ts'
export * from './service.ts'
export * from './sni.ts'
export type * from './types.ts'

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
  /** Optional Host-only CA PEM certificates trusted when dialing configured HTTPS gateway upstreams. */
  readonly upstreamCaPems?: readonly string[] | undefined
  /** Optional custom upstream TCP dialer for loopback tests. */
  readonly dialUpstream?: UpstreamDialer | undefined
  /** Optional custom DNS resolver for loopback tests. */
  readonly dnsResolver?: DnsResolver | undefined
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
  }
  const spec = resolveEgressSpec(config, host)
  const domain = await openEgressPolicyDomain(ctx.storageDomain)
  const service = new EgressServiceImpl({
    ctx,
    domain,
    credentials: ctx.credentials,
    spec,
    clock: options.clock ?? systemClock,
    upstreamCaPems: options.upstreamCaPems,
    dialUpstream: options.dialUpstream,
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
      }
      yield ctx.credentials.registerUsageReporter({
        report: () => service.credentialUsage(),
      })
      yield ctx.provide('egress', service)
    }, 'environment-egress.service')
  } catch (error: unknown) {
    await service.dispose()
    await domain.close()
    throw error
  }
}
