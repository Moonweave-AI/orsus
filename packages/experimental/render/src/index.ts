/**
 * Render service (`ctx.render`) and model tools `render` and `look`: diagrams, charts, documents, and PDF pages
 * rendered inside the Session's environment and returned as PNG or SVG attachments, and images of files, pages,
 * render results, and windows returned to the model, with the `check-your-visual-work` skill that ties them into a loop.
 * @module @moonweaveai/cantilune-experimental-render
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-attachment'
import type {} from '@moonweaveai/cantilune-computer-use'
import type {} from '@moonweaveai/cantilune-experimental-browser-use-env'
import type {} from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-tools'
import { resolveSettings } from './config.ts'
import type { Config } from './config.ts'
import { RenderServiceImpl } from './service.ts'
import { visualCheckSkill } from './skill.ts'
import { createLookTool, createRenderTool } from './tool.ts'
import type { RenderService, RenderWorldProvider } from './service-types.ts'

export { Config, resolveSettings } from './config.ts'
export type { CommandsConfig, ConfigInput, DefaultsConfig, LimitsConfig, LookConfig, RendererConfig, ViewportConfig } from './config.ts'
export * from './defaults.ts'
export * from './diagnostics.ts'
export * from './errors.ts'
export { resolveLook } from './look.ts'
export type { LookSpec } from './look.ts'
export { shapeImage } from './look-image.ts'
export type { ShapedImage, ShapeSpec } from './look-image.ts'
export { displayLookTarget, parseLookTarget } from './look-target.ts'
export type { ParsedLookTarget } from './look-target.ts'
export * from './request.ts'
export * from './sanitize.ts'
export * from './service.ts'
export type * from './service-types.ts'
export type * from './types.ts'
export { VISUAL_CHECK_SKILL, visualCheckSkill } from './skill.ts'
export { createLookTool, createRenderTool } from './tool.ts'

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
    world(scope) {
      const fs = ctx.get('fs')
      const subprocess = ctx.get('subprocess')
      if (fs === undefined || subprocess === undefined) return Promise.resolve(undefined)
      const { agent } = scope
      const binding = agent === undefined ? undefined : ctx.get('environmentBindings')?.current(agent)
      const workspace = binding?.mounted === true ? binding.data.workspacePath : agent?.session.header.cwd
      return Promise.resolve({ fs, subprocess, workspace })
    },
  }
}

function bindingWorldProvider(ctx: Context): RenderWorldProvider {
  return {
    world({ agent, signal }) {
      signal.throwIfAborted()
      if (agent === undefined) return Promise.resolve(undefined)
      const binding = ctx.get('environmentBindings')?.current(agent)
      if (binding?.mounted !== true || binding.data.isolation === 'same-world') return Promise.resolve(undefined)
      const presets = ctx.get('agentPresets')
      const fs = presets?.serviceFor(agent, 'fs')
      const subprocess = presets?.serviceFor(agent, 'subprocess')
      if (fs === undefined || subprocess === undefined) return Promise.resolve(undefined)
      return Promise.resolve({ fs, subprocess, workspace: binding.data.workspacePath, environmentId: binding.data.environmentId })
    },
  }
}

const claimedRenderRoots = new WeakSet<object>()

/**
 * Mount `ctx.render`, register the `render` and `look` tools and the configured world provider,
 * and publish the `check-your-visual-work` skill while a skill registry is mounted.
 * @param ctx - Host Cordis context with `tools` and `attachments`.
 * @param config - validated plugin configuration.
 * @throws Error naming the offending key when the configuration is invalid, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  const settings = resolveSettings(config)
  if (claimedRenderRoots.has(ctx.root)) return
  claimedRenderRoots.add(ctx.root)
  ctx.effect(() => () => { claimedRenderRoots.delete(ctx.root) }, 'render.root-claim')
  const service = new RenderServiceImpl(ctx, settings)
  // Cordis runs the yielded disposers in reverse: the tool and service are withdrawn first, then running renders are aborted and awaited.
  ctx.effect(function* () {
    yield () => service.dispose()
    yield service.registerWorld(settings.world === 'realm' ? realmWorldProvider(ctx) : bindingWorldProvider(ctx))
    yield ctx.provide('render', service)
    const renderTool = createRenderTool(service)
    const lookTool = createLookTool(service)
    yield ctx.tools.register(renderTool)
    yield ctx.tools.attestEffect(renderTool, { plugin: '@moonweaveai/cantilune-experimental-render', effect: 'write' })
    yield ctx.tools.register(lookTool)
    yield ctx.tools.attestEffect(lookTool, { plugin: '@moonweaveai/cantilune-experimental-render', effect: 'read' })
  }, 'render.service')
  ctx.inject(['skills'], (scope) => {
    scope.effect(() => scope.skills.register(visualCheckSkill(settings.look)), 'render.skill')
  })
}
