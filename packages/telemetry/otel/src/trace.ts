/** Span SDK batching over an OTLP JSON HTTP transport. */
import type { Attributes, Tracer } from '@opentelemetry/api'
import { ExportResultCode } from '@opentelemetry/core'
import { createOtlpHttpExportDelegate } from '@opentelemetry/otlp-exporter-base/node-http'
import { OTLPExporterBase } from '@opentelemetry/otlp-exporter-base'
import { JsonTraceSerializer, TraceExporterMetricsHelper } from '@opentelemetry/otlp-transformer'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchSpanProcessor, TracerProvider, type BatchSpanProcessorOptions, type SpanExporter } from '@opentelemetry/sdk-trace'
import { signalTransportOptions, type LogExporterOptions } from './transport.ts'

/** `otel.component.type` reported by OTLP HTTP span exporter self-observability metrics. */
const OTLP_HTTP_SPAN_EXPORTER_COMPONENT_TYPE = 'otlp_http_span_exporter'

/**
 * Create an SDK JSON span exporter without inheriting another collector's headers or TLS identity.
 * @param options - explicit endpoint, headers, agent, and SDK transport settings; `url` is the full traces endpoint.
 * @returns the exporter owned by one independent span pipeline.
 */
export function createSpanExporter(options: LogExporterOptions): SpanExporter {
  return new OTLPExporterBase(createOtlpHttpExportDelegate(
    signalTransportOptions(options, 'TRACES'), JsonTraceSerializer, OTLP_HTTP_SPAN_EXPORTER_COMPONENT_TYPE, TraceExporterMetricsHelper, undefined))
}

/** Span exporter, resource, scope, and count-batching options of one trace channel. */
export interface TraceReporterOptions {
  /** Destination of finished span batches; shut down with the reporter. */
  exporter: SpanExporter
  /** Resource attributes carried on every exported batch. */
  resourceAttributes: Attributes
  /** Instrumentation scope supplied by the business owner. */
  scope: { name: string; version?: string }
  /** Count-based batching settings. */
  processor: Omit<BatchSpanProcessorOptions, 'exporter'>
  /** Report an export failure without recording span content. */
  onFailure: (message: string, error?: Error) => void
}

/** One caller-owned span queue, independent of every log and metric queue. */
export class TraceReporter {
  private readonly provider: TracerProvider
  /** Tracer that records spans into this channel; callers pass explicit start and end times. */
  readonly tracer: Tracer

  /** @param options - explicit exporter, resource, scope, queue, and diagnostic settings. */
  constructor(options: TraceReporterOptions) {
    const { exporter } = options
    this.provider = new TracerProvider({
      resource: resourceFromAttributes(options.resourceAttributes),
      spanProcessors: [new BatchSpanProcessor({
        ...options.processor,
        exporter: {
          export: (spans, callback) => {
            exporter.export(spans, (result) => {
              if (result.code !== ExportResultCode.SUCCESS) options.onFailure('Span export failed', result.error)
              callback(result)
            })
          },
          shutdown: () => exporter.shutdown(),
        },
      })],
    })
    this.tracer = this.provider.getTracer(options.scope.name, options.scope.version)
  }

  /**
   * Export every span ended so far.
   * @returns completion of the export attempt.
   * @throws An array of the SDK errors when the exporter reported a failure; `onFailure` has already received it.
   */
  forceFlush(): Promise<void> { return this.provider.forceFlush() }

  /**
   * Drain the queue and release the exporter.
   * @returns completion of SDK shutdown.
   */
  shutdown(): Promise<void> { return this.provider.shutdown() }
}
