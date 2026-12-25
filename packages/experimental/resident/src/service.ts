/**
 * Service Definition of `ctx.residents`: the operations other packages call to
 * create, read, amend, and retire resident identities.
 * @module @moonweaveai/orsus-experimental-resident/src/service
 */

import type { LlmCallConfig } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { CharterProposalId } from './charter-proposal.ts'
import type { Agent, AgentHandle, AgentOptions, AgentSetup } from '@moonweaveai/orsus-agent'
import type { CharterResolver } from './charter-resolvers.ts'
import type { ResidentIdentityMessageReader, ResidentRoleTitleSource } from './context.ts'
import type { ResidentThreadRecord } from './threads-types.ts'
import type { OffboardingFenceOwner } from './controls-types.ts'
import type {
  ApprovalRef, Charter, CharterDraft, CharterPatch, ResidentId, ResidentView, TopicKey,
} from './types.ts'

/** Input of {@link ResidentService.provision}. */
export interface ProvisionRequest {
  /** Display name. */
  readonly name: string
  /** Charter revision 1. */
  readonly charter: CharterDraft
  /**
   * Identity the caller minted and recorded before this call, so an interrupted creation can find its resident.
   * Omitted, the registry mints one.
   */
  readonly id?: ResidentId | undefined
  /**
   * Admission fence committed in the same transaction as the resident. The resident refuses thread opens,
   * Session use, and tools until this owner calls `releaseOffboardingFence`.
   */
  readonly fence?: OffboardingFenceOwner | undefined
}

/**
 * A durable resident change. Switch on `kind`; the union is closed, so end the
 * switch with `assertNever`.
 */
export type ResidentChange =
  | { readonly kind: 'provisioned'; readonly resident: ResidentView }
  /** `previous` is the charter before the amendment, for listeners that act on what changed. */
  | { readonly kind: 'charter-amended'; readonly resident: ResidentView; readonly previous: Charter }
  | { readonly kind: 'archived'; readonly resident: ResidentView }
  | { readonly kind: 'reactivated'; readonly resident: ResidentView }
  | { readonly kind: 'activated'; readonly resident: ResidentView }

/** Runtime outcome of applying a settled Workforce probation. */
export type ResidentProbationActivation = 'activated' | 'already-active' | 'ineligible'

/**
 * Called after a change is durable. A listener that throws or returns a
 * promise that rejects is logged and does not affect the change or other
 * listeners; the registry does not wait for the promise.
 */
export type ResidentChangeListener = (change: ResidentChange) => void | Promise<void>

/**
 * One check that can refuse a thread open or Session use for a resident.
 * The first denial wins. An empty string is a denial.
 */
export interface ResidentAdmissionPrecondition {
  /**
   * Refuse admission for one resident.
   * @param residentId - resident that would open a thread or use a Session.
   * @returns a denial reason, or undefined when this check allows the resident.
   * An empty string is a denial.
   */
  deny(residentId: ResidentId): string | undefined
}

/**
 * Owner of a precondition that a deployment can require: while a required owner has no registered precondition,
 * every resident is refused.
 */
export type ResidentAdmissionOwner = 'budget' | 'workforce'

/** A caller's proposed charter replacements at an observed revision. */
export interface CharterProposalRequest {
  readonly baseRevision: number
  readonly patch: CharterPatch
  readonly reason: string
}

/**
 * Registry of resident identities. Residents and their charters outlive any
 * Session; a charter changes only through {@link ResidentService.amendCharter}.
 *
 * Failures are typed: see the `ResidentError` subclasses. Every failure that
 * names a refused operation leaves storage unchanged.
 */
export interface ResidentService {
  /**
   * Create an `active` resident whose charter starts at revision 1. Residents in the
   * `archived` state do not count toward `maxResidents`.
   * @param request - name, initial charter, and optionally a caller-minted id and initial admission fence.
   * @param approval - the human approval for creating the resident, recorded on revision 1.
   * @returns the stored resident.
   * @throws ResidentInputInvalid when the name or charter violates the stored record schemas, or `request.id`
   *   names a stored resident.
   * @throws CharterApprovalRejected when the approval's principal is not a human editor of the charter's persona page.
   * @throws CharterInvalid when the charter names an unknown preset, skill, scope, or escalation target,
   *   or exceeds an autonomy cap.
   * @throws CharterVerificationFailed when a reference or the approval cannot be checked.
   * @throws ResidentLimitReached when `maxResidents` non-archived residents exist.
   */
  provision(request: ProvisionRequest, approval: ApprovalRef): Promise<ResidentView>

  /**
   * Validate charter content before allocating a role or persona page. Approval is checked by provision.
   * @param draft - charter fields independent of the role and persona page.
   * @throws CharterInvalid when references or autonomy rules fail.
   * @throws CharterVerificationFailed when a resolver cannot complete.
   */
  validateCharter(draft: Omit<CharterDraft, 'role' | 'personaPage'>): Promise<void>

