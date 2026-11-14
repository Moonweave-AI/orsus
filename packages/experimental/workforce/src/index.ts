/**
 * Workforce: the resident lifecycle state machine, requisitions with owner approval through the human inbox,
 * and drafting signals. Provided as `ctx.workforce`.
 * @module @moonweaveai/dsh-experimental-workforce
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-org'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-task-market'
import { AssemblyConfig, createAssemblyPlugin } from './assembly-plugin.ts'
import type { AssemblyConfigInput } from './assembly-plugin.ts'
import { openChecked } from './assembly-open.ts'
import { requisitionDomainSpec, workforceRecordDomainSpec } from './schema.ts'
import { WorkforceProvider } from './service.ts'
import type { CapabilityGapSource, WorkforceDomains } from './service.ts'
import type { WorkforceService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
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

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Resident lifecycle, requisitions, approval guards, and drafting signals. */
    workforce: WorkforceService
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
  /** Resident assembly from role templates; absent, no assembler is registered and `assemble` fails. */
  assembly?: AssemblyConfig | undefined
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
  assembly: z.union([AssemblyConfig, z.const(undefined)]),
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
  const requisition = await openChecked(ctx, requisitionDomainSpec)
  try {
    return { requisition, record: await openChecked(ctx, workforceRecordDomainSpec) }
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
    limits: config,
    org: ctx.org,
    inbox: ctx.humanInbox,
    residents: ctx.residents,
    gapSource,
    logger: ctx.logger,
  })
  ctx.effect(function* () {
    yield async () => {
      try {
        await workforce.close()
      } finally {
        await domains.record.close()
        await domains.requisition.close()
      }
    }
    yield ctx.provide('workforce', workforce)
  }, 'workforce.service')
  if (config.assembly !== undefined) {
    const assembly = ctx.plugin(createAssemblyPlugin({ ownerPrincipal: config.ownerPrincipal }), config.assembly)
    ctx.effect(() => assembly.dispose, 'workforce.assembly-owner')
  }
}
