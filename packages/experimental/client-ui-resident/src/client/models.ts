/** The Host model catalog read through the Session Remote. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { ModelChoices } from './port.ts'

interface ModelDirectory {
  readonly default: { readonly provider: string; readonly model: string }
  readonly groups: readonly {
    readonly id: string
    readonly name: string
    readonly models: readonly { readonly id: string; readonly name: string }[]
  }[]
}

/**
 * Read the models an agent can use.
 * @param ctx - current browser connection.
 * @returns the default route and every offered model.
 * @throws when the model catalog is not mounted or refuses the read.
 */
export async function loadModels(ctx: Context): Promise<ModelChoices> {
  const session = ctx.get('remote.session') as { modelCatalog(): Promise<RemoteResult<ModelDirectory>> } | undefined
  if (session === undefined) throw new Error('the Host model catalog is not mounted')
  const result = await session.modelCatalog()
  if (!result.ok) throw result.error
  const { default: preferred, groups } = result.value
  return {
    default: `${preferred.provider}/${preferred.model}`,
    options: groups.flatMap(group => group.models.map(model => ({
      id: `${group.id}/${model.id}`, label: `${group.name} · ${model.name}`,
    }))),
  }
}