  /**
   * Read one resident with its current charter.
   * @param id - resident to read.
   * @returns the resident, or `undefined` when none has that id.
   */
  get(id: ResidentId): ResidentView | undefined

  /**
   * The daily cost limit of the newest applied charter revision that names one, which can be older than the
   * current revision. A ledger uses it to keep an approved limit after a later revision stops naming one.
   * @param id - resident to read.
   * @returns the limit in US dollars, or `undefined` for an unknown resident or when no revision named one.
   */
  lastNamedDailyCostLimitUsd(id: ResidentId): number | undefined

  /**
   * Read every resident, archived ones included.
   * @returns residents ordered by creation time, then id.
   */
  list(): readonly ResidentView[]

  /**
   * Replace charter fields by compare-and-set on the revision. On success the
   * next revision is appended and the resident record points at it in one
   * transaction; on any failure neither changes.
   * @param id - resident to amend.
   * @param patch - fields to replace; absent fields keep their current value.
   * @param expectedRevision - the revision the caller read.
   * @param approval - human approval, required when the patch changes `autonomy`, `budget`, `scopes`, or `escalation`;
   *   recorded on the new revision when present.
   * @returns the resident at revision `expectedRevision + 1`.
   * @throws ResidentNotFound when no resident has that id.
   * @throws ResidentArchived when the resident is archived.
   * @throws CharterRevisionConflict when `expectedRevision` is not the current revision.
   * @throws ResidentInputInvalid when the patched charter violates the stored record schemas.
   * @throws CharterApprovalRequired when the patch changes a protected field and no approval is supplied.
   * @throws CharterApprovalRejected when the approval's principal is not a human editor of the persona page.
   * @throws CharterInvalid when a changed field names an unknown preset, skill, scope, or escalation target,
   *   or the charter exceeds an autonomy cap.
   * @throws CharterVerificationFailed when a reference or the approval cannot be checked.
   */
  amendCharter(
    id: ResidentId,
    patch: CharterPatch,
    expectedRevision: number,
    approval?: ApprovalRef,
  ): Promise<ResidentView>

  /**
   * Change a resident's display name by compare-and-set on the charter revision. On success the next
   * revision, which repeats the current charter apart from the fields in `patch`, is appended with `approval`
   * and the record takes the new name in one transaction, so a second writer holding the old revision is refused.
   * Listeners receive `charter-amended`. A charter proposal based on the old revision becomes stale.
   * @param id - resident to rename.
   * @param name - new display name; surrounding whitespace is removed.
   * @param expectedRevision - the revision the caller read.
   * @param approval - optional human approval, verified and recorded when present.
   * @param patch - charter fields replaced by the same revision, judged as {@link ResidentService.amendCharter} judges them.
   * @returns the renamed resident at revision `expectedRevision + 1`.
   * @throws ResidentNotFound when no resident has that id.
   * @throws ResidentArchived when the resident is archived.
   * @throws CharterRevisionConflict when `expectedRevision` is not the current revision.
   * @throws ResidentInputInvalid when the name is blank.
   * @throws CharterApprovalRejected when the approval's principal is not a human editor of the persona page.
   * @throws CharterVerificationFailed when the approval cannot be checked.
   */
  rename(id: ResidentId, name: string, expectedRevision: number, approval?: ApprovalRef, patch?: CharterPatch): Promise<ResidentView>

  /**
   * Return the Agent of the resident's thread for a topic key. A stored thread
   * reopens on its existing Session. A new topic creates a Session with the
   * charter preset and the deployment default model. The
   * topic key fixes the thread kind: `main`, `triage:YYYY-MM-DD`,
   * `maintenance:YYYY-MM-DD`, or `work` for any other key. Concurrent calls for
   * one key receive the same Agent.
   * @param id - resident that owns the thread.
   * @param topic - topic key of the thread.
   * @returns the thread's Agent.
   * @throws ThreadTopicInvalid when the topic key names no valid thread.
   * @throws ResidentThreadsUnavailable when `agents`, `agentPresets`, or `agentDefaultModel` is not loaded.
   * @throws ResidentThreadsClosed when the resident plugin unloads.
   * @throws ResidentNotFound when no resident has that id.
   * @throws ResidentArchived when the resident is archived.
   * @throws ResidentAdmissionDenied when a registered admission or thread admission precondition refuses the resident.
   */
  openThread(id: ResidentId, topic: TopicKey): Promise<Agent>

