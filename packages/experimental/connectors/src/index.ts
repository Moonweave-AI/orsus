/**
 * Mail and calendar connectors for resident agents, provided as `ctx.connectors`: the account registry, the push
 * listener, duty delivery of inbound changes, the `connector_cursor` storage domain, and the connector model
 * tools. Provider modules are the `google`, `microsoft`, and `imap-caldav` subpaths.
 * @module @moonweaveai/cantilune-experimental-connectors
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-credentials'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-duty'
import type {} from '@moonweaveai/cantilune-storage-domain'
import type {} from '@moonweaveai/cantilune-tools'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { Config, resolveConnectorsConfig, type ConfigInput } from './config.ts'
import { createFetchHttpClient } from './http.ts'
import { createCursorStore, openConnectorCursorDomain } from './schema.ts'
import { ConnectorServiceImpl } from './service.ts'
import { registerConnectorTools } from './tools.ts'
import type { ConnectorService, HttpClient } from './types.ts'

export { Config, resolveConnectorsConfig, type ConfigInput, type ConnectorsSpec } from './config.ts'
export { credentialReader } from './credential.ts'
export { ConnectorError, type ConnectorErrorCode } from './errors.ts'
export { createFetchHttpClient, ProviderApi, withQuery, type FetchHttpClientOptions } from './http.ts'
export { connectorCursorDomainSpec, connectorCursorKey, createCursorStore, type ConnectorCursorKey } from './schema.ts'
export { PUSH_PATH_PREFIX } from './service.ts'
export { APPROVAL_TOOL_NAMES, CONNECTOR_TOOL_NAMES } from './tools.ts'
export type * from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    connectors: ConnectorService
  }
}

/** Cordis plugin name. */
export const name = 'connectors'

/** Services required before `ctx.connectors` mounts. */
export const inject = ['storageDomain', 'duties', 'tools']

/** Same-process dependencies accepted by {@link createConnectorsPlugin}. */
export interface ConnectorsPluginOptions {
  /** Clock for timers and timestamps; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** HTTP client for provider calls; defaults to a `fetch` client bounded by `httpTimeoutMs` and `maxResponseBytes`. */
  readonly http?: HttpClient | undefined
  /** Id source for channel and proposal ids; defaults to `crypto.randomUUID`. */
  readonly newId?: (() => string) | undefined
}

/** Cordis plugin object providing `ctx.connectors`. */
export interface ConnectorsPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Open the `connector_cursor` domain, bind the push listener when configured, register the tools, and mount `ctx.connectors`.
   * @param ctx - Host Cordis context.
   * @param config - settings from `cordis.yml`.
   * @returns resolution once `ctx.connectors` is provided.
   * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when a setting is invalid, before anything registers.
   */
  apply(ctx: Context, config: ConfigInput): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the plugin over explicit same-process dependencies; the module itself is the plugin over the defaults.
 * @param options - clock, HTTP client, and id source.
 * @returns Cordis plugin object.
 */
export function createConnectorsPlugin(options: ConnectorsPluginOptions): ConnectorsPlugin {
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
 * Open the `connector_cursor` domain, bind the push listener when configured, register the tools, and mount `ctx.connectors`.
 * @param ctx - Host Cordis context.
 * @param config - settings from `cordis.yml`.
 * @returns resolution once `ctx.connectors` is provided.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when a setting is invalid, before anything registers.
 */
export async function apply(ctx: Context, config: ConfigInput): Promise<void> {
  await start(ctx, config, {})
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: ConfigInput, options: ConnectorsPluginOptions): Promise<void> {
  const spec = resolveConnectorsConfig(config)
  const clock = options.clock ?? systemClock
  const domain = await openConnectorCursorDomain(ctx.storageDomain)
  const service = new ConnectorServiceImpl({
    spec,
    cursors: createCursorStore(domain, clock),
    duties: ctx.duties,
    http: options.http ?? createFetchHttpClient({ timeoutMs: spec.httpTimeoutMs, maxResponseBytes: spec.maxResponseBytes }),
    clock,
    newId: options.newId ?? randomUUID,
    report: (message) => { ctx.logger.warn(message) },
  })
  try {
    await service.listen()
    registerConnectorTools(ctx, service, spec)
    // Cordis runs yielded disposers in reverse: withdraw `ctx.connectors` first, then close the listener,
    // dispose the accounts, and close the `connector_cursor` domain last.
    ctx.effect(function* () {
      yield async () => {
        await service.dispose()
        await domain.close()
      }
      yield ctx.provide('connectors', service)
    }, 'connectors.service')
  } catch (error: unknown) {
    await service.dispose()
    await domain.close()
    throw error
  }
}
