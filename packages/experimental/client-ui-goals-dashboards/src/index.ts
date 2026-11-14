/** Host plugin of the signal radar. */

import type { Context } from '@moonweaveai/cordis'
import { Config as signalsConfig, SignalsController, type SignalsControllerConfig } from './signals/controller.ts'

export * from './signals/types.ts'
export { SignalsController, inject } from './signals/controller.ts'
export type {
  SignalsConfig, SignalsControllerConfig, SignalsControllerConfigInput,
} from './signals/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-goals-dashboards'

/** Signal radar tunables. */
export type PluginConfig = SignalsControllerConfig

/** Loader config validator. */
export const Config = signalsConfig

/**
 * Mount the signal radar controller under the `signalsPage` Remote namespace.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  ctx.plugin(SignalsController, config)
}