  /**
   * Register a check consulted before a thread opens and before a bound Session is used.
   * The first denial wins. No registration leaves admission unchanged.
   * @param precondition - the check. An empty denial string is still a denial.
   * @param owner - the required owner this check stands for. Registering it satisfies the deployment's requirement
   *   until the registration is removed.
   * @returns a disposer that removes this registration.
   * @throws Error when the resident plugin has unloaded.
   */
  registerAdmissionPrecondition(precondition: ResidentAdmissionPrecondition, owner?: ResidentAdmissionOwner): () => void

  /**
   * Check required admission owners (`requireBudgetAdmission`, `requireWorkforceAdmission`) and every registered
   * admission precondition for a resident. Implemented by the resident registry; omitted only on partial test stubs
   * that do not enforce admission preconditions.
   * @param id - resident to check.
   * @returns the first denial reason, or `undefined` when every required owner is registered and every check allows the resident.
   */
  denyAdmission?(id: ResidentId): string | undefined

  /**
   * Register a check consulted only when a thread is opened or resumed through this service, including
   * daily triage threads. It does not refuse Session use, cancel a running turn, or gate maintenance
   * threads. The first denial wins. Use it for a reversible pause.
   * @param precondition - the check. An empty denial string is still a denial.
   * @returns a disposer that removes this registration.
   * @throws Error when the resident plugin has unloaded.
   */
  registerThreadAdmissionPrecondition(precondition: ResidentAdmissionPrecondition): () => void

  /**
   * Register the source of the role titles that `resident:identity` renders, such as the organization's
   * current role assignments. The first source in registration order that returns a list decides it,
   * and an empty list renders no role. With no answer, the charter's `role` is rendered when present.
   * @param source - returns a resident's current role titles, or `undefined` when it cannot answer for that resident.
   * @returns a disposer that removes the source. Calling it again has no effect.
   */
  registerRoleTitles(source: ResidentRoleTitleSource): () => void

  /**
   * Read the role titles the registered sources report for a resident.
   * @param residentId - resident to read.
   * @returns the first source's answer, or `undefined` when the charter's `role` applies.
   */
  roleTitles(residentId: ResidentId): readonly string[] | undefined

  /**
   * Read every stored thread record of one resident without opening or resuming an Agent.
   * @param id - resident whose threads to read.
   * @returns stored thread records, ordered by activity descending, then topic key.
   */
  threads(id: ResidentId): readonly ResidentThreadRecord[]

  /**
   * Register a reader for experiment identity carried on a queued user message.
   * The resident identity context asks readers in registration order and renders the first fields one returns.
   * @param reader - returns charter fields for a message, or `undefined` when that message has none.
   * @returns a disposer that removes the reader. Calling it again has no effect.
   */
  registerIdentityMessage(reader: ResidentIdentityMessageReader): () => void

  /**
   * Retire a resident. Its charter and revisions stay readable.
   * @param id - resident to retire.
   * @param approval - the human approval for retiring the resident, recorded as `archivedBy`.
   * @returns the archived resident.
   * @throws ResidentNotFound when no resident has that id.
   * @throws ResidentArchived when the resident is already archived.
   * @throws CharterApprovalRejected when the approval's principal is not a human editor of the persona page.
   * @throws CharterVerificationFailed when the approval cannot be checked.
   */
  archive(id: ResidentId, approval: ApprovalRef): Promise<ResidentView>

  /**
   * Apply a durable passing probation for a current resident enrollment.
   * @param id - resident whose Workforce probation passed.
   * @param settledAt - epoch milliseconds of the persisted passing transition.
   * @returns whether the change was applied, already effective, or no longer eligible.
   */
  activateProbation(id: ResidentId, settledAt: number): Promise<ResidentProbationActivation>

  /**
   * Restore an archived identity to `active` using its latest applied charter. Memory and Session associations stay intact.
   * No grants are restored; the caller must obtain fresh approvals before granting access.
   * Repeating the same approval and reason returns the restored identity without another change.
   * A later archive requires a new approval; its archive approval and previous reactivation approval cannot be reused.
   * @param id - archived resident to restore.
   * @param request - qualified human approval and nonblank reason.
   * @returns the restored resident, retaining its id and charter revision.
   * @throws ResidentReactivationFailed when validation or storage fails; an archived identity stays archived.
   */
  reactivate(id: ResidentId, request: { readonly approvedBy: ApprovalRef; readonly reason: string }): Promise<ResidentView>

  /**
   * Contribute answers about the objects charters name and about who may
   * approve. Provision, amendment, and archive fail with
   * `CharterVerificationFailed` while no resolver implements a check they need.
   * @param resolver - the checks the provider owns.
   * @returns a function that removes the resolver; calling it again has no effect.
   */
  registerCharterResolver(resolver: CharterResolver): () => void

  /**
   * Subscribe to durable resident changes.
   * @param listener - called once per change, in commit order.
   * @returns a function that removes the subscription; calling it again has no effect.
   */
  onChange(listener: ResidentChangeListener): () => void
}

