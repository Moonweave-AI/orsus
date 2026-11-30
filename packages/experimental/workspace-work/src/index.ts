/**
 * Work area of the workspace domain: projects, tasks, milestones, saved views, and calendar blocks, with the lab's
 * actions on them. The kinds register with `ctx.workspaceDomain`, so the `workspace` Remote serves them.
 * @module @moonweaveai/dsh-experimental-workspace-work
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-experimental-workspace-domain'
import type {} from '@moonweaveai/dsh-storage-domain'
import { registerAutomations } from './automations.ts'
import { registerBlocks, registerMilestones, registerViews } from './planning.ts'
import { registerProjects } from './projects.ts'
import { registerRuns } from './runs.ts'
import { workDomainSpec } from './schema.ts'
import { registerTasks } from './tasks.ts'
import { dayOf } from './ids.ts'

export * from './schema.ts'
export { PROJECT_KIND, registerProjects } from './projects.ts'
export { TASK_KIND, registerTasks } from './tasks.ts'
export { MILESTONE_KIND, VIEW_KIND, BLOCK_ENTITY_KIND, registerMilestones, registerViews, registerBlocks } from './planning.ts'
export { RUN_KIND, registerRuns } from './runs.ts'
export { SCHEDULE_KIND, AUTOMATION_KIND, registerAutomations } from './automations.ts'
export { ACCESS, Changes, adapterOf, applyPatch, entityOf, ownRow, spaceRows, undoPatch, type Access, type ListedAccess, type WorkDomain } from './kernel.ts'
export { DAY_MS, dayOf, freshId, opaqueId, slug } from './ids.ts'

/** Cordis plugin name. */
export const name = 'workspace-work'

/** Cordis injected services. */
export const inject = ['storageDomain', 'workspaceDomain']

/** The work area has no settings. */
export interface Config {}

/** Loader config validator. */
export const Config: z<Config> = z.object({})

/**
 * Open the work storage domain and register the work kinds and actions with the workspace domain.
 * @param ctx - Host context.
 * @returns after the domain opened and the registrations are in place.
 */
export async function apply(ctx: Context): Promise<void> {
  const domain = await ctx.storageDomain.open(workDomainSpec)
  const now = (): number => systemClock.now().getTime()
  ctx.effect(function* () {
    yield () => domain.close()
    yield registerProjects(ctx.workspaceDomain, domain, () => dayOf(now()))
    yield registerTasks(ctx.workspaceDomain, domain, now)
    yield registerMilestones(ctx.workspaceDomain, domain)
    yield registerViews(ctx.workspaceDomain, domain)
    yield registerBlocks(ctx.workspaceDomain, domain)
    yield registerRuns(ctx.workspaceDomain, domain, now)
    yield registerAutomations(ctx.workspaceDomain, domain, now)
  }, 'workspace-work')
}
