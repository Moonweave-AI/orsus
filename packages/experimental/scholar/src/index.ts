/**
 * Scholar service (`ctx.scholar`): polite-pool access to OpenAlex, Semantic Scholar, Crossref, arXiv, Europe PMC,
 * PubMed, OpenReview, DBLP, Hugging Face papers, and Unpaywall with per-source rate limits and the
 * `scholar_cache` storage domain. `lib/mcp-server.js` serves the same operations over MCP stdio.
 * @module @moonweaveai/cantilune-experimental-scholar
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-storage-domain'
import type {} from '@moonweaveai/cantilune-tools'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { domainCacheStore, openScholarCacheDomain } from './schema.ts'
import { Config, resolveScholarSpec } from './config.ts'
import { ScholarServiceImpl } from './service.ts'
import { createScholarTools } from './tools.ts'
import { createFetchTransport } from './transport.ts'
import type { ScholarTransport } from './types.ts'

export * from './ids.ts'
export * from './errors.ts'
export * from './tools.ts'
export { Config, DEFAULT_MIN_INTERVAL_MS, resolveScholarSpec, type ConfigInput, type ScholarSpec } from './config.ts'
export { cacheEntrySchema, scholarCacheDomainSpec, openScholarCacheDomain, domainCacheStore, type ScholarCacheDomain } from './schema.ts'
export { createMemoryCacheStore } from './cache.ts'
export { createFetchTransport } from './transport.ts'
export { ScholarServiceImpl, applyCutoff, type ScholarServiceOptions } from './service.ts'
export { parseRetryAfter } from './fetcher.ts'
export type * from './types.ts'

/** Cordis plugin name. */
export const name = 'scholar'

/** Services required before `ctx.scholar` mounts. */
export const inject = ['storageDomain']

/** Same-process dependencies accepted by {@link createScholarPlugin}. */
export interface ScholarPluginOptions {
  /** Network port; defaults to the runtime `fetch` restricted to each source's hosts. */
  readonly transport?: ScholarTransport | undefined
  /** Time source for spacing, backoff, and cache freshness; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
}

/** Cordis plugin object providing `ctx.scholar`. */
export interface ScholarPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Open the `scholar_cache` domain and mount `ctx.scholar`.
   * @param ctx - Host Cordis context with `storageDomain`.
   * @param config - validated plugin configuration.
   * @returns resolution once `ctx.scholar` is provided.
   * @throws Error when the configuration is unusable, before anything registers.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the scholar plugin over explicit same-process dependencies; the module itself is the
 * plugin over the production defaults.
 * @param options - transport and clock.
 * @returns Cordis plugin object.
 */
export function createScholarPlugin(options: ScholarPluginOptions): ScholarPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

const mountedScholarRoots = new WeakSet<object>()

/**
 * Open the `scholar_cache` domain and mount `ctx.scholar`.
 * @param ctx - Host Cordis context with `storageDomain`.
 * @param config - validated plugin configuration.
 * @returns resolution once `ctx.scholar` is provided.
 * @throws Error when the configuration is unusable, before anything registers.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  resolveScholarSpec(config)
  if (mountedScholarRoots.has(ctx.root)) return
  mountedScholarRoots.add(ctx.root)
  ctx.effect(() => () => { mountedScholarRoots.delete(ctx.root) }, 'scholar.singleton')
  try {
    await start(ctx, config, {})
  } catch (error) {
    mountedScholarRoots.delete(ctx.root)
    throw error
  }
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: ScholarPluginOptions): Promise<void> {
  const spec = resolveScholarSpec(config)
  const domain = await openScholarCacheDomain(ctx.storageDomain)
  const service = new ScholarServiceImpl({
    spec,
    transport: options.transport ?? createFetchTransport(),
    store: domainCacheStore(domain),
    clock: options.clock ?? systemClock,
  })
  // Cordis runs yielded disposers in reverse: withdraw `ctx.scholar` first, then abort requests and close the domain.
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
      await domain.close()
    }
    yield ctx.provide('scholar', service)
  }, 'scholar.service')
  ctx.inject(['tools'], (scope) => {
    const tools = createScholarTools(service)
    scope.effect(function* () {
      for (const tool of tools) {
        yield scope.tools.register(tool)
        yield scope.tools.attestEffect(tool, { plugin: '@moonweaveai/cantilune-experimental-scholar', effect: 'read' })
      }
    }, 'scholar.tools')
  })
}
