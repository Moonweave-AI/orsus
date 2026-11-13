/** Browser entry of the organization chart. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { inject as chartInject, registerOrgChart } from '../chart/mount.ts'

export type { OrgChartKey } from '../chart/locales.ts'
export type { OrgChartPort } from '../chart/port.ts'
export { OrgChart, type OrgChartInjected, type OrgChartProps } from '../chart/OrgChart.tsx'

/** Required browser services. */
export const inject = chartInject

/**
 * Register the organization chart on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerOrgChart(ctx)
}
