/**
 * Removal of a resident's access, independent of the lifecycle that decides it. Offboarding delegates here, and a
 * direct archive calls the same operations with its own human approval. Every step is replayable, so a caller that
 * crashed repeats the whole operation.
 * @module @moonweaveai/cantilune-experimental-workforce/revocation
 */

import type { AgentBusService } from '@moonweaveai/cantilune-experimental-agent-bus'
import type { DutyService } from '@moonweaveai/cantilune-experimental-duty'
import type { HumanInboxService } from '@moonweaveai/cantilune-experimental-human-inbox'
import type { OffboardingFenceOwner, ResidentControlService, ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import type { ApprovalRef, ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type SpaceRegistry from '@moonweaveai/cantilune-space'
import type { WorkforceAdmission } from './admission.ts'
import type { ResidentCredentialGrants } from './credential-grants.ts'
import { WorkforceError } from './errors.ts'

/** The resident whose access would be removed is not stored. Nothing was changed by the failing step. */
export class RevocationResidentMissing extends WorkforceError {
  readonly code = 'revocation-resident-missing'

  /** @param resident - identity that is not stored. */
  constructor(readonly resident: ResidentId) {
    super(`Resident '${resident}' is not stored; its remaining access was not revoked.`)
  }
}

/** A stored removal does not name the human approval that decided it, so its resident cannot be excluded again. */
export class RevocationApprovalMissing extends WorkforceError {
  readonly code = 'revocation-record-unapproved'

  /** @param resident - identity whose stored removal is unapproved. */
  constructor(readonly resident: ResidentId) {
    super(`Resident '${resident}' has an unfinished removal without a human approval.`)
  }
}

/** An approved removal that must exclude its resident again after a restart. */
export interface PendingRevocation {
  readonly residentId: ResidentId
  /** Approval request that owns the durable admission fence; only the same owner may release it. */
  readonly owner: OffboardingFenceOwner
  /** Human who approved the removal, recorded as the duty pause actor. */
  readonly principal: string
  /** Duty pause reason. */
  readonly reason: string
}

/** Access removal and its restart reconciliation. */
export interface ResidentRevocationService {
  /**
   * Freeze the resident's admissions durably, drain its writers, then flush Session logs.
   * @param resident - identity to exclude.
   * @param owner - approval request that owns the fence.
   * @param proceed - rechecked between steps; throw to stop before the next one.
   */
  freezeAndDrain(resident: ResidentId, owner: OffboardingFenceOwner, proceed?: () => void): Promise<void>

  /**
   * Revoke credential grants, bus participation, pending inbox approvals, charter scopes, Space page grants, and
   * Space membership, in that order. A failure leaves earlier removals in place.
   * @param resident - identity whose access to remove.
   * @param scopeApproval - read only while the charter still holds scopes; the human approval that clears them.
   * @param proceed - rechecked between steps; throw to stop before the next one.
   * @throws RevocationResidentMissing when the resident is not stored after the first three revocations.
   */
  revoke(resident: ResidentId, scopeApproval: () => ApprovalRef, proceed?: () => void): Promise<void>

  /**
   * Pause duties and freeze admissions again for each unfinished removal. Workforce admission, when present, refuses
   * every resident until the pass succeeds. The first failure stops the pass, leaves later entries untouched, and
   * leaves that admission refusing.
   * @param pending - unfinished removals, read lazily so that reading one may itself fail.
   * @param proceed - rechecked between steps; throw to stop before the next one.
   */
  reconcile(pending: Iterable<PendingRevocation>, proceed?: () => void): Promise<void>
}

/** Owning services of each kind of access. */
export interface ResidentRevocationOptions {
  readonly duties: Pick<DutyService, 'pause'>
  readonly controls: Pick<ResidentControlService, 'fenceOffboarding'>
  readonly logs: { flush(): Promise<void> }
  readonly credentials: Pick<ResidentCredentialGrants, 'revokeResident'>
  readonly bus: Pick<AgentBusService, 'revokeResident'>
  readonly inbox: Pick<HumanInboxService, 'revokeResident'>
  readonly residents: Pick<ResidentService, 'get' | 'amendCharter'>
  readonly space: Pick<SpaceRegistry, 'listSpaces' | 'listPages' | 'revoke' | 'snapshot' | 'removeMember'>
  readonly admission?: Pick<WorkforceAdmission, 'beginReconciliation' | 'endReconciliation'> | undefined
  /**
   * Resolve the Space principal associated with the resident.
   * @param resident - stable resident identity.
   * @returns its current Space principal; missing associations must throw.
   */
  spacePrincipal(resident: ResidentId): string
}

const unchecked = (): void => undefined

/** {@link ResidentRevocationService} over the owning providers. */
export class ResidentRevocation implements ResidentRevocationService {
  /** @param options - the providers that own each kind of access. */
  constructor(private readonly options: ResidentRevocationOptions) {}

  /** @inheritdoc */
  async freezeAndDrain(resident: ResidentId, owner: OffboardingFenceOwner, proceed: () => void = unchecked): Promise<void> {
    await this.options.controls.fenceOffboarding(resident, owner)
    proceed()
    await this.options.logs.flush()
  }

  /** @inheritdoc */
  async revoke(resident: ResidentId, scopeApproval: () => ApprovalRef, proceed: () => void = unchecked): Promise<void> {
    await this.options.credentials.revokeResident(resident)
    proceed()
    await this.options.bus.revokeResident(resident)
    proceed()
    await this.options.inbox.revokeResident(resident)
    proceed()
    const current = this.options.residents.get(resident)
    if (current === undefined) throw new RevocationResidentMissing(resident)
    if (current.charter.scopes.length > 0) {
      await this.options.residents.amendCharter(resident, { scopes: [] }, current.charterRevision, scopeApproval())
    }
    proceed()
    const principal = this.options.spacePrincipal(resident)
    const { space } = this.options
    for (const root of space.listSpaces()) {
      for (const page of space.listPages(root.id)) {
        proceed()
        await space.revoke(page.id, principal)
      }
      proceed()
      const member = space.snapshot(root.id).members.find(item => item.principalId === principal)
      if (member !== undefined && member.status === 'active') await space.removeMember(root.id, 'owner', principal)
    }
  }

  /** @inheritdoc */
  async reconcile(pending: Iterable<PendingRevocation>, proceed: () => void = unchecked): Promise<void> {
    this.options.admission?.beginReconciliation()
    for (const item of pending) {
      await this.options.duties.pause(item.residentId, item.reason, { kind: 'human', principal: item.principal })
      proceed()
      await this.freezeAndDrain(item.residentId, item.owner, proceed)
    }
    // Ending only here keeps every resident refused after a failure: some removal may not be excluded.
    this.options.admission?.endReconciliation()
  }
}
