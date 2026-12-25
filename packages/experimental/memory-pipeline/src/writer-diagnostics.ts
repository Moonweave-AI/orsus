/** Redacted Writer field paths and error categories shared by Retain and diagnostic consumers. */

import type { MemoryTelemetry } from './telemetry.ts'

/** Span emitted after parsing a Writer response rejects one or more fields. */
export const WRITER_REJECTED_TRACE = 'memory.retain.writer_rejected'

const fields = [
  '$', '$/claims', '$/blocked', '$/claims/*', '$/claims/*/anchor', '$/claims/*/support', '$/claims/*/support/*',
  '$/claims/*/subject', '$/claims/*/subject/kind', '$/claims/*/subject/ref', '$/claims/*/subject/name',
  '$/claims/*/predicate', '$/claims/*/kind', '$/claims/*/value', '$/claims/*/memory_kind', '$/claims/*/polarity',
  '$/claims/*/epistemic_kind', '$/claims/*/qualifiers', '$/claims/*/qualifiers/*', '$/claims/*/qualifiers/*/name',
  '$/claims/*/qualifiers/*/value', '$/claims/*/mandatory_constraint', '$/claims/*/time', '$/claims/*/time/kind',
  '$/claims/*/time/from', '$/claims/*/time/until', '$/claims/*/exclusive_at', '$/claims/*/transition',
  '$/claims/*/transition/kind', '$/claims/*/transition/witness', '$/claims/*/transition/successor',
  '$/claims/*/transition/previous_value', '$/claims/*/transition/previous_at',
  '$/claims/*/transition/replaces_claim_index', '$/blocked/*', '$/blocked/*/anchor', '$/blocked/*/reason',
  '$/episodes', '$/episodes/*', '$/episodes/*/narrative_text', '$/episodes/*/valid_from', '$/episodes/*/valid_to',
  '$/episodes/*/unit_indices', '$/assertions', '$/assertions/*', '$/assertions/*/statement',
  '$/assertions/*/valid_from', '$/assertions/*/valid_to', '$/assertions/*/relations', '$/assertions/*/unit_indices',
  '$/decisions', '$/decisions/*', '$/decisions/*/op', '$/decisions/*/target_fact_ids', '$/decisions/*/effective_at',
] as const

const reasons = ['invalid_envelope', 'invalid_operation', 'citation_mismatch', 'invalid_validity_interval', 'invalid_blocked_anchor'] as const
const permittedFields: ReadonlySet<string> = new Set(fields)
const permittedReasons: ReadonlySet<string> = new Set(reasons)

/** Schema field path with array positions redacted. */
export type WriterField = (typeof fields)[number]

/** Why the Writer output could not be admitted at that field. */
export type RetainWriterIssue = (typeof reasons)[number]

/** One rejection in a single response. Row ordinals refer only to the current claims or blocked array. */
export interface WriterDiagnostic {
  readonly reason: RetainWriterIssue
  readonly path: WriterField
  readonly row?: number
}

function isWriterField(value: string): value is WriterField {
  return permittedFields.has(value)
}

/**
 * Normalize a provider or runtime field path to a known Writer schema path with no source values.
 * @param value - JSON pointer emitted by structured-output or evidence validation.
 * @returns Normalized schema field, or undefined for an unrecognized path.
 */
export function writerDiagnosticPath(value: unknown): WriterField | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.replace(/\/[0-9]+(?=\/|$)/gu, '/*')
  return isWriterField(normalized) ? normalized : undefined
}

/**
 * Validate one row before exporting an existing Writer trace. Extra keys are rejected.
 * @param value - Parsed trace entry.
 * @returns Whether it contains only a recognized reason, canonical field path and optional nonnegative row ordinal.
 */
export function isWriterDiagnostic(value: unknown): value is WriterDiagnostic {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && 'reason' in value && typeof value.reason === 'string' && permittedReasons.has(value.reason)
    && 'path' in value && typeof value.path === 'string' && isWriterField(value.path)
    && (!('row' in value) || typeof value.row === 'number' && Number.isSafeInteger(value.row) && value.row >= 0)
    && Object.keys(value).every(key => key === 'reason' || key === 'path' || key === 'row')
}

/**
 * Record the rejected fields of one Writer response as a detached span.
 * @param telemetry - span sink.
 * @param diagnostics - rejections of the response; an empty list records nothing.
 */
export function traceWriterRejections(telemetry: MemoryTelemetry, diagnostics: readonly WriterDiagnostic[]): void {
  if (diagnostics.length === 0) return
  telemetry.trace(WRITER_REJECTED_TRACE, {
    count: diagnostics.length,
    paths: diagnostics.map(d => d.path).join(','),
  }, () => Promise.resolve()).catch(() => {
    // Telemetry span failure must never fail the Writer stage.
  })
}
