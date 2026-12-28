/** Fake helper clients: record the transport and config the provider builds, and never touch a real helper. */
import { SSH_PROTOCOL_VERSION, type HelperHello, type HelperTransport, type RemoteHelperConnection, type RemoteHelperConnectionConfig } from '@moonweaveai/orsus-remote-helper'
import type { HelperClientFactory } from '../../src/index.ts'

export interface FakeClient extends RemoteHelperConnection {
  readonly transport: HelperTransport
  readonly config: RemoteHelperConnectionConfig
  disposals: number
  /** Ends the session as a slept machine or a restarted engine does. */
  lose(): void
}

export interface FakeHelpers {
  readonly factory: HelperClientFactory
  readonly clients: FakeClient[]
  /** `ready` of clients built from now on rejects with this value. */
  failReady: unknown
  /** `dispose()` of clients built from now on rejects. */
  disposeFails: boolean
  /** Holds `ready` of clients built from now on until the returned function is called. */
  hold(): () => void
}

export function createFakeHelpers(): FakeHelpers {
  let gate: Promise<void> | undefined
  const state: FakeHelpers = {
    clients: [],
    failReady: undefined,
    disposeFails: false,
    hold() {
      const held = Promise.withResolvers<undefined>()
      gate = held.promise
      return () => {
        held.resolve(undefined)
        gate = undefined
      }
    },
    factory: (transport, config) => {
      const held = gate
      const failure = state.failReady
      const failDispose = state.disposeFails
      const ready = (async (): Promise<HelperHello> => {
        if (held !== undefined) await held
        if (failure !== undefined) throw failure
        return {
          protocol: SSH_PROTOCOL_VERSION,
          hash: config.helperHash,
          kind: 'executable',
          platform: 'linux',
          nodeVersion: 'v22.0.0',
          executable: '/opt/orsus/helper',
          root: '/run/orsus-helper',
          workspace: config.workspace,
        }
      })()
      // The provider awaits `ready` itself; an unobserved rejection here must not fail the test process.
      ready.catch(() => undefined)
      const closed: (() => void)[] = []
      const client: FakeClient & { onClose(listener: () => void): void } = {
        onClose: (listener) => { closed.push(listener) },
        lose: () => { for (const listener of closed.splice(0)) listener() },
        transport,
        config,
        disposals: 0,
        ready,
        ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
        request: (method, params, result) => Promise.resolve(result.parse({ method, params })),
        connectStream: () => Promise.reject(new Error('the fake client opens no streams')),
        dispose: () => {
          client.disposals++
          return failDispose ? Promise.reject(new Error('helper cleanup failed')) : Promise.resolve()
        },
      }
      state.clients.push(client)
      return client
    },
  }
  return state
}