/** Session-bound charter reads, durable draft creation, and human-approved application. */
export interface ResidentCharterService {
  /**
   * Read the current charter of the live resident bound to a Session.
   * @param session - the trusted calling Session id.
   * @returns the applied charter.
   * @throws ResidentChartersClosed when the charter service is shutting down.
   * @throws ResidentSessionUnbound when the Session has no durable binding or the resident is archived.
   */
  charterForSession(session: SessionId): Charter

  /**
   * Store a candidate for review without advancing the active charter revision.
   * @param session - the trusted calling Session id, recorded as the proposer.
   * @param request - expected base revision, replacement fields, and reason.
   * @param signal - optional cancellation checked before staging the durable write.
   * @returns the proposal id. A staged transaction is allowed to finish.
   * @throws ResidentChartersClosed when the charter service is shutting down.
   * @throws ResidentSessionUnbound when the Session has no durable binding or the resident is archived.
   * @throws CharterRevisionConflict when the base revision is stale.
   * @throws ResidentInputInvalid, CharterInvalid, or CharterVerificationFailed when candidate validation fails.
   */
  proposeCharter(session: SessionId, request: CharterProposalRequest, signal?: AbortSignal): Promise<CharterProposalId>

  /**
   * Store a human candidate for review without advancing the active charter revision.
   * @param residentId - resident whose charter is drafted.
   * @param request - expected base revision, replacement fields, and reason.
   * @param proposer - the verified human author.
   * @param signal - optional cancellation checked before staging the durable write.
   * @returns the proposal id.
   * @throws ResidentChartersClosed when the charter service is shutting down.
   * @throws ResidentNotFound when no resident has that id.
   * @throws ResidentArchived when the resident is archived.
   * @throws CharterRevisionConflict when the base revision is stale.
   * @throws ResidentInputInvalid, CharterInvalid, or CharterVerificationFailed when candidate validation fails.
   */
  draftCharter(
    residentId: ResidentId,
    request: CharterProposalRequest,
    proposer: { readonly kind: 'human'; readonly principal: string },
    signal?: AbortSignal,
  ): Promise<CharterProposalId>

  /**
   * Apply a stored proposal against its original base through the normal approval checks.
   * @param id - proposal to apply.
   * @param approval - the human approval for applying the proposal.
   * @param expectedResidentId - required proposal owner when applying from a resident profile.
   * @returns the resident with the new applied charter.
   * @throws ResidentChartersClosed when the charter service is shutting down.
   * @throws CharterProposalNotFound when no proposal has this id.
   * @throws CharterRevisionConflict when the base revision is stale. The draft stays stored.
   * @throws ResidentArchived, CharterApprovalRejected, CharterInvalid, or CharterVerificationFailed on refusal.
   */
  applyCharterProposal(id: CharterProposalId, approval: ApprovalRef, expectedResidentId?: ResidentId): Promise<ResidentView>
  /** Read a draft belonging to the authorized resident.
   * @param id - proposal identity.
   * @param residentId - authorized resident.
   * @returns matching draft data, if present.
   */
  getCharterProposal(id: CharterProposalId, residentId: ResidentId): { baseRevision: number; reason: string; charter: Charter } | undefined
}

/** Restricted runtime inputs supplied by the Host Duty worker. */
export interface ResidentTriageRequest {
  /** Model options for the restricted Agent. */
  readonly model: AgentOptions
  /** Cancellation covering Agent creation and publication. */
  readonly signal: AbortSignal
  /** Compose the worker's exact prompt and model checks before publication. */
  readonly setup: AgentSetup
}

/** Host-only facility for the restricted Agent on a resident's daily triage Session. */
export interface ResidentTriageService {
  /**
   * Resolve a configured model before Duty starts accepting trigger events.
   * @param route - configured model and optional provider. A bare model uses the current default provider.
   * @returns the exact provider and model resolved by the LLM runtime.
   */
  resolveModel(route: { readonly provider?: string; readonly model: string }): Promise<LlmCallConfig>

  /**
   * Open or resume the same daily Session without mounting the ordinary Agent preset.
   * @param residentId - resident owning the daily thread.
   * @param day - calendar date of the triage batch in UTC.
   * @param request - cancellation, route, and worker setup for the restricted Agent.
   * @returns a restricted Agent handle. The caller releases it after the batch.
   */
  openThread(residentId: ResidentId, day: string, request: ResidentTriageRequest): Promise<AgentHandle>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Resident identity registry. */
    residents: ResidentService
    /** Restricted Host factory used by the Duty worker. */
    residentTriage: ResidentTriageService
    /** Session-bound charter reads and proposals. */
    residentCharters: ResidentCharterService
  }
}
