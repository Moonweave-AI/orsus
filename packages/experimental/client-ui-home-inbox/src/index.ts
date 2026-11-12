/**
 * Host half of the pages in this package. The browser half is `./client`.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { Config as homeConfig, HomeController, type HomeControllerConfig } from './home/controller.ts'
import { InboxController } from './inbox/controller.ts'
import { plannerConfig, PlannerController, type PlannerConfig } from './planner/controller.ts'

export * from './home/types.ts'
export * from './inbox/types.ts'
export * from './planner/types.ts'
export { HomeController, inject } from './home/controller.ts'
export type { HomeConfig, HomeControllerConfig, HomeControllerConfigInput } from './home/controller.ts'
export { PlannerController } from './planner/controller.ts'
export type { PlannerConfig, PlannerControllerConfig } from './planner/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-home-inbox'

/** Home tunables plus the two date property ids the planner writes. */
export interface PluginConfig extends HomeControllerConfig {
  /** Start and end date property ids. */
  readonly planner: PlannerConfig
}

/** Loader config validator. Planner ids default to empty. */
export const Config = z.intersect([homeConfig, plannerConfig])

/**
 * Mount the controllers of this package. Each page owns one controller and one Remote namespace.
 * Home owns `home`, Inbox owns `inbox`, and Planner owns `planner`.
 * @param ctx - Host context.
 * @param config - validated plugin configuration. Inbox reads `home.inboxScanLimit`. Planner reads `planner` and `home.ledgerReadLimit`.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  ctx.plugin(HomeController, config)
  ctx.plugin(InboxController, config)
  ctx.plugin(PlannerController, config)
}
