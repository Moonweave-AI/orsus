/**
 * Signal pipeline. Provided as `ctx.signals`.
 * Feed items, message observations, webhook deliveries, Space events, and A2A
 * tasks become normalized signals, then stories inside a 72-hour window.
 * @module @moonweaveai/dsh-experimental-signals
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-storage-domain'
import { SignalsInvalid } from './errors.ts'
import { signalDomainSpec, storyDomainSpec } from './schema.ts'
import { SignalsEngine, type SignalsEngineOptions, type StoryDomain } from './service.ts'
import type { SignalsService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './normalize.ts'
export * from './cluster.ts'
export * from './score.ts'
export * from './adapt.ts'
export * from './subscribe.ts'
export { SignalsEngine } from './service.ts'
export * from './proposals-types.ts'
export * from './proposals-errors.ts'
export * from './proposals-schema.ts'
export * from './proposals-impact.ts'
export * from './proposals-plugin.ts'
export { ReplanEngine, AUTHOR_MIN_LEVEL, COORDINATOR_AGENT_MIN_LEVEL } from './proposals-service.ts'
export type { ProposalDomain, ReplanEngineOptions } from './proposals-service.ts'
export type { SignalDomain, SignalsEngineOptions, StoryDomain } from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Normalized signals, clustered stories, and watch-duty delivery. */
    signals: SignalsService
  }
}

/** Cordis plugin name. */
export const name = 'signals'

/** Services the pipeline needs before it starts. */
export const inject = ['storageDomain', 'duties', 'residents']

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

/** Deployment settings. Every field is a tunable with a validated default. */
export interface Config {
  /** Hours. A story's published-time span cannot grow past this. */
  storyWindowHours: number
  /** Days of other stories that reduce novelty. */
  noveltyWindowDays: number
  /** Stories at or above this relevance are delivered to matching watch duties. */
  relevanceThreshold: number
  /**
   * Minimum overlap coefficient against a story's anchor entities.
   * `1` means the smaller entity set is contained in the larger one.
   */
  entityOverlapMin: number
  /** Minimum cosine of the local token embedding. */
  embeddingSimilarityMin: number
  /** Width of the local token-hash embedding. Changing it rebuilds centroids as signals join. */
  embeddingDimensions: number
  /** Flattened body cap, in code points. */
  maxBodyChars: number
  /** Flattened title cap, in code points. */
  maxTitleChars: number
  /** Raw title-plus-body cap, in code points. Larger items are rejected. */
  maxSignalChars: number
  /** URL cap, in code points. */
  maxUrlChars: number
  /** Dedupe key cap. Longer keys are stored as a sha256 digest. */
  maxDedupeChars: number
  /** Most entity tags stored on a signal or story. */
  maxEntities: number
  /** Most signal ids stored on one story. Further matches increment `overflow` and are not stored. */
  maxSignalsPerStory: number
  /** Maximum records from one source in a story. */
  maxSignalsPerSource: number
  /** Maximum retained stories; oldest stories are evicted with their signals. */
  maxStories: number
  /** Maximum stored signals, including unattached records. */
  maxSignals: number
  /** Source string cap, in code points. */
  maxSourceChars: number
  /** Credibility used when `sourceCredibility` has no row for a source. */
  defaultCredibility: number
  /** Exact source string to credibility weight, in `[0, 1]`. */
  sourceCredibility: SourceCredibility[]
}

/** One credibility row in {@link Config.sourceCredibility}. */
export interface SourceCredibility {
  /** Exact source string the weight applies to. */
  source: string
  /** Credibility weight in `[0, 1]`. */
  weight: number
}

/** Config as written in cordis.yml. Every field may be omitted. */
export type ConfigInput = Partial<Config>

/** Loader config. Unknown keys are rejected in {@link apply}. */
export const Config: z<ConfigInput, Config> = z.object({
  storyWindowHours: z.number().step(1).min(1).max(336).default(72),
  noveltyWindowDays: z.number().step(1).min(1).max(365).default(30),
  relevanceThreshold: z.number().min(0).max(1).default(0.25),
  entityOverlapMin: z.number().min(0).max(1).default(1),
  embeddingSimilarityMin: z.number().min(0).max(1).default(0.55),
  embeddingDimensions: z.number().step(1).min(8).max(512).default(64),
  maxBodyChars: z.number().step(1).min(1).max(100_000).default(4_000),
  maxTitleChars: z.number().step(1).min(1).max(1_000).default(200),
  maxSignalChars: z.number().step(1).min(1).max(2_000_000).default(100_000),
  maxUrlChars: z.number().step(1).min(1).max(8_000).default(2_000),
  maxDedupeChars: z.number().step(1).min(71).max(1_024).default(512),
  maxEntities: z.number().step(1).min(1).max(128).default(32),
  maxSignalsPerStory: z.number().step(1).min(1).max(100_000).default(10_000),
  maxSignalsPerSource: z.number().step(1).min(1).max(100_000).default(20),
  maxStories: z.number().step(1).min(1).max(100_000).default(1_000),
  maxSignals: z.number().step(1).min(1).max(1_000_000).default(10_000),
  maxSourceChars: z.number().step(1).min(1).max(500).default(200),
  defaultCredibility: z.number().min(0).max(1).default(0.4),
  sourceCredibility: z.array(z.object({
    source: z.string().min(1).required(),
    weight: z.number().min(0).max(1).required(),
  })).default([]),
})

