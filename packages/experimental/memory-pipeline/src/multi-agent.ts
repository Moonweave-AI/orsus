/**
 * Multi-Agent Shared Memory Handoff, Slot-Lock Conflict Negotiation, Preference Precedence,
 * and Procedural Skill Contracts with Trusted-Verifier-Only Validation (Ch. 4.4.7, 10.3, 21).
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/multi-agent
 */

import { randomUUID } from 'node:crypto'
import { MemoryPipelineError } from './errors.ts'
import type { MemoryStoragePort } from './ports.ts'
import type {
  AgentHandoffArtifact,
  FactVersionRecord,
  PrincipalContext,
  ProceduralMemoryRecord,
  ProcedureValidationStatus,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  SourceRef,
} from './types.ts'
import { authorizeNamespace, computeSlotKey } from './utils.ts'

/** Deterministic preference priority order specified in Section 10.3. */
export const PREFERENCE_PRECEDENCE_ORDER = [
  'current_instruction',
  'project_constraint',
  'user_long_term',
  'inferred',
] as const

/**
 * Resolve conflicting preference candidates deterministically by Section 10.3 policy precedence
 * (`current_instruction > project_constraint > user_long_term > inferred`), never by arbitrary LWW.
 * @param candidates - competing preference entries carrying explicit precedence tier and timestamp.
 * @returns highest-precedence winning preference, or undefined if empty.
 */
export function resolvePreferencePrecedence<
  T extends { readonly priority: (typeof PREFERENCE_PRECEDENCE_ORDER)[number]; readonly recorded_at: string },
>(candidates: readonly T[]): T | undefined {
  if (candidates.length === 0) return undefined
  return [...candidates].sort((a, b) => {
    const rankDiff = PREFERENCE_PRECEDENCE_ORDER.indexOf(a.priority) - PREFERENCE_PRECEDENCE_ORDER.indexOf(b.priority)
    if (rankDiff !== 0) return rankDiff
    return b.recorded_at.localeCompare(a.recorded_at)
  })[0]
}

/**
 * Create a cross-agent handoff artifact preserving exact original source lineage so that when Agent B
 * consumes Agent A's conclusion derived from the same raw observation, the system NEVER double-counts
 * it as two independent evidence sources (Ch. 21.1).
 * @param principal - sending agent principal.
 * @param input - handoff fields and evidence refs.
 * @param nowIso - current UTC timestamp.
 * @returns validated {@link AgentHandoffArtifact} with deduplicated `original_source_ids`.
 */
