/** Registration of a producer whose surface depends on whether a job registry is composed. */

import { FiberState, type Context } from '@moonweaveai/cordis'
import type { JobRegistry } from './index.ts'

/**
 * Keep one registration that follows `ctx.jobs`. The foreground-only variant registers at once unless a registry
 * is already composed, the job-backed variant replaces it for as long as `ctx.jobs` is present, and the
 * foreground-only one returns when the registry unloads while the caller's plugin stays. Both registrations
 * belong to the caller's own fiber.
 * @param ctx - the registering plugin's context.
 * @param backgroundEnabled - false registers the foreground-only variant once and never follows the registry.
 * @param register - registers the variant for a registry, or the foreground-only one, and returns its disposer.
 */
export function followJobRegistry(
  ctx: Context, backgroundEnabled: boolean, register: (jobs: JobRegistry | undefined) => () => void,
): void {
  if (!backgroundEnabled) {
    register(undefined)
    return
  }
  let foregroundOnly = ctx.get('jobs') === undefined ? register(undefined) : undefined
  ctx.inject(['jobs'], (jobCtx) => {
    foregroundOnly?.()
    foregroundOnly = undefined
    const unregister = register(jobCtx.jobs)
    jobCtx.effect(() => () => {
      unregister()
      if (ctx.fiber.state === FiberState.ACTIVE) foregroundOnly = register(undefined)
    })
  })
}
