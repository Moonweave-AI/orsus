/**
 * Media provider that runs ComfyUI workflow templates on a server inside a GPU environment. The server is reached only
 * through relay processes that run in the environment; the Host opens no listener and no network path to it.
 * @module @moonweaveai/cantilune-experimental-media-comfyui
 */

import { randomInt, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@moonweaveai/cordis'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import type {} from '@moonweaveai/cantilune-experimental-media'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { relayChannelOpener, type ChannelOpener } from './channel.ts'
import { Config, resolveConfig } from './config.ts'
import { createComfyProvider } from './provider.ts'
import { BUNDLED_TEMPLATE_DIRECTORY, loadTemplates } from './template.ts'
import { leasedWorldOpener } from './world.ts'

export * from './channel.ts'
export * from './client.ts'
export * from './config.ts'
export * from './provider.ts'
export * from './template.ts'
export * from './transport.ts'
export * from './world.ts'

/** Cordis plugin name. */
export const name = 'media-comfyui'

/** Services the plugin needs before it starts. */
export const inject = ['media', 'environments', 'remoteHelper']

/** Same-process dependencies of a plugin built by {@link createComfyuiPlugin}; absent fields take the system's. */
export interface ComfyuiPluginOptions {
  /** Opens the channel to the server; defaults to relay processes in the configured environment. */
  readonly channels?: ChannelOpener | undefined
  /** Clock of the job deadline. */
  readonly clock?: Pick<Clock, 'now'> | undefined
  /** Resolves after a delay and rejects when the signal aborts. */
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<unknown>) | undefined
  /** Mints client ids and upload names. */
  readonly newId?: (() => string) | undefined
  /** Mints one sampler seed per job. */
  readonly seed?: (() => number) | undefined
}

/** Cordis plugin structure for the ComfyUI provider. */
export interface ComfyuiPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Services the plugin needs before it starts. */
  readonly inject: typeof inject
  /** Loader config. */
  readonly Config: typeof Config
  /**
   * Load the templates and register the provider with `ctx.media`.
   * @param ctx - host context with the media service, environments, and the remote-helper registry.
   * @param config - validated settings.
   * @returns after the provider is registered.
   * @throws Error when a setting or a template is invalid, or the provider id is taken, before anything registers.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the plugin over explicit dependencies; the module itself is the plugin over the system's.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createComfyuiPlugin(options: ComfyuiPluginOptions = {}): ComfyuiPlugin {
  return { name, inject, Config, apply: async (ctx, config) => { await start(ctx, config, options) } }
}

/**
 * Register the ComfyUI provider over the system's clock, timers, and random sources.
 * @param ctx - host context.
 * @param config - validated settings.
 * @returns after the provider is registered.
 * @throws Error when a setting or a template is invalid, or the provider id is taken, before anything registers.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, {})
}
/* jscpd:ignore-end */

async function start(ctx: Context, input: Config, options: ComfyuiPluginOptions): Promise<void> {
  const config = resolveConfig(input)
  const templates = await loadTemplates(config.templateDirectory ?? BUNDLED_TEMPLATE_DIRECTORY)
  const openChannel = options.channels ?? relayChannelOpener(leasedWorldOpener(ctx, EnvironmentId(config.environment)), config)
  const comfy = createComfyProvider({
    id: config.providerId,
    templates,
    imageMicros: config.imageMicros,
    maxUploadBytes: config.maxUploadBytes,
    openChannel,
    seed: options.seed ?? (() => randomInt(2 ** 32)),
    client: {
      pollIntervalMs: config.pollIntervalMs,
      jobTimeoutMs: config.jobTimeoutMs,
      now: () => (options.clock ?? systemClock).now().getTime(),
      wait: options.wait ?? ((ms, signal) => delay(ms, undefined, { signal })),
      newId: options.newId ?? randomUUID,
      warn: (message, error) => { ctx.logger.warn(message, error) },
    },
  })
  ctx.effect(function* () {
    yield ctx.media.registerProvider(comfy.provider)
    yield async () => { await comfy.close() }
  }, 'media-comfyui.provider')
}
