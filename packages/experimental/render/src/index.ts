/**
 * Render service (`ctx.render`) and model tool `render`: diagrams, charts, documents, and PDF pages
 * rendered inside the Session's environment and returned as PNG or SVG attachments.
 * @module @moonweaveai/dsh-experimental-render
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-attachment'
import type {} from '@moonweaveai/dsh-tools'
import type {} from '@moonweaveai/dsh-working-directory'
import { resolveSettings } from './config.ts'
import type { Config } from './config.ts'
import { RenderServiceImpl } from './service.ts'
import { createRenderTool } from './tool.ts'
import type { RenderService, RenderWorldProvider } from './service-types.ts'

export { Config, resolveSettings } from './config.ts'
export type { CommandsConfig, ConfigInput, DefaultsConfig, LimitsConfig, RendererConfig } from './config.ts'
export * from './defaults.ts'
export * from './diagnostics.ts'
export * from './errors.ts'
export * from './request.ts'
export * from './sanitize.ts'
export * from './service.ts'
export type * from './service-types.ts'
export type * from './types.ts'
export { createRenderTool } from './tool.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Renders diagrams, charts, documents, and PDF pages inside the caller's environment. */
    render: RenderService
  }
}

/** Cordis plugin name. */
export const name = 'render'

/** Services required before `ctx.render` and the `render` tool register. */
export const inject = ['tools', 'attachments']

/**
 * The world provider of `world: 'realm'`: the `fs` and `subprocess` seams visible from this plugin's own realm,
 * which is the environment's when the plugin is loaded in the realm that binds one.
 * @param ctx - the plugin context whose services are the environment seams.
 * @returns a provider answering with those seams, or `undefined` while either is absent.
 */
export function realmWorldProvider(ctx: Context): RenderWorldProvider {
  return {
    async world(scope) {
      const fs = ctx.get('fs')
      const subprocess = ctx.get('subprocess')
      if (fs === undefined || subprocess === undefined) return undefined
      const directories = ctx.get('workingDirectory')
      const workspace = scope.agent === undefined || directories === undefined
        ? undefined
        : await directories.ensure(scope.agent, scope.signal)
      return { fs, subprocess, workspace }
    },
  }
}

/**
 * Mount `ctx.render`, register the `render` tool, and, for `world: 'realm'`, the realm world provider.
 * @param ctx - Host Cordis context with `tools` and `attachments`.
 * @param config - validated plugin configuration.
 * @throws Error naming the offending key when the configuration is invalid, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  const settings = resolveSettings(config)
  const service = new RenderServiceImpl(ctx, settings)
  // Cordis runs the yielded disposers in reverse: the tool and service are withdrawn first, then running renders are aborted and awaited.
  ctx.effect(function* () {
    yield () => service.dispose()
    if (settings.world === 'realm') yield service.registerWorld(realmWorldProvider(ctx))
    yield ctx.provide('render', service)
    yield ctx.tools.register(createRenderTool(service))
  }, 'render.service')
}
