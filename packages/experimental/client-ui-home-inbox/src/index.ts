/**
 * Host half of the pages in this package. The browser half is `./client`.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { Config as homeConfig, type HomeTunables } from './home/config.ts'
import { HomeDomain, homeDomainInject } from './home/domain.ts'
import { InboxController } from './inbox/controller.ts'
import { registerScheduleReminderPolicy } from './inbox/reminder-policy.ts'
import { plannerConfig, PlannerController, type PlannerConfig } from './planner/controller.ts'

import { plannerBlockDomain } from './planner/block-storage.ts'
import { registerPlannerProposalTool } from './planner/proposal-tool.ts'

export * from './home/types.ts'
export * from './inbox/types.ts'
export * from './planner/types.ts'

export { HomeDomain } from './home/domain.ts'
export * from './home/entity.ts'
export type { HomeConfig, HomeTunables, HomeTunablesInput } from './home/config.ts'
export { PlannerController } from './planner/controller.ts'
export type { PlannerConfig, PlannerControllerConfig } from './planner/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-home-inbox'

/** Host services shared by the page controllers and calendar storage. */
export const inject = [...new Set([...homeDomainInject, 'storageDomain'])]

/** Home tunables plus the two date property ids the planner writes. */
export interface PluginConfig extends HomeTunables {
  /** Start and end date property ids. */
  readonly planner: PlannerConfig
}

/** Loader config validator. Planner ids default to empty. */
export const Config = z.intersect([homeConfig, plannerConfig])

/**
 * Mount the controllers of this package. Each page owns one controller and one Remote namespace.
 * Inbox owns `inbox` and Planner owns `planner`; Home is served as the `home` workspace kind.
 * @param ctx - Host context.
 * @param config - validated plugin configuration. Inbox reads `home.inboxScanLimit`, Planner reads `planner` and
 *   `home.ledgerReadLimit`, and Home reads the other `home` limits.
 */
export async function apply(ctx: Context, config: PluginConfig): Promise<void> {
  const blocks = await ctx.storageDomain.open(plannerBlockDomain)
  try { await blocks.transaction(() => undefined) }
  catch (error) { await blocks.close(); throw error }
  ctx.effect(() => () => blocks.close(), 'planner block storage')
  ctx.plugin(HomeDomain, { ...config.home, blocks })
  ctx.plugin(InboxController, config)
  registerScheduleReminderPolicy(ctx)
  ctx.plugin(PlannerController, { ...config, blocks })
  ctx.inject(['tools'], (child) => { registerPlannerProposalTool(child, blocks) })
}
