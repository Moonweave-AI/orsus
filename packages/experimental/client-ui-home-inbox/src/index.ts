/**
 * Host half of the pages in this package. The browser half is `./client`.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox
 */

import type { Context } from '@moonweaveai/cordis'
import { HomeController, type HomeControllerConfig } from './home/controller.ts'
import { InboxController } from './inbox/controller.ts'

export * from './home/types.ts'
export * from './inbox/types.ts'
export { Config, HomeController, inject } from './home/controller.ts'
export type { HomeConfig, HomeControllerConfig, HomeControllerConfigInput } from './home/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-home-inbox'

/**
 * Mount the controllers of this package. Each page owns one controller and one Remote namespace. Home owns `home` and Inbox owns `inbox`.
 * @param ctx - Host context.
 * @param config - validated plugin configuration. Inbox reads `home.inboxScanLimit` from it.
 */
export function apply(ctx: Context, config: HomeControllerConfig): void {
  ctx.plugin(HomeController, config)
  ctx.plugin(InboxController, config)
}
