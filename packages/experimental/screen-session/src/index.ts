/**
 * Full-screen computer-use session Service Definition (`ctx.screenSession`) and default
 * Cordis provider managing work Session binding, teach-vs-do prompt guidance and mark
 * lifetimes, engine-backed global preferences, takeover timers, double-Escape stop chords,
 * review routing, orb visibility, and Session lifecycle events.
 * @module @moonweaveai/orsus-experimental-screen-session
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-llm'
import type {} from '@moonweaveai/orsus-session'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { Config, validateConfigAtLoad } from './config.ts'
import { registerScreenPreferencesContext } from './preferences.ts'
import { ScreenSessionServiceImpl, type ModelImageInputChecker } from './service.ts'
import { registerScreenTakeoverNoticeContext } from './takeover-notice.ts'
import { registerScreenTeachOrDoPromptSection } from './teach-prompt.ts'
import type { ScreenSessionService } from './types.ts'
import './events.ts'

export { Config, validateConfigAtLoad } from './config.ts'
export type {
  ConfigInput,
  PreferencesConfig,
  SpeedProfileConfig,
  SpeedProfilesConfig,
  SpeedProfilesConfigInput,
  TakeoverConfig,
} from './config.ts'
export * from './errors.ts'
export * from './events.ts'
export * from './fake-display-provider.ts'
export * from './preferences.ts'
export * from './service.ts'
export * from './takeover-notice.ts'
export * from './teach-prompt.ts'
export * from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Full-screen computer-use session state machine, teach marks, preferences, takeover timers, and display provider registry. */
    screenSession: ScreenSessionService
  }
}

/** Cordis plugin name. */
export const name = 'screen-session'

/** Services required before `ctx.screenSession` starts. */
export const inject = ['sessions']

/** Same-process dependencies accepted by {@link createScreenSessionPlugin}. */
export interface ScreenSessionPluginOptions {
  /** Clock owning stillness auto-resume, double-Escape chord, and teach-mark expiry timers. */
  readonly clock: Clock
  /** Optional synchronous predicate validating whether a model route accepts image inputs. */
  readonly checkModelImageInput?: ModelImageInputChecker
}

/** Cordis plugin object providing `ctx.screenSession`. */
export interface ScreenSessionPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Mount `ctx.screenSession` on `ctx` with the validated configuration.
   * @param ctx - Host Cordis context with `sessions`.
   * @param config - validated plugin configuration.
   */
  apply(ctx: Context, config: Config): void
}

/**
 * Build the screen-session plugin over an explicit clock (and optional model capability
 * predicate); the module itself is the default plugin over `systemClock`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createScreenSessionPlugin(options: ScreenSessionPluginOptions): ScreenSessionPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => {
      start(ctx, config, options)
    },
  }
}

/**
 * Validate configuration and mount `ctx.screenSession` over `systemClock`.
 * @param ctx - Host Cordis context providing `sessions`.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, { clock: systemClock })
}

function start(ctx: Context, config: Config, options: ScreenSessionPluginOptions): void {
  validateConfigAtLoad(config)
  const service = new ScreenSessionServiceImpl(ctx, config, options.clock, options.checkModelImageInput)
  registerScreenTeachOrDoPromptSection(ctx, sessionId => service.shouldIncludeTeachOrDoPrompt(sessionId))
  registerScreenPreferencesContext(ctx, sessionId => service.preferencesContextForSession(sessionId))
  registerScreenTakeoverNoticeContext(ctx)
  // Cordis runs yielded disposers in reverse order: `ctx.screenSession` withdraws from dependents
  // before the activity bridge detaches and open sessions close to release their timers.
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
    }
    yield service.mountActivityBridge()
    yield ctx.provide('screenSession', service)
  }, 'screen-session.service')
}
