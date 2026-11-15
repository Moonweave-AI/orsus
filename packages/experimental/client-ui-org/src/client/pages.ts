/** Register the package's Web pages once their Remote methods are available. */
import type { Context } from '@moonweaveai/cordis'
import { inject as chartInject, registerOrgChart } from '../chart/mount.ts'

/** Browser services used when registering the pages. */
export const pagesInject = chartInject

/**
 * Register the Web panels and their sidebar entries.
 * @param ctx - Client Context with the page services and Remote methods.
 */
export function registerPages(ctx: Context): void {
  registerOrgChart(ctx)
}
