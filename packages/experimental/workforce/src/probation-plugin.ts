/**
 * Cordis ownership of isolated probation runs and pinned assembly-template lookup.
 * @module @moonweaveai/dsh-experimental-workforce/probation-plugin
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { ProbationError } from './probation-errors.ts'
import { loadProbationTasks } from './probation-loader.ts'
import { readBaselineProbationFiles } from './probation-baseline.ts'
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
  /** Additional trusted task files. A path from the installed baseline cannot be replaced. */
  readonly files?: Readonly<Record<string, string>>
  readonly tools: ReadonlySet<string>
  readonly execution: ProbationExecution
  /** Confined launcher for hidden-test candidates. The installed baseline requires it. */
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
 * @param options - trusted execution provider, tool catalog, and optional additional task file bytes.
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
      const baseline = await readBaselineProbationFiles()
      for (const path of Object.keys(options.files ?? {})) {
        if (Object.hasOwn(baseline, path)) {
          throw new ProbationError('invalid-task', `Additional probation task ${path} would replace an approved v1 task.`)
        }
      }
      const tasks = loadProbationTasks({ ...baseline, ...options.files }, options.tools)
      const spawnCandidate = options.spawnCandidate
      if (spawnCandidate === undefined) {
        throw new ProbationError('invalid-task', 'The v1 probation tasks require spawnCandidate, a confined candidate launcher.')
      }
      const templates = ctx.roleTemplates
      const runner = new ProbationRunner({ limits: config, tasks, execution: options.execution,
        spawnCandidate, workforce: ctx.workforce,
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
