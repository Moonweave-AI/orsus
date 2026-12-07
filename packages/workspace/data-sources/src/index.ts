/** Authoritative Data Tree adapters for space content and Session references. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-data-tree'
import type {} from '@moonweaveai/cantilune-space'
import type {} from '@moonweaveai/cantilune-session-query'
import { spaceAdapter, spaceRetentionRoots, spaceBacklinks } from './space.ts'
import { sessionAdapter } from './session.ts'

/** Cordis plugin identity. */
export const name = 'data-sources'
/** Providers required before source registration. */
export const inject = ['dataTree', 'spaceRegistry', 'sessionQuery']

/**
 * Register authoritative sources and drain consumers before their owners dispose.
 * @param ctx - Source-provider lifetime.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.dataTree.register(spaceAdapter(ctx)))
  ctx.effect(() => ctx.dataTree.registerRetentionRoots(spaceRetentionRoots(ctx)))
  ctx.effect(() => ctx.dataTree.registerBacklinks(spaceBacklinks(ctx)))
  ctx.effect(() => ctx.dataTree.register(sessionAdapter(ctx)))
}
