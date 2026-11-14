/**
 * Cordis ownership of isolated probation runs and pinned assembly-template lookup.
 * @module @moonweaveai/dsh-experimental-workforce/probation-plugin
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { ProbationError } from './probation-errors.ts'
import { loadProbationTasks } from './probation-loader.ts'
import type { CandidateSpawner } from './probation-hidden-tests.ts'
import { ProbationRunner, type ProbationExecution } from './probation.ts'

/** Loader settings; model execution is an explicit provider, with no unconfined fallback. */
export interface ProbationConfig {
  /** Existing private directory for random per-attempt Harness homes. */
  temporaryRoot: string
  /** Keep homes for diagnosis; default false deletes them after execution and grading. */
  retainHomes: boolean
  /** Only live results change workforce state. Required to prevent accidental paid execution. */
  mode: 'replay' | 'live' | 'record'
}

/** Probation settings before Loader defaults. */
export type ProbationConfigInput = Pick<ProbationConfig, 'temporaryRoot' | 'mode'> & Partial<ProbationConfig>

/** Validator for the isolated probation plugin. */
export const ProbationConfig: z<ProbationConfigInput, ProbationConfig> = z.object({
  temporaryRoot: z.string().min(1).required(),
  retainHomes: z.boolean().default(false),
  mode: z.union(['replay', 'live', 'record']).required(),
})

/** Dependencies supplied by the evaluation composition, not by the resident or a model tool. */
export interface ProbationPluginOptions {
  readonly files: Readonly<Record<string, string>>
  readonly tools: ReadonlySet<string>
  readonly execution: ProbationExecution
  /** Confined launcher for hidden-test candidates; loading fails when a task declares hidden tests and this is absent. */
  readonly spawnCandidate?: CandidateSpawner
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Isolated role evaluation; only live concluded results complete workforce probation. */
    probation: ProbationRunner
  }
}

/**
 * Compose probation with a sandboxed execution provider and task catalog.
 * @param options - trusted execution provider, tool catalog, and task file bytes.
 * @returns a plugin whose disposal cancels and awaits all runs before releasing its injected services.
 */
export function createProbationPlugin(options: ProbationPluginOptions): {
  name: string
  inject: string[]
  Config: typeof ProbationConfig
  apply(ctx: Context, config: ProbationConfig): Promise<void>
} {
  return {
    name: 'workforce-probation',
    inject: ['workforce', 'roleTemplates'],
    Config: ProbationConfig,
    apply: async (ctx, config) => {
      const tasks = loadProbationTasks(options.files, options.tools)
      if (options.spawnCandidate === undefined && tasks.some(item => item.task.hiddenTests !== undefined)) {
        throw new ProbationError('invalid-task', 'Tasks declare hidden tests; provide spawnCandidate, a confined candidate launcher.')
      }
      const templates = ctx.roleTemplates
      const runner = new ProbationRunner({ limits: config, tasks, execution: options.execution,
        ...options.spawnCandidate === undefined ? {} : { spawnCandidate: options.spawnCandidate }, workforce: ctx.workforce,
        evaluationSet: (record) => {
          const template = templates.forAssembly(record.requisitionId)
          if (template === undefined) {
            throw new ProbationError('state', 'Pinned assembly template is missing; restore assembly evidence before evaluation.')
          }
          return template.evaluationSet
        },
      })
      ctx.effect(function* () {
        yield () => runner.close()
        yield ctx.provide('probation', runner)
      }, 'workforce.probation')
    },
  }
}
