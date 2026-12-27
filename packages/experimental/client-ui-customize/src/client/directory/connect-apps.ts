/**
 * Join the Plugins pages to the `integrations` Remote when the product has it. The pages keep one snapshot and one set
 * of commands for their whole life; without the service the snapshot says so and every command refuses.
 */

import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import integrationsRemote from '@moonweaveai/orsus-experimental-integrations/remote'
import {
  IntegrationsSource, type AppsCommands, type AppsFailure, type AppsModel, type IntegrationsClientRemote,
} from './source.ts'
import { SharedDirectory, type DirectoryStreams } from './shared-directory.ts'

/** Snapshot and commands of connected apps. */
export interface ConnectedApps {
  readonly source: ObservableSnapshot<AppsModel>
  readonly commands: AppsCommands
}

const ABSENT: AppsFailure = { ok: false, reason: 'transport', message: '' }

/**
 * Mount the Remote and follow it for as long as the plugin lives.
 * @param ctx - browser context of the plugin.
 * @param shared - directory reads shared with the other parts of the plugin.
 * @returns the stable snapshot and commands the pages use.
 */
export function connectApps(ctx: Context, shared = new SharedDirectory()): ConnectedApps {
  const model = createSnapshotStore<AppsModel>({ status: 'absent' })
  let current: IntegrationsSource | undefined
  const refuse = (): Promise<AppsFailure> => Promise.resolve(ABSENT)
  const unavailable = (): Promise<never> => Promise.reject(new Error(ABSENT.message))
  const commands: AppsCommands = {
    live: {
      read: (request, signal) => current?.live.read(request, signal) ?? unavailable(),
      prepare: (request, signal) => current?.live.prepare?.(request, signal) ?? unavailable(),
      run: (request, signal) => current?.live.run?.(request, signal) ?? unavailable(),
    },
    reload: () => current?.reload() ?? Promise.resolve(),
    connect: input => current?.connect(input) ?? refuse(),
    check: (id, values) => current?.check(id, values) ?? refuse(),
    update: (id, change) => current?.update(id, change) ?? refuse(),
    disconnect: id => current?.disconnect(id) ?? refuse(),
    signInBegin: input => current?.signInBegin(input) ?? refuse(),
    signInState: flow => current?.signInState(flow) ?? refuse(),
    signInCancel: flow => current?.signInCancel(flow) ?? Promise.resolve(),
    receipts: connection => current?.receipts(connection) ?? refuse(),
    read: (id, operation, input) => current?.read(id, operation, input) ?? refuse(),
    webhook: (id, renew) => current?.webhook(id, renew) ?? refuse(),
    settings: change => current?.settings(change) ?? refuse(),
  }

  ctx.inject(['remote'], async (scope) => {
    const unmount = await scope.remote.$mount(integrationsRemote)
    scope.effect(() => unmount, 'client-ui-customize: integrations Remote')
    scope.inject(['remote.integrations'], (ready) => {
      ready.effect(() => {
        const integrations = kit.optionalService(ready, 'remote.integrations') as IntegrationsClientRemote
        const source = new IntegrationsSource(integrations, shared)
        const stopWatch = shared.watch(kit.optionalService(ready, 'remote') as DirectoryStreams, integrations)
        const stopChanges = shared.subscribe(() => { void source.reload() })
        current = source
        const stop = source.source.subscribe(() => { model.set(source.source.getSnapshot()) })
        model.set(source.source.getSnapshot())
        void source.reload()
        const stopReset = ready.on('connection/reset', () => { void source.reload() })
        return () => {
          stopReset()
          stopChanges()
          stopWatch()
          stop()
          source.dispose()
          current = undefined
          model.set({ status: 'absent' })
        }
      }, 'client-ui-customize: connected apps')
    })
  })

  return { source: model, commands }
}
