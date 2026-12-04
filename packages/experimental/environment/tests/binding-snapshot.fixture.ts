/** Mounts the environment service and the `environment-binding` row in a headless replay Agent. */

import type { Context } from '@moonweaveai/cordis'
import * as environment from '../src/index.ts'
import { EnvironmentBindings } from '../src/binding.ts'
import type { EnvironmentBindingConfig } from '../src/binding.ts'

export const name = 'environment-binding-fixture'

/**
 * Install the plugins with the host provider only, so replay needs no container runtime.
 * @param ctx - Host Cordis context.
 * @param config - the binding row mode of the case.
 */
export function apply(ctx: Context, config: Pick<EnvironmentBindingConfig, 'mode'>): void {
  ctx.plugin(environment, { providers: ['host'] })
  ctx.plugin(EnvironmentBindings, { mode: config.mode })
}
