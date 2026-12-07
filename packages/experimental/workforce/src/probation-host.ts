/**
 * Mounts `ctx.workforceProbation` over `ctx.environments` when the probation settings enable it.
 * @module @moonweaveai/cantilune-experimental-workforce/probation-host
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-environment'
import { ProbationConfig, validateProbationConfig } from './probation-config.ts'
import { ProbationSpawnerImpl } from './probation.ts'
import type { WorkforceService } from './types.ts'

/**
 * Apply defaults to the probation settings and check them, before the plugin opens any storage.
 * @param ctx - Workforce plugin scope.
 * @param input - the `probation` key of the plugin config, when written.
 * @returns the settings with defaults applied.
 * @throws Error when the settings are invalid, or when they enable the spawner while `ctx.environments` is not
 *   mounted; mount the environment plugin before Workforce.
 */
export function resolveProbation(ctx: Context, input: Partial<ProbationConfig> | undefined): ProbationConfig {
  const config = ProbationConfig(input ?? {})
  if (!config.enabled) return config
  validateProbationConfig(config)
  if (ctx.get('environments') === undefined) {
    throw new Error('workforce: probation.enabled needs ctx.environments; mount @moonweaveai/cantilune-experimental-environment before Workforce or disable probation.')
  }
  return config
}

/**
 * Provide `ctx.workforceProbation` while `ctx.environments` is mounted, and cancel its runs, waiting for their
 * environments to be destroyed, before the environment service is withdrawn.
 * @param ctx - Workforce plugin scope.
 * @param config - settings from {@link resolveProbation}.
 * @param workforce - reader of stored candidate records.
 */
export function mountProbation(ctx: Context, config: ProbationConfig, workforce: Pick<WorkforceService, 'record'>): void {
  if (!config.enabled) return
  ctx.inject(['environments'], (scope) => {
    const spawner = new ProbationSpawnerImpl({ config, environments: scope.environments, workforce })
    scope.effect(function* () {
      yield () => spawner.dispose()
      yield scope.provide('workforceProbation', spawner)
    }, 'workforce.probation')
  })
}
