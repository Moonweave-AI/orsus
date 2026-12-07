/**
 * Types for the OpenTofu / Terraform JSON plan reviewer and its evidence claim drafts.
 * @module @moonweaveai/cantilune-experimental-pack-systems/iac/types
 */

/** Severity of a finding produced by the IaC plan reviewer. */
export type IacFindingSeverity = 'critical' | 'high' | 'medium' | 'low'

/** Stable rule identifier of an IaC plan finding. */
export type IacRuleId =
  | 'iac/destructive-replace'
  | 'iac/resource-delete'
  | 'iac/wide-open-ingress'
  | 'iac/iam-wildcard'
  | 'iac/missing-encryption'
  | 'iac/missing-tags'

/** Single planned change action reported by OpenTofu / Terraform JSON plans. */
export type IacChangeAction = 'no-op' | 'create' | 'read' | 'update' | 'delete' | 'forget'

/** One structured finding from reviewing an IaC JSON plan. */
export interface IacPlanFinding {
  /** Deterministic identifier of this finding within the reviewed plan. */
  readonly id: string
  /** Rule that produced the finding. */
  readonly rule: IacRuleId
  /** Severity of the finding. */
  readonly severity: IacFindingSeverity
  /** Resource address in the plan (for example `module.net.aws_security_group.web`). */
  readonly address: string
  /** Provider resource type (for example `aws_security_group`). */
  readonly resourceType: string
  /** Planned change actions on the resource. */
  readonly actions: readonly IacChangeAction[]
  /** One-sentence summary of the risk. */
  readonly summary: string
  /** Concrete details extracted from the plan attributes. */
  readonly detail: string
  /** Actionable remediation guidance. */
  readonly remediation: string
}

/** Evidence claim draft derived from an IaC finding, ready for `ctx.evidence.addClaim`. */
export interface IacEvidenceClaimDraft {
  /** Concise falsifiable claim text citing the resource address, rule, and finding. */
  readonly text: string
  /** Claim kind compatible with `ctx.evidence`. */
  readonly kind: 'fact'
  /** Confidence in `[0, 1]`. */
  readonly confidence: number
  /** Verifier label attributing the claim to the IaC plan reviewer. */
  readonly verifier: 'pack-systems/iac-plan-reviewer'
  /** Rule that generated this claim. */
  readonly rule: IacRuleId
  /** Resource address referenced by the claim. */
  readonly address: string
  /** Severity of the underlying finding. */
  readonly severity: IacFindingSeverity
  /** Lowercase hex SHA-256 of the analyzed plan JSON text. */
  readonly sourceHash: string
}

/** Aggregate counts and pass/fail verdict for one IaC plan review. */
export interface IacPlanSummary {
  /** Number of resource changes inspected. */
  readonly totalChanges: number
  /** Resources planned for creation only. */
  readonly creates: number
  /** Resources planned for in-place update. */
  readonly updates: number
  /** Resources planned for destruction only. */
  readonly deletes: number
  /** Resources planned for replacement (`delete` + `create`). */
  readonly replaces: number
  /** Count of `critical` findings. */
  readonly critical: number
  /** Count of `high` findings. */
  readonly high: number
  /** Count of `medium` findings. */
  readonly medium: number
  /** Count of `low` findings. */
  readonly low: number
  /** True when zero `critical` and zero `high` findings were found. */
  readonly passed: boolean
}

/** Complete structured result of {@link reviewIacPlan}. */
export interface IacPlanReviewResult {
  /** Plan JSON format version declared by OpenTofu / Terraform, when present. */
  readonly formatVersion?: string | undefined
  /** OpenTofu / Terraform CLI version declared by the plan, when present. */
  readonly terraformVersion?: string | undefined
  /** Lowercase hex SHA-256 of the raw JSON plan text. */
  readonly planHash: string
  /** Counts and pass/fail verdict. */
  readonly summary: IacPlanSummary
  /** Findings ordered from highest severity to lowest, capped by `maxFindings`. */
  readonly findings: readonly IacPlanFinding[]
  /** True when more findings existed than `maxFindings`. */
  readonly truncated: boolean
  /** Evidence claim drafts corresponding to the returned findings. */
  readonly evidenceClaims: readonly IacEvidenceClaimDraft[]
}
