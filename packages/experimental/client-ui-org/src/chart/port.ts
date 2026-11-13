/**
 * Remote namespace used by the organization chart. The Host controller `orgChart` serves it; every method resolves
 * to a Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { OrgChartView } from './types.ts'

/** Client-side view of the `orgChart` Remote namespace. */
export interface OrgChartPort {
  /**
   * Read the calling member's circles, members, heartbeat, and autonomy.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the view, or the failure the controller reported.
   */
  getChart(signal?: AbortSignal): Promise<RemoteResult<OrgChartView>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Organization chart namespace, present when the Host mounts the chart controller. */
    orgChart: OrgChartPort
  }
}
