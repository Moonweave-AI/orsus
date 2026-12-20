/**
 * OpenTelemetry-compatible tracing and cardinality-safe metrics registry for the memory pipeline.
 * Rejects high-cardinality labels (such as `user_id` or `memory_id`) on metrics per Section 22.3.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/telemetry
 */

import { randomUUID } from 'node:crypto'
import { MemoryPipelineError } from './errors.ts'
import { compareStringsDeterministic } from './utils.ts'

/** High-cardinality keys prohibited as metric labels (allowed only on trace spans and structured logs). */
export const FORBIDDEN_METRIC_LABELS: ReadonlySet<string> = new Set([
  'tenant_id',
  'user_id',
  'owner_id',
  'principal_id',
  'memory_id',
  'memory_version_id',
  'fact_id',
  'episode_id',
  'observation_id',
  'query_id',
  'request_id',
  'session_id',
  'job_id',
  'feedback_id',
  'review_id',
  'source_event_id',
])

/** Scalar attributes permitted on OpenTelemetry-compatible trace spans. */
export type SpanAttributes = Readonly<Record<string, string | number | boolean>>

/** Low-cardinality labels permitted on metrics. */
export type MetricLabels = Readonly<Record<string, string | number | boolean>>

/** Completed or in-flight trace span linking ingest/query/feedback stages. */
export interface TraceSpanRecord {
  readonly trace_id: string
  readonly span_id: string
  readonly parent_span_id: string | null
  readonly name: string
  readonly start_time_ms: number
  readonly end_time_ms: number | null
  readonly status: 'ok' | 'error'
  readonly error_code?: string | undefined
  readonly attributes: Readonly<Record<string, string | number | boolean>>
}

/** Recorded counter or histogram metric observation. */
export interface MetricObservation {
  readonly name: string
  readonly kind: 'counter' | 'histogram' | 'gauge'
  readonly value: number
  readonly labels: MetricLabels
  readonly recorded_at: string
}

/** Read-only snapshot of collected telemetry for health, diagnostics, and tests. */
export interface TelemetrySnapshot {
  readonly spans: readonly TraceSpanRecord[]
  readonly metrics: readonly MetricObservation[]
  readonly counters: Readonly<Record<string, number>>
}

/**
 * Validate metric label keys against Section 22.3 cardinality limits.
 * @param labels - candidate metric label map.
 * @throws {MemoryPipelineError} `HIGH_CARDINALITY_LABEL` if any forbidden high-cardinality key is present.
 */
export function assertLowCardinalityLabels(labels: MetricLabels): void {
  for (const key of Object.keys(labels)) {
    if (FORBIDDEN_METRIC_LABELS.has(key.toLowerCase())) {
      throw new MemoryPipelineError({
        code: 'HIGH_CARDINALITY_LABEL',
        message: `Metric label "${key}" is prohibited due to unbounded cardinality; attach it to a trace span instead`,
        details: { forbidden_label: key },
      })
    }
  }
}

const DEFAULT_MAX_RETAINED_TELEMETRY = 2000

/**
 * Scoped, instance-owned OpenTelemetry-compatible tracer and metric collector (zero module-level singletons).
 */
export class MemoryTelemetry {
  readonly #spans: TraceSpanRecord[] = []
  readonly #metrics: MetricObservation[] = []
  readonly #counters = new Map<string, number>()
  readonly #maxRetained: number
  readonly #now: () => number

  /**
   * Create a bounded in-memory telemetry collector compatible with OTel span/metric export.
   * @param options - optional clock override and retention cap.
   */
  constructor(options?: { readonly now?: () => number; readonly maxRetained?: number }) {
    this.#now = options?.now ?? (() => Date.now())
    this.#maxRetained = options?.maxRetained ?? DEFAULT_MAX_RETAINED_TELEMETRY
  }

