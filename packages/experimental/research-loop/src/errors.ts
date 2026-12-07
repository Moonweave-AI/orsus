/**
 * Typed structured errors of `@moonweaveai/cantilune-experimental-research-loop`, including `CUTOFF_VIOLATION`.
 * @module @moonweaveai/cantilune-experimental-research-loop/errors
 */

import type { ClaimId } from '@moonweaveai/cantilune-experimental-evidence'
import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { CampaignId, CampaignNodeId, CheckpointId, PathFingerprint } from './ids.ts'

/**
 * Machine-readable failure codes thrown by `ctx.researchLoop`, cutoff hooks, manuscript pipeline,
 * release packaging, and the `campaign` tool.
 */
export type ResearchLoopErrorCode =
  | 'RESEARCH_LOOP_CONFIG_INVALID'
  | 'RESEARCH_LOOP_INPUT_INVALID'
  | 'RESEARCH_LOOP_CLOSED'
  | 'RESEARCH_LOOP_CAMPAIGN_NOT_FOUND'
  | 'RESEARCH_LOOP_NODE_NOT_FOUND'
  | 'RESEARCH_LOOP_CHECKPOINT_NOT_FOUND'
  | 'RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED'
  | 'RESEARCH_LOOP_INVALID_TRANSITION'
  | 'RESEARCH_LOOP_EXCLUDED_PATH'
  | 'RESEARCH_LOOP_EXPERIMENT_KINDS_MISSING'
  | 'RESEARCH_LOOP_LIMIT_EXCEEDED'
  | 'RESEARCH_LOOP_TOOL_NO_AGENT'
  | 'RESEARCH_LOOP_CLAIM_UNVERIFIED'
  | 'RESEARCH_LOOP_CLAIM_RETRACTED'
  | 'RESEARCH_LOOP_MANUSCRIPT_ERROR'
  | 'RESEARCH_LOOP_PACKAGE_DIRTY'
  | 'RESEARCH_LOOP_PACKAGE_COMPILE_FAILED'
  | 'RESEARCH_LOOP_REPRO_INCOMPLETE'
  | 'RESEARCH_LOOP_RO_CRATE_INVALID'
  | 'RESEARCH_LOOP_PUBLISH_UNAPPROVED'
  | 'RESEARCH_LOOP_CREDENTIAL_DENIED'
  | 'RESEARCH_LOOP_UPLOAD_TARGET_DISALLOWED'
  | 'CUTOFF_VIOLATION'

/** Optional structured details carried by {@link ResearchLoopError}. */
export interface ResearchLoopErrorDetails {
  /** Related campaign id, when known. */
  readonly campaignId?: CampaignId | undefined
  /** Related node id, when known. */
  readonly nodeId?: CampaignNodeId | undefined
  /** Related checkpoint id, when known. */
  readonly checkpointId?: CheckpointId | undefined
  /** Related evidence claim id, when known. */
  readonly claimId?: ClaimId | undefined
  /** Excluded path fingerprint that caused rejection. */
  readonly pathKey?: PathFingerprint | undefined
  /** Active `YYYY-MM-DD` cutoff when a point-in-time violation occurred. */
  readonly cutoff?: string | undefined
  /** Violating date or URL reported by a cutoff check. */
  readonly offendingSource?: string | undefined
  /** Tool name that triggered a cutoff refusal. */
  readonly toolName?: string | undefined
  /** Release upload target associated with a publish or credential error. */
  readonly target?: string | undefined
  /** Credential reference or key associated with a credential refusal (never the secret value). */
  readonly credentialId?: string | undefined
  /** Underlying error cause. */
  readonly cause?: unknown
}

/** Structured error raised by the research-loop service, cutoff hooks, manuscript pipeline, release packaging, and `campaign` tool. */
export class ResearchLoopError extends HarnessError {
  /** Related campaign id, when known. */
  readonly campaignId?: CampaignId | undefined
  /** Related node id, when known. */
  readonly nodeId?: CampaignNodeId | undefined
  /** Related checkpoint id, when known. */
  readonly checkpointId?: CheckpointId | undefined
  /** Related evidence claim id, when known. */
  readonly claimId?: ClaimId | undefined
  /** Excluded path fingerprint that caused rejection. */
  readonly pathKey?: PathFingerprint | undefined
  /** Active `YYYY-MM-DD` cutoff when a point-in-time violation occurred. */
  readonly cutoff?: string | undefined
  /** Violating date or URL reported by a cutoff check. */
  readonly offendingSource?: string | undefined
  /** Tool name that triggered a cutoff refusal. */
  readonly toolName?: string | undefined
  /** Release upload target associated with a publish or credential error. */
  readonly target?: string | undefined
  /** Credential reference or key associated with a credential refusal (never the secret value). */
  readonly credentialId?: string | undefined

  /**
   * @param message - actionable human-readable failure message.
   * @param code - stable machine-readable code.
   * @param details - optional structured identifiers and cause.
   */
  constructor(message: string, code: ResearchLoopErrorCode, details: ResearchLoopErrorDetails = {}) {
    super(message, code, { cause: details.cause })
    this.name = 'ResearchLoopError'
    this.campaignId = details.campaignId
    this.nodeId = details.nodeId
    this.checkpointId = details.checkpointId
    this.claimId = details.claimId
    this.pathKey = details.pathKey
    this.cutoff = details.cutoff
    this.offendingSource = details.offendingSource
    this.toolName = details.toolName
    this.target = details.target
    this.credentialId = details.credentialId
  }
}
