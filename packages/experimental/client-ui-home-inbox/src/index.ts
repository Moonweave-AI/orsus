/**
 * Host half of the pages in this package. The browser half is `./client`.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox
 */

import type { Context } from '@moonweaveai/cordis'
import { HomeController, type HomeControllerConfig } from './home/controller.ts'

export * from './home/types.ts'
export { Config, HomeController, inject } from './home/controller.ts'
export type { HomeConfig, HomeControllerConfig, HomeControllerConfigInput } from './home/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-home-inbox'

/**
 * Mount the controllers of this package. Each page owns one controller and one Remote namespace; the Home page owns `home`.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: HomeControllerConfig): void {
  ctx.plugin(HomeController, config)
}
