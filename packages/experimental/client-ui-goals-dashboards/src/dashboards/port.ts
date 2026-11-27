/** Browser view of the authenticated dashboard Remote namespace. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { DashboardEditRequest, DashboardPageSummary, DashboardPulse, DashboardTrashRequest, DashboardView } from './types.ts'

/** Browser port. The Host checks access and revision before each write. */
export interface DashboardsPort {
  /**
   * Read the current Space pulse with authorized source records.
   * @param signal - cancels an obsolete request.
   * @returns current tasks, monthly spend, goals, and the radar window.
   */
  pulse?(signal?: AbortSignal): Promise<RemoteResult<DashboardPulse>>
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
   * Modify one current card without replacing stored definitions that the viewer cannot read.
   * @param request - page, expected head, and card action.
   * @param signal - cancels before the write and after it before reading.
   * @returns the stored projected dashboard.
   */
  readonly edit?: (request: DashboardEditRequest, signal?: AbortSignal) => Promise<RemoteResult<DashboardView>>
  /**
   * Trash or restore a dashboard without deleting its history.
   * @param request - page, expected head, and target lifecycle.
   * @param signal - cancels before the lifecycle change is admitted.
   * @returns the dashboard identity and current head.
   */
  readonly setTrashed?: (request: DashboardTrashRequest, signal?: AbortSignal) => Promise<RemoteResult<DashboardPageSummary>>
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
