/**
 * OpenTelemetry OTLP JSON trace incident analyzer: parses OTLP trace exports and detects latency anomalies,
 * error cascades, retry storms, and root-cause failing leaf spans, producing structured findings and evidence
 * claim drafts.
 * @module @moonweaveai/cantilune-experimental-pack-systems/traces/analyzer
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ResolvedConfig } from '../config.ts'
import { PackSystemsError } from '../errors.ts'
import type {
  ErrorCascade,
  LatencyAnomaly,
  NormalizedSpan,
  NormalizedSpanStatus,
  RetryStorm,
  RootCauseSpan,
  TraceEvidenceClaimDraft,
  TraceFindingSeverity,
  TraceIncidentFinding,
  TraceIncidentResult,
} from './types.ts'

const ANY_VALUE_SCHEMA = z.object({
  stringValue: z.string().optional(),
  string_value: z.string().optional(),
  intValue: z.union([z.number(), z.string()]).optional(),
  int_value: z.union([z.number(), z.string()]).optional(),
  doubleValue: z.number().optional(),
  double_value: z.number().optional(),
  boolValue: z.boolean().optional(),
  bool_value: z.boolean().optional(),
})

const ATTRIBUTE_SCHEMA = z.object({
  key: z.string().min(1),
  value: ANY_VALUE_SCHEMA.optional(),
})

const STATUS_SCHEMA = z.object({
  code: z.union([z.number(), z.string()]).optional(),
  message: z.string().optional(),
})

const SPAN_EVENT_SCHEMA = z.object({
  name: z.string().optional(),
  attributes: z.array(ATTRIBUTE_SCHEMA).optional(),
})

const OTLP_SPAN_SCHEMA = z.object({
  traceId: z.string().min(1).optional(),
  trace_id: z.string().min(1).optional(),
  spanId: z.string().min(1).optional(),
  span_id: z.string().min(1).optional(),
  parentSpanId: z.string().optional(),
  parent_span_id: z.string().optional(),
  name: z.string().min(1),
  startTimeUnixNano: z.union([z.string(), z.number()]).optional(),
  start_time_unix_nano: z.union([z.string(), z.number()]).optional(),
  endTimeUnixNano: z.union([z.string(), z.number()]).optional(),
  end_time_unix_nano: z.union([z.string(), z.number()]).optional(),
  attributes: z.array(ATTRIBUTE_SCHEMA).optional(),
  events: z.array(SPAN_EVENT_SCHEMA).optional(),
  status: STATUS_SCHEMA.optional(),
})

const SCOPE_SPANS_SCHEMA = z.object({
  spans: z.array(OTLP_SPAN_SCHEMA).optional(),
})

const RESOURCE_SPANS_SCHEMA = z.object({
  resource: z.object({
    attributes: z.array(ATTRIBUTE_SCHEMA).optional(),
  }).optional(),
  scopeSpans: z.array(SCOPE_SPANS_SCHEMA).optional(),
  scope_spans: z.array(SCOPE_SPANS_SCHEMA).optional(),
  instrumentationLibrarySpans: z.array(SCOPE_SPANS_SCHEMA).optional(),
})

const OTLP_EXPORT_SCHEMA = z.object({
  resourceSpans: z.array(RESOURCE_SPANS_SCHEMA).optional(),
  resource_spans: z.array(RESOURCE_SPANS_SCHEMA).optional(),
})

type OtlpAttribute = z.infer<typeof ATTRIBUTE_SCHEMA>
type OtlpSpan = z.infer<typeof OTLP_SPAN_SCHEMA>

const SEVERITY_RANK: Readonly<Record<TraceFindingSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function extractAttributes(attrs: readonly OtlpAttribute[] | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  if (attrs === undefined) return out
  for (const attr of attrs) {
    const val = attr.value
    if (val === undefined) continue
    const strVal = val.stringValue ?? val.string_value
    if (strVal !== undefined) {
      out[attr.key] = strVal
      continue
    }
    const boolVal = val.boolValue ?? val.bool_value
    if (boolVal !== undefined) {
      out[attr.key] = boolVal
      continue
    }
    const dblVal = val.doubleValue ?? val.double_value
    if (dblVal !== undefined && Number.isFinite(dblVal)) {
      out[attr.key] = dblVal
      continue
    }
    const intVal = val.intValue ?? val.int_value
    if (intVal !== undefined) {
      const numeric = typeof intVal === 'number' ? intVal : Number(intVal)
      if (Number.isFinite(numeric)) out[attr.key] = numeric
    }
  }
  return out
}

function parseUnixNanoToMs(raw: string | number | undefined, field: string): number {
  if (raw === undefined) {
    throw new PackSystemsError(`OTLP span is missing ${field}.`, 'TRACE_EXPORT_INVALID')
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) {
      throw new PackSystemsError(`OTLP span has invalid ${field}.`, 'TRACE_EXPORT_INVALID')
    }
    return raw / 1_000_000
  }
  const trimmed = raw.trim()
  if (!/^\d+$/u.test(trimmed)) {
    throw new PackSystemsError(`OTLP span has non-integer ${field}: "${trimmed}".`, 'TRACE_EXPORT_INVALID')
  }
  const ns = BigInt(trimmed)
  const wholeMs = Number(ns / 1_000_000n)
  const remainderMs = Number(ns % 1_000_000n) / 1_000_000
  return wholeMs + remainderMs
}

function parseStatus(span: OtlpSpan, attrs: Readonly<Record<string, string | number | boolean>>): {
  readonly status: NormalizedSpanStatus
  readonly message: string | undefined
} {
  const code = span.status?.code
  let status: NormalizedSpanStatus = 'UNSET'
  if (code === 2 || code === 'STATUS_CODE_ERROR' || code === 'ERROR') status = 'ERROR'
  else if (code === 1 || code === 'STATUS_CODE_OK' || code === 'OK') status = 'OK'

  const httpStatus = attrs['http.status_code'] ?? attrs['http.response.status_code']
  if (status === 'UNSET' && typeof httpStatus === 'number' && httpStatus >= 500) {
    status = 'ERROR'
  }
  if (status === 'UNSET' && attrs['error'] === true) {
    status = 'ERROR'
  }

  let message = span.status?.message
  if ((message === undefined || message.trim() === '') && Array.isArray(span.events)) {
    for (const event of span.events) {
      const eventAttrs = extractAttributes(event.attributes)
      const excMsg = eventAttrs['exception.message']
      if (typeof excMsg === 'string' && excMsg.trim() !== '') {
        message = excMsg
        break
      }
    }
  }
  if ((message === undefined || message.trim() === '') && typeof attrs['exception.message'] === 'string') {
    message = attrs['exception.message']
  }

  return {
    status,
    message: message !== undefined && message.trim() !== '' ? message.trim() : undefined,
  }
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

/** Merge direct child intervals to calculate accurate self execution time without double-counting concurrent children. */
function computeSelfTimeMs(
  span: { readonly startMs: number; readonly endMs: number },
  children: readonly { readonly startMs: number; readonly endMs: number }[],
): number {
  const total = Math.max(0, span.endMs - span.startMs)
  if (children.length === 0) return roundMs(total)
  const clamped = children
    .map(child => ({
      start: Math.max(span.startMs, child.startMs),
      end: Math.min(span.endMs, child.endMs),
    }))
    .filter(interval => interval.end > interval.start)
    .sort((a, b) => a.start - b.start)
  let covered = 0
  let currentStart = -1
  let currentEnd = -1
  for (const interval of clamped) {
    if (currentStart < 0) {
      currentStart = interval.start
      currentEnd = interval.end
    } else if (interval.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, interval.end)
    } else {
      covered += currentEnd - currentStart
      currentStart = interval.start
      currentEnd = interval.end
    }
  }
  if (currentStart >= 0) covered += currentEnd - currentStart
  return roundMs(Math.max(0, total - covered))
}

