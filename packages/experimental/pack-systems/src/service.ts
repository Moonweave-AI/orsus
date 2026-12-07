/**
 * Core service provided by the systems pack (`ctx.systemsPack`): coordinates IaC plan review, OpenTelemetry trace
 * incident analysis, autonomy safety classification, role/duty templates, and optional evidence ledger recording.
 * @module @moonweaveai/cantilune-experimental-pack-systems/service
 */

import { brandString } from '@moonweaveai/cantilune-brand'
import type { ActionClassification, ClassifierCall } from '@moonweaveai/cantilune-experimental-autonomy'
import type { ClaimId, ContentHash, EvidenceActor, EvidenceActorId, EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { ResolvedConfig } from './config.ts'
import { reviewIacPlan } from './iac/analyzer.ts'
import type { IacEvidenceClaimDraft, IacPlanReviewResult } from './iac/types.ts'
import { classifySystemsCall } from './safety/classifier.ts'
import {
  SYSTEMS_DUTY_TEMPLATES,
  SYSTEMS_ROLE_TEMPLATES,
  type SystemsDutyTemplate,
  type SystemsRoleTemplate,
} from './templates/roles.ts'
import { analyzeTraces } from './traces/analyzer.ts'
import type { TraceEvidenceClaimDraft, TraceIncidentResult } from './traces/types.ts'

/** Request to record finding claim drafts into a mounted `ctx.evidence` ledger. */
export interface RecordEvidenceRequest {
  /** Mounted `ctx.evidence` service. */
  readonly evidence: EvidenceService
  /** Claim drafts emitted by {@link reviewIacPlan} or {@link analyzeTraces}. */
  readonly claims: readonly (IacEvidenceClaimDraft | TraceEvidenceClaimDraft)[]
  /** Agent-relative or workspace-relative locator describing the analyzed artifact (for example `/workspace/tfplan.json`). */
  readonly sourceLocator: string
  /** Lowercase hex SHA-256 of the analyzed artifact content. */
  readonly sourceHash: string
  /** Producing Session id. */
  readonly session: SessionId
  /** Sequence number of the producing event in the Session log. */
  readonly seq: number
  /** Principal recording the evidence; defaults to `{ kind: 'session', id: session }`. */
  readonly actor?: EvidenceActor | undefined
}

/** Public service exposed as `ctx.systemsPack`. */
export interface SystemsPackService {
  /** Resolved configuration governing analyzers and classifiers. */
  readonly config: ResolvedConfig
  /**
   * Parse and review an OpenTofu / Terraform JSON execution plan.
   * @param planJson - raw JSON text of `tofu show -json` / `terraform show -json`.
   * @returns structured findings, summary counts, pass/fail verdict, and evidence claim drafts.
   */
  reviewIacPlan(planJson: string): IacPlanReviewResult
  /**
   * Parse and analyze an OpenTelemetry OTLP JSON trace export.
   * @param traceJson - raw OTLP JSON text.
   * @returns latency anomalies, error cascades, retry storms, root causes, findings, and evidence claim drafts.
   */
  analyzeTraces(traceJson: string): TraceIncidentResult
  /**
   * Classify a tool or shell invocation for `ctx.autonomy`.
   * @param call - tool name and parsed model arguments.
   * @returns `deploy`, `publish`, `read`, `write-domain`, or `undefined` to defer.
   */
  classifyCall(call: Pick<ClassifierCall, 'toolName' | 'input'>): ActionClassification | undefined
  /**
   * Record IaC or trace finding claim drafts into a mounted `ctx.evidence` ledger linked to the analyzed artifact source.
   * @param request - evidence service, claim drafts, artifact locator and hash, and Session metadata.
   * @returns ids of the recorded claims in input order.
   */
  recordEvidence(request: RecordEvidenceRequest): Promise<readonly ClaimId[]>
  /**
   * Return the built-in systems role templates.
   * @returns immutable list of role templates.
   */
  roleTemplates(): readonly SystemsRoleTemplate[]
  /**
   * Return the built-in systems duty templates.
   * @returns immutable list of duty templates.
   */
  dutyTemplates(): readonly SystemsDutyTemplate[]
}

/** Default implementation of {@link SystemsPackService}. */
export class SystemsPackServiceImpl implements SystemsPackService {
  /**
   * @param config - validated and resolved systems-pack configuration.
   */
  constructor(readonly config: ResolvedConfig) {}

  /**
   * Parse and review an OpenTofu / Terraform JSON execution plan.
   * @param planJson - raw JSON text of the plan.
   * @returns structured review findings and evidence claim drafts.
   */
  reviewIacPlan(planJson: string): IacPlanReviewResult {
    return reviewIacPlan(planJson, this.config)
  }

  /**
   * Parse and analyze an OpenTelemetry OTLP JSON trace export.
   * @param traceJson - raw OTLP JSON text.
   * @returns structured incident findings and evidence claim drafts.
   */
  analyzeTraces(traceJson: string): TraceIncidentResult {
    return analyzeTraces(traceJson, this.config)
  }

  /**
   * Classify a tool or shell invocation for `ctx.autonomy`.
   * @param call - tool name and parsed model arguments.
   * @returns an autonomy classification, or `undefined` to defer.
   */
  classifyCall(call: Pick<ClassifierCall, 'toolName' | 'input'>): ActionClassification | undefined {
    return classifySystemsCall(call, this.config)
  }

  /**
   * Record finding claim drafts into a mounted `ctx.evidence` ledger.
   * @param request - evidence service, claim drafts, source locator, hash, and Session metadata.
   * @returns recorded claim ids.
   */
  async recordEvidence(request: RecordEvidenceRequest): Promise<readonly ClaimId[]> {
    if (request.claims.length === 0) return []
    const actor: EvidenceActor = request.actor ?? {
      kind: 'session',
      id: brandString<EvidenceActorId>(request.session),
    }
    const source = await request.evidence.addSource({
      kind: 'file',
      locator: request.sourceLocator,
      contentHash: brandString<ContentHash>(request.sourceHash),
    })
    const ids: ClaimId[] = []
    for (const draft of request.claims) {
      const claim = await request.evidence.addClaim({
        text: draft.text,
        kind: draft.kind,
        status: 'supported',
        verifier: draft.verifier,
        confidence: draft.confidence,
        createdBy: actor,
        session: request.session,
        seq: request.seq,
        sources: [{ sourceId: source.id, relation: 'supports' }],
      })
      ids.push(claim.id)
    }
    return ids
  }

  /**
   * List built-in systems role templates.
   * @returns role templates shipped with this pack.
   */
  roleTemplates(): readonly SystemsRoleTemplate[] {
    return SYSTEMS_ROLE_TEMPLATES
  }

  /**
   * List built-in systems duty templates.
   * @returns duty templates shipped with this pack.
   */
  dutyTemplates(): readonly SystemsDutyTemplate[] {
    return SYSTEMS_DUTY_TEMPLATES
  }
}
