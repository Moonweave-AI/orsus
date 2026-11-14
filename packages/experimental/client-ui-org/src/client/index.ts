/** Browser entry: the organization chart and the Workforce page. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { inject as chartInject, registerOrgChart } from '../chart/mount.ts'
import { inject as workforceInject, registerWorkforce } from '../workforce/mount.ts'

export type { OrgChartKey } from '../chart/locales.ts'
export type { OrgChartPort } from '../chart/port.ts'
export { OrgChart, type OrgChartInjected, type OrgChartProps } from '../chart/OrgChart.tsx'
export type { WorkforceKey } from '../workforce/locales.ts'
export type { WorkforcePort } from '../workforce/port.ts'
export { Workforce, type WorkforceInjected, type WorkforceProps } from '../workforce/Workforce.tsx'

/** Required browser services. */
export const inject = [...new Set([...chartInject, ...workforceInject])]

/**
 * Register the organization chart on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerOrgChart(ctx)
  registerWorkforce(ctx)
}
