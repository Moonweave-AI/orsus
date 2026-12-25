/**
 * Cordis plugin mounting the computer-use guard on `cua/before-action`: enforces all seven
 * never-operate rules unconditionally, classifies sensitive steps against declared intent,
 * localized vocabularies, app rules, pop-ups, and recipient plan-pinning, escalates tainted
 * turns, synchronizes `ctx.screenSession` review state, and forwards `computerAct` payloads
 * to `ctx.approval`.
 * @module @moonweaveai/orsus-experimental-computer-use-guard
 */

import type { Context } from '@moonweaveai/cordis'
import { Config, resolveConfig, type ConfigInput, type ResolveConfigRuntime } from './config.ts'
import { registerComputerUseGuard, type ComputerUseGuardOptions } from './guard.ts'
import { registerRefusalStop } from './refusal.ts'

export {
  Config,
  GUARD_ACTION_KINDS,
  loadDefaultAppRules,
  resolveConfig,
  validateConfigAtLoad,
} from './config.ts'
export type { ConfigInput, ResolveConfigRuntime, ResolvedGuardConfig } from './config.ts'
export { COMPUTER_ACTION_REFUSED, isComputerTool, registerRefusalStop } from './refusal.ts'
export { classifyCuaAction, matchesIdentityPattern, matchesVocabularyTerm } from './classifier.ts'
export { registerComputerUseGuard } from './guard.ts'
export type { ComputerUseGuardOptions, GuardAutonomyMode } from './guard.ts'
export * from './types.ts'

/** Cordis plugin name. */
export const name = 'computer-use-guard'

/** Same-process options accepted by {@link createComputerUseGuardPlugin}. */
export interface ComputerUseGuardPluginOptions extends ComputerUseGuardOptions, ResolveConfigRuntime {}

/** Cordis plugin object mounting the computer-use guard on `cua/before-action`. */
export interface ComputerUseGuardPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Validated Schemastery configuration schema. */
  readonly Config: typeof Config
  /**
   * Validate configuration and register the `cua/before-action` guard inside `ctx.effect()`.
   * @param ctx - Host Cordis context.
   * @param config - validated plugin configuration.
   */
  apply(ctx: Context, config: ConfigInput): void
}

/**
 * Build a `computer-use-guard` Cordis plugin with optional runtime overrides (such as a custom
 * autonomy-mode resolver or deterministic PID in tests).
 * @param options - optional same-process dependencies and runtime overrides.
 * @returns Cordis plugin object.
 */
export function createComputerUseGuardPlugin(
  options: ComputerUseGuardPluginOptions = {},
): ComputerUseGuardPlugin {
  return {
    name,
    Config,
    apply: (ctx, config) => {
      start(ctx, config, options)
    },
  }
}

/**
 * Validate configuration and register the `cua/before-action` guard on `ctx`.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: ConfigInput): void {
  start(ctx, config, {})
}

function start(ctx: Context, config: ConfigInput, options: ComputerUseGuardPluginOptions): void {
  const resolved = resolveConfig(config, {
    ...(options.currentProcessPid === undefined ? {} : { currentProcessPid: options.currentProcessPid }),
  })
  ctx.effect(function* () {
    yield registerComputerUseGuard(ctx, resolved, options)
    yield registerRefusalStop(ctx)
  }, 'computer-use-guard.before-action')
}
