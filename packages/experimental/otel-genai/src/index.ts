/**
 * OpenTelemetry GenAI spans and environment metrics, exported through `ctx.otel` channels.
 * Off by default; spans carry no prompt, completion, or tool content unless `captureContent` is set.
 * @module @moonweaveai/cantilune-experimental-otel-genai
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-environment-egress'
import { APP_IDENTITY } from '@moonweaveai/cantilune-llm'
import type { MetricReporter, TraceReporter } from '@moonweaveai/cantilune-otel'
import type {} from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-tools'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock, type TimerHandle } from '@moonweaveai/cantilune-util-time'
import { createEgressDecisionCounter, observeEnvironments } from './environment-metrics.ts'
import { GenAiSpanRecorder } from './spans.ts'

export * from './environment-metrics.ts'
export * from './scrub.ts'
export * from './spans.ts'

/** Cordis plugin name. */
export const name = 'otel-genai'

/** Services required before the plugin starts; the environment service is joined when it mounts. */
export const inject: string[] = ['otel', 'sessions']

/** Deployment configuration of `@moonweaveai/cantilune-experimental-otel-genai`. */
export interface Config {
  /** Export spans and metrics. When `false` the plugin allocates no reporter, timer, or listener. */
  enabled: boolean
  /** Full OTLP traces endpoint; spans are exported only when set. */
  tracesUrl: string | undefined
  /** Full OTLP metrics endpoint; environment metrics are exported only when set. */
  metricsUrl: string | undefined
  /** Explicit headers for both endpoints; ambient credentials are not inherited. */
  headers: Record<string, string>
  /** Milliseconds one export request may take. */
  timeoutMillis: number
  /** Attach prompt, completion, and tool argument or result text to spans after credential and Host path scrubbing. */
  captureContent: boolean
  /** Characters kept of each captured text value; applies only with `captureContent`. */
  maxContentChars: number
  /** Milliseconds teardown waits for the final metric collection and both channel drains before abandoning them. */
  shutdownTimeoutMillis: number
  /** Count-based span batching. */
  processor: {
    /** Spans waiting for export before new ones are dropped. */
    maxQueueSize: number
    /** Spans per export request; at most `maxQueueSize`. */
    maxExportBatchSize: number
    /** Milliseconds between batch exports. */
    scheduledDelayMillis: number
  }
  /** Environment metric collection. */
  metrics: {
    /** Seconds between collections of every running environment. */
    intervalSeconds: number
  }
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  enabled: z.boolean().default(false),
  tracesUrl: z.union([z.string().min(1), z.const(undefined)]),
  metricsUrl: z.union([z.string().min(1), z.const(undefined)]),
  headers: z.dict(z.string()).default({}),
  timeoutMillis: z.number().step(1).min(1).max(600_000).default(10_000),
  captureContent: z.boolean().default(false),
  shutdownTimeoutMillis: z.number().step(1).min(1).max(600_000).default(5_000),
  maxContentChars: z.number().step(1).min(1).max(1_000_000).default(4_096),
  processor: z.object({
    maxQueueSize: z.number().step(1).min(1).default(2_048),
    maxExportBatchSize: z.number().step(1).min(1).default(512),
    scheduledDelayMillis: z.number().step(1).min(1).max(600_000).default(5_000),
  }).default({ maxQueueSize: 2_048, maxExportBatchSize: 512, scheduledDelayMillis: 5_000 }),
  metrics: z.object({
    intervalSeconds: z.number().step(1).min(1).max(86_400).default(60),
  }).default({ intervalSeconds: 60 }),
})

const KNOWN_CONFIG_KEYS: readonly string[] = [
  'enabled', 'tracesUrl', 'metricsUrl', 'headers', 'timeoutMillis', 'shutdownTimeoutMillis', 'captureContent', 'maxContentChars', 'processor', 'metrics',
]

function checkUrl(key: 'tracesUrl' | 'metricsUrl', value: string | undefined): void {
  if (value === undefined) return
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    // Re-thrown as a configuration error naming the key; the value stays out of the message.
    throw new Error(`otel-genai: \`${key}\` is not a valid URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`otel-genai: \`${key}\` must be an http(s) URL`)
}

function validateConfigAtLoad(config: Config): void {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`otel-genai: unknown config key "${unknownKey}"`)
  if (!config.enabled) return
  if (config.tracesUrl === undefined && config.metricsUrl === undefined) {
    throw new Error('otel-genai: `enabled` needs `tracesUrl`, `metricsUrl`, or both')
  }
  if (config.captureContent && config.tracesUrl === undefined) throw new Error('otel-genai: `captureContent` needs `tracesUrl`; only spans carry content')
  checkUrl('tracesUrl', config.tracesUrl)
  checkUrl('metricsUrl', config.metricsUrl)
  if (config.processor.maxExportBatchSize > config.processor.maxQueueSize) {
    throw new Error('otel-genai: `processor.maxExportBatchSize` must not exceed `processor.maxQueueSize`')
  }
}

