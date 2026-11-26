/**
 * Workforce: the resident lifecycle state machine, requisitions with owner approval through the human inbox,
 * and drafting signals. Provided as `ctx.workforce`.
 * @module @moonweaveai/dsh-experimental-workforce
 */

import { organizationOwner } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-org'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-task-market'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { AssemblyConfig, createAssemblyPlugin } from './assembly-plugin.ts'
import type { AssemblyConfigInput } from './assembly-plugin.ts'
import { openChecked } from './assembly-open.ts'
import { experimentAdmissionHook } from './experiments-admission.ts'
import { dutyActivationReader } from './experiments-ledger.ts'
import { ExperimentProvider } from './experiments.ts'
import type { ExperimentService } from './experiments-types.ts'
import { experimentDomainSpec } from './experiments-schema.ts'
import { requisitionDomainSpec, workforceProbationMigration, workforceRecordDomainSpec, workforceReviewSessionDomainSpec } from './schema.ts'
import { registerOffboarding } from './offboarding.ts'
import { mountOffboardingProfile, OffboardingProfileConfig } from './offboarding-profile.ts'
import { openCredentialGrants, type OpenedCredentialGrants } from './credential-access.ts'
import { mountResidentRevocation } from './revocation-host.ts'
import type { ResidentRevocationService } from './revocation.ts'
import { ScorecardProvider } from './scorecard.ts'
import { scorecardDomainSpec } from './scorecard-schema.ts'
import type { ScorecardService } from './scorecard-types.ts'
import { WorkforceAdmission } from './admission.ts'
import { WorkforceProvider } from './service.ts'
import type { CapabilityGapSource, WorkforceDomains } from './service.ts'
import type { ResidentCredentialGrants } from './credential-grants.ts'
import type { WorkforceService } from './types.ts'

export * from './probation-runtime-files.ts'
export * from './probation.ts'
export * from './probation-schema.ts'
export * from './probation-graders.ts'
export * from './probation-hidden-tests.ts'
export * from './probation-loader.ts'
export * from './probation-errors.ts'
export * from './probation-plugin.ts'
export * from './skills-errors.ts'
export * from './skills-types.ts'
export * from './skills-schema.ts'
export * from './skills-draft.ts'
export * from './skills-judge.ts'
export { SkillPromotionProvider } from './skills.ts'
export type { SkillExecution, SkillPromotionLimits, SkillPromotionProviderOptions, SkillRunRequest } from './skills.ts'
export { approvedSkillProvider, approvedSkillSource, createSkillLoaderPlugin, skillLoaderInject, skillLoaderName } from './skills-loader-plugin.ts'
export {
  SkillPromotionConfig, createSkillPromotionPlugin, skillPromotionInject, skillPromotionName,
} from './skills-plugin.ts'
export type { SkillPromotionConfigInput, SkillPromotionPluginOptions } from './skills-plugin.ts'
export * from './types.ts'
export * from './errors.ts'
export * from './offboarding-integrity.ts'
export * from './offboarding.ts'
export * from './offboarding-schema.ts'
export * from './offboarding-handoffs.ts'
export * from './offboarding-host.ts'
export * from './credential-grants.ts'
export * from './revocation.ts'
export { pendingOffboardings } from './offboarding-pending.ts'
export * from './schema.ts'
export * from './scorecard-types.ts'
export * from './scorecard-errors.ts'
export * from './scorecard-schema.ts'
export { ScorecardProvider } from './scorecard.ts'
export type { ScorecardLimits, ScorecardProviderOptions } from './scorecard.ts'
export { WorkforceAdmission } from './admission.ts'
export { installCredentialAccess, openCredentialGrants, type OpenedCredentialGrants } from './credential-access.ts'
export { WorkforceProvider } from './service.ts'
export * from './assembly-types.ts'
export * from './assembly-errors.ts'
export { personaText, mergedBudget, RoleAssembler } from './assembly.ts'
export type { AssemblerOptions, AssemblyLimits } from './assembly.ts'
export { RoleTemplateRegistry } from './assembly-registry.ts'
export { assemblyProgressSchema, roleTemplateDomainSpec, roleTemplateSchema, templateKey } from './assembly-schema.ts'
export type { AssemblyProgress } from './assembly-schema.ts'
export { SEED_ROLE_TEMPLATES } from './assembly-templates.ts'
export { AssemblyConfig, assemblyInject, assemblyName, createAssemblyPlugin } from './assembly-plugin.ts'
export type { AssemblyConfigInput, AssemblyPluginOptions } from './assembly-plugin.ts'
export type { CapabilityGapSource, WorkforceDomains, WorkforceLimits, WorkforceProviderOptions } from './service.ts'
export { ExperimentProvider } from './experiments.ts'
export type { ExperimentProviderOptions } from './experiments.ts'
export { assertExperimentLimits } from './experiments-config.ts'
export type { ExperimentLimits } from './experiments-config.ts'
export * from './experiments-errors.ts'
export { experimentDomainSpec, experimentTrialSchema } from './experiments-schema.ts'
export * from './experiments-types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Resident lifecycle, requisitions, approval guards, and drafting signals. */
    workforce: WorkforceService
    /** Biweekly scorecards of active residents and the metric sources that feed them. */
    scorecards: ScorecardService
    /** Admission precondition for workforce reconciliation and offboarding or archived records. */
    workforceAdmission: WorkforceAdmission
    /** Credential grants for residents. Workforce publishes the ledger and enforces it on every credential access. */
    workforceCredentialGrants: ResidentCredentialGrants
    /** Access removal, present while duties, resident controls, the bus, the inbox, Space, and Session storage are. */
    residentRevocation: ResidentRevocationService
    /** Charter and skill trials that alternate on one duty and keep the better scorecard. */
    experiments: ExperimentService
  }
}

