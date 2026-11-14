/** Browser entry: the dashboard page and the signal radar. */

import type { Context } from '@moonweaveai/cordis'
import { inject as dashboardsInject, registerDashboards } from '../dashboards/mount.ts'
import { inject as signalsInject, registerSignals } from '../signals/mount.ts'

export type { SignalsKey } from '../signals/locales.ts'
export type { SignalsPort } from '../signals/port.ts'
export { Signals, type SignalsInjected, type SignalsProps } from '../signals/Signals.tsx'

/** Required browser services of both pages. */
export const inject = [...new Set([...dashboardsInject, ...signalsInject])]

/**
 * Register the dashboard page and the signal radar.
 * @param ctx - browser context with slots, locale, and the `dashboardPage` and `signalsPage` Remote ports.
 */
export function apply(ctx: Context): void {
  registerDashboards(ctx)
  registerSignals(ctx)
}
