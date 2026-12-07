/**
 * Zotero connector (`ctx.zotero`): reads of the owner's Zotero library with `Last-Modified-Version` incremental sync, and
 * approval-bound writes. The API key comes from `ctx.credentials` on every request; every write is a `publish`-class action.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-credentials'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-tools'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { Config, resolveZoteroSpec } from './zotero/config.ts'
import { zoteroKeyReader } from './zotero/credential.ts'
import { ZoteroServiceImpl } from './zotero/service.ts'
import { registerZoteroTools } from './zotero/tools.ts'
import { createZoteroFetchTransport } from './zotero/transport.ts'
import type { ZoteroTransport } from './zotero/types.ts'

export { Config, resolveZoteroSpec, type ConfigInput, type ZoteroSpec } from './zotero/config.ts'
export { zoteroKeyReader } from './zotero/credential.ts'
export * from './zotero/errors.ts'
export * from './zotero/ids.ts'
export { ZoteroServiceImpl, type ZoteroServiceOptions } from './zotero/service.ts'
export { ZOTERO_TOOL_NAMES, writeRequestOf } from './zotero/tools.ts'
export { createZoteroFetchTransport } from './zotero/transport.ts'
export { noteHtml, prepareWrite, type PreparedWrite } from './zotero/write.ts'
export type * from './zotero/types.ts'

/** Cordis plugin name. */
export const name = 'scholar-zotero'

/** Services required before `ctx.zotero` mounts; `autonomy` is used when present to declare the tool classes. */
export const inject = ['credentials', 'tools']

/** Same-process dependencies accepted by {@link createZoteroPlugin}. */
export interface ZoteroPluginOptions {
  /** Network port; defaults to the runtime `fetch` restricted to the configured origin. */
  readonly transport?: ZoteroTransport | undefined
  /** Time source for spacing and backoff; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Makes the idempotency token of a create; defaults to a random UUID without dashes. */
  readonly newToken?: (() => string) | undefined
}

/** Cordis plugin object providing `ctx.zotero`. */
export interface ZoteroPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Register the Zotero tools and mount `ctx.zotero`.
   * @param ctx - Host Cordis context with `credentials` and `tools`.
   * @param config - validated plugin configuration.
   * @throws Error when the configuration is unusable, before anything registers.
   */
  apply(ctx: Context, config: Config): void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the Zotero plugin over explicit same-process dependencies; the module itself is the plugin over the production defaults.
 * @param options - transport, clock, and token source.
 * @returns Cordis plugin object.
 */
export function createZoteroPlugin(options: ZoteroPluginOptions): ZoteroPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => { start(ctx, config, options) },
  }
}

/**
 * Register the Zotero tools and mount `ctx.zotero`.
 * @param ctx - Host Cordis context with `credentials` and `tools`.
 * @param config - validated plugin configuration.
 * @throws Error when the configuration is unusable, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {})
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: ZoteroPluginOptions): void {
  const spec = resolveZoteroSpec(config)
  const service = new ZoteroServiceImpl({
    spec,
    transport: options.transport ?? createZoteroFetchTransport(),
    clock: options.clock ?? systemClock,
    readKey: zoteroKeyReader(ctx.credentials, spec.apiKeyRef),
    newToken: options.newToken,
  })
  registerZoteroTools(ctx, service)
  // Cordis runs yielded disposers in reverse: withdraw `ctx.zotero` first, then abort requests in flight.
  ctx.effect(function* () {
    yield () => service.dispose()
    yield ctx.provide('zotero', service)
  }, 'zotero.service')
}
