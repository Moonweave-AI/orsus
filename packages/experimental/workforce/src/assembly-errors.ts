/**
 * Typed failures of role templates and assembly. `AssemblyRefused` lives with the service failures because the
 * service handles it.
 * @module @moonweaveai/dsh-experimental-workforce/assembly-errors
 */

import { WorkforceError } from './errors.ts'
import type { RequisitionId } from './types.ts'

/** A template violates the stored schema or a charter rule. Nothing was stored. */
export class TemplateInvalid extends WorkforceError {
  readonly code = 'template-invalid'

  /** @param reason - the violated rules, one per line. */
  constructor(readonly reason: string) {
    super(`Role template rejected: ${reason}.`)
  }
}

/** A template version cannot be stored beside the stored ones. Nothing was stored. */
export class TemplateConflict extends WorkforceError {
  readonly code = 'template-conflict'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Role template conflicts with a stored one: ${reason}.`)
  }
}

/** No registered template serves the requisition's role. */
export class TemplateNotFound extends WorkforceError {
  readonly code = 'template-not-found'

  /** @param role - the role title that matched no template. */
  constructor(readonly role: string) {
    super(`No role template serves the role '${role}'; register one before assembling.`)
  }
}

/** Assembly waits for the owner to approve provisioning. Repeat `assemble` after the owner decides. */
export class ProvisioningApprovalPending extends WorkforceError {
  readonly code = 'provisioning-approval-pending'

  /**
   * @param id - requisition whose assembly waits.
   * @param inboxItemId - inbox item the owner decides.
   */
  constructor(readonly id: RequisitionId, readonly inboxItemId: string) {
    super(`Assembly of requisition '${id}' waits for the owner to decide inbox item '${inboxItemId}'.`)
  }
}

/** The provisioning approval cannot be used for this requisition. Nothing was provisioned. */
export class ProvisioningApprovalInvalid extends WorkforceError {
  readonly code = 'provisioning-approval-invalid'

  /**
   * @param id - requisition being assembled.
   * @param reason - why the approval does not apply.
   */
  constructor(readonly id: RequisitionId, readonly reason: string) {
    super(`Provisioning approval for requisition '${id}' is unusable: ${reason}.`)
  }
}

/** Steps of assembly after the approval, in execution order. */
export const ASSEMBLY_STEPS = ['role', 'persona-page', 'resident', 'credential-grants', 'assignment', 'budget-account'] as const

/** One step of assembly. The union is closed; end a switch with `assertNever`. */
export type AssemblyStep = (typeof ASSEMBLY_STEPS)[number]

/** A step of assembly failed. Finished steps stay; repeat `assemble` to resume at this step. */
export class AssemblyStepFailed extends WorkforceError {
  readonly code = 'assembly-step-failed'

  /**
   * @param id - requisition being assembled.
   * @param step - the step that failed.
   * @param options - carries the underlying failure as `cause`.
   */
  constructor(readonly id: RequisitionId, readonly step: AssemblyStep, options: ErrorOptions) {
    super(
      `Assembly of requisition '${id}' failed at step '${step}': ${
        options.cause instanceof Error ? options.cause.message : String(options.cause)}.`,
      options,
    )
  }
}

/** Reassembly has no restoration delegate, or the offboarding provider is not installed. */
export class ReassemblyUnavailable extends WorkforceError {
  readonly code = 'reassembly-unavailable'

  constructor() {
    super('Reassembly is unavailable because no offboarding restoration delegate is installed.')
  }
}
