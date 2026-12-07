/** Authorized promotion of an extraction candidate into the commitment ledger. */

import { CharterApprovalRejected } from './charter-errors.ts'
import type { ApprovalVerdict } from './charter-types.ts'
import type { CommitmentCandidateRef, CommitmentRecord } from './commitments-types.ts'
import type { VerifiedCommitmentEvidence } from './commitment-evidence.ts'
import { CommitmentPromotionRefused } from './errors.ts'
import type { ApprovalRef, MemberRef, PageRef, ResidentId, ResidentView } from './types.ts'
import type { SessionSeq } from '@moonweaveai/cantilune-session'
import type { CommitmentLedger } from './commitments.ts'

/** Host-provided checks that an editor approval and a recipient belong to the resident's Space. */
export interface CommitmentAuthority {
  /**
   * Judge an approval against the resident's persona page.
   * @param approval - the approving human and request.
   * @param personaPage - persona page of the addressed resident.
   * @returns `accepted` only for a human editor whose request was granted.
   */
  verifyApproval(approval: ApprovalRef, personaPage: PageRef): ApprovalVerdict | Promise<ApprovalVerdict>

  /**
   * Whether a member is currently active in the Space that owns the page.
   * @param member - recipient selected by the editor.
   * @param personaPage - persona page whose Space scopes the recipient.
   * @returns `true` for a current, active member of that Space.
   */
  isCurrentMember(member: MemberRef, personaPage: PageRef): boolean | Promise<boolean>
}

/** One editor-approved selection of an extraction candidate. */
export interface CommitmentPromotionRequest {
  readonly residentId: ResidentId
  readonly candidate: CommitmentCandidateRef
  /** Original work event the editor selected as evidence. */
  readonly sourceSeq: SessionSeq
  /** Current Space member the editor selected as recipient. */
  readonly to: MemberRef
  /** Authenticated human editor's approval of this exact candidate. */
  readonly approval: ApprovalRef
}

/** Collaborators of {@link CommitmentPromotions}. */
export interface CommitmentPromotionDeps {
  /** @param id - resident to read; returns `undefined` when unknown. */
  readonly resident: (id: ResidentId) => ResidentView | undefined
  readonly authority: CommitmentAuthority
  /** Verifies the extraction receipt, ordinal, and exact retained Session event. */
  readonly evidence: (
    request: { residentId: ResidentId; candidate: CommitmentCandidateRef; sourceSeq: SessionSeq },
    signal?: AbortSignal,
  ) => Promise<VerifiedCommitmentEvidence | undefined>
  readonly ledger: CommitmentLedger
  /** @returns current time in epoch milliseconds. */
  readonly now: () => number
}

/** Turns inert candidates into commitments only after every ownership check passes. */
export class CommitmentPromotions {
  /** @param deps - resident lookup, Space authority, evidence verifier, ledger, and clock. */
  constructor(private readonly deps: CommitmentPromotionDeps) {}

  /**
   * Promote one candidate. Retries return the first record; a conflicting retry is refused by the ledger.
   * @param request - resident, candidate, evidence event, recipient and editor approval.
   * @param signal - optional cancellation of evidence reads.
   * @returns the committed commitment.
   * @throws CharterApprovalRejected when the approver is not a human editor of the resident's persona page.
   * @throws CommitmentPromotionRefused when the resident, recipient, evidence, or deadline is not valid.
   * @throws CommitmentPromotionConflict when the candidate already produced a different obligation.
   */
  async promote(request: CommitmentPromotionRequest, signal?: AbortSignal): Promise<CommitmentRecord> {
    const { residentId, candidate, sourceSeq, to, approval } = request
    const refuse = (reason: ConstructorParameters<typeof CommitmentPromotionRefused>[0]) => (
      new CommitmentPromotionRefused(reason, candidate)
    )
    const resident = this.deps.resident(residentId)
    if (resident === undefined || resident.state === 'archived') throw refuse('resident-unavailable')
    const page = resident.charter.personaPage
    const verdict = await this.deps.authority.verifyApproval(approval, page)
    if (verdict !== 'accepted') throw new CharterApprovalRejected(approval.principal, verdict)
    if (!await this.deps.authority.isCurrentMember(to, page)) throw refuse('recipient-not-current')
    const evidence = await this.deps.evidence({ residentId, candidate, sourceSeq }, signal)
    if (evidence === undefined) throw refuse('evidence-unverified')
    if (!Number.isSafeInteger(evidence.due) || evidence.due <= this.deps.now()) throw refuse('deadline-invalid')
    return await this.deps.ledger.record({
      residentId, to, what: evidence.what, due: evidence.due,
      sourceSession: evidence.sourceSession, sourceSeq: evidence.sourceSeq,
    }, candidate)
  }
}
