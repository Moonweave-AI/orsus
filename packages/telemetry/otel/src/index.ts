/** Cordis entry for independent ordinary-event, Session-log, span, and metric OTLP channels. */
import { Context, Service } from '@moonweaveai/cordis'
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics'
import type { SpanExporter } from '@opentelemetry/sdk-trace'
import { EventLogReporter, type EventLogOptions } from './event-log.ts'
import { SessionLogReporter, type SessionLogOptions } from './session-log.ts'
import { createMetricExporter, MetricReporter, type MetricReporterOptions } from './metrics.ts'
import { createSpanExporter, TraceReporter, type TraceReporterOptions } from './trace.ts'
import type { LogExporterOptions } from './transport.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    otel: OTel
  }
}

/** Shared transport provider. Mounting creates no queue, identity, or network connection. */
export default class OTel extends Service {
  constructor(ctx: Context) { super(ctx, 'otel') }

  /**
   * Create an independent ordinary-event channel with count-based batching.
   * The injected consumer must drain it during its fiber disposal.
   * @param options - transport, scope, resource, queue, and diagnostic settings selected by the consumer.
   * @returns the caller-owned channel; no state is shared with other channels.
   */
  createEventReporter(options: EventLogOptions): EventLogReporter { return new EventLogReporter(options) }

  /**
   * Create an independent byte-bounded Session-log channel.
   * Authorization and redaction precede reporting; the consumer owns shutdown and its outer deadline.
   * @param options - transport, scope, resource, queue, and diagnostic settings selected by the consumer.
   * @returns the caller-owned channel, preserving complete accepted events within the request byte ceiling.
   */
  createSessionLogReporter(options: SessionLogOptions): SessionLogReporter { return new SessionLogReporter(options) }

  /**
   * Create an OTLP JSON span exporter that owns no ambient headers or agents.
   * @param options - explicit traces endpoint and SDK HTTP settings.
   * @returns the exporter for {@link OTel.createTraceReporter}; the reporter shuts it down.
   */
  createSpanExporter(options: LogExporterOptions): SpanExporter { return createSpanExporter(options) }

  /**
   * Create an independent span channel with count-based batching.
   * The injected consumer must drain it during its fiber disposal.
   * @param options - exporter, scope, resource, queue, and diagnostic settings selected by the consumer.
   * @returns the caller-owned channel; no state is shared with other channels.
   */
  createTraceReporter(options: TraceReporterOptions): TraceReporter { return new TraceReporter(options) }

  /**
   * Create an OTLP JSON metric exporter that owns no ambient headers or agents.
   * @param options - explicit metrics endpoint and SDK HTTP settings.
   * @returns the exporter for {@link OTel.createMetricReporter}; the reporter shuts it down.
   */
  createMetricExporter(options: LogExporterOptions): PushMetricExporter { return createMetricExporter(options) }

  /**
   * Create an independent metric channel that collects only when its owner flushes.
   * The injected consumer must drain it during its fiber disposal.
   * @param options - exporter, scope, and resource settings selected by the consumer.
   * @returns the caller-owned channel; no state is shared with other channels.
   */
  createMetricReporter(options: MetricReporterOptions): MetricReporter { return new MetricReporter(options) }
}

export type { EventLogOptions, OTelEventRecord, OTelEventScalar, EventLogReporter } from './event-log.ts'
export type { SessionLogProcessorOptions, SessionLogRecord, SessionLogOptions, SessionLogReporter } from './session-log.ts'
export type { LogExporterOptions } from './transport.ts'
export type { MetricReporter, MetricReporterOptions } from './metrics.ts'
export type { TraceReporter, TraceReporterOptions } from './trace.ts'
