/** Browser entry: the organization page and its safety controls. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import remote from '@moonweaveai/dsh-experimental-client-ui-org/remote'
import { pagesInject, registerPages } from './pages.ts'

export type { OrgKey } from '../page/locales.ts'
export type { OrgChartPort } from '../chart/port.ts'

/** Services used to mount the generated methods and register the pages. */
export const inject = ['remote', 'slots', 'locale']

/**
 * Mount the generated Remote contribution before making the pages available.
 * @param ctx - Client Context that owns the Remote methods and panels.
 */
export async function apply(ctx: ClientContext): Promise<void> {
  await ctx.remote.$mount(remote)
  await ctx.inject(pagesInject, registerPages)
}
