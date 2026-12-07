/**
 * Host half of the Home page in this package. The browser half is `./client`.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox
 */

import type { Context } from '@moonweaveai/cordis'
import { Config as homeConfig, type HomeTunables } from './home/config.ts'
import { HomeDomain, homeDomainInject } from './home/domain.ts'
import { homeChecklistDomain } from './home/storage.ts'
import { ProactiveDomain, proactiveDomainInject } from './proactive/domain.ts'

export * from './home/types.ts'
export { HomeDomain } from './home/domain.ts'
export * from './home/entity.ts'
export { homeChecklistDomain, type HomeChecklistDomain } from './home/storage.ts'
export type { HomeConfig, HomeTunables, HomeTunablesInput } from './home/config.ts'
export { ProactiveDomain, foldHeartbeatTicks, proactiveDomainInject, resolveAmbientPhase } from './proactive/domain.ts'
export * from './proactive/types.ts'

/** Cordis plugin name. */
export const name = 'client-ui-home-inbox'

/** Host services required by HomeDomain, ProactiveDomain, and checklist storage. */
export const inject = [...new Set([...homeDomainInject, ...proactiveDomainInject, 'storageDomain'])]

/** Home plugin configuration. */
export type PluginConfig = HomeTunables

/** Loader config validator. */
export const Config = homeConfig

/**
 * Mount the Home workspace kind owner.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export async function apply(ctx: Context, config: PluginConfig): Promise<void> {
  const checklists = await ctx.storageDomain.open(homeChecklistDomain)
  try { await checklists.transaction(() => undefined) }
  catch (error) { await checklists.close(); throw error }
  ctx.effect(() => () => checklists.close(), 'home checklist storage')
  ctx.plugin(ProactiveDomain)
  ctx.plugin(HomeDomain, { ...config.home, checklists })
}