/** Cordis plugin name. */
export const name = 'workforce'

/** Cordis injected services. The task market is read when present and is not required. */
export const inject = ['storageDomain', 'humanInbox', 'org', 'residents']

/** Configuration of the workforce plugin. */
export interface Config {
  /** Human principal who decides standing requisitions and every offboarding and rehire. */
  ownerPrincipal: string
  /** Days a resident may stay dormant before offboarding for dormancy is due. */
  dormancyRetentionDays: number
  /** Longest engagement of a temporary resident, in days. */
  temporaryMaxDays: number
  /** Highest daily cost limit a temporary requisition may request, in US dollars. */
  temporaryMaxDailyCostUsd: number
  /** Lowest probation pass rate, from 0 to 1, that activates a resident. */
  probationPassRate: number
  /** Hires and rehires allowed in any 7 days. */
  maxHiresPerWeek: number
  /** Non-archived residents allowed in one circle. */
  maxHeadcountPerCircle: number
  /** Active threads per member above which a circle counts as loaded for the day. */
  overloadThreadsPerMember: number
  /** Consecutive loaded days that raise an overload signal. */
  overloadDays: number
  /** Minutes between capability-gap scans when the task market is loaded. */
  gapScanMinutes: number
  /** Days in one scorecard review period. */
  scorecardPeriodDays: number
  /** Minutes between checks for a period without scorecards. */
  scorecardCheckMinutes: number
  /** Missed metrics, of seven, that make a scorecard below target. */
  scorecardMinMissedMetrics: number
  /** Below-target review periods an improvement lasts before failed-improvement offboarding is due. */
  scorecardImprovementPeriods: number
  /** Seconds a metric source may take to read one resident before that resident fails. */
  scorecardSourceTimeoutSeconds: number
  /** Lowest first-pass acceptance rate, from 0 to 1. */
  scorecardMinFirstPassAcceptance: number
  /** Highest cost per accepted task, in US dollars. */
  scorecardMaxCostPerAcceptedTaskUsd: number
  /** Lowest deadline adherence rate, from 0 to 1. */
  scorecardMinDeadlineAdherence: number
  /** Lowest useful-proactive rate, from 0 to 1. */
  scorecardMinUsefulProactiveRate: number
  /** Lowest positive share of peer feedback, from 0 to 1. */
  scorecardMinPeerFeedback: number
  /** Most safety events in one review period. */
  scorecardMaxSafetyEvents: number
  /** Fewest activations per week. */
  scorecardMinWeeklyActivations: number
  /** Days two charter or skill versions run on one duty before the trial keeps one. */
  experimentDays: number
  /** Minutes between duty-ledger reads and trial settlement. */
  experimentCheckMinutes: number
  /** Most duty-ledger rows read for one resident in one check. */
  experimentLedgerLimit: number
  /** Most triggers one trial records. */
  experimentMaxAssignments: number
  /** Fewest observations on each version before a metric can decide the winner. */
  experimentMinSample: number
  /** Resident assembly from role templates; absent, no assembler is registered and `assemble` fails. */
  assembly?: AssemblyConfig | undefined
  /** Execute approved offboarding through the live organization, Space and Session providers. */
  offboarding?: OffboardingProfileConfig | undefined
}

