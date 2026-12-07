/**
 * Probation spawner settings: their validated schema and the load-time checks that do not need `ctx.environments`.
 * @module @moonweaveai/cantilune-experimental-workforce/probation-config
 */

import type { EgressPosture } from '@moonweaveai/cantilune-experimental-environment'
import { isDigestPinnedImageRef } from '@moonweaveai/cantilune-experimental-environment'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/cantilune-timeout'
import z from '@moonweaveai/schemastery'

/** Settings of the probation spawner; `enabled: false` mounts nothing. */
export interface ProbationConfig {
  /** Mounts `ctx.workforceProbation`; load fails when `ctx.environments` is absent. */
  enabled: boolean
  /** Preference-ordered isolated provider kinds; absent uses the providers of `ctx.environments`. `host` is refused. */
  providers: string[] | undefined
  /** Digest-pinned image of the candidate's environment; absent uses the default image of `ctx.environments`. */
  image: string | undefined
  /** Network posture of the candidate's environment; `disabled` gives it no network. */
  network: EgressPosture
  /** Absolute POSIX path where the candidate's `workspace` volume is mounted. */
  workspacePath: string
  /** Seconds one run may last, counted from the start of provisioning; the run is then cancelled. */
  runTimeoutSeconds: number
}

/** Largest `runTimeoutSeconds` whose millisecond delay stays within the timer maximum. */
export const MAX_PROBATION_RUN_SECONDS = Math.floor(MAX_TIMER_DELAY_MS / 1_000)

/** Probation settings as written in `cordis.yml`; absent fields receive the defaults of {@link ProbationConfig}. */
export type ProbationConfigInput = Partial<ProbationConfig>

/** Validated probation settings schema. */
export const ProbationConfig: z<ProbationConfigInput, ProbationConfig> = z.object({
  enabled: z.boolean().default(false),
  providers: z.union([z.array(z.string().min(1)), z.const(undefined)]),
  image: z.union([z.string().min(1), z.const(undefined)]),
  network: z.union([z.const('disabled'), z.const('strict'), z.const('balanced')]).default('disabled'),
  workspacePath: z.string().min(1).default('/workspace'),
  runTimeoutSeconds: z.number().step(1).min(1).max(MAX_PROBATION_RUN_SECONDS).default(3600),
})

/**
 * Reject probation settings the environment service would only reject at the first run.
 * @param config - validated probation settings.
 * @throws Error when `providers` is empty, repeats a kind, or names `host`; when `image` is not digest-pinned; or
 *   when `workspacePath` is not an absolute POSIX path.
 */
export function validateProbationConfig(config: ProbationConfig): void {
  const { providers, image, workspacePath } = config
  if (providers !== undefined) {
    if (providers.length === 0) throw new Error('workforce: probation.providers must name at least one provider or be omitted.')
    const repeated = providers.find((kind, index) => providers.indexOf(kind) !== index)
    if (repeated !== undefined) throw new Error(`workforce: probation.providers repeats provider "${repeated}".`)
    if (providers.includes('host')) throw new Error('workforce: probation.providers must not name "host"; a candidate runs in an isolated environment.')
  }
  if (image !== undefined && !isDigestPinnedImageRef(image)) {
    throw new Error('workforce: probation.image must be a digest-pinned reference such as name@sha256:<64 hex>.')
  }
  if (!workspacePath.startsWith('/') || workspacePath.includes('\\')) {
    throw new Error('workforce: probation.workspacePath must be an absolute POSIX path.')
  }
}