export function createAgentHandoffArtifact(
  principal: PrincipalContext,
  input: {
    readonly task_id: string
    readonly artifact_id?: string | undefined
    readonly artifact_revision?: number | undefined
    readonly to_agent_id: string
    readonly namespace: QualifiedNamespace
    readonly conclusion: string
    readonly evidence_refs: readonly SourceRef[]
    readonly unresolved: readonly string[]
  },
  nowIso = new Date().toISOString(),
): AgentHandoffArtifact {
  const scope = authorizeNamespace(principal, input.namespace, 'write')
  if (input.evidence_refs.length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Cross-agent handoff artifact must carry at least one traceable evidence_ref',
    })
  }
  const originalSourceIds = [
    ...new Set(
      input.evidence_refs.map(ref => ref.original_source_id ?? ref.evidence_family_id ?? ref.observation_id),
    ),
  ].sort()

  return {
    task_id: input.task_id,
    artifact_id: input.artifact_id ?? `art_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
    artifact_revision: input.artifact_revision ?? 1,
    from_agent_id: principal.principal_id,
    to_agent_id: input.to_agent_id,
    conclusion: input.conclusion,
    evidence_refs: input.evidence_refs.map(ref => ({
      ...ref,
      original_source_id: ref.original_source_id ?? ref.evidence_family_id ?? ref.observation_id,
      evidence_family_id: ref.evidence_family_id ?? ref.original_source_id ?? ref.observation_id,
    })),
    original_source_ids: originalSourceIds,
    unresolved: [...input.unresolved],
    scope,
    produced_at: nowIso,
  }
}

/**
 * Check whether two cross-agent artifacts share the exact same underlying original source lineage (Ch. 21.1).
 * @param first - first agent handoff artifact.
 * @param second - second agent handoff artifact.
 * @returns true when both artifacts derive solely from overlapping original sources (not independent confirmation!).
 */
export function areHandoffSourcesDependent(
  first: Pick<AgentHandoffArtifact, 'original_source_ids'>,
  second: Pick<AgentHandoffArtifact, 'original_source_ids'>,
): boolean {
  const setA = new Set(first.original_source_ids)
  return second.original_source_ids.length > 0 && second.original_source_ids.every(id => setA.has(id))
}

/** Result of multi-agent slot-lock conflict negotiation (Ch. 21.2, fig-13). */
export interface SlotConflictNegotiationResult {
  readonly status: 'accepted' | 'conflict_renegotiate' | 'deferred'
  readonly slot_key: string
  readonly current_versions: readonly FactVersionRecord[]
  readonly reason: string
}

/**
 * Negotiate a multi-agent fact proposal against current versions of a single-value slot (Ch. 21.2, fig-13).
 * Rejects last-write-wins overwrites when another agent already committed a conflicting value since the
 * caller's read snapshot, returning fresh versions so the caller can revise or defer.
 * @param storage - storage port.
 * @param principal - proposing agent principal.
 * @param namespace - target shared namespace.
 * @param proposal - proposed knowledge action.
 * @param expectedExistingRevision - expected revision observed by proposing agent (0 when expecting empty slot).
 * @returns negotiation outcome with fresh versions on conflict.
 */
export async function negotiateMultiAgentSlotProposal(
  storage: MemoryStoragePort,
  principal: PrincipalContext,
  namespace: QualifiedNamespace,
  proposal: ProposedKnowledgeAction,
  expectedExistingRevision: number,
): Promise<SlotConflictNegotiationResult> {
  const scope = authorizeNamespace(principal, namespace, 'write')
  const slotKey = computeSlotKey(
    scope.tenant_id,
    scope.namespace,
    proposal.proposition.subject_id,
    proposal.proposition.predicate,
    proposal.proposition.qualifiers,
  )
  const current = await storage.listFacts({
    tenant_id: scope.tenant_id,
    namespaces: [scope.namespace],
    slot_key: slotKey,
    include_superseded: false,
    limit: 20,
  })
  const liveCurrent = current.filter(f => f.recorded_to === null && f.retention_status === 'active')

  if (proposal.proposition.cardinality === 'single') {
    if (expectedExistingRevision === 0 && liveCurrent.length > 0) {
      return {
        status: 'conflict_renegotiate',
        slot_key: slotKey,
        current_versions: liveCurrent,
        reason: 'Another agent committed a fact to this single-value slot; LWW overwrite rejected per Section 21.2',
      }
    }
    const maxRev = liveCurrent.reduce((m, f) => Math.max(m, f.revision), 0)
    if (expectedExistingRevision > 0 && maxRev !== expectedExistingRevision) {
      return {
        status: 'conflict_renegotiate',
        slot_key: slotKey,
        current_versions: liveCurrent,
        reason: `Expected slot revision ${expectedExistingRevision}, found ${maxRev}; re-evaluate against fresh snapshot`,
      }
    }
  }

  return {
    status: 'accepted',
    slot_key: slotKey,
    current_versions: liveCurrent,
    reason: 'Slot snapshot matches caller expectations',
  }
}

/** Input payload for creating a new procedural skill candidate (Ch. 21.3). */
export interface RegisterProcedureInput {
  readonly namespace: QualifiedNamespace
  readonly goal_type: string
  readonly preconditions: readonly string[]
  readonly environment_fingerprint: string
  readonly tool_contract: Readonly<Record<string, string>>
  readonly steps: readonly string[]
  readonly postconditions: readonly string[]
  readonly failure_signals: readonly string[]
  readonly recovery: readonly string[]
  readonly support_runs: readonly string[]
  readonly counterexamples?: readonly string[] | undefined
  readonly cost_estimate: {
    readonly estimated_tokens: number
    readonly estimated_ms: number
    readonly source: string
  }
  readonly policy_requirements: readonly string[]
  /** Untrusted callers CANNOT self-promote validation_status; any non-candidate value requires trusted verifier! */
  readonly requested_validation_status?: ProcedureValidationStatus | undefined
}

/**
 * Register a procedural skill contract (Ch. 4.4.7, 4.8, 21.3).
 * Enforces that non-`candidate` `validation_status` (`sandbox_validated`, `in_use`, `deprecated`) can ONLY
 * be written by an authenticated trusted verifier principal (`principal.is_trusted_verifier === true`)!
 * @param storage - storage port.
 * @param principal - authenticated principal.
 * @param input - procedural skill contract fields.
 * @param nowIso - current UTC timestamp.
 * @returns persisted {@link ProceduralMemoryRecord}.
 */
export async function registerProceduralSkill(
  storage: MemoryStoragePort,
  principal: PrincipalContext,
  input: RegisterProcedureInput,
  nowIso = new Date().toISOString(),
): Promise<ProceduralMemoryRecord> {
  const scope = authorizeNamespace(principal, input.namespace, 'write')
  const requestedStatus = input.requested_validation_status ?? 'candidate'

  if (requestedStatus !== 'candidate' && principal.is_trusted_verifier !== true) {
    throw new MemoryPipelineError({
      code: 'VERIFIER_ROLE_REQUIRED',
      message: `Only an authenticated trusted verifier may set procedure validation_status="${requestedStatus}"`,
      details: { requested_status: requestedStatus, actor_type: principal.actor_type },
    })
  }
  if (input.steps.length === 0 || input.postconditions.length === 0 || input.support_runs.length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Procedural skill contract requires non-empty steps, postconditions, and support_runs',
    })
  }

  const record: ProceduralMemoryRecord = {
    procedure_id: `proc_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
    revision: 1,
    tenant_id: scope.tenant_id,
    namespace: scope.namespace,
    goal_type: input.goal_type,
    preconditions: [...input.preconditions],
    environment_fingerprint: input.environment_fingerprint,
    tool_contract: { ...input.tool_contract },
    steps: [...input.steps],
    postconditions: [...input.postconditions],
    failure_signals: [...input.failure_signals],
    recovery: [...input.recovery],
    support_runs: [...input.support_runs],
    counterexamples: [...(input.counterexamples ?? [])],
    validation_status: requestedStatus,
    validated_by_principal_id: requestedStatus === 'candidate' ? null : principal.principal_id,
    cost_estimate: { ...input.cost_estimate },
    policy_requirements: [...input.policy_requirements],
    retention_status: 'active',
    created_at: nowIso,
    updated_at: nowIso,
  }
  await storage.saveProcedure(record)
  return record
}

