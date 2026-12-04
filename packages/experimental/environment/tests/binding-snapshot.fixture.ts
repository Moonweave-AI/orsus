/** Mounts the environment service and the `environment-binding` row in a headless replay Agent. */

import type { Context } from '@moonweaveai/cordis'
import * as environment from '../src/index.ts'
import { EnvironmentBindings, describeEnvironment } from '../src/binding.ts'
import type { EnvironmentBindingConfig } from '../src/binding.ts'
import type { EnvironmentFacts } from '../src/binding-types.ts'
import type { EnvironmentLease } from '../src/host-types.ts'

export const name = 'environment-binding-fixture'

/** Reports a fixed operating system, so recorded Sessions replay unchanged on every platform. */
class FixtureEnvironmentBindings extends EnvironmentBindings {
  protected override async describe(lease: EnvironmentLease, cwd: string): Promise<EnvironmentFacts> {
    return { ...await describeEnvironment(lease, cwd), os: 'linux' }
  }
}

/**
 * Install the plugins with the host provider only, so replay needs no container runtime.
 * @param ctx - Host Cordis context.
 * @param config - the binding row mode and optional project id of the case.
 */
export function apply(ctx: Context, config: Pick<EnvironmentBindingConfig, 'mode' | 'projectId'>): void {
  ctx.plugin(environment, { providers: ['host'] })
  ctx.plugin(FixtureEnvironmentBindings, { mode: config.mode, projectId: config.projectId })
}
