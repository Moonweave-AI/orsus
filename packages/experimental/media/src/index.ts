/**
 * Media generation service `ctx.media` with the `image_generate`, `image_edit`, and `speech_synthesize` tools.
 * A registered provider serves the calls; this package ships no real provider.
 * @module @moonweaveai/cantilune-experimental-media
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-budget'
import type {} from '@moonweaveai/cantilune-tools'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { Config, validateConfig } from './config.ts'
import { mediaJobDomainSpec } from './schema.ts'
import { MediaService } from './service.ts'
import { createMediaTools, MEDIA_TOOL_NAMES } from './tools.ts'

export * from './config.ts'
export * from './errors.ts'
export * from './policy.ts'
export * from './resolve.ts'
export * from './schema.ts'
export * from './schemas.ts'
export * from './service.ts'
export * from './tools.ts'
export * from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Provider-backed image and speech generation. */
    media: MediaService
  }
}

/** Cordis plugin name. */
export const name = 'media'

/** Services the plugin needs before it starts. */
export const inject = ['storageDomain', 'attachments', 'tools']

/** Action class of every media tool in the autonomy matrix. */
export const MEDIA_ACTION_CLASS = 'media-generate'

/** Same-process dependencies of a plugin built by {@link createMediaPlugin}. */
export interface MediaPluginOptions {
  /** Time of job records and ledger rows. */
  readonly clock: Pick<Clock, 'now'>
  /** Mints the unique part of each job id. */
  readonly newId: () => string
}

/** Cordis plugin structure for the media service. */
export interface MediaPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Services the plugin needs before it starts. */
  readonly inject: typeof inject
  /** Loader config. */
  readonly Config: typeof Config
  /**
   * Start the service and register the tools.
   * @param ctx - host context with storage, attachments, and tools.
   * @param config - validated settings.
   * @returns after `ctx.media` is provided.
   * @throws Error when `provider` is missing or a setting is unusable, before anything registers.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build a media plugin over explicit clock and id sources. The module itself is the plugin over the system clock.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createMediaPlugin(options: MediaPluginOptions): MediaPlugin {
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
 * Start the media plugin over the system clock.
 * @param ctx - host context.
 * @param config - validated settings.
 * @returns after `ctx.media` is provided.
 * @throws Error when `provider` is missing or a setting is unusable, before anything registers.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock, newId: randomUUID })
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: MediaPluginOptions): Promise<void> {
  validateConfig(config)
  const jobs: Domain<typeof mediaJobDomainSpec> = await ctx.storageDomain.open(mediaJobDomainSpec)
  const service = new MediaService(ctx, config, { jobs, clock: options.clock, newId: options.newId })
  const plugin = '@moonweaveai/cantilune-experimental-media'
  ctx.effect(function* () {
    let drain: Promise<void> | undefined
    yield async () => {
      await drain
      await jobs.close()
    }
    yield ctx.provide('media', service)
    // Withdraw media so providers can finish shutting down before awaiting the drain.
    yield () => { drain = service.close() }
    for (const tool of createMediaTools(service)) {
      yield ctx.tools.register(tool)
      yield ctx.tools.attestEffect(tool, { plugin, effect: 'write' })
    }
  }, 'media.service')
  ctx.inject(['autonomy'], (scope) => {
    scope.effect(function* () {
      for (const tool of MEDIA_TOOL_NAMES) yield scope.autonomy.declare(tool, MEDIA_ACTION_CLASS)
    })
  })
}
