/**
 * Plugin that provides `ctx.replans`: re-plan proposals raised from signal stories, routed by impact, and applied
 * to the project graph through a registered applier.
 * @module @moonweaveai/dsh-experimental-signals/proposals-plugin
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-org'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-storage-domain'
import { defaultReplanApplier } from './proposals-applier.ts'
import { ReplanInvalid } from './proposals-errors.ts'
import { proposalDomainSpec } from './proposals-schema.ts'
import { ReplanEngine, type ReplanEngineOptions } from './proposals-service.ts'
import type { ReplanService } from './proposals-types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Re-plan proposals: stored, routed by impact, and applied to the project graph once decided. */
    replans: ReplanService
  }
}

const HOUR_MS = 3_600_000

/** Cordis plugin name. */
export const replanPluginName = 'signals-replans'

/** Services the proposal service needs before it starts. */
export const replanInject = ['storageDomain', 'signals', 'residents', 'org', 'humanInbox']

/** Deployment settings. Every field except `ownerPrincipal` is a tunable with a validated default. */
export interface ReplanConfig {
  /** Human principal that decides high-impact proposals in the inbox. */
  ownerPrincipal: string
  /** Largest absolute schedule shift, in days, the circle coordinator may approve. */
  lowImpactMaxScheduleDeltaDays: number
  /** Most changes in a proposal the circle coordinator may approve. */
  lowImpactMaxChanges: number
  /** Whether a proposal that rests on untrusted evidence always goes to the owner. */
  untrustedRequiresOwner: boolean
  /** Most changes in one proposal. */
  maxChanges: number
  /** Serialized JSON cap of one change patch, in UTF-16 units. */
  maxPatchChars: number
  /** Evidence summary cap, in code points. */
  maxSummaryChars: number
  /** Most evidence signals in one proposal. */
  maxEvidenceSignals: number
  /** Most key results, and most projects, in one impact. */
  maxImpactEntries: number
  /** Cap on any id in a proposal, in code points. */
  maxIdChars: number
  /** Hours an undecided proposal waits before it expires. */
  proposalTtlHours: number
  /** Most proposals waiting for a decision or being applied. */
  maxOpenProposals: number
  /** Cap on the change listing in the owner's inbox item, in code points. */
  maxDiffChars: number
}

/** Config as written in cordis.yml. Only `ownerPrincipal` is required. */
export type ReplanConfigInput = Partial<ReplanConfig> & Pick<ReplanConfig, 'ownerPrincipal'>

/** Loader config. Unknown keys are rejected in {@link applyReplans}. */
export const ReplanConfig: z<ReplanConfigInput, ReplanConfig> = z.object({
  ownerPrincipal: z.string().min(1).required(),
  lowImpactMaxScheduleDeltaDays: z.number().min(0).max(365).default(2),
  lowImpactMaxChanges: z.number().step(1).min(1).max(1_000).default(5),
  untrustedRequiresOwner: z.boolean().default(true),
  maxChanges: z.number().step(1).min(1).max(1_000).default(50),
  maxPatchChars: z.number().step(1).min(2).max(1_000_000).default(8_192),
  maxSummaryChars: z.number().step(1).min(1).max(10_000).default(2_000),
  maxEvidenceSignals: z.number().step(1).min(1).max(1_000).default(32),
  maxImpactEntries: z.number().step(1).min(1).max(1_000).default(64),
  maxIdChars: z.number().step(1).min(1).max(1_000).default(200),
  proposalTtlHours: z.number().step(1).min(1).max(8_760).default(168),
  maxOpenProposals: z.number().step(1).min(1).max(100_000).default(200),
  maxDiffChars: z.number().step(1).min(1).max(1_000_000).default(20_000),
})

