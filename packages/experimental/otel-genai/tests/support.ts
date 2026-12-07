import { Context } from '@moonweaveai/cordis'
import { createFakeClock, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import type { EgressAuditEvent } from '@moonweaveai/cantilune-experimental-environment-egress'
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@moonweaveai/cantilune-llm'
import OTel from '@moonweaveai/cantilune-otel'
import SessionStore, { SessionId, type Session } from '@moonweaveai/cantilune-session'
import { ExportResultCode } from '@opentelemetry/core'
import type { PushMetricExporter, ResourceMetrics } from '@opentelemetry/sdk-metrics'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace'
import type ToolRuntime from '@moonweaveai/cantilune-tools'
import { createOtelGenAiPlugin, type Config, type ConfigInput } from '../src/index.ts'

/** Builds a test double that implements only the members a test reads. */
export function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

/** `ctx.otel` over in-memory exporters; the real reporters, queues, and SDK pipelines run. */
export class MemoryOTel extends OTel {
  static spans: ReadableSpan[] = []
  static metricBatches: ResourceMetrics[] = []
  static failMetricExport = false
  static failSpanExport = false
  static failShutdown = false
  /** When set, channel shutdown completes only after this promise settles. */
  static shutdownGate: Promise<void> | undefined
  /** When set, a metric export completes only after this promise settles. */
  static metricGate: Promise<void> | undefined

  override createSpanExporter(): SpanExporter {
    return {
      export: (spans, callback) => {
        MemoryOTel.spans.push(...spans)
        callback(MemoryOTel.failSpanExport ? { code: ExportResultCode.FAILED, error: new Error('collector down') } : { code: ExportResultCode.SUCCESS })
      },
      shutdown: () => (MemoryOTel.failShutdown ? Promise.reject(new Error('shutdown refused')) : MemoryOTel.shutdownGate ?? Promise.resolve()),
    }
  }

  override createMetricExporter(): PushMetricExporter {
    return {
      export: (metrics, callback) => {
        MemoryOTel.metricBatches.push(metrics)
        const result = MemoryOTel.failMetricExport ? { code: ExportResultCode.FAILED, error: new Error('collector down') } : { code: ExportResultCode.SUCCESS }
        if (MemoryOTel.metricGate === undefined) callback(result)
        else void MemoryOTel.metricGate.then(() => { callback(result) })
      },
      forceFlush: () => Promise.resolve(),
      shutdown: () => (MemoryOTel.failShutdown ? Promise.reject(new Error('shutdown refused')) : MemoryOTel.shutdownGate ?? Promise.resolve()),
    }
  }
}

/** Resets the shared in-memory exporters between tests. */
export function resetExporters(): void {
  MemoryOTel.spans = []
  MemoryOTel.metricBatches = []
  MemoryOTel.failMetricExport = false
  MemoryOTel.failSpanExport = false
  MemoryOTel.failShutdown = false
  MemoryOTel.shutdownGate = undefined
  MemoryOTel.metricGate = undefined
}

/** Tool names the fake tool registry of {@link boot} resolves. */
export const REGISTERED_TOOLS: ReadonlySet<string> = new Set(['read_file', 'run_command', 'late_tool'])

/** A booted Cordis context with the plugin under test. */
export interface Booted {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly dispose: () => Promise<void>
  readonly session: (id: string, agentPreset?: string) => Session
  /** Remove a session from the store, publishing `session/disposed`. */
  readonly detach: (session: Session) => void
}

/**
 * Boot `ctx.otel` over memory exporters, `ctx.sessions`, and the plugin.
 * @param config - plugin configuration.
 * @returns the context, fake clock, and a session factory.
 */
export async function boot(config: ConfigInput): Promise<Booted> {
  const ctx = new Context()
  const clock = createFakeClock(new Date(1_700_000_000_000))
  ctx.plugin(MemoryOTel)
  await ctx.plugin(SessionStore)
  ctx.provide('tools', fakeOf<ToolRuntime>({ get: (toolName: string) => REGISTERED_TOOLS.has(toolName) ? {} : undefined }))
  const detachers = new Map<Session, () => void>()
  const plugin = createOtelGenAiPlugin({ clock })
  const fiber = ctx.plugin(plugin, config)
  return {
    ctx, clock,
    dispose: async () => { await fiber.dispose() },
    session: (id, agentPreset) => {
      const session = ctx.sessions.prepare(SessionId(id), agentPreset === undefined ? {} : { meta: { agentPreset } })
      detachers.set(session, ctx.sessions.enter(session))
      ctx.sessions.announce(session)
      return session
    },
    detach: (session) => { detachers.get(session)?.() },
  }
}

/** The plugin's defaults with explicit overrides. */
export function configWith(overrides: Partial<Config>): ConfigInput {
  return { enabled: true, tracesUrl: 'http://127.0.0.1:1/v1/traces', ...overrides }
}

/** Flattened spans for fixture comparison; ids are replaced by parent names so the output is stable. */
export function normalizedSpans(spans: readonly ReadableSpan[]): unknown[] {
  const byId = new Map(spans.map(span => [span.spanContext().spanId, span.name]))
  return spans.map(span => ({
    name: span.name,
    kind: span.kind,
    parent: span.parentSpanContext === undefined ? null : byId.get(span.parentSpanContext.spanId) ?? 'unknown',
    start: span.startTime[0] * 1_000 + Math.round(span.startTime[1] / 1_000_000),
    end: span.endTime[0] * 1_000 + Math.round(span.endTime[1] / 1_000_000),
    status: span.status.code,
    attributes: Object.fromEntries(Object.entries(span.attributes).sort(([a], [b]) => a.localeCompare(b))),
  }))
}

export { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId }

/** One egress audit event. */
export function audit(overrides: Partial<EgressAuditEvent> = {}): EgressAuditEvent {
  return {
    seq: 1, timestamp: 1, component: 'forward-proxy', environmentId: EnvironmentId('env-1'), action: 'http-connect', target: 'example.com:443',
    decision: 'allow', posture: 'balanced', tainted: false, reason: 'allowed', ...overrides,
  }
}
