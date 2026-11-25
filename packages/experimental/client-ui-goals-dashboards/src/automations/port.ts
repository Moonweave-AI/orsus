/** Browser view of the authenticated automation editor Remote namespace. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  AutomationCard, AutomationList, AutomationRevisionView, HistoryRequest, HistoryView, RemoveRequest,
  RestoreRevisionRequest, RevisionsRequest, SaveRequest, TestRequest, TestView,
} from './types.ts'

/** Browser port for `automationsPage`. */
export interface AutomationsPort {
  /**
   * List readable rules and pages.
   * @param signal - cancels an obsolete request.
   * @returns the list, or a membership or query failure.
   */
  list: (signal?: AbortSignal) => Promise<RemoteResult<AutomationList>>
  /**
   * Create or update a rule.
   * @param request - the draft and, for an update, the stored id and revision.
   * @param signal - cancels an obsolete request.
   * @returns the stored rule, or a failure. A cancellation can still leave the write stored.
   */
  save: (request: SaveRequest, signal?: AbortSignal) => Promise<RemoteResult<AutomationCard>>
  /**
   * Delete a native rule.
   * @param request - the id and the revision last read.
   * @param signal - cancels an obsolete request.
   * @returns confirmation, or a failure. A cancellation can still leave the rule deleted.
   */
  deleteRule: (request: RemoveRequest, signal?: AbortSignal) => Promise<RemoteResult<{ readonly removed: true }>>
  /**
   * Dry-run a stored rule against one sample record.
   * @param request - the rule and the sample page.
   * @param signal - cancels an obsolete request.
   * @returns the dry-run result, or a failure. No action is performed.
   */
  test: (request: TestRequest, signal?: AbortSignal) => Promise<RemoteResult<TestView>>
  /**
   * Read run history for one readable rule.
   * @param request - the rule id.
   * @param signal - cancels an obsolete request.
   * @returns the runs, or a failure.
   */
  history: (request: HistoryRequest, signal?: AbortSignal) => Promise<RemoteResult<HistoryView>>
  /**
   * List recorded revision snapshots for one readable rule.
   * @param request - the rule id.
   * @param signal - cancels an obsolete request.
   * @returns newest-first revision snapshots.
   */
  listRevisions?: (request: RevisionsRequest, signal?: AbortSignal) => Promise<RemoteResult<readonly AutomationRevisionView[]>>
  /**
   * Restore a rule to a previously recorded revision.
   * @param request - rule id, target revision, and expected current revision.
   * @param signal - cancels an obsolete request.
   * @returns the restored rule card.
   */
  restoreRevision?: (request: RestoreRevisionRequest, signal?: AbortSignal) => Promise<RemoteResult<AutomationCard>>
}
