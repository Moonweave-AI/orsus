import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'
import { analyzeTraces } from '../src/traces/analyzer.ts'

const defaultConfig = resolveConfig(Config({}))

function ns(ms: number): string {
  return String(BigInt(ms) * 1_000_000n)
}

describe('OTel trace incident analyzer', () => {
  it('detects error cascades, retry storms, root-cause failing leaf spans, and latency anomalies', () => {
    const otlp = JSON.stringify({
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api-gateway' } }] },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 't1',
                  spanId: 's-root',
                  name: 'POST /checkout',
                  startTimeUnixNano: ns(1_000),
                  endTimeUnixNano: ns(3_500),
                  status: { code: 2, message: 'checkout failed' },
                },
              ],
            },
          ],
        },
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'payment-service' } }] },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 't1',
                  spanId: 's-pay',
                  parentSpanId: 's-root',
                  name: 'authorize',
                  startTimeUnixNano: ns(1_050),
                  endTimeUnixNano: ns(3_400),
                  status: { code: 'STATUS_CODE_ERROR', message: 'db retries exhausted' },
                },
              ],
            },
          ],
        },
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'ledger-db' } }] },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 't1',
                  spanId: 's-db-1',
                  parentSpanId: 's-pay',
                  name: 'SELECT balance',
                  startTimeUnixNano: ns(1_100),
                  endTimeUnixNano: ns(1_200),
                  status: { code: 2, message: 'deadlock detected' },
                },
                {
                  traceId: 't1',
                  spanId: 's-db-2',
                  parentSpanId: 's-pay',
                  name: 'SELECT balance',
                  startTimeUnixNano: ns(1_220),
                  endTimeUnixNano: ns(1_320),
                  status: { code: 2, message: 'deadlock detected' },
                },
                {
                  traceId: 't1',
                  spanId: 's-db-3',
                  parentSpanId: 's-pay',
                  name: 'SELECT balance',
                  startTimeUnixNano: ns(1_340),
                  endTimeUnixNano: ns(1_440),
                  status: { code: 2, message: 'deadlock detected' },
                },
                {
                  traceId: 't1',
                  spanId: 's-db-4',
                  parentSpanId: 's-pay',
                  name: 'SELECT balance',
                  startTimeUnixNano: ns(1_460),
                  endTimeUnixNano: ns(2_960),
                  status: { code: 2, message: 'lock wait timeout' },
                },
              ],
            },
          ],
        },
      ],
    })

    const report = analyzeTraces(otlp, defaultConfig)
    expect(report.spanCount).toBe(6)
    expect(report.traceCount).toBe(1)
    expect(report.errorSpanCount).toBe(6)
    expect(report.services).toEqual(['api-gateway', 'ledger-db', 'payment-service'])

    expect(report.cascades.length).toBeGreaterThan(0)
    expect(report.cascades[0]?.depth).toBe(3)
    expect(report.cascades[0]?.rootCauseService).toBe('ledger-db')

    expect(report.retryStorms.length).toBe(1)
    expect(report.retryStorms[0]?.targetService).toBe('ledger-db')
    expect(report.retryStorms[0]?.attemptCount).toBe(4)
    expect(report.retryStorms[0]?.errorCount).toBe(4)

    expect(report.rootCauses[0]?.service).toBe('ledger-db')
    expect(report.rootCauses[0]?.blastRadius).toBe(2)

    expect(report.anomalies.some(item => item.spanId === 's-db-4')).toBe(true)
    expect(report.evidenceClaims.length).toBe(report.findings.length)
    expect(report.evidenceClaims[0]?.verifier).toBe('pack-systems/trace-incident-analyzer')
  })

  it('supports snake_case OTLP fields, HTTP 5xx error inference, and exception events', () => {
    const otlp = JSON.stringify({
      resource_spans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { string_value: 'edge-proxy' } }] },
          scope_spans: [
            {
              spans: [
                {
                  trace_id: 't2',
                  span_id: 'sp-1',
                  name: 'GET /health',
                  start_time_unix_nano: ns(100),
                  end_time_unix_nano: ns(120),
                  attributes: [{ key: 'http.status_code', value: { int_value: 503 } }],
                  events: [
                    {
                      name: 'exception',
                      attributes: [{ key: 'exception.message', value: { string_value: 'backend unavailable' } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })

    const report = analyzeTraces(otlp, defaultConfig)
    expect(report.errorSpanCount).toBe(1)
    expect(report.rootCauses[0]?.errorMessage).toBe('backend unavailable')
  })

  it('rejects oversized or malformed OTLP trace exports', () => {
    const tiny = resolveConfig(Config({ maxTraceBytes: 10 }))
    expect(() => analyzeTraces('{"resourceSpans":[]}', tiny)).toThrow(expect.objectContaining({ code: 'TRACE_EXPORT_TOO_LARGE' }))
    expect(() => analyzeTraces('invalid', defaultConfig)).toThrow(expect.objectContaining({ code: 'TRACE_EXPORT_INVALID' }))
    expect(() => analyzeTraces('{}', defaultConfig)).toThrow(expect.objectContaining({ code: 'TRACE_EXPORT_INVALID' }))

    const maxOneSpan = resolveConfig(Config({ maxTraceSpans: 1 }))
    const twoSpans = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                { traceId: 't', spanId: 'a', name: 'op', startTimeUnixNano: ns(1), endTimeUnixNano: ns(2) },
                { traceId: 't', spanId: 'b', name: 'op', startTimeUnixNano: ns(3), endTimeUnixNano: ns(4) },
              ],
            },
          ],
        },
      ],
    })
    expect(() => analyzeTraces(twoSpans, maxOneSpan)).toThrow(expect.objectContaining({ code: 'TRACE_EXPORT_TOO_LARGE' }))
  })
})
