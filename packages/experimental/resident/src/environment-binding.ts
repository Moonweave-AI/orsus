/**
 * Binds a resident's Agent to the environment its charter names, and follows later charter amendments.
 * @module @moonweaveai/dsh-experimental-resident/src/environment-binding
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-experimental-environment'
import type { Charter, ResidentId, ResidentView } from './types.ts'

/** Dependencies of {@link bindResidentEnvironment}. */
export interface ResidentEnvironmentOptions {
  /** Host context that provides `environmentBindings` and the `domain/changed` stream. */
  readonly ctx: Context
  /** Agent that runs the resident's thread. */
  readonly agent: Agent
  /** Resident that owns the Agent. */
  readonly residentId: ResidentId
  /** Reads the resident's current charter; throws when the resident no longer exists. */
  readonly charter: () => Charter
  /** Reads the resident row to detect archiving. */
  readonly resident: (id: ResidentId) => ResidentView | undefined
  /** Whether the binding is still wanted; false once the owner detached or closed. */
  readonly attached: () => boolean
}

/**
 * Apply the charter `environment` section to the Agent and rebind at the next turn boundary when an amendment changes it.
 * A charter without the section keeps the Agent in its Host world and exempts it from the default binding.
 * @param options - Agent, resident, and charter readers.
 * @returns a disposer that stops following charter amendments; the lease is released with the Agent.
 * @throws Error when the charter names an environment but no `environmentBindings` service is mounted, or the first binding fails.
 */
export async function bindResidentEnvironment(options: ResidentEnvironmentOptions): Promise<() => void> {
  const { ctx, agent, residentId } = options
  const key = (): string => JSON.stringify(options.charter().environment ?? null)
  let applied = key()
  const apply = async (initial: boolean): Promise<void> => {
    const section = options.charter().environment
    const bindings = ctx.get('environmentBindings')
    const bindOptions = { source: 'charter', residentId } as const
    if (section === undefined) {
      if (initial) bindings?.decline(agent)
      else if (bindings?.current(agent) !== undefined) await bindings.rebind(agent, undefined, bindOptions, 'charter')
      return
    }
    if (bindings === undefined) {
      throw new Error(`Resident '${residentId}' charter names an environment, but no environmentBindings service is mounted.`)
    }
    if (bindings.current(agent) === undefined) await bindings.bind(agent, section, bindOptions)
    else await bindings.rebind(agent, section, bindOptions, 'charter')
  }
  await apply(true)
  return ctx.on('domain/changed', (change) => {
    if (!options.attached()) return
    if (change.domain !== 'resident' || change.table !== 'residents' || change.key !== residentId) return
    if (options.resident(residentId)?.state === 'archived' || key() === applied) return
    applied = key()
    apply(false).catch((error: unknown) => {
      ctx.logger.warn(`resident '${residentId}': environment rebinding failed: ${String(error)}`)
    })
  })
}
