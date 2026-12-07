/**
 * Systems pack (software and distributed systems): OpenTofu/Terraform JSON plan reviewer, OpenTelemetry trace
 * incident analyzer, sensitive deploy/publish action-class safety classifier, bundled engineering skills,
 * role and duty templates, and evaluation suite.
 * @module @moonweaveai/cantilune-experimental-pack-systems
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-evidence'
import type {} from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-tools'
import { Config, resolveConfig } from './config.ts'
import { SystemsPackServiceImpl, type SystemsPackService } from './service.ts'
import { loadBundledSystemsSkills } from './skills.ts'
import { createIacPlanReviewTool, createTraceAnalyzeTool } from './tools.ts'

export * from './config.ts'
export * from './errors.ts'
export * from './iac/types.ts'
export * from './iac/analyzer.ts'
export * from './traces/types.ts'
export * from './traces/analyzer.ts'
export * from './safety/classifier.ts'
export * from './skills.ts'
export * from './templates/roles.ts'
export * from './service.ts'
export { createIacPlanReviewTool, createTraceAnalyzeTool } from './tools.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Systems pack service: IaC plan reviewer, OTel trace incident analyzer, safety classifier, and templates. */
    systemsPack: SystemsPackService
  }
}

/** Pack name, the part of the package name after `pack-`. */
export const packName = 'systems'

/** Cordis plugin name. */
export const name = 'pack-systems'

/** Required Cordis services; tools, autonomy, evidence, and skills integrate automatically when mounted. */
export const inject: readonly string[] = []

/**
 * Mount `ctx.systemsPack` and register its model tools (`systems_review_iac_plan`, `systems_analyze_traces`),
 * autonomy safety classifier (`deploy` / `publish`), and bundled Agent Skills when those services are mounted.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @throws PackSystemsError `PACK_SYSTEMS_CONFIG` when the configuration is invalid, or `SYSTEMS_SKILL_INVALID`
 *   when a bundled skill file is missing or malformed.
 */
export function apply(ctx: Context, config: Config): void {
  const settings = resolveConfig(config)
  const service = new SystemsPackServiceImpl(settings)

  ctx.effect(function* () {
    yield ctx.provide('systemsPack', service)
  }, 'pack-systems.service')

  ctx.inject(['tools'], (scope) => {
    scope.effect(function* () {
      const iacTool = createIacPlanReviewTool(scope, service)
      const traceTool = createTraceAnalyzeTool(scope, service)
      yield scope.tools.register(iacTool)
      yield scope.tools.attestEffect(iacTool, { plugin: '@moonweaveai/cantilune-experimental-pack-systems', effect: 'read' })
      yield scope.tools.register(traceTool)
      yield scope.tools.attestEffect(traceTool, { plugin: '@moonweaveai/cantilune-experimental-pack-systems', effect: 'read' })
    }, 'pack-systems.tools')
  })

  ctx.inject(['autonomy'], (scope) => {
    scope.effect(
      () => scope.autonomy.registerClassifier(call => service.classifyCall(call)),
      'pack-systems.classifier',
    )
  })

  ctx.inject(['skills'], (scope) => {
    const bundledSkills = loadBundledSystemsSkills(new URL(import.meta.url))
    scope.effect(function* () {
      for (const skill of bundledSkills) {
        yield scope.skills.register(skill)
      }
    }, 'pack-systems.skills')
  })
}
