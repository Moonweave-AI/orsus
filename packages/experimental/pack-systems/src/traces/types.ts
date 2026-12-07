/**
 * Types for the OpenTelemetry OTLP JSON trace incident analyzer and its evidence claim drafts.
 * @module @moonweaveai/cantilune-experimental-pack-systems/traces/types
 */

/** Severity of a trace incident finding. */
export type TraceFindingSeverity = 'critical' | 'high' | 'medium' | 'low'

/** Stable rule identifier of a trace incident finding. */
export type TraceRuleId =
  | 'trace/latency-anomaly'
  | 'trace/error-cascade'
  | 'trace/retry-storm'
  | 'trace/root-cause-error'

/** Normalized OpenTelemetry span status. */
export type NormalizedSpanStatus = 'OK' | 'ERROR' | 'UNSET'

/** Normalized representation of one OTLP span. */
export interface NormalizedSpan {
  /** Trace identifier. */
  readonly traceId: string
  /** Span identifier. */
  readonly spanId: string
  /** Parent span identifier when this span is not a trace root. */
  readonly parentSpanId?: string | undefined
  /** Logical service name extracted from resource attributes (`service.name`). */
  readonly service: string
  /** Span operation name. */
  readonly name: string
  /** Start timestamp in milliseconds since Unix epoch. */
  readonly startMs: number
  /** End timestamp in milliseconds since Unix epoch. */
  readonly endMs: number
  /** Total span duration in milliseconds (`endMs - startMs`). */
  readonly durationMs: number
  /** Self execution duration in milliseconds excluding direct child overlap. */
  readonly selfTimeMs: number
  /** Normalized span status. */
  readonly status: NormalizedSpanStatus
  /** Error or status message when present. */
  readonly statusMessage?: string | undefined
  /** Selected flattened scalar attributes useful for diagnostics. */
  readonly attributes: Readonly<Record<string, string | number | boolean>>
}

/** One detected latency anomaly. */
export interface LatencyAnomaly {
  /** Trace containing the slow span. */
  readonly traceId: string
  /** Slow span identifier. */
  readonly spanId: string
  /** Owning service name. */
  readonly service: string
  /** Operation name. */
  readonly operation: string
  /** Observed total span duration in milliseconds. */
  readonly durationMs: number
  /** Observed self execution time in milliseconds. */
  readonly selfTimeMs: number
  /** Per-operation median duration in milliseconds when at least 3 samples exist; otherwise undefined. */
  readonly baselineMedianMs?: number | undefined
  /** Ratio `durationMs / baselineMedianMs` when a baseline exists. */
  readonly ratio?: number | undefined
  /** Threshold in milliseconds that this span exceeded. */
  readonly thresholdMs: number
}

/** One detected error cascade propagating from a failing leaf span up to ancestor spans. */
export interface ErrorCascade {
  /** Trace identifier. */
  readonly traceId: string
  /** Failing root-cause leaf span identifier. */
  readonly rootCauseSpanId: string
  /** Service owning the root-cause leaf span. */
  readonly rootCauseService: string
  /** Operation name of the root-cause leaf span. */
  readonly rootCauseOperation: string
  /** Top-most failing ancestor span identifier reached by the cascade. */
  readonly topSpanId: string
  /** Number of failing spans along the cascade path (inclusive). */
  readonly depth: number
  /** Ordered propagation chain from the top-most failing ancestor down to the root-cause leaf. */
  readonly propagationPath: readonly string[]
  /** Error message recorded on the root-cause span, when available. */
  readonly errorMessage?: string | undefined
}

