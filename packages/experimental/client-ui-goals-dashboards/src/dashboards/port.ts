/** Browser view of the authenticated dashboard Remote namespace. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { DashboardPageSummary, DashboardView } from './types.ts'

/** Browser port. Writes of an existing document stay on the Host. */
export interface DashboardsPort {
  /**
   * List dashboard pages the caller can read now.
   * @param signal - cancels an obsolete request.
   * @returns page identity and current head, or a failure.
   */
  list(signal?: AbortSignal): Promise<RemoteResult<readonly DashboardPageSummary[]>>
  /**
   * Read one dashboard and its cards.
   * @param request - page id.
   * @param signal - cancels an obsolete request.
   * @returns the projected cards, or a failure.
   */
  get(request: { readonly pageId: string }, signal?: AbortSignal): Promise<RemoteResult<DashboardView>>
  /**
   * Create an empty dashboard page.
   * @param request - title and optional parent page.
   * @param signal - cancels an obsolete request.
   * @returns the new page, or a failure.
   */
  create(
    request: { readonly title: string; readonly parentId?: string | null },
    signal?: AbortSignal,
  ): Promise<RemoteResult<DashboardPageSummary>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Dashboard pages in the caller's Space. */
    dashboardPage: DashboardsPort
  }
}
