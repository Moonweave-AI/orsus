/** Register the package's Web pages once their Remote methods are available. */
import type { Context } from '@moonweaveai/cordis'
import { inject as chartInject, registerOrgChart } from '../chart/mount.ts'
import { inject as workforceInject, registerWorkforce } from '../workforce/mount.ts'
import { registerGovernance } from '../governance/mount.ts'
import { registerTemplates } from '../team-templates/mount.ts'

/** Browser services used when registering the pages. */
export const pagesInject = [...new Set([...chartInject, ...workforceInject])]

/**
 * Register the Web panels and their sidebar entries.
 * @param ctx - Client Context with the page services and Remote methods.
 */
export function registerPages(ctx: Context): void {
  registerOrgChart(ctx)
  registerWorkforce(ctx)
  registerGovernance(ctx)
  registerTemplates(ctx)
}
