/**
 * Build domain pack (construction, CAD, BIM): provides `ctx.buildPack`, registers `build_ifc_query`,
 * `build_check_compliance`, and `build_check_dimensions`, mounts the professional-seal safety guard, publishes
 * five bundled Agent Skills, and exposes build role/duty templates and a `ctx.evolve` parameter-search hook.
 * @module @moonweaveai/cantilune-experimental-pack-build
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-tools'
import { Config, resolveConfig } from './config.ts'
import { BuildSafetyGuard } from './safety/guard.ts'
import { BuildPackServiceImpl, type BuildPackService } from './service.ts'
import { loadBuildSkills } from './skills.ts'
import {
  BUILD_CHECK_COMPLIANCE_TOOL,
  BUILD_CHECK_DIMENSIONS_TOOL,
  BUILD_IFC_QUERY_TOOL,
  createCheckComplianceTool,
  createCheckDimensionsTool,
  createIfcQueryTool,
} from './tools.ts'

export * from './config.ts'
export * from './errors.ts'
export * from './safety/guard.ts'
export * from './ifc/types.ts'
export * from './ifc/parser.ts'
export * from './ifc/query.ts'
export * from './ifc/edit.ts'
export * from './ifc/validate.ts'
export * from './compliance/checker.ts'
export * from './cad/checker.ts'
export * from './cad/evolve-hook.ts'
export * from './templates/types.ts'
export * from './templates/validate.ts'
export * from './templates/catalog.ts'
export * from './skills.ts'
export * from './tools.ts'
export * from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Build domain pack service: IFC query/edit/validation, compliance screening, CAD dimension checks, evolve hook, and templates. */
    buildPack: BuildPackService
  }
}

/** Pack name, the part of the package name after `pack-`. */
export const packName = 'build'

/** Cordis plugin name. */
export const name = 'pack-build'

/** Required Cordis services before `ctx.buildPack` and its model tools mount. */
export const inject = ['tools']

const PLUGIN = '@moonweaveai/cantilune-experimental-pack-build'

function isEditAction(input: unknown): boolean {
  return typeof input === 'object' && input !== null && 'action' in input && input.action === 'edit'
}

/**
 * Mount `ctx.buildPack`, register the three build tools and the professional-seal safety guard on `tools/pre-execute`,
 * and attach bundled skills, resident role titles, and autonomy classifications when those optional services mount.
 * @param ctx - Host Cordis context with `tools`.
 * @param config - validated plugin configuration.
 * @throws PackBuildError `PACK_BUILD_CONFIG` when the configuration is invalid or bundled skills cannot be read, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  const settings = resolveConfig(config)
  const guard = new BuildSafetyGuard(settings)
  const bundledSkills = loadBuildSkills()
  const service = new BuildPackServiceImpl(settings, guard, bundledSkills)

  ctx.effect(function* () {
    yield ctx.provide('buildPack', service)
    const ifcTool = createIfcQueryTool(service)
    const complianceTool = createCheckComplianceTool(service)
    const dimensionsTool = createCheckDimensionsTool(service)
    yield ctx.tools.register(ifcTool)
    yield ctx.tools.attestEffect(ifcTool, { plugin: PLUGIN, effect: 'write' })
    yield ctx.tools.register(complianceTool)
    yield ctx.tools.attestEffect(complianceTool, { plugin: PLUGIN, effect: 'read' })
    yield ctx.tools.register(dimensionsTool)
    yield ctx.tools.attestEffect(dimensionsTool, { plugin: PLUGIN, effect: 'read' })
    yield ctx.on('tools/pre-execute', async (exec, next) => guard.decide(exec) ?? next())
  }, 'pack-build.services')

  ctx.inject(['skills'], (scope) => {
    for (const skill of bundledSkills) {
      scope.effect(() => scope.skills.register(skill), `pack-build.skill.${skill.name}`)
    }
  })

  ctx.inject(['residents'], (scope) => {
    scope.effect(() => scope.residents.registerRoleTitles((residentId) => {
      const role = scope.residents.get(residentId)?.charter.role
      if (role === undefined) return undefined
      const template = service.role(role.roleId ?? role.title)
      return template === undefined ? undefined : [template.title]
    }), 'pack-build.role-titles')
  })

  ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.registerClassifier((call) => {
      if (call.toolName === BUILD_CHECK_COMPLIANCE_TOOL || call.toolName === BUILD_CHECK_DIMENSIONS_TOOL) {
        return { kind: 'class', actionClass: 'read' }
      }
      if (call.toolName === BUILD_IFC_QUERY_TOOL) {
        return { kind: 'class', actionClass: isEditAction(call.input) ? 'write-domain' : 'read' }
      }
      return undefined
    }), 'pack-build.classifier')
  })
}