/**
 * Promote or transition a procedure's `validation_status`; strictly restricted to trusted verifiers (Ch. 4.8, 21.3).
 * @param storage - storage port.
 * @param verifierPrincipal - authenticated trusted verifier principal.
 * @param procedure - existing procedure record.
 * @param nextStatus - target validation status.
 * @param nowIso - current UTC timestamp.
 * @returns updated revision of {@link ProceduralMemoryRecord}.
 */
export async function transitionProcedureValidationStatus(
  storage: MemoryStoragePort,
  verifierPrincipal: PrincipalContext,
  procedure: ProceduralMemoryRecord,
  nextStatus: ProcedureValidationStatus,
  nowIso = new Date().toISOString(),
): Promise<ProceduralMemoryRecord> {
  authorizeNamespace(verifierPrincipal, procedure.namespace, 'write')
  if (verifierPrincipal.is_trusted_verifier !== true || verifierPrincipal.actor_type !== 'verifier') {
    throw new MemoryPipelineError({
      code: 'VERIFIER_ROLE_REQUIRED',
      message: 'Procedure validation_status transitions are writable ONLY by an authenticated trusted verifier',
    })
  }
  const updated: ProceduralMemoryRecord = {
    ...procedure,
    revision: procedure.revision + 1,
    validation_status: nextStatus,
    validated_by_principal_id: verifierPrincipal.principal_id,
    updated_at: nowIso,
  }
  await storage.saveProcedure(updated)
  return updated
}

/**
 * Filter executable procedures by matching environment fingerprint, tool contract, and active preconditions FIRST
 * before allowing execution reuse (Ch. 4.4.7, 21.3). Unmatched procedures remain reference-only.
 * @param procedures - candidate procedures retrieved from storage.
 * @param currentEnv - current environment fingerprint, satisfied preconditions, and active tool versions.
 * @returns partition into `executable` (preconditions+env+validated satisfied) and `reference_only`.
 */
export function matchExecutableProcedures(
  procedures: readonly ProceduralMemoryRecord[],
  currentEnv: {
    readonly environment_fingerprint: string
    readonly satisfied_preconditions: ReadonlySet<string>
    readonly tool_versions: Readonly<Record<string, string>>
  },
): {
  readonly executable: readonly ProceduralMemoryRecord[]
  readonly reference_only: readonly { readonly procedure: ProceduralMemoryRecord; readonly unmet_reasons: readonly string[] }[]
} {
  const executable: ProceduralMemoryRecord[] = []
  const referenceOnly: { readonly procedure: ProceduralMemoryRecord; readonly unmet_reasons: readonly string[] }[] = []

  for (const proc of procedures) {
    const reasons: string[] = []
    if (proc.validation_status !== 'sandbox_validated' && proc.validation_status !== 'in_use') {
      reasons.push(`validation_status=${proc.validation_status}`)
    }
    if (proc.environment_fingerprint !== currentEnv.environment_fingerprint) {
      reasons.push(`environment_fingerprint_mismatch:${proc.environment_fingerprint}`)
    }
    for (const pre of proc.preconditions) {
      if (!currentEnv.satisfied_preconditions.has(pre)) {
        reasons.push(`unmet_precondition:${pre}`)
      }
    }
    for (const [tool, requiredVer] of Object.entries(proc.tool_contract)) {
      if (currentEnv.tool_versions[tool] !== requiredVer) {
        reasons.push(`tool_contract_mismatch:${tool}@${requiredVer}`)
      }
    }
    if (reasons.length === 0) executable.push(proc)
    else referenceOnly.push({ procedure: proc, unmet_reasons: reasons })
  }

  return { executable, reference_only: referenceOnly }
}