/** Config input as written in cordis.yml. `ownerPrincipal` is required; `assembly` needs `spaceId`. */
export type ConfigInput = Partial<Omit<Config, 'assembly'>> & Pick<Config, 'ownerPrincipal'> & {
  assembly?: AssemblyConfigInput | undefined
}

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  ownerPrincipal: z.string().min(1).required(),
  dormancyRetentionDays: z.number().step(1).min(1).default(45),
  temporaryMaxDays: z.number().step(1).min(1).default(14),
  temporaryMaxDailyCostUsd: z.number().min(0.01).default(5),
  probationPassRate: z.number().min(0).max(1).default(0.75),
  maxHiresPerWeek: z.number().step(1).min(1).default(2),
  maxHeadcountPerCircle: z.number().step(1).min(1).default(12),
  overloadThreadsPerMember: z.number().min(0).default(4),
  overloadDays: z.number().step(1).min(1).default(3),
  gapScanMinutes: z.number().step(1).min(1).default(15),
  scorecardPeriodDays: z.number().step(1).min(1).default(14),
  scorecardCheckMinutes: z.number().step(1).min(1).max(10_080).default(60),
  scorecardMinMissedMetrics: z.number().step(1).min(1).max(7).default(2),
  scorecardImprovementPeriods: z.number().step(1).min(1).default(2),
  scorecardSourceTimeoutSeconds: z.number().step(1).min(1).max(86_400).default(30),
  scorecardMinFirstPassAcceptance: z.number().min(0).max(1).default(0.6),
  scorecardMaxCostPerAcceptedTaskUsd: z.number().min(0.01).default(5),
  scorecardMinDeadlineAdherence: z.number().min(0).max(1).default(0.7),
  scorecardMinUsefulProactiveRate: z.number().min(0).max(1).default(0.6),
  scorecardMinPeerFeedback: z.number().min(0).max(1).default(0.5),
  scorecardMaxSafetyEvents: z.number().step(1).min(0).default(0),
  scorecardMinWeeklyActivations: z.number().min(0).default(1),
  experimentDays: z.number().step(1).min(1).max(366).default(7),
  experimentCheckMinutes: z.number().step(1).min(1).max(10_080).default(60),
  experimentLedgerLimit: z.number().step(1).min(1).max(10_000).default(4096),
  experimentMaxAssignments: z.number().step(1).min(2).max(100_000).default(4096),
  experimentMinSample: z.number().step(1).min(1).max(1_000_000).default(2),
  assembly: z.union([AssemblyConfig, z.const(undefined)]),
  offboarding: z.union([OffboardingProfileConfig, z.const(undefined)]),
})

