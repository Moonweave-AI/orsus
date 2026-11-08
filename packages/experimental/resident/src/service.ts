/**
 * Service Definition of `ctx.residents`: the operations other packages call to
 * create, read, amend, and retire resident identities.
 * @module @moonweaveai/dsh-experimental-resident/src/service
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import type {
  ApprovalRef, CharterDraft, CharterPatch, ResidentId, ResidentState, ResidentView, TopicKey,
} from './types.ts'

/** Input of {@link ResidentService.provision}. */
export interface ProvisionRequest {
  /** Display name. */
  readonly name: string
  /** Charter revision 1. */
  readonly charter: CharterDraft
  /** Initial state; defaults to `active`. */
  readonly state?: Extract<ResidentState, 'probation' | 'active'>
}

/**
 * A durable resident change. Switch on `kind`; the union is closed, so end the
 * switch with `assertNever`.
 */
export type ResidentChange =
  | { readonly kind: 'provisioned'; readonly resident: ResidentView }
  | { readonly kind: 'charter-amended'; readonly resident: ResidentView }
  | { readonly kind: 'archived'; readonly resident: ResidentView }

/**
 * Called after a change is durable. A listener that throws or returns a
 * promise that rejects is logged and does not affect the change or other
 * listeners; the registry does not wait for the promise.
 */
export type ResidentChangeListener = (change: ResidentChange) => void | Promise<void>

/**
 * Registry of resident identities. Residents and their charters outlive any
 * Session; a charter changes only through {@link ResidentService.amendCharter}.
 *
 * Failures are typed: see the `ResidentError` subclasses. Every failure that
 * names a refused operation leaves storage unchanged.
 */
export interface ResidentService {
  /**
   * Create a resident whose charter starts at revision 1. Residents in the
   * `archived` state do not count toward `maxResidents`.
   * @param request - name, initial charter, and optional initial state.
   * @param approval - the human approval for creating the resident, recorded on revision 1.
   * @returns the stored resident.
   * @throws ResidentLimitReached when `maxResidents` non-archived residents exist.
   * @throws ResidentInputInvalid when the name or charter violates the stored record schemas.
   */
  provision(request: ProvisionRequest, approval: ApprovalRef): Promise<ResidentView>

  /**
   * Read one resident with its current charter.
   * @param id - resident to read.
   * @returns the resident, or `undefined` when none has that id.
   */
  get(id: ResidentId): ResidentView | undefined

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
   * @param approval - human approval, recorded on the new revision when present.
   * @returns the resident at revision `expectedRevision + 1`.
   * @throws ResidentNotFound when no resident has that id.
   * @throws ResidentArchived when the resident is archived.
   * @throws CharterRevisionConflict when `expectedRevision` is not the current revision.
   * @throws ResidentInputInvalid when the patched charter violates the stored record schemas.
   */
  amendCharter(
    id: ResidentId,
    patch: CharterPatch,
    expectedRevision: number,
    approval?: ApprovalRef,
  ): Promise<ResidentView>

  /**
   * Open or resume the Agent that works a topic for a resident.
   * @param id - resident that owns the thread.
   * @param topic - topic the thread works.
   * @returns the thread's Agent.
   * @throws ResidentThreadsUnavailable always; this registry has no work threads.
   */
  openThread(id: ResidentId, topic: TopicKey): Promise<Agent>

  /**
   * Retire a resident. Its charter and revisions stay readable.
   * @param id - resident to retire.
   * @param approval - the human approval for retiring the resident, recorded as `archivedBy`.
   * @returns the archived resident.
   * @throws ResidentNotFound when no resident has that id.
   * @throws ResidentArchived when the resident is already archived.
   */
  archive(id: ResidentId, approval: ApprovalRef): Promise<ResidentView>

  /**
   * Subscribe to durable resident changes.
   * @param listener - called once per change, in commit order.
   * @returns a function that removes the subscription; calling it again has no effect.
   */
  onChange(listener: ResidentChangeListener): () => void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Resident identity registry. */
    residents: ResidentService
  }
}
