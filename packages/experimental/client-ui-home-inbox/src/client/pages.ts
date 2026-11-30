/** Register the Home Web page. */
import type { Context } from '@moonweaveai/cordis'
import { inject as homeInject, registerHome } from '../home/mount.ts'

/** Browser services used when registering Home. */
export const pagesInject = [...homeInject]

/**
 * Register the Home panel and its sidebar entries.
 * @param ctx - Client Context with the page services.
 */
export function registerPages(ctx: Context): void {
  registerHome(ctx)
}
