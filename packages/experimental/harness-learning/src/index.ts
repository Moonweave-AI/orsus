/**
 * Gated harness learning (`ctx.harnessLearning`): mines failed or costly turns, negative intervention feedback,
 * and watchdog incidents into deterministic eval cases, invokes a learner to propose skill or charter prompt
 * changes only (loudly refusing any agent-loop or plugin edits), gates proposals against both the eval set and
 * a regression set, routes only non-regressing improvements to human approval, and publishes immutable versions.
 * @module @moonweaveai/cantilune-experimental-harness-learning
 */

import type { Context } from '@moonweaveai/cordis'
import { TraceConfig, type TraceConfigInput, type TraceGradeSources, type TraceSessionSource } from '@moonweaveai/cantilune-experimental-bench'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'
import type {} from '@moonweaveai/cantilune-experimental-intervention'
import type {} from '@moonweaveai/cantilune-experimental-watchdog'
import type {} from '@moonweaveai/cantilune-session-query'
import type {} from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-subagent'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import z from '@moonweaveai/schemastery'
import { HarnessLearningError } from './errors.ts'
import { DEFAULT_ALLOWED_TARGET_PREFIXES } from './guard.ts'
import { lookupPorts } from './ports.ts'
import { VersionedSkillPublisher } from './publisher.ts'
import { HarnessLearningServiceImpl } from './service.ts'
import { resolveSettings, type SettingsInput } from './settings.ts'
import type {
  ApprovalPort,
  EvaluationPort,
  LearnerPort,
  NegativeFeedbackSource,
  PublishedVersion,
  SkillPublisherPort,
  WatchdogIncidentSource,
} from './types.ts'

export * from './errors.ts'
export * from './ids.ts'
export * from './types.ts'
export { DEFAULT_ALLOWED_TARGET_PREFIXES, assertAllowedTargetPrefixes, assertProposalEditAllowed, validateProposalDraft } from './guard.ts'
export { mineIncidents, type MinerRuntime } from './miner.ts'
export { extractEvalCasesFromIncidents } from './extractor.ts'
export { aggregateEvaluationOutcomes, evaluateProposalGate } from './gate.ts'
export { VersionedSkillPublisher, type VersionedSkillPublisherOptions } from './publisher.ts'
export {
  LEARNER_OUTPUT_SCHEMA,
  benchRegressionEvaluationPort,
  buildLearnerPrompt,
  humanInboxApprovalPort,
  interventionNegativeFeedbackSource,
  lookupPorts,
  subagentLearnerPort,
  watchdogIncidentSource,
  type CordisServiceLookups,
  type LearnerSubagentStarter,
  type LookedUpPorts,
} from './ports.ts'
export { resolveSettings, type HarnessLearningSettings, type LearnerModelRoute, type SettingsInput } from './settings.ts'
export { HarnessLearningServiceImpl, type HarnessLearningServiceOptions } from './service.ts'

/** Cordis plugin name. */
export const name = 'harness-learning'

/** Services required before `ctx.harnessLearning` mounts; optional Cordis services are looked up lazily per stage. */
export const inject: readonly string[] = []

/** Deployment configuration of `@moonweaveai/cantilune-experimental-harness-learning`. */
export interface Config {
  /** Thresholds used when mining Session logs with the bench deterministic trace graders. */
  traceThresholds: TraceConfig
  /** Largest accepted pass-rate drop on the regression set, in `[0, 1]`; `0` requires zero regressions. */
  regressionTolerance: number
  /** Smallest required pass-rate or score gain on the extracted eval set, in `(0, 1]`. */
  minEvalImprovement: number
  /** Maximum incidents returned by one mining pass. */
  maxMinedIncidents: number
  /** Maximum eval cases extracted in one pass. */
  maxEvalCases: number
  /** Allowed relative POSIX path prefixes for skill or charter prompt edits; loop, plugin, and code paths are refused. */
  allowedTargetPrefixes: string[]
  /** Registered subagent provider that runs the learner in this process. */
  subagentProvider: string
  /** Model provider route of the learner subagent; empty with an empty `learnerModel` leaves it unconfigured. */
  learnerProvider: string
  /** Model id of the learner subagent. */
  learnerModel: string
  /** Optional default `ctx.bench` regression suite id. */
  regressionSuite: string
  /** Milliseconds an inbox approval request may wait before expiring. */
  approvalTimeoutMs: number
  /** Maximum stored notifications inspected when mining negative intervention feedback. */
  feedbackLookupLimit: number
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Omit<Config, 'traceThresholds'>> & {
  traceThresholds?: TraceConfigInput
}

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  traceThresholds: TraceConfig.default({}),
  regressionTolerance: z.number().min(0).max(1).default(0),
  minEvalImprovement: z.number().min(0.0001).max(1).default(0.05),
  maxMinedIncidents: z.number().step(1).min(1).default(100),
  maxEvalCases: z.number().step(1).min(1).default(50),
  allowedTargetPrefixes: z.array(z.string().min(1)).min(1).default([...DEFAULT_ALLOWED_TARGET_PREFIXES]),
  subagentProvider: z.string().min(1).default('spawn'),
  learnerProvider: z.string().default(''),
  learnerModel: z.string().default(''),
  regressionSuite: z.string().default(''),
  approvalTimeoutMs: z.number().step(1).min(1).default(86_400_000),
  feedbackLookupLimit: z.number().step(1).min(1).default(1000),
})

