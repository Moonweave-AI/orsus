/** Content-free terminal diagnostic for one evaluation bridge request. */

import { EmbeddedMemoryError, type EmbeddedMemoryErrorCode } from '@moonweaveai/orsus-experimental-memory-embedded'
import { ModelGatewayError } from '@moonweaveai/orsus-experimental-memory-models'
import { MemoryPgError } from '@moonweaveai/orsus-experimental-memory-pg'
import { FactReconciliationError, MemoryPipelineError } from '@moonweaveai/orsus-experimental-memory-pipeline'

const PHASES = new Set([
  'setup', 'raw_index_and_retrieval', 'retain', 'maintenance', 'reflect', 'retrieval',
])

const RECONCILIATION_REASONS = new Set(Object.keys({
  missing_decisions: true,
  invalid_candidate: true,
  unknown_candidate: true,
  missing_candidate: true,
  invalid_operation: true,
  invalid_target: true,
  missing_additional_targets: true,
  invalid_additional_targets: true,
  invalid_additional_target: true,
  invalid_change_kind: true,
  invalid_writer_target: true,
  unmatched_state_change: true,
  missing_target_record: true,
  input_budget: true,
  truncated_output: true,
  invalid_response_syntax: true,
  invalid_response_schema: true,
  duplicate_mutation: true,
  missing_state_predecessor: true,
  state_change_precedes_target: true,
  invalid_validity_interval: true,
} satisfies Record<FactReconciliationError['reason'], true>))

const RECONCILIATION_PATHS = new Set(Object.keys({
  '$': true,
  '$/decisions': true,
  '$/decisions/*': true,
  '$/decisions/*/op': true,
  '$/decisions/*/target': true,
  '$/decisions/*/target/ref': true,
  '$/operations/*/target_ref': true,
  '$/operations/*/valid_until': true,
  '$/decisions/*/change_kind': true,
  '$/decisions/*/additional_invalidate_refs': true,
  '$/decisions/*/additional_invalidate_refs/*': true,
} satisfies Record<NonNullable<FactReconciliationError['path']>, true>))

const PIPELINE_CODES = new Set([
  'INVALID_REQUEST', 'VALIDATION_FAILED', 'UNKNOWN_CONFIG_KEY', 'UNAUTHENTICATED', 'FORBIDDEN_SCOPE',
  'TENANT_MISMATCH', 'VERIFIER_ROLE_REQUIRED', 'NOT_FOUND', 'IDEMPOTENCY_CONTENT_CONFLICT', 'VERSION_CONFLICT',
  'SLOT_CONFLICT', 'LEASE_EXPIRED', 'SOURCE_REVOKED', 'CAUSAL_LEAKAGE', 'RATE_LIMITED',
  'DEPENDENCY_UNAVAILABLE', 'LLM_NOT_CONFIGURED', 'DEADLINE_EXCEEDED', 'NEGATIVE_ACTIVATION_BASE',
  'HIGH_CARDINALITY_LABEL', 'INTERNAL_INVARIANT',
])

const MODEL_CODES = new Set([
  'AUTH_ERROR', 'RATE_LIMITED', 'TIMEOUT', 'NETWORK_ERROR', 'HTTP_ERROR', 'BUDGET_EXCEEDED', 'VALIDATION_FAILED',
  'TRUNCATED_OUTPUT', 'OUTPUT_INCOMPLETE', 'EMBEDDING_INVARIANT_FAILED', 'EMBEDDING_SPACE_MISMATCH',
  'CONFIGURATION_ERROR', 'UNSUPPORTED_OPERATION', 'MEMORY_BUDGET_EXCEEDED',
])

const EMBEDDED_STORAGE_CODES = {
  IDEMPOTENCY_CONTENT_CONFLICT: true,
  SOURCE_REVOKED: true,
  SLOT_CONFLICT: true,
  VERSION_CONFLICT: true,
  STALE_LEASE: true,
  EMBEDDING_SPACE_ERROR: true,
  READ_BARRIER_ACTIVE: true,
  VALIDATION_FAILED: true,
  FORBIDDEN: true,
  NOT_FOUND: true,
} satisfies Record<EmbeddedMemoryErrorCode, true>