/** Same-process dependencies accepted by {@link createOtelGenAiPlugin}. */
export interface OtelGenAiPluginOptions {
  /** Clock owning the metric collection timer. */
  readonly clock: Clock
}

/** Cordis plugin object for `@moonweaveai/cantilune-experimental-otel-genai`. */
export interface OtelGenAiPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Configuration schema. */
  readonly Config: typeof Config
  /** Plugin entry. */
  readonly apply: (ctx: Context, config: Config) => void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the plugin over an explicit clock; the module itself is the plugin over `systemClock`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createOtelGenAiPlugin(options: OtelGenAiPluginOptions): OtelGenAiPlugin {
  return { name, inject, Config, apply: (ctx, config) => { start(ctx, config, options) } }
}

/**
 * Start the span and metric channels selected by `config`.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @throws Error when the configuration is invalid; nothing registers.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: OtelGenAiPluginOptions): void {
  validateConfigAtLoad(config)
  if (!config.enabled) return
  const { clock } = options
  const resourceAttributes = { 'service.name': APP_IDENTITY.product, 'service.version': APP_IDENTITY.version }
  const scope = { name: '@moonweaveai/cantilune-experimental-otel-genai', version: APP_IDENTITY.version }
  const exporter = { headers: config.headers, timeoutMillis: config.timeoutMillis }
  const warn = (message: string, error?: unknown): void => { ctx.logger.warn(message, error) }

  const traces: TraceReporter | undefined = config.tracesUrl === undefined ? undefined : ctx.otel.createTraceReporter({
    exporter: ctx.otel.createSpanExporter({ ...exporter, url: config.tracesUrl }),
    resourceAttributes, scope, processor: config.processor,
    onFailure: (message, error) => { warn(message, error) },
  })
  const metrics: MetricReporter | undefined = config.metricsUrl === undefined ? undefined : ctx.otel.createMetricReporter({
    exporter: ctx.otel.createMetricExporter({ ...exporter, url: config.metricsUrl }), resourceAttributes, scope,
  })

  const recorder = traces === undefined ? undefined
    : new GenAiSpanRecorder(
      traces.tracer,
      { captureContent: config.captureContent, maxContentChars: config.maxContentChars },
      toolName => ctx.get('tools')?.get(toolName) !== undefined,
    )
  if (recorder !== undefined) {
    ctx.on('session/event', (session, event) => { recorder.observe({ id: session.id, agentPreset: session.header.agentPreset }, event) })
    ctx.on('session/disposed', (session) => { recorder.closeSession(session.id) })
  }

  let timer: TimerHandle | undefined
  let collecting: Promise<void> = Promise.resolve()
  let disposed = false
  const collect = (): Promise<void> => {
    const next = collecting.then(async () => {
      try { await metrics?.forceFlush() } catch (error: unknown) { warn('Environment metric export failed', error) }
    })
    collecting = next
    return next
  }
  if (metrics !== undefined) {
    const arm = (): void => {
      timer = clock.setTimeout(() => {
        timer = undefined
        void collect().then(() => { if (!disposed) arm() })
      }, config.metrics.intervalSeconds * 1_000)
    }
    const countDecision = createEgressDecisionCounter(metrics.meter)
    ctx.on('egress/audit', (event) => { countDecision(event) })
    void ctx.inject(['environments'], (scope) => {
      scope.effect(() => observeEnvironments(metrics.meter, scope.environments, (id, error) => {
        warn(`Could not read statistics of environment '${id}'.`, error)
      }))
    })
    arm()
  }

  ctx.effect(function* () {
    yield async () => {
      disposed = true
      if (timer !== undefined) clock.clearTimeout(timer)
      recorder?.closeAll()
      const drain = async (): Promise<void> => {
        await collect()
        for (const result of await Promise.allSettled([traces?.shutdown(), metrics?.shutdown()])) {
          if (result.status === 'rejected') warn('OpenTelemetry channel shutdown failed', result.reason)
        }
      }
      await new Promise<void>((settle) => {
        const deadline = clock.setTimeout(() => {
          warn(`OpenTelemetry drain exceeded ${config.shutdownTimeoutMillis}ms; remaining exports were abandoned`)
          settle()
        }, config.shutdownTimeoutMillis)
        void drain().then(() => { clock.clearTimeout(deadline); settle() })
      })
    }
  }, 'otel-genai.channels')
}