/**
 * Parse and analyze an OpenTelemetry OTLP JSON trace export (`resourceSpans[]`) to detect latency anomalies,
 * error cascades, retry storms, and root-cause failing leaf spans.
 * @param traceJson - raw OTLP JSON text.
 * @param config - resolved systems-pack configuration supplying size bounds and detection thresholds.
 * @returns structured incident report with anomalies, cascades, retry storms, root causes, findings, and evidence claims.
 * @throws PackSystemsError `TRACE_EXPORT_TOO_LARGE` when input exceeds `maxTraceBytes` or `maxTraceSpans`, or
 *   `TRACE_EXPORT_INVALID` when JSON is malformed or missing required OTLP trace fields.
 */
export function analyzeTraces(traceJson: string, config: ResolvedConfig): TraceIncidentResult {
  if (traceJson.length > config.maxTraceBytes) {
    throw new PackSystemsError(
      `OTLP trace JSON (${String(traceJson.length)} chars) exceeds maxTraceBytes (${String(config.maxTraceBytes)}).`,
      'TRACE_EXPORT_TOO_LARGE',
    )
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(traceJson)
  } catch (error: unknown) {
    throw new PackSystemsError('OTLP trace input is not valid JSON.', 'TRACE_EXPORT_INVALID', { cause: error })
  }
  const parsed = OTLP_EXPORT_SCHEMA.safeParse(parsedJson)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const where = first === undefined ? 'root' : first.path.map(String).join('.') || 'root'
    throw new PackSystemsError(`OTLP trace export is invalid at "${where}": ${first?.message ?? 'unexpected fields'}.`, 'TRACE_EXPORT_INVALID')
  }

  const resourceSpans = parsed.data.resourceSpans ?? parsed.data.resource_spans
  if (resourceSpans === undefined) {
    throw new PackSystemsError('OTLP trace export must contain a resourceSpans array.', 'TRACE_EXPORT_INVALID')
  }

  interface RawSpanNode {
    readonly traceId: string
    readonly spanId: string
    readonly parentSpanId: string | undefined
    readonly service: string
    readonly name: string
    readonly startMs: number
    readonly endMs: number
    readonly durationMs: number
    readonly status: NormalizedSpanStatus
    readonly statusMessage: string | undefined
    readonly attributes: Record<string, string | number | boolean>
  }

  const rawSpans: RawSpanNode[] = []
  for (const rs of resourceSpans) {
    const resourceAttrs = extractAttributes(rs.resource?.attributes)
    const serviceRaw = resourceAttrs['service.name']
    const service = typeof serviceRaw === 'string' && serviceRaw.trim() !== '' ? serviceRaw.trim() : 'unknown-service'
    const scopeLists = rs.scopeSpans ?? rs.scope_spans ?? rs.instrumentationLibrarySpans ?? []
    for (const scope of scopeLists) {
      for (const span of scope.spans ?? []) {
        if (rawSpans.length >= config.maxTraceSpans) {
          throw new PackSystemsError(
            `OTLP trace export exceeds maxTraceSpans (${String(config.maxTraceSpans)}).`,
            'TRACE_EXPORT_TOO_LARGE',
          )
        }
        const traceId = span.traceId ?? span.trace_id
        const spanId = span.spanId ?? span.span_id
        if (traceId === undefined || spanId === undefined) {
          throw new PackSystemsError('OTLP span is missing traceId or spanId.', 'TRACE_EXPORT_INVALID')
        }
        const parentRaw = span.parentSpanId ?? span.parent_span_id
        const parentSpanId = parentRaw !== undefined && parentRaw.trim() !== '' ? parentRaw.trim() : undefined
        const startMs = parseUnixNanoToMs(span.startTimeUnixNano ?? span.start_time_unix_nano, 'startTimeUnixNano')
        const endMs = parseUnixNanoToMs(span.endTimeUnixNano ?? span.end_time_unix_nano, 'endTimeUnixNano')
        const durationMs = roundMs(Math.max(0, endMs - startMs))
        const attributes = extractAttributes(span.attributes)
        const { status, message } = parseStatus(span, attributes)
        rawSpans.push({
          traceId,
          spanId,
          parentSpanId,
          service,
          name: span.name,
          startMs,
          endMs,
          durationMs,
          status,
          statusMessage: message,
          attributes,
        })
      }
    }
  }

  const traceHash = sha256Hex(traceJson)

  // Group spans by traceId and build parent-child links.
  const spansByTrace = new Map<string, RawSpanNode[]>()
  for (const span of rawSpans) {
    const list = spansByTrace.get(span.traceId) ?? []
    list.push(span)
    spansByTrace.set(span.traceId, list)
  }

  const normalizedSpans: NormalizedSpan[] = []
  const byTraceMap = new Map<string, Map<string, NormalizedSpan>>()
  const childrenByTrace = new Map<string, Map<string, NormalizedSpan[]>>()

  for (const [traceId, list] of spansByTrace) {
    const rawChildren = new Map<string, RawSpanNode[]>()
    for (const span of list) {
      if (span.parentSpanId === undefined) continue
      const kids = rawChildren.get(span.parentSpanId) ?? []
      kids.push(span)
      rawChildren.set(span.parentSpanId, kids)
    }
    const spanMap = new Map<string, NormalizedSpan>()
    const normChildren = new Map<string, NormalizedSpan[]>()
    for (const span of list) {
      const kids = rawChildren.get(span.spanId) ?? []
      const normalized: NormalizedSpan = {
        traceId: span.traceId,
        spanId: span.spanId,
        ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
        service: span.service,
        name: span.name,
        startMs: span.startMs,
        endMs: span.endMs,
        durationMs: span.durationMs,
        selfTimeMs: computeSelfTimeMs(span, kids),
        status: span.status,
        ...(span.statusMessage === undefined ? {} : { statusMessage: span.statusMessage }),
        attributes: span.attributes,
      }
      normalizedSpans.push(normalized)
      spanMap.set(normalized.spanId, normalized)
      if (normalized.parentSpanId !== undefined) {
        const siblings = normChildren.get(normalized.parentSpanId) ?? []
        siblings.push(normalized)
        normChildren.set(normalized.parentSpanId, siblings)
      }
    }
    byTraceMap.set(traceId, spanMap)
    childrenByTrace.set(traceId, normChildren)
  }

  // 1. Detect latency anomalies using per-(service, operation) median baseline and absolute threshold.
  const durationsByOp = new Map<string, number[]>()
  for (const span of normalizedSpans) {
    const key = `${span.service}\u0000${span.name}`
    const list = durationsByOp.get(key) ?? []
    list.push(span.durationMs)
    durationsByOp.set(key, list)
  }

  const anomalies: LatencyAnomaly[] = []
  for (const span of normalizedSpans) {
    const key = `${span.service}\u0000${span.name}`
    const samples = durationsByOp.get(key) ?? []
    const hasBaseline = samples.length >= 3
    const baseline = hasBaseline ? roundMs(median(samples)) : undefined
    const multiplierThreshold = baseline !== undefined && baseline > 0
      ? roundMs(baseline * config.latencyAnomalyMultiplier)
      : undefined
    const thresholdMs = multiplierThreshold !== undefined
      ? Math.max(multiplierThreshold, config.latencyAbsoluteMs)
      : config.latencyAbsoluteMs

    const exceedsBaseline = multiplierThreshold !== undefined && baseline !== undefined && baseline > 0
      && span.durationMs >= multiplierThreshold && span.durationMs > 0
    const exceedsAbsolute = config.latencyAbsoluteMs > 0 && span.durationMs >= config.latencyAbsoluteMs
    // Prefer flagging leaf/self-slow spans or spans that stand out against a peer baseline.
    if (exceedsBaseline || (exceedsAbsolute && span.selfTimeMs >= config.latencyAbsoluteMs * 0.5)) {
      const effectiveThreshold = exceedsBaseline ? multiplierThreshold : thresholdMs
      anomalies.push({
        traceId: span.traceId,
        spanId: span.spanId,
        service: span.service,
        operation: span.name,
        durationMs: span.durationMs,
        selfTimeMs: span.selfTimeMs,
        ...(baseline === undefined ? {} : { baselineMedianMs: baseline }),
        ...(baseline !== undefined && baseline > 0 ? { ratio: roundMs(span.durationMs / baseline) } : {}),
        thresholdMs: effectiveThreshold,
      })
    }
  }

  // 2. Detect root-cause failing leaf spans and error cascades per trace.
  const rootCauses: RootCauseSpan[] = []
  const cascades: ErrorCascade[] = []

  for (const [traceId, spanMap] of byTraceMap) {
    const childMap = childrenByTrace.get(traceId) ?? new Map<string, NormalizedSpan[]>()
    for (const span of spanMap.values()) {
      if (span.status !== 'ERROR') continue
      const kids = childMap.get(span.spanId) ?? []
      const hasFailingChild = kids.some(child => child.status === 'ERROR')
      if (hasFailingChild) continue

      // Walk upward through consecutive failing ancestors to compute cascade and blast radius.
      const chain: NormalizedSpan[] = [span]
      const visited = new Set<string>([span.spanId])
      let current = span
      while (current.parentSpanId !== undefined) {
        if (visited.has(current.parentSpanId)) break
        const parent = spanMap.get(current.parentSpanId)
        if (parent === undefined || parent.status !== 'ERROR') break
        visited.add(parent.spanId)
        chain.push(parent)
        current = parent
      }

      const blastRadius = chain.length - 1
      rootCauses.push({
        traceId,
        spanId: span.spanId,
        service: span.service,
        operation: span.name,
        durationMs: span.durationMs,
        blastRadius,
        ...(span.statusMessage === undefined ? {} : { errorMessage: span.statusMessage }),
      })

      if (chain.length >= config.cascadeMinDepth) {
        const topDown = [...chain].reverse()
        const top = topDown[0]
        if (top !== undefined) {
          cascades.push({
            traceId,
            rootCauseSpanId: span.spanId,
            rootCauseService: span.service,
            rootCauseOperation: span.name,
            topSpanId: top.spanId,
            depth: chain.length,
            propagationPath: topDown.map(node => `${node.service}:${node.name} (${node.spanId})`),
            ...(span.statusMessage === undefined ? {} : { errorMessage: span.statusMessage }),
          })
        }
      }
    }
  }

  rootCauses.sort((a, b) => b.blastRadius - a.blastRadius || b.durationMs - a.durationMs || a.spanId.localeCompare(b.spanId))

  // 3. Detect retry storms: repeated sibling calls under the same parent to the same (service, operation) inside retryStormWindowMs.
  const retryStorms: RetryStorm[] = []
  for (const [traceId, spanMap] of byTraceMap) {
    const groups = new Map<string, NormalizedSpan[]>()
    for (const span of spanMap.values()) {
      const parentKey = span.parentSpanId ?? 'trace-root'
      const groupKey = `${parentKey}\u0000${span.service}\u0000${span.name}`
      const list = groups.get(groupKey) ?? []
      list.push(span)
      groups.set(groupKey, list)
    }
    for (const [groupKey, group] of groups) {
      if (group.length < config.retryStormMinCount) continue
      const sorted = [...group].sort((a, b) => a.startMs - b.startMs)
      let bestStart = 0
      let bestEnd = 0
      let left = 0
      for (let right = 0; right < sorted.length; right += 1) {
        const rightSpan = sorted[right]
        if (rightSpan === undefined) continue
        while (left < right) {
          const leftSpan = sorted[left]
          if (leftSpan !== undefined && rightSpan.startMs - leftSpan.startMs > config.retryStormWindowMs) {
            left += 1
          } else {
            break
          }
        }
        if (right - left + 1 > bestEnd - bestStart) {
          bestStart = left
          bestEnd = right + 1
        }
      }
      const windowSpans = sorted.slice(bestStart, bestEnd)
      if (windowSpans.length >= config.retryStormMinCount) {
        const first = windowSpans[0]
        const last = windowSpans[windowSpans.length - 1]
        if (first !== undefined && last !== undefined) {
          const parentSpanId = groupKey.split('\u0000')[0] ?? 'trace-root'
          const errorCount = windowSpans.filter(item => item.status === 'ERROR').length
          retryStorms.push({
            traceId,
            parentSpanId,
            targetService: first.service,
            targetOperation: first.name,
            attemptCount: windowSpans.length,
            errorCount,
            windowMs: roundMs(Math.max(0, last.startMs - first.startMs)),
            spanIds: windowSpans.map(item => item.spanId),
          })
        }
      }
    }
  }

  // Build unified findings ordered by severity.
  const allFindings: TraceIncidentFinding[] = []

  for (const cascade of cascades) {
    allFindings.push({
      id: `trace/error-cascade:${cascade.traceId}:${cascade.rootCauseSpanId}`,
      rule: 'trace/error-cascade',
      severity: 'critical',
      traceId: cascade.traceId,
      spanId: cascade.rootCauseSpanId,
      service: cascade.rootCauseService,
      operation: cascade.rootCauseOperation,
      summary: `Error cascade of depth ${String(cascade.depth)} rooted at ${cascade.rootCauseService}:${cascade.rootCauseOperation}.`,
      detail: `Path: ${cascade.propagationPath.join(' -> ')}${cascade.errorMessage === undefined ? '' : ` | Error: ${cascade.errorMessage}`}`,
    })
  }

  for (const storm of retryStorms) {
    allFindings.push({
      id: `trace/retry-storm:${storm.traceId}:${storm.parentSpanId}:${storm.targetService}:${storm.targetOperation}`,
      rule: 'trace/retry-storm',
      severity: storm.errorCount > 0 ? 'critical' : 'high',
      traceId: storm.traceId,
      spanId: storm.spanIds[0] ?? storm.parentSpanId,
      service: storm.targetService,
      operation: storm.targetOperation,
      summary: `Retry storm: ${String(storm.attemptCount)} calls (${String(storm.errorCount)} errors) to ${storm.targetService}:${storm.targetOperation} in ${String(storm.windowMs)}ms.`,
      detail: `Parent span ${storm.parentSpanId} issued ${String(storm.attemptCount)} repeated calls (${storm.spanIds.join(', ')}) within ${String(storm.windowMs)}ms.`,
    })
  }

  for (const rootCause of rootCauses) {
    allFindings.push({
      id: `trace/root-cause-error:${rootCause.traceId}:${rootCause.spanId}`,
      rule: 'trace/root-cause-error',
      severity: rootCause.blastRadius > 0 ? 'high' : 'medium',
      traceId: rootCause.traceId,
      spanId: rootCause.spanId,
      service: rootCause.service,
      operation: rootCause.operation,
      summary: `Root-cause failing leaf span ${rootCause.service}:${rootCause.operation} (blast radius ${String(rootCause.blastRadius)}).`,
      detail: `Span ${rootCause.spanId} failed in ${String(rootCause.durationMs)}ms${rootCause.errorMessage === undefined ? '' : `: ${rootCause.errorMessage}`}.`,
    })
  }

  for (const anomaly of anomalies) {
    const ratioNote = anomaly.ratio === undefined ? '' : ` (${String(anomaly.ratio)}x median ${String(anomaly.baselineMedianMs)}ms)`
    allFindings.push({
      id: `trace/latency-anomaly:${anomaly.traceId}:${anomaly.spanId}`,
      rule: 'trace/latency-anomaly',
      severity: anomaly.ratio !== undefined && anomaly.ratio >= config.latencyAnomalyMultiplier * 2 ? 'high' : 'medium',
      traceId: anomaly.traceId,
      spanId: anomaly.spanId,
      service: anomaly.service,
      operation: anomaly.operation,
      summary: `Latency anomaly on ${anomaly.service}:${anomaly.operation}: ${String(anomaly.durationMs)}ms${ratioNote}.`,
      detail: `Span ${anomaly.spanId} took ${String(anomaly.durationMs)}ms (self ${String(anomaly.selfTimeMs)}ms), exceeding threshold ${String(anomaly.thresholdMs)}ms.`,
    })
  }

  allFindings.sort((left, right) => {
    const sevDiff = SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity]
    if (sevDiff !== 0) return sevDiff
    return left.id.localeCompare(right.id)
  })

  const truncated = allFindings.length > config.maxFindings
  const findings = truncated ? allFindings.slice(0, config.maxFindings) : allFindings
  const evidenceClaims: TraceEvidenceClaimDraft[] = findings.map(finding => ({
    text: `[${finding.severity.toUpperCase()} ${finding.rule}] trace=${finding.traceId} span=${finding.spanId}: ${finding.summary}`,
    kind: 'fact',
    confidence: 1,
    verifier: 'pack-systems/trace-incident-analyzer',
    rule: finding.rule,
    traceId: finding.traceId,
    spanId: finding.spanId,
    severity: finding.severity,
    sourceHash: traceHash,
  }))

  const services = [...new Set(normalizedSpans.map(span => span.service))].sort()
  const errorSpanCount = normalizedSpans.filter(span => span.status === 'ERROR').length

  return {
    traceHash,
    spanCount: normalizedSpans.length,
    traceCount: spansByTrace.size,
    errorSpanCount,
    services,
    anomalies,
    cascades,
    retryStorms,
    rootCauses,
    findings,
    truncated,
    evidenceClaims,
  }
}