/** Same-process dependencies of a plugin built by {@link createSignalsPlugin}. */
export interface SignalsPluginOptions {
  /** Clock for receipt times and novelty. */
  readonly clock: Clock
  /** Mints raw id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for the signal pipeline. */
export interface SignalsPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Services the pipeline needs before it starts. */
  readonly inject: typeof inject
  /** Loader config. */
  readonly Config: typeof Config
  /**
   * Start the pipeline.
   * @param ctx - host context with storage, duties, and residents.
   * @param config - validated config.
   * @returns after `ctx.signals` is provided.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

const CONFIG_KEYS = [
  'storyWindowHours', 'noveltyWindowDays', 'relevanceThreshold', 'entityOverlapMin',
  'embeddingSimilarityMin', 'embeddingDimensions', 'maxBodyChars', 'maxTitleChars',
  'maxSignalChars', 'maxUrlChars', 'maxDedupeChars', 'maxEntities', 'maxSignalsPerStory',
  'maxSignalsPerSource', 'maxStories', 'maxSignals', 'maxSourceChars', 'defaultCredibility', 'sourceCredibility',
] as const

/**
 * Refuse keys the schema does not define and repeated credibility rows.
 * @param config - value passed to `apply`, whether or not the schema parsed it.
 */
export function assertSignalsConfig(config: Config): void {
  const known = new Set<string>(CONFIG_KEYS)
  for (const key of Object.keys(config)) {
    if (!known.has(key)) throw new SignalsInvalid(`unknown config key "${key}"`)
  }
  const seen = new Set<string>()
  for (const row of config.sourceCredibility) {
    if (seen.has(row.source)) throw new SignalsInvalid(`credibility for source "${row.source}" is listed twice`)
    seen.add(row.source)
  }
}

/**
 * Build a signals plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createSignalsPlugin(options: SignalsPluginOptions): SignalsPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Start the pipeline with `systemClock` and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config. Unknown keys and repeated sources throw.
 * @returns after `ctx.signals` is provided.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}

function engineOptions(config: Config, clock: Clock, ids: () => string, ctx: Context): SignalsEngineOptions {
  return {
    clock,
    ids,
    duties: ctx.duties,
    residents: ctx.residents,
    limits: {
      maxBodyChars: config.maxBodyChars,
      maxTitleChars: config.maxTitleChars,
      maxSignalChars: config.maxSignalChars,
      maxUrlChars: config.maxUrlChars,
      maxDedupeChars: config.maxDedupeChars,
      maxEntities: config.maxEntities,
      maxSourceChars: config.maxSourceChars,
      embeddingDimensions: config.embeddingDimensions,
    },
    storyWindowMs: config.storyWindowHours * HOUR_MS,
    noveltyWindowMs: config.noveltyWindowDays * DAY_MS,
    relevanceThreshold: config.relevanceThreshold,
    entityOverlapMin: config.entityOverlapMin,
    embeddingSimilarityMin: config.embeddingSimilarityMin,
    maxSignalsPerStory: config.maxSignalsPerStory,
    maxSignalsPerSource: config.maxSignalsPerSource,
    maxStories: config.maxStories,
    maxSignals: config.maxSignals,
    defaultCredibility: config.defaultCredibility,
    sourceCredibility: config.sourceCredibility,
    report: (error) => { ctx.logger.warn(error) },
  }
}

async function closeOpened(
  signalDomain: { close(): Promise<void> },
  storyDomain: { close(): Promise<void> } | undefined,
): Promise<void> {
  await signalDomain.close()
  if (storyDomain !== undefined) await storyDomain.close()
}

async function start(ctx: Context, config: Config, options: SignalsPluginOptions): Promise<void> {
  assertSignalsConfig(config)
  const signalDomain = await ctx.storageDomain.open(signalDomainSpec)
  let storyDomain: StoryDomain | undefined
  try {
    storyDomain = await ctx.storageDomain.open(storyDomainSpec)
    const engine = new SignalsEngine(
      signalDomain,
      storyDomain,
      engineOptions(config, options.clock, options.ids ?? randomUUID, ctx),
    )
    await engine.recover()
    const active = engine
    const stories = storyDomain
    ctx.effect(function* () {
      yield async () => {
        await active.close()
        await stories.close()
        await signalDomain.close()
      }
      yield ctx.provide('signals', active)
    }, 'signals.service')
  } catch (error) {
    await closeOpened(signalDomain, storyDomain)
    throw error
  }
}
