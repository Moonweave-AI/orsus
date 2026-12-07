/**
 * Binds a resident's Agent to the environment its charter names, and follows later charter amendments.
 * @module @moonweaveai/cantilune-experimental-environment/resident-binding
 */

import type { Context } from '@moonweaveai/cordis'
import type { ResidentCharterAttachment } from '@moonweaveai/cantilune-experimental-resident'
import type { EnvironmentBindings } from './binding.ts'

/** The binding operations {@link bindResidentEnvironment} calls. */
export type ResidentBindingTarget = Pick<EnvironmentBindings, 'decline' | 'current'> & {
  readonly [K in 'bind' | 'rebind']: (...args: Parameters<EnvironmentBindings[K]>) => Promise<unknown>
}

/**
 * Apply the charter `environment` section to the Agent and rebind at the next turn boundary when an amendment changes it.
 * A charter without the section keeps the Agent in its Host world and exempts it from the default binding.
 * The lease is released with the Agent; the registered disposer stops following charter amendments.
 * @param bindings - the mounted binding service, or a narrower fake in tests.
 * @param attachment - Agent, resident, and charter readers of the resident thread.
 * @returns resolution once the first binding is applied.
 * @throws Error when the first binding fails.
 */
export async function bindResidentEnvironment(bindings: ResidentBindingTarget, attachment: ResidentCharterAttachment): Promise<void> {
  const { ctx, agent, residentId } = attachment
  const key = (): string => JSON.stringify(attachment.charter().environment ?? null)
  let applied = key()
  const apply = async (initial: boolean): Promise<void> => {
    const section = attachment.charter().environment
    const bindOptions = { source: 'charter', residentId } as const
    if (section === undefined) {
      if (initial) bindings.decline(agent)
      else if (bindings.current(agent) !== undefined) await bindings.rebind(agent, undefined, bindOptions, 'charter')
      return
    }
    if (bindings.current(agent) === undefined) await bindings.bind(agent, section, bindOptions)
    else await bindings.rebind(agent, section, bindOptions, 'charter')
  }
  await apply(true)
  attachment.onDispose(watchCharter(ctx, attachment, key, () => {
    applied = key()
    apply(false).catch((error: unknown) => {
      ctx.logger.warn(`resident '${residentId}': environment rebinding failed: ${String(error)}`)
    })
  }, () => applied))
}

function watchCharter(
  ctx: Context, attachment: ResidentCharterAttachment, key: () => string, rebind: () => void, applied: () => string,
): () => void {
  const { residentId } = attachment
  return ctx.on('domain/changed', (change) => {
    if (!attachment.attached()) return
    if (change.domain !== 'resident' || change.table !== 'residents' || change.key !== residentId) return
    if (attachment.resident(residentId)?.state === 'archived' || key() === applied()) return
    rebind()
  })
}
