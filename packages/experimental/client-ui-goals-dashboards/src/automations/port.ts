/** Browser view of the authenticated automation editor Remote namespace. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  AutomationCard, AutomationList, AutomationRevisionView, HistoryRequest, HistoryView, RemoveRequest,
  RestoreRevisionRequest, RevisionsRequest, RuleProposalDecisionRequest, RuleProposalRequest, RuleProposalView,
  RunCard, RunNowRequest, RunNowView, SaveRequest, TestRequest, TestView,
} from './types.ts'

/** Browser port for `automationsPage`. */
export interface AutomationsPort {
  /**
   * Read the logged proposal and the reviewer's current decision.
   * @param request - exact assistant reply in the original Session.
   * @param signal - cancellation for obsolete reads.
   * @returns the proposal view or a lookup failure.
   */
  readProposal?: (request: RuleProposalRequest, signal?: AbortSignal) => Promise<RemoteResult<RuleProposalView>>
  /**
   * Confirm the recorded proposal. The first decision wins.
   * @param request - proposal identity, decision, and a writable scope when enabling.
   * @param signal - cancellation before the decision begins.
   * @returns the current decision or a failure.
   */
  decideProposal?: (request: RuleProposalDecisionRequest, signal?: AbortSignal) => Promise<RemoteResult<RuleProposalView>>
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
   * Turn off a native rule without rewriting it.
   * @param request - the id and the revision last read.
   * @param signal - cancels an obsolete request.
   * @returns the stored rule, or a failure. A cancellation can still leave the write stored.
   */
  disable?: (request: RemoveRequest, signal?: AbortSignal) => Promise<RemoteResult<AutomationCard>>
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
   * Describe what Run now would do, for the confirmation shown before it starts.
   * @param request - the rule id.
   * @param signal - cancels an obsolete request.
   * @returns the revision to confirm and the actions that would run, or a failure.
   */
  previewRunNow?: (request: RunNowRequest, signal?: AbortSignal) => Promise<RemoteResult<RunNowView>>
  /**
   * Start one run of a rule now.
   * @param request - the rule id and the revision the member confirmed.
   * @param signal - cancels the call before the run starts.
   * @returns the stored run, or a failure.
   */
  runNow?: (request: RunNowRequest, signal?: AbortSignal) => Promise<RemoteResult<RunCard>>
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
