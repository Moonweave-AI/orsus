/** Metric SDK aggregation over an OTLP JSON HTTP transport, collected on the owner's schedule. */
import type { Attributes, Meter } from '@opentelemetry/api'
import { ExportResultCode } from '@opentelemetry/core'
import { OTLPExporterBase } from '@opentelemetry/otlp-exporter-base'
import { createOtlpHttpExportDelegate } from '@opentelemetry/otlp-exporter-base/node-http'
import { JsonMetricsSerializer, MetricsExporterMetricsHelper } from '@opentelemetry/otlp-transformer'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { AggregationTemporality, MeterProvider, MetricReader, type PushMetricExporter, type ResourceMetrics } from '@opentelemetry/sdk-metrics'
import { signalTransportOptions, type LogExporterOptions } from './transport.ts'

/** `otel.component.type` reported by OTLP HTTP metric exporter self-observability metrics. */
const OTLP_HTTP_METRIC_EXPORTER_COMPONENT_TYPE = 'otlp_http_metric_exporter'

/**
 * Create an SDK JSON metric exporter without inheriting another collector's headers or TLS identity.
 * @param options - explicit endpoint, headers, agent, and SDK transport settings; `url` is the full metrics endpoint.
 * @returns the exporter owned by one independent metric pipeline.
 */
export function createMetricExporter(options: LogExporterOptions): PushMetricExporter {
  const exporter = new OTLPExporterBase<ResourceMetrics>(createOtlpHttpExportDelegate(
    signalTransportOptions(options, 'METRICS'), JsonMetricsSerializer, OTLP_HTTP_METRIC_EXPORTER_COMPONENT_TYPE, MetricsExporterMetricsHelper, undefined))
  return {
    export: (metrics, callback) => { exporter.export(metrics, callback) },
    forceFlush: () => exporter.forceFlush(),
    shutdown: () => exporter.shutdown(),
  }
}

/**
 * Reader that collects and pushes only when the owner calls `forceFlush`, so the owner's clock sets the cadence.
 * Delta temporality: a series that stops being observed stops being exported, where cumulative storage would repeat its last value.
 */
class OwnerScheduledReader extends MetricReader {
  constructor(private readonly exporter: PushMetricExporter) {
    super({ aggregationTemporalitySelector: () => AggregationTemporality.DELTA })
  }

  protected override async onForceFlush(): Promise<void> {
    const { resourceMetrics, errors } = await this.collect()
    if (errors.length > 0) throw new AggregateError(errors, 'Metric collection failed')
    await new Promise<void>((resolve, reject) => {
      this.exporter.export(resourceMetrics, (result) => {
        if (result.code === ExportResultCode.SUCCESS) resolve()
        else reject(result.error ?? new Error('Metric export failed'))
      })
    })
  }

  protected override async onShutdown(): Promise<void> { await this.exporter.shutdown() }
}

/** Metric exporter, resource, and scope of one metric channel. */
export interface MetricReporterOptions {
  /** Destination of collected metrics; shut down with the reporter. */
  exporter: PushMetricExporter
  /** Resource attributes carried on every exported batch. */
  resourceAttributes: Attributes
  /** Instrumentation scope supplied by the business owner. */
  scope: { name: string; version?: string }
}

/** One caller-owned metric pipeline, independent of every log and span queue. */
export class MetricReporter {
  private readonly provider: MeterProvider
  /** Meter that creates this channel's instruments. */
  readonly meter: Meter

  /** @param options - explicit exporter, resource, and scope settings. */
  constructor(options: MetricReporterOptions) {
    this.provider = new MeterProvider({
      resource: resourceFromAttributes(options.resourceAttributes),
      readers: [new OwnerScheduledReader(options.exporter)],
    })
    this.meter = this.provider.getMeter(options.scope.name, options.scope.version)
  }

  /**
   * Run observable callbacks, collect, and export once.
   * @returns completion of the export attempt.
   * @throws Error when a callback, the collection, or the export failed; the caller reports it.
   */
  forceFlush(): Promise<void> { return this.provider.forceFlush() }

  /**
   * Release the exporter; instruments stop reporting.
   * @returns completion of SDK shutdown.
   */
  shutdown(): Promise<void> { return this.provider.shutdown() }
}