  /**
   * Execute an asynchronous pipeline stage inside a structured trace span.
   * @param name - OTel span name (e.g. `memory.ingest`, `memory.retrieve`, `memory.context.build`).
   * @param attributes - span attributes (high-cardinality IDs permitted here).
   * @param work - async stage callback receiving `{ trace_id, span_id }`.
   * @param parent - optional parent trace/span context.
   * @returns result of {@link work}.
   */
  async trace<T>(
    name: string,
    attributes: SpanAttributes,
    work: (ctx: { readonly trace_id: string; readonly span_id: string }) => Promise<T>,
    parent?: { readonly trace_id: string; readonly span_id?: string | undefined },
  ): Promise<T> {
    const traceId = parent?.trace_id ?? randomUUID().replaceAll('-', '')
    const spanId = randomUUID().replaceAll('-', '').slice(0, 16)
    const startMs = this.#now()
    try {
      const value = await work({ trace_id: traceId, span_id: spanId })
      this.#pushSpan({
        trace_id: traceId,
        span_id: spanId,
        parent_span_id: parent?.span_id ?? null,
        name,
        start_time_ms: startMs,
        end_time_ms: this.#now(),
        status: 'ok',
        attributes,
      })
      return value
    } catch (error: unknown) {
      const code = error instanceof MemoryPipelineError ? error.code : 'UNKNOWN_ERROR'
      this.#pushSpan({
        trace_id: traceId,
        span_id: spanId,
        parent_span_id: parent?.span_id ?? null,
        name,
        start_time_ms: startMs,
        end_time_ms: this.#now(),
        status: 'error',
        error_code: code,
        attributes,
      })
      throw error
    }
  }

  /**
   * Increment a low-cardinality monotonic counter.
   * @param name - metric name (e.g. `memory_observations_ingested_total`).
   * @param delta - non-negative increment value.
   * @param labels - low-cardinality labels only.
   */
  incrementCounter(name: string, delta = 1, labels: MetricLabels = {}): void {
    assertLowCardinalityLabels(labels)
    if (!Number.isFinite(delta) || delta < 0) return
    const key = this.#metricKey(name, labels)
    this.#counters.set(key, (this.#counters.get(key) ?? 0) + delta)
    this.#pushMetric({
      name,
      kind: 'counter',
      value: delta,
      labels,
      recorded_at: new Date(this.#now()).toISOString(),
    })
  }

  /**
   * Record a low-cardinality histogram measurement (latency, token count, recall count).
   * @param name - metric name (e.g. `memory_retrieve_latency_ms`).
   * @param value - finite numeric observation.
   * @param labels - low-cardinality labels only.
   */
  recordHistogram(name: string, value: number, labels: MetricLabels = {}): void {
    assertLowCardinalityLabels(labels)
    if (!Number.isFinite(value)) return
    this.#pushMetric({
      name,
      kind: 'histogram',
      value,
      labels,
      recorded_at: new Date(this.#now()).toISOString(),
    })
  }

  /**
   * Record a low-cardinality gauge value (queue depth, watermark lag, tail age).
   * @param name - metric name (e.g. `memory_index_watermark_lag`).
   * @param value - finite numeric gauge value.
   * @param labels - low-cardinality labels only.
   */
  recordGauge(name: string, value: number, labels: MetricLabels = {}): void {
    assertLowCardinalityLabels(labels)
    if (!Number.isFinite(value)) return
    this.#pushMetric({
      name,
      kind: 'gauge',
      value,
      labels,
      recorded_at: new Date(this.#now()).toISOString(),
    })
  }

  /**
   * Return an immutable snapshot of recent spans, metric points, and aggregated counters.
   * @returns structured telemetry snapshot.
   */
  snapshot(): TelemetrySnapshot {
    return {
      spans: [...this.#spans],
      metrics: [...this.#metrics],
      counters: Object.fromEntries(this.#counters.entries()),
    }
  }

  #pushSpan(span: TraceSpanRecord): void {
    this.#spans.push(span)
    if (this.#spans.length > this.#maxRetained) {
      this.#spans.splice(0, this.#spans.length - this.#maxRetained)
    }
  }

  #pushMetric(metric: MetricObservation): void {
    this.#metrics.push(metric)
    if (this.#metrics.length > this.#maxRetained) {
      this.#metrics.splice(0, this.#metrics.length - this.#maxRetained)
    }
  }

  #metricKey(name: string, labels: MetricLabels): string {
    const entries = Object.entries(labels).sort(([a], [b]) => compareStringsDeterministic(a, b))
    if (entries.length === 0) return name
    return `${name}{${entries.map(([k, v]) => `${k}=${String(v)}`).join(',')}}`
  }
}