const STORAGE_CODES = new Set([
  ...Object.keys(EMBEDDED_STORAGE_CODES), 'VALIDATION_ERROR', 'CONFLICT', 'DELETION_EPOCH_CONFLICT',
])

const VALIDATION_LAYERS = new Set(['syntax', 'schema', 'business', 'evidence'])

export interface EvalFailure {
  readonly phase: string
  readonly category: 'reconciliation' | 'pipeline' | 'model' | 'storage' | 'job'
  readonly reason: string
  readonly schema_path?: string
  readonly validation_layer?: string
}

function allowed(value: unknown, choices: ReadonlySet<string>): string | undefined {
  return typeof value === 'string' && choices.has(value) ? value : undefined
}

/**
 * Reduce an error to enumerated labels and static schema paths.
 * @param phase - bridge stage in progress at failure.
 * @param category - error family determined by the caller's typed error check.
 * @param reason - candidate structural reason or code.
 * @param path - candidate wildcard schema path for a reconciliation failure.
 * @param layer - candidate model output validation layer.
 * @returns a diagnostic safe to persist and send to the runner.
 */
export function evalFailure(
  phase: string,
  category: EvalFailure['category'],
  reason?: unknown,
  path?: unknown,
  layer?: unknown,
): EvalFailure {
  const safePhase = allowed(phase, PHASES) ?? 'setup'
  if (category === 'reconciliation') {
    const safeReason = allowed(reason, RECONCILIATION_REASONS)
    if (safeReason !== undefined) {
      return { phase: safePhase, category, reason: safeReason, schema_path: allowed(path, RECONCILIATION_PATHS) ?? '$' }
    }
  } else if (category === 'storage') {
    const safeReason = allowed(reason, STORAGE_CODES)
    if (safeReason !== undefined) return { phase: safePhase, category, reason: safeReason }
  } else if (category === 'pipeline' || category === 'model') {
    const safeReason = allowed(reason, category === 'pipeline' ? PIPELINE_CODES : MODEL_CODES)
    const safeLayer = allowed(layer, VALIDATION_LAYERS)
    if (safeReason !== undefined) {
      return {
        phase: safePhase, category, reason: safeReason,
        ...(safeLayer === undefined ? {} : { validation_layer: safeLayer, schema_path: '$' }),
      }
    }
  }
  return { phase: safePhase, category: 'job', reason: 'unexpected_failure' }
}

/**
 * Classify known runtime errors without preserving their messages, causes, or storage identifiers.
 * @param error - Error caught by the evaluation bridge.
 * @param phase - Bridge stage in progress at failure.
 * @returns An allowlisted terminal diagnostic.
 */
export function classifyEvalFailure(error: unknown, phase: string): EvalFailure {
  if (error instanceof FactReconciliationError) {
    return evalFailure(phase, 'reconciliation', error.reason, error.path)
  }
  if (error instanceof MemoryPipelineError) {
    return evalFailure(phase, 'pipeline', error.code, undefined, error.details?.['failed_layer'])
  }
  if (error instanceof ModelGatewayError) {
    return evalFailure(phase, 'model', error.code, undefined, error.details?.['failedLayer'])
  }
  if (error instanceof EmbeddedMemoryError || error instanceof MemoryPgError) {
    return evalFailure(phase, 'storage', error.code)
  }
  return evalFailure(phase, 'job')
}

/** Carry only the redacted cluster outcome between the execution and HTTP handlers. */
export class EvalClusterFailure extends Error {
  /** The validated terminal diagnostic. */
  readonly diagnostic: EvalFailure

  /**
   * Wrap a previously redacted diagnostic.
   * @param diagnostic - fixed labels and an optional static schema path.
   */
  constructor(diagnostic: EvalFailure) {
    super('Evaluation cluster failed')
    this.diagnostic = diagnostic
  }
}
