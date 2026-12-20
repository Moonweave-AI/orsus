/** Mounts the environment service and the `environment-binding` row in a headless replay Agent. */

import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentBindingConfig } from '../src/binding.ts'
import type { EnvironmentFacts } from '../src/binding-types.ts'
import type { EnvironmentLease } from '../src/host-types.ts'

const isLib = process.env.ORSUS_EXAMPLE_MODE === 'lib'
const environment = await import(isLib ? '../lib/index.js' : '../src/index.ts') as typeof import('../src/index.ts')
const { EnvironmentBindings, describeEnvironment } = await import(
  isLib ? '../lib/types/binding.js' : '../src/binding.ts',
) as typeof import('../src/binding.ts')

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
