/**
 * Domain pack design: W3C DTCG token validation and export, WCAG 2.1 / APCA color contrast checking,
 * SVG asset hygiene checks, bundled Agent Skills, role and duty templates, and `publish` action-class
 * gating for shared Penpot/Figma design files.
 * @module @moonweaveai/cantilune-experimental-pack-design
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-tools'
import { Config, resolveConfig, type ResolvedConfig } from './config.ts'
import { loadAllDesignSkills } from './skills.ts'
import { createDesignTools, DESIGN_TOOL_NAMES } from './tools.ts'

export * from './config.ts'
export * from './contrast.ts'
export * from './errors.ts'
export * from './rubric.ts'
export * from './skills.ts'
export * from './svg.ts'
export * from './templates.ts'
export * from './tokens.ts'
export * from './tools.ts'

/** Pack name, the part of the package name after `pack-`. */
export const packName = 'design'

/** Cordis plugin name. */
export const name = 'pack-design'

/** Services required before the design pack registers its model tools. */
export const inject = ['tools']

const PLUGIN = '@moonweaveai/cantilune-experimental-pack-design'
const READ_ONLY_DESIGN_TOOLS: ReadonlySet<string> = new Set(DESIGN_TOOL_NAMES)

/**
 * Determine whether a tool call targets shared design file publication (Penpot, Figma, or `design_publish`).
 * @param toolName - registered tool name being invoked.
 * @param config - resolved design pack configuration holding compiled publish patterns.
 * @returns true when the tool call must be classified under the sensitive `publish` action class.
 */
export function isPublishToolCall(toolName: string, config: Pick<ResolvedConfig, 'publishTools'>): boolean {
  return config.publishTools.some(pattern => pattern.test(toolName))
}

/**
 * Mount the design pack's DTCG token, WCAG/APCA contrast, and SVG asset tools on `ctx.tools`;
 * register the `publish` action-class classifier when `ctx.autonomy` is mounted and the five
 * bundled Agent Skills when `ctx.skills` is mounted.
 * @param ctx - Host Cordis context providing `tools`.
 * @param config - validated plugin configuration.
 * @throws PackDesignError `PACK_DESIGN_CONFIG` when the configuration or any bundled skill file is invalid, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  const settings = resolveConfig(config)
  const bundledSkills = loadAllDesignSkills()
  const tools = createDesignTools(settings)

  ctx.effect(function* () {
    for (const tool of tools) {
      yield ctx.tools.register(tool)
      yield ctx.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'read' })
    }
  }, 'pack-design.tools')

  ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.registerClassifier((call) => {
      if (isPublishToolCall(call.toolName, settings)) return { kind: 'class', actionClass: 'publish' }
      if (READ_ONLY_DESIGN_TOOLS.has(call.toolName)) return { kind: 'class', actionClass: 'read' }
      return undefined
    }), 'pack-design.autonomy')
  })

  ctx.inject(['skills'], (scope) => {
    scope.effect(function* () {
      for (const skill of bundledSkills) {
        yield scope.skills.register(skill)
      }
    }, 'pack-design.skills')
  })
}
