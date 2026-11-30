/** Browser entry of the Goals page. */

import type { Context } from '@moonweaveai/cordis'
import { pagesInject, registerPages } from './pages.ts'

/** Services used by the registered Goals page. */
export const inject = ['slots', 'locale']

/**
 * Register the Goals browser page.
 * @param ctx - browser plugin context.
 */
export async function apply(ctx: Context): Promise<void> {
  ctx.inject(pagesInject, registerPages)
}
