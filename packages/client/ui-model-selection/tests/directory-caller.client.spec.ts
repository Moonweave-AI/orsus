import { Context, Service } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { expect, it } from 'vitest'
import { ModelDirectoryResolver } from '../src/client/service.ts'

const GROUPS = [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'haiku', name: 'Haiku' }] }]

it('opens the directory of a Session for a plugin that declares neither the Sessions nor the Remote service', async () => {
  const root = new Context()
  const selection = { provider: 'anthropic', model: 'haiku' }
  const binding = { session: {
    getSnapshot: () => ({ blank: false }),
    projections: { faceOf: () => createSnapshotStore({ lastUsed: selection, next: selection }) },
  } }
  // As in the product, other plugins provide the services, so only a Context that declares one can read it.
  await root.plugin(function services(ctx: Context) {
    class Remote extends Service {
      constructor() { super(ctx, 'remote') }
      $on() { return () => undefined }
    }
    new Remote()
    ctx.provide('remote.session', { modelCatalog: async () => ({
      ok: true, value: { default: selection, settingsNamespaces: [], routableProviders: ['anthropic'], groups: GROUPS, failures: [] },
    }) } as never)
    ctx.provide('sessions', { scope: () => root, binding: () => binding, subagentAddress: () => undefined } as never)
  })
  await root.plugin(ModelDirectoryResolver)
  const groups = await new Promise((resolve, reject) => {
    root.plugin({
      inject: ['modelDirectories'],
      apply(caller: Context) {
        caller.modelDirectories.directoryFor('s1' as SessionId).load().then((state) => { resolve(state.groups) }, reject)
      },
    }).await().catch(reject)
  })
  expect(groups).toEqual(GROUPS)
  await root.fiber.dispose()
})