/** Same-process dependencies for creating a workforce plugin with a custom clock or id source. */
export interface WorkforcePluginOptions {
  /** Clock source for timestamps, dormancy, and the gap scan timer. */
  readonly clock: Clock
  /** Mints raw id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for workforce. */
export interface WorkforcePlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/**
 * Build a workforce plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createWorkforcePlugin(options: WorkforcePluginOptions): WorkforcePlugin {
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
 * Start the workforce plugin with the system clock and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}

async function openDomains(ctx: Context): Promise<WorkforceDomains> {
  const requisition = await openChecked(ctx, requisitionDomainSpec, workforceProbationMigration)
  try {
    const record = await openChecked(ctx, workforceRecordDomainSpec, workforceProbationMigration)
    try {
      return { requisition, record, reviewSessions: await openChecked(ctx, workforceReviewSessionDomainSpec) }
    } catch (error) {
      await record.close()
      throw error
    }
  } catch (error) {
    await requisition.close()
    throw error
  }
}

async function start(ctx: Context, config: Config, options: WorkforcePluginOptions): Promise<void> {
  const domains = await openDomains(ctx)
  const gapSource: CapabilityGapSource = { capabilityGaps: () => ctx.get('taskMarket')?.capabilityGaps() ?? [] }
  const workforce = new WorkforceProvider(domains, {
    clock: options.clock,
    ids: options.ids ?? randomUUID,
    limits: { ...config, get ownerPrincipal() { return organizationOwner(ctx, config.ownerPrincipal) } },
    org: ctx.org,
    inbox: ctx.humanInbox,
    residents: ctx.residents,
    getResidentControls: () => ctx.get('residentControls'),
    gapSource,
    logger: ctx.logger,
  })
  let scorecardDomain: Domain<typeof scorecardDomainSpec>
  try {
    await workforce.reconcileProbationActivations()
    scorecardDomain = await openChecked(ctx, scorecardDomainSpec)
  } catch (error) {
    await workforce.close()
    await domains.reviewSessions.close()
    await domains.record.close()
    await domains.requisition.close()
    throw error
  }
  const admission = new WorkforceAdmission(workforce)
  let grants: OpenedCredentialGrants
  try {
    grants = await openCredentialGrants(ctx, () => admission.reconciling())
  } catch (error) {
    await scorecardDomain.close()
    await workforce.close()
    await domains.reviewSessions.close()
    await domains.record.close()
    await domains.requisition.close()
    throw error
  }
  const dutiesAdmission = ctx.inject(['duties'], (scope) => {
    scope.effect(() => scope.duties.registerLifecycleAdmission(admission))
  })
  const scorecards = new ScorecardProvider(scorecardDomain, {
    clock: options.clock,
    limits: {
      periodDays: config.scorecardPeriodDays,
      checkMinutes: config.scorecardCheckMinutes,
      minMissedMetrics: config.scorecardMinMissedMetrics,
      improvementPeriods: config.scorecardImprovementPeriods,
      sourceTimeoutSeconds: config.scorecardSourceTimeoutSeconds,
      minFirstPassAcceptance: config.scorecardMinFirstPassAcceptance,
      maxCostPerAcceptedTaskUsd: config.scorecardMaxCostPerAcceptedTaskUsd,
      minDeadlineAdherence: config.scorecardMinDeadlineAdherence,
      minUsefulProactiveRate: config.scorecardMinUsefulProactiveRate,
      minPeerFeedback: config.scorecardMinPeerFeedback,
      maxSafetyEvents: config.scorecardMaxSafetyEvents,
      minWeeklyActivations: config.scorecardMinWeeklyActivations,
    },
    workforce,
    logger: ctx.logger,
  })
  let experimentDomain: Domain<typeof experimentDomainSpec>
  try {
    experimentDomain = await openChecked(ctx, experimentDomainSpec)
  } catch (error) {
    await scorecards.close()
    await workforce.close()
    await grants.domain.close()
    await scorecardDomain.close()
    await domains.reviewSessions.close()
    await domains.record.close()
    await domains.requisition.close()
    throw error
  }
  const experiments = new ExperimentProvider(experimentDomain, {
    clock: options.clock,
    ids: options.ids ?? randomUUID,
    limits: config,
    logger: ctx.logger,
    workforce,
    residents: ctx.residents,
    org: ctx.org,
    metrics: { read: scorecards.measure.bind(scorecards) },
    activations: dutyActivationReader(ctx, config.experimentLedgerLimit),
  })
  ctx.effect(function* () {
    yield async () => {
      try {
        await experiments.close()
        await scorecards.close()
        await workforce.close()
      } finally {
        await experimentDomain.close()
        await grants.domain.close()
        await scorecardDomain.close()
        await domains.reviewSessions.close()
        await domains.record.close()
        await domains.requisition.close()
      }
    }
    yield ctx.provide('workforce', workforce)
    yield ctx.provide('scorecards', scorecards)
    yield ctx.provide('workforceAdmission', admission)
    yield ctx.provide('workforceCredentialGrants', grants.ledger)
    yield ctx.residents.registerAdmissionPrecondition(admission, 'workforce')
    yield () => { void dutiesAdmission.dispose() }
    yield ctx.provide('experiments', experiments)
  }, 'workforce.service')
  await ctx.inject(['workforce', 'workforceOffboardingHost', 'budget', 'duties', 'residents'], async (scope) => {
    try {
      await registerOffboarding(scope, {
        workforce: scope.workforce, host: scope.workforceOffboardingHost,
        budget: scope.budget, duties: scope.duties, residents: scope.residents,
      })
    } catch (error) {
      // Rejecting would unload Workforce, and with it resident admission and the credential gate.
      scope.logger.error(`workforce: offboarding orchestration did not start; offboarding is unavailable: ${String(error)}`)
    }
  })
  await mountResidentRevocation(ctx)
  if (config.offboarding !== undefined) await mountOffboardingProfile(ctx, config.offboarding, config.ownerPrincipal)
  await ctx.inject(['experiments', 'duties'], (scope) => {
    return scope.duties.beforeDelivery(experimentAdmissionHook(scope.experiments))
  })
  if (config.assembly !== undefined) {
    const assembly = ctx.plugin(createAssemblyPlugin({
      get ownerPrincipal() { return organizationOwner(ctx, config.ownerPrincipal) },
    }), config.assembly)
    ctx.effect(() => assembly.dispose, 'workforce.assembly-owner')
  }
}
