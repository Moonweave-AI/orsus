/** Register the package's Web pages once their Remote methods are available. */
import type { Context } from '@moonweaveai/cordis'
import { inject, registerOrgPage } from '../page/mount.ts'
import { registerGovernance } from '../governance/mount.ts'

/** Browser services used when registering the pages. */
export const pagesInject = inject

/**
 * Register the Web panels and their sidebar entries.
 * @param ctx - Client Context with the page services and Remote methods.
 */
export function registerPages(ctx: Context): void {
  registerOrgPage(ctx)
  registerGovernance(ctx)
}