/** Same-process dependencies of a plugin built by {@link createReplanPlugin}. */
export interface ReplanPluginOptions {
  /** Clock for creation, expiry, and latency. */
  readonly clock: Clock
  /** Mints raw id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for re-plan proposals. */
export interface ReplanPlugin {
  /** Cordis plugin name. */
  readonly name: typeof replanPluginName
  /** Services the proposal service needs before it starts. */
  readonly inject: typeof replanInject
  /** Loader config. */
  readonly Config: typeof ReplanConfig
  /**
   * Start the proposal service.
   * @param ctx - host context with storage, signals, residents, org, and the inbox.
   * @param config - validated config.
   * @returns after `ctx.replans` is provided.
   */
  apply(ctx: Context, config: ReplanConfig): Promise<void>
}

const CONFIG_KEYS = [
  'ownerPrincipal', 'lowImpactMaxScheduleDeltaDays', 'lowImpactMaxChanges', 'untrustedRequiresOwner', 'maxChanges',
  'maxPatchChars', 'maxSummaryChars', 'maxEvidenceSignals', 'maxImpactEntries', 'maxIdChars', 'proposalTtlHours',
  'maxOpenProposals', 'maxDiffChars',
] as const

/**
 * Refuse keys the schema does not define and values that cannot work together.
 * @param config - value passed to `apply`, whether or not the schema parsed it.
 * @throws ReplanInvalid on an unknown key, a blank owner, or a low-impact limit above its general limit.
 */
export function assertReplanConfig(config: ReplanConfig): void {
  const known = new Set<string>(CONFIG_KEYS)
  for (const key of Object.keys(config)) {
    if (!known.has(key)) throw new ReplanInvalid(`unknown config key "${key}"`)
  }
  if (config.ownerPrincipal.trim() === '') throw new ReplanInvalid('ownerPrincipal is blank')
  if (config.lowImpactMaxChanges > config.maxChanges) throw new ReplanInvalid('lowImpactMaxChanges exceeds maxChanges')
}

/**
 * Build a proposal plugin over an explicit clock. {@link replanPlugin} is the same plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createReplanPlugin(options: ReplanPluginOptions): ReplanPlugin {
  return {
    name: replanPluginName,
    inject: replanInject,
    Config: ReplanConfig,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/** Proposal plugin over `systemClock` and random ids. */
export const replanPlugin: ReplanPlugin = createReplanPlugin({ clock: systemClock })

/**
 * Start the proposal service with `systemClock` and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config. Unknown keys throw.
 * @returns after `ctx.replans` is provided.
 */
export async function applyReplans(ctx: Context, config: ReplanConfig): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}

function engineOptions(config: ReplanConfig, options: ReplanPluginOptions, ctx: Context): ReplanEngineOptions {
  const fallbackApplier = defaultReplanApplier(ctx)
  return {
    ...(fallbackApplier === undefined ? {} : { fallbackApplier }),
    clock: options.clock,
    ids: options.ids ?? randomUUID,
    signals: ctx.signals,
    residents: ctx.residents,
    org: ctx.org,
    inbox: ctx.humanInbox,
    ownerPrincipal: config.ownerPrincipal,
    limits: {
      maxChanges: config.maxChanges,
      maxPatchChars: config.maxPatchChars,
      maxSummaryChars: config.maxSummaryChars,
      maxEvidenceSignals: config.maxEvidenceSignals,
      maxImpactEntries: config.maxImpactEntries,
      maxIdChars: config.maxIdChars,
    },
    policy: {
      lowImpactMaxScheduleDeltaDays: config.lowImpactMaxScheduleDeltaDays,
      lowImpactMaxChanges: config.lowImpactMaxChanges,
      untrustedRequiresOwner: config.untrustedRequiresOwner,
    },
    proposalTtlMs: config.proposalTtlHours * HOUR_MS,
    maxOpenProposals: config.maxOpenProposals,
    maxDiffChars: config.maxDiffChars,
    report: (error) => { ctx.logger.warn(error) },
  }
}

async function start(ctx: Context, config: ReplanConfig, options: ReplanPluginOptions): Promise<void> {
  assertReplanConfig(config)
  const domain = await ctx.storageDomain.open(proposalDomainSpec)
  const engine = new ReplanEngine(domain, engineOptions(config, options, ctx))
  ctx.effect(function* () {
    yield async () => {
      await engine.close()
      await domain.close()
    }
    yield ctx.humanInbox.onChange((change) => {
      if (change.item.kind !== 'proposal' || change.type === 'posted') return
      const target = engine.proposals().find(row => row.inboxItemId === change.item.id)
      if (target === undefined || target.state !== 'proposed') return
      engine.settle(target.id).catch((error: unknown) => { ctx.logger.warn(error) })
    })
    yield ctx.provide('replans', engine)
  }, 'signals.replans')
  engine.recover().catch((error: unknown) => { ctx.logger.warn(error) })
}
