import { createServer, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { ExportResultCode } from '@opentelemetry/core'
import { InMemorySpanExporter, type SpanExporter } from '@opentelemetry/sdk-trace'
import type { PushMetricExporter, ResourceMetrics } from '@opentelemetry/sdk-metrics'
import OTel from '../src/index.ts'
import { Context } from '@moonweaveai/cordis'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

async function collector(onRequest: (request: IncomingMessage, body: string) => void): Promise<string> {
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { body += chunk })
    req.on('end', () => { onRequest(req, body); res.end('{}') })
  })
  cleanup.push(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('collector has no port')
  return `http://127.0.0.1:${address.port}`
}

function service(): OTel { return new OTel(new Context()) }

it('batches ended spans into the exporter and reports exporter failures without content', async () => {
  const memory = new InMemorySpanExporter()
  const onFailure = vi.fn()
  const reporter = service().createTraceReporter({
    exporter: memory, resourceAttributes: { 'service.name': 'synthetic' }, scope: { name: 'trace-test', version: '1' },
    processor: { scheduledDelayMillis: 60_000 }, onFailure,
  })
  const span = reporter.tracer.startSpan('chat model', { startTime: 1_000 }, undefined)
  span.end(2_000)
  await reporter.forceFlush()
  expect(memory.getFinishedSpans().map(finished => finished.name)).toEqual(['chat model'])
  expect(memory.getFinishedSpans()[0]?.resource.attributes['service.name']).toBe('synthetic')
  expect(onFailure).not.toHaveBeenCalled()
  await reporter.shutdown()

  const failing: SpanExporter = {
    export: (_spans, callback) => { callback({ code: ExportResultCode.FAILED, error: new Error('collector down') }) },
    shutdown: () => Promise.resolve(),
  }
  const failed = service().createTraceReporter({
    exporter: failing, resourceAttributes: {}, scope: { name: 'trace-test' }, processor: { scheduledDelayMillis: 60_000 }, onFailure,
  })
  failed.tracer.startSpan('x').end()
  const flushed = await failed.forceFlush().then(() => 'resolved', (error: unknown) => error)
  expect(flushed).toMatchObject([{ message: 'collector down' }])
  await failed.shutdown()
  expect(onFailure).toHaveBeenCalledWith('Span export failed', expect.objectContaining({ message: 'collector down' }))
})

it('posts spans as OTLP JSON with the explicit headers', async () => {
  const seen: { headers: IncomingMessage['headers']; url: string | undefined; body: string }[] = []
  const base = await collector((request, body) => { seen.push({ headers: request.headers, url: request.url, body }) })
  const otel = service()
  const reporter = otel.createTraceReporter({
    exporter: otel.createSpanExporter({ url: `${base}/v1/traces`, headers: { 'x-test': 'explicit' }, timeoutMillis: 2000 }),
    resourceAttributes: {}, scope: { name: 'trace-test' }, processor: { scheduledDelayMillis: 60_000 }, onFailure: vi.fn(),
  })
  reporter.tracer.startSpan('execute_tool read').end()
  await reporter.shutdown()
  expect(seen).toHaveLength(1)
  expect(seen[0]?.url).toBe('/v1/traces')
  expect(seen[0]?.headers['x-test']).toBe('explicit')
  expect(JSON.parse(seen[0]?.body ?? '{}')).toMatchObject({ resourceSpans: [{ scopeSpans: [{ spans: [{ name: 'execute_tool read' }] }] }] })
})

function memoryMetrics(
  results: ExportResultCode[] = [],
): { exporter: PushMetricExporter; batches: ResourceMetrics[]; shutdown: ReturnType<typeof vi.fn> } {
  const batches: ResourceMetrics[] = []
  const shutdown = vi.fn(() => Promise.resolve())
  return {
    batches, shutdown,
    exporter: {
      export: (metrics, callback) => {
        batches.push(metrics)
        callback(results.shift() === ExportResultCode.FAILED ? { code: ExportResultCode.FAILED, error: new Error('rejected') } : { code: ExportResultCode.SUCCESS })
      },
      forceFlush: () => Promise.resolve(),
      shutdown,
    },
  }
}

it('collects observable instruments only when flushed and shuts the exporter down', async () => {
  const { exporter, batches, shutdown } = memoryMetrics()
  const reporter = service().createMetricReporter({ exporter, resourceAttributes: { 'service.name': 'synthetic' }, scope: { name: 'metric-test' } })
  let reads = 0
  reporter.meter.createObservableGauge('synthetic.gauge').addCallback((result) => { reads += 1; result.observe(reads, { id: 'a' }) })
  expect(batches).toHaveLength(0)
  await reporter.forceFlush()
  await reporter.forceFlush()
  expect(batches).toHaveLength(2)
  expect(batches[1]?.scopeMetrics[0]?.metrics[0]?.dataPoints[0]?.value).toBe(2)
  await reporter.shutdown()
  expect(shutdown).toHaveBeenCalledOnce()
})

it('rejects a flush whose export failed or whose callback threw', async () => {
  const failed = memoryMetrics([ExportResultCode.FAILED])
  const reporter = service().createMetricReporter({ exporter: failed.exporter, resourceAttributes: {}, scope: { name: 'metric-test' } })
  reporter.meter.createObservableGauge('synthetic.gauge').addCallback((result) => { result.observe(1) })
  await expect(reporter.forceFlush()).rejects.toThrow('rejected')
  await reporter.shutdown()

  const broken = memoryMetrics()
  const other = service().createMetricReporter({ exporter: broken.exporter, resourceAttributes: {}, scope: { name: 'metric-test' } })
  other.meter.createObservableGauge('synthetic.gauge').addCallback(() => { throw new Error('callback failed') })
  await expect(other.forceFlush()).rejects.toThrow()
  await other.shutdown()
})

it('rejects a flush whose failed export carries no error', async () => {
  const exporter: PushMetricExporter = {
    export: (_metrics, callback) => { callback({ code: ExportResultCode.FAILED }) },
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  }
  const reporter = service().createMetricReporter({ exporter, resourceAttributes: {}, scope: { name: 'metric-test' } })
  reporter.meter.createObservableGauge('synthetic.gauge').addCallback((result) => { result.observe(1) })
  await expect(reporter.forceFlush()).rejects.toThrow('Metric export failed')
  await reporter.shutdown()
})

it('posts metrics as OTLP JSON', async () => {
  const seen: string[] = []
  const base = await collector((_request, body) => { seen.push(body) })
  const otel = service()
  const reporter = otel.createMetricReporter({
    exporter: otel.createMetricExporter({ url: `${base}/v1/metrics`, timeoutMillis: 2000 }), resourceAttributes: {}, scope: { name: 'metric-test' },
  })
  reporter.meter.createObservableGauge('synthetic.gauge').addCallback((result) => { result.observe(7) })
  await reporter.forceFlush()
  await otel.createMetricExporter({ url: `${base}/v1/metrics` }).forceFlush()
  await reporter.shutdown()
  expect(JSON.parse(seen[0] ?? '{}')).toMatchObject({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'synthetic.gauge' }] }] }] })
})
