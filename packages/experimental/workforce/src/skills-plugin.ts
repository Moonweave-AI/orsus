/**
 * Cordis plugin that provides `ctx.skillPromotions`.
 * The execution provider is required; this plugin never runs a skill outside that provider.
 * @module @moonweaveai/dsh-experimental-workforce/skills-plugin
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import { randomUUID } from 'node:crypto'
import { loadProbationTasks } from './probation-loader.ts'
import { openChecked } from './assembly-open.ts'
import { skillPromotionDomainSpec } from './skills-schema.ts'
import { skillEvidenceAdapter } from './skills-judge.ts'
import { SkillPromotionProvider, assertLimits, type SkillExecution, type SkillPromotionLimits } from './skills.ts'
import type { SkillPromotionService } from './skills-types.ts'

/** Settings of the skill promotion plugin. */
export interface SkillPromotionConfig {
  /** Human who approves promotion, revocation, and demotion. */
  ownerPrincipal: string
  /** Existing private directory for per-attempt homes. */
  temporaryRoot: string
  /** Keep homes after grading. */
  retainHomes: boolean
  /** Only `live` can promote. Replay and record store evidence. */
  mode: 'replay' | 'live' | 'record'
  /** Maximum SKILL.md size in bytes. */
  maxDraftBytes: number
  /** Maximum stored skill lines. */
  maxCandidates: number
  /** Days an owner approval stays open. */
  approvalDays: number
}

/** Config before loader defaults. `ownerPrincipal`, `temporaryRoot`, and `mode` are required. */
export type SkillPromotionConfigInput = Partial<SkillPromotionConfig> & Pick<SkillPromotionConfig, 'ownerPrincipal' | 'temporaryRoot' | 'mode'>

/** Loader config validator. Misconfiguration fails at load. */
export const SkillPromotionConfig: z<SkillPromotionConfigInput, SkillPromotionConfig> = z.object({
  ownerPrincipal: z.string().min(1).required(),
  temporaryRoot: z.string().min(1).required(),
  retainHomes: z.boolean().default(false),
  mode: z.union(['replay', 'live', 'record']).required(),
  maxDraftBytes: z.number().step(1).min(1024).max(1_048_576).default(65_536),
  maxCandidates: z.number().step(1).min(1).max(10_000).default(256),
  approvalDays: z.number().step(1).min(1).max(90).default(7),
})

/** Same-process dependencies. Execution has no ambient fallback. */
export interface SkillPromotionPluginOptions {
  readonly files: Readonly<Record<string, string>>
  readonly tools: ReadonlySet<string>
  readonly execution: SkillExecution
  /** Clock for decisions and approval expiry. Absent, the system clock. */
  readonly clock?: Clock
  /** Mints raw id text. Absent, random UUID text. */
  readonly ids?: () => string
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Shared-skill promotion. Candidates stay withheld until a live probation run passes and the owner approves. */
    skillPromotions: SkillPromotionService
  }
}

/** Cordis plugin name. */
export const skillPromotionName = 'workforce-skill-promotion'

/** Services the plugin needs. */
export const skillPromotionInject = ['storageDomain', 'humanInbox', 'roleTemplates'] as const

/**
 * Build the skill promotion plugin.
 * @param options - corpus files, tool catalog, execution provider, and optional clock and id source.
 * @returns a Cordis plugin object. Disposal cancels evaluation and closes the domain after it settles.
 */
export function createSkillPromotionPlugin(options: SkillPromotionPluginOptions): {
  readonly name: typeof skillPromotionName
  readonly inject: typeof skillPromotionInject
  readonly Config: typeof SkillPromotionConfig
  apply(ctx: Context, config: SkillPromotionConfig): Promise<void>
} {
  return {
    name: skillPromotionName,
    inject: skillPromotionInject,
    Config: SkillPromotionConfig,
    apply: (ctx, config) => start(ctx, config, options),
  }
}

async function start(ctx: Context, config: SkillPromotionConfig, options: SkillPromotionPluginOptions): Promise<void> {
  const limits: SkillPromotionLimits = config
  assertLimits(limits)
  const tasks = loadProbationTasks(options.files, options.tools)
  const domain = await openChecked(ctx, skillPromotionDomainSpec)
  try {
    const service = new SkillPromotionProvider({
      clock: options.clock ?? systemClock,
      ids: options.ids ?? randomUUID,
      limits,
      domain,
      templates: ctx.roleTemplates,
      inbox: ctx.humanInbox,
      tasks,
      execution: options.execution,
      evidence: skillEvidenceAdapter,
    })
    ctx.effect(function* () {
      yield async () => {
        try {
          await service.close()
        } finally {
          await domain.close()
        }
      }
      yield ctx.provide('skillPromotions', service)
    }, 'workforce.skill-promotion')
  } catch (error) {
    await domain.close()
    throw error
  }
}