/** One detected retry storm against a target `(service, operation)`. */
export interface RetryStorm {
  /** Trace identifier. */
  readonly traceId: string
  /** Parent span identifier issuing the retries, or `'trace-root'` when top-level. */
  readonly parentSpanId: string
  /** Target service receiving repeated calls. */
  readonly targetService: string
  /** Target operation receiving repeated calls. */
  readonly targetOperation: string
  /** Number of repeated calls in the storm window. */
  readonly attemptCount: number
  /** Number of attempts in the window that ended with `ERROR`. */
  readonly errorCount: number
  /** Elapsed time in milliseconds between the first and last attempt start in the storm window. */
  readonly windowMs: number
  /** Span ids belonging to the detected retry storm. */
  readonly spanIds: readonly string[]
}

/** Root-cause failing leaf span identified across the trace export. */
export interface RootCauseSpan {
  /** Trace identifier. */
  readonly traceId: string
  /** Failing leaf span identifier. */
  readonly spanId: string
  /** Service owning the failing leaf span. */
  readonly service: string
  /** Operation name of the failing leaf span. */
  readonly operation: string
  /** Duration in milliseconds of the failing span. */
  readonly durationMs: number
  /** Number of ancestor error spans affected by this leaf failure. */
  readonly blastRadius: number
  /** Diagnostic error message extracted from status or exception attributes. */
  readonly errorMessage?: string | undefined
}

/** One structured incident finding produced by the trace analyzer. */
export interface TraceIncidentFinding {
  /** Deterministic identifier of this finding. */
  readonly id: string
  /** Rule that produced the finding. */
  readonly rule: TraceRuleId
  /** Severity of the finding. */
  readonly severity: TraceFindingSeverity
  /** Trace identifier. */
  readonly traceId: string
  /** Primary span identifier associated with the finding. */
  readonly spanId: string
  /** Owning or target service name. */
  readonly service: string
  /** Operation name. */
  readonly operation: string
  /** Concise summary of the incident signal. */
  readonly summary: string
  /** Detailed timing, count, or propagation context. */
  readonly detail: string
}

/** Evidence claim draft derived from a trace incident finding, ready for `ctx.evidence.addClaim`. */
export interface TraceEvidenceClaimDraft {
  /** Concise falsifiable claim text citing trace id, span id, and observation. */
  readonly text: string
  /** Claim kind compatible with `ctx.evidence`. */
  readonly kind: 'fact'
  /** Confidence in `[0, 1]`. */
  readonly confidence: number
  /** Verifier label attributing the claim to the trace analyzer. */
  readonly verifier: 'pack-systems/trace-incident-analyzer'
  /** Rule that generated this claim. */
  readonly rule: TraceRuleId
  /** Trace identifier cited by the claim. */
  readonly traceId: string
  /** Span identifier cited by the claim. */
  readonly spanId: string
  /** Severity of the underlying finding. */
  readonly severity: TraceFindingSeverity
  /** Lowercase hex SHA-256 of the analyzed OTLP JSON export. */
  readonly sourceHash: string
}

/** Complete structured result of {@link analyzeTraces}. */
export interface TraceIncidentResult {
  /** Lowercase hex SHA-256 of the raw OTLP JSON text. */
  readonly traceHash: string
  /** Total spans parsed. */
  readonly spanCount: number
  /** Distinct trace ids parsed. */
  readonly traceCount: number
  /** Spans whose status resolved to `ERROR`. */
  readonly errorSpanCount: number
  /** Sorted distinct service names observed in the export. */
  readonly services: readonly string[]
  /** Detected latency anomalies. */
  readonly anomalies: readonly LatencyAnomaly[]
  /** Detected error cascades. */
  readonly cascades: readonly ErrorCascade[]
  /** Detected retry storms. */
  readonly retryStorms: readonly RetryStorm[]
  /** Root-cause failing leaf spans ranked by blast radius. */
  readonly rootCauses: readonly RootCauseSpan[]
  /** Unified incident findings ordered by severity, capped by `maxFindings`. */
  readonly findings: readonly TraceIncidentFinding[]
  /** True when more findings existed than `maxFindings`. */
  readonly truncated: boolean
  /** Evidence claim drafts corresponding to the returned findings. */
  readonly evidenceClaims: readonly TraceEvidenceClaimDraft[]
}
