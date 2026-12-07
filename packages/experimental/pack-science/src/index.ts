/**
 * Science pack: Cordis plugin mounting `ctx.scienceConnectors`, registering the `science-hash` verifier on
 * `ctx.verifiers`, bundling four scientific Agent Skills on `ctx.skills`, classifying connector tools as
 * read-only on `ctx.autonomy`, and exporting reusable role and duty templates.
 * @module @moonweaveai/cantilune-experimental-pack-science
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-verify'
import type {} from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-tools'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { Config, resolveScienceConfig, type ConfigInput } from './config.ts'
import { ScienceConnectorsServiceImpl } from './connectors.ts'
import type { SleepFn } from './http.ts'
import { SCIENCE_MCP_TOOL_NAMES } from './mcp.ts'
import { loadScienceSkills } from './skills.ts'
import { createScienceTools, SCIENCE_TOOL_NAMES } from './tools.ts'
import type { ScienceConnectorsService, ScienceTransport } from './types.ts'
import { SCIENCE_HASH_VERIFIER_ID, scienceHashVerifier } from './verifiers.ts'

export * from './config.ts'
export * from './connectors.ts'
export * from './errors.ts'
export * from './evidence.ts'
export * from './http.ts'
export * from './skills.ts'
export * from './templates.ts'
export * from './tools.ts'
export * from './types.ts'
export * from './verifiers.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Unified read-only scientific connectors with SHA-256 evidence descriptors. */
    scienceConnectors: ScienceConnectorsService
  }
}

/** Pack name, the part of the package name after `pack-`. */
export const packName = 'science'

/** Cordis plugin name. */
export const name = 'pack-science'

/** Required Cordis services; optional integrations (`skills`, `verifiers`, `autonomy`) attach dynamically. */
export const inject: readonly string[] = []

const SCIENCE_TOOL_SET = new Set<string>([...SCIENCE_MCP_TOOL_NAMES, ...SCIENCE_TOOL_NAMES])

/** Same-process dependencies accepted by {@link createSciencePackPlugin}. */
export interface SciencePackPluginOptions {
  /** Network transport override for keyless testing. */
  readonly transport?: ScienceTransport | undefined
  /** Clock override. */
  readonly clock?: Clock | undefined
  /** Sleep override. */
  readonly sleep?: SleepFn | undefined
  /** Override directory URL for loading bundled `skills/<name>/SKILL.md` files. */
  readonly skillsRoot?: URL | undefined
}

/** Cordis plugin object providing `ctx.scienceConnectors` and science pack registrations. */
export interface SciencePackPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Mount `ctx.scienceConnectors` and register optional skills, verifiers, and read-only autonomy rules.
   * @param ctx - Host Cordis context.
   * @param config - validated plugin configuration.
   */
  apply(ctx: Context, config: ConfigInput): void
}

/**
 * Build the science pack Cordis plugin over explicit same-process dependencies.
 * @param options - optional transport, clock, sleep, and skills root overrides.
 * @returns Cordis plugin object.
 */
export function createSciencePackPlugin(options: SciencePackPluginOptions): SciencePackPlugin {
  return {
    name,
    inject,
    Config,
    apply(ctx, config) {
      start(ctx, config, options)
    },
  }
}

/**
 * Mount `ctx.scienceConnectors`, register the `science-hash` verifier when `ctx.verifiers` is mounted,
 * load the four bundled Agent Skills when `ctx.skills` is mounted, and mark all science connector MCP tools
 * as `read` when `ctx.autonomy` is mounted.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: ConfigInput = {}): void {
  start(ctx, config, {})
}

function isScienceReadTool(toolName: string): boolean {
  if (SCIENCE_TOOL_SET.has(toolName)) return true
  const parts = toolName.split('__')
  const rawName = parts.length === 3 && parts[0] === 'mcp' ? parts[2] : undefined
  return rawName !== undefined && SCIENCE_TOOL_SET.has(rawName)
}

function start(ctx: Context, config: ConfigInput, options: SciencePackPluginOptions): void {
  const spec = resolveScienceConfig(config)
  const service = new ScienceConnectorsServiceImpl({
    spec,
    transport: options.transport,
    clock: options.clock,
    sleep: options.sleep,
  })
  const bundledSkills = loadScienceSkills(options.skillsRoot)
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
    }
    yield ctx.provide('scienceConnectors', service)
  }, 'pack-science.service')
  ctx.inject(['verifiers'], (scope) => {
    scope.effect(() => scope.verifiers.register(SCIENCE_HASH_VERIFIER_ID, scienceHashVerifier), 'pack-science.verifier.hash')
  })
  ctx.inject(['skills'], (scope) => {
    scope.effect(function* () {
      for (const skill of bundledSkills) {
        yield scope.skills.register(skill)
      }
    }, 'pack-science.skills')
  })
  ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.registerClassifier((call) => {
      return isScienceReadTool(call.toolName) ? { kind: 'class', actionClass: 'read' } : undefined
    }), 'pack-science.autonomy')
  })
  ctx.inject(['tools'], (scope) => {
    const tools = createScienceTools(service)
    scope.effect(function* () {
      for (const tool of tools) {
        yield scope.tools.register(tool)
        yield scope.tools.attestEffect(tool, { plugin: '@moonweaveai/cantilune-experimental-pack-science', effect: 'read' })
      }
    }, 'pack-science.tools')
  })
}