const KNOWN_CONFIG_KEYS: readonly string[] = [
  'traceThresholds',
  'regressionTolerance',
  'minEvalImprovement',
  'maxMinedIncidents',
  'maxEvalCases',
  'allowedTargetPrefixes',
  'subagentProvider',
  'learnerProvider',
  'learnerModel',
  'regressionSuite',
  'approvalTimeoutMs',
  'feedbackLookupLimit',
]

/** Same-process dependencies accepted by {@link createHarnessLearningPlugin}; absent ports default to Cordis services. */
export interface HarnessLearningPluginOptions {
  /** Trace reader overriding `ctx.sessionQuery`. */
  readonly traceSource?: TraceSessionSource | undefined
  /** Trace grader sources overriding `ctx.intervention`. */
  readonly gradeSources?: TraceGradeSources | undefined
  /** Negative feedback source overriding `ctx.intervention`. */
  readonly feedbackSource?: NegativeFeedbackSource | undefined
  /** Watchdog incident source overriding `ctx.watchdog`. */
  readonly watchdogSource?: WatchdogIncidentSource | undefined
  /** Learner port overriding `ctx.subagents`. */
  readonly learner?: LearnerPort | undefined
  /** Evaluation port overriding `ctx.bench`. */
  readonly evaluator?: EvaluationPort | undefined
  /** Human approval gate overriding `ctx.humanInbox`. */
  readonly approval?: ApprovalPort | undefined
  /** Versioned skill/charter publisher overriding {@link VersionedSkillPublisher}. */
  readonly publisher?: SkillPublisherPort | undefined
  /** Initial immutable published versions seeded into the default publisher. */
  readonly initialVersions?: readonly PublishedVersion[] | undefined
  /** Clock stamping proposals, approvals, and publications; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
}

/** Cordis plugin object providing `ctx.harnessLearning`. */
export interface HarnessLearningPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Validate configuration and mount `ctx.harnessLearning`.
   * @param ctx - Host Cordis context.
   * @param config - validated plugin configuration.
   * @throws HarnessLearningError when configuration contains an unknown key, half-set model route, or forbidden target prefix.
   */
  apply(ctx: Context, config: Config): void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the harness-learning plugin over explicit same-process ports; the module itself is the plugin over
 * Cordis services.
 * @param options - explicit ports, initial published versions, and clock.
 * @returns Cordis plugin object.
 */
export function createHarnessLearningPlugin(options: HarnessLearningPluginOptions): HarnessLearningPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => {
      start(ctx, config, options)
    },
  }
}

/**
 * Mount `ctx.harnessLearning` over the Host's Cordis services.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @throws HarnessLearningError when configuration contains an unknown key, half-set model route, or forbidden target prefix.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {})
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: HarnessLearningPluginOptions): void {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) {
    throw new HarnessLearningError(`harness-learning: unknown config key "${unknownKey}"`, 'HARNESS_LEARNING_INVALID_CONFIG')
  }
  const settings = resolveSettings(config satisfies SettingsInput)
  const clock = options.clock ?? systemClock
  const defaults = lookupPorts(
    {
      sessionQuery: () => ctx.get('sessionQuery'),
      intervention: () => ctx.get('intervention'),
      watchdog: () => ctx.get('watchdog'),
      subagents: () => ctx.get('subagents'),
      bench: () => ctx.get('bench'),
      humanInbox: () => ctx.get('humanInbox'),
      skills: () => ctx.get('skills'),
    },
    settings,
    clock,
  )

  let ownedPublisher: VersionedSkillPublisher | undefined
  let publisher: SkillPublisherPort
  if (options.publisher !== undefined) {
    publisher = options.publisher
  } else {
    ownedPublisher = new VersionedSkillPublisher({
      allowedTargetPrefixes: settings.allowedTargetPrefixes,
      skills: () => ctx.get('skills'),
      clock,
      initialVersions: options.initialVersions,
    })
    publisher = ownedPublisher
  }

  const gradeSources = options.gradeSources
  const service = new HarnessLearningServiceImpl({
    settings,
    traceSource: options.traceSource === undefined ? defaults.traceSource : () => options.traceSource,
    gradeSources: gradeSources === undefined ? defaults.gradeSources : () => gradeSources,
    feedbackSource: options.feedbackSource === undefined ? defaults.feedbackSource : () => options.feedbackSource,
    watchdogSource: options.watchdogSource === undefined ? defaults.watchdogSource : () => options.watchdogSource,
    learner: options.learner ?? defaults.learner,
    evaluator: options.evaluator ?? defaults.evaluator,
    approval: options.approval ?? defaults.approval,
    publisher,
    onPublished: (version) => {
      ctx.emit('harness-learning/published', version)
    },
    clock,
    onDispose: () => {
      ownedPublisher?.dispose()
    },
  })

  // Cordis runs yielded disposers in reverse: withdraw `ctx.harnessLearning`, then abort in-flight work and clean up.
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
    }
    yield ctx.provide('harnessLearning', service)
  }, 'harness-learning.service')
}
