/**
 * The Client half of `connection-soak.host.spec.ts`. It lives in the Client type program, because the Host and the
 * Client merge the same Cordis Context keys with different services; the spec loads it at run time.
 */
import { vi } from 'vitest'
import WebSocket from 'ws'
import { Context } from '@moonweaveai/cordis'
import {
  installConnection, type ConnectionHandle, type ConnectionState,
} from '../../../client/connection/src/client/index.ts'
import { apply as applyGatewayClient } from '../src/client/index.ts'
import { RemoteStream } from '../src/client/remote-stream.ts'
import { RemoteStreamMuxClient } from '../src/client/stream-client.ts'

/** Where the window finds its Host. */
export interface SoakWindowOptions {
  /** Address of the Host itself, for requests. */
  readonly origin: string
  /** Address of the faulty proxy, for the socket. */
  readonly socketUrl: string
  readonly cookie: string
}

/** An open window, driven by the Host half of the spec. */
export interface SoakWindow {
  /** Every connection state the window went through, the first one included. */
  readonly states: ReadonlyArray<ConnectionState | undefined>
  generation(): number | undefined
  call(path: string, endpoint: string, payload: unknown): Promise<unknown>
  answer(event: string, listener: (request: { prompt: string }) => Promise<string>): void
  /** Follow a cursor stream; `onItem` gets each item with the cursor it was asked from. */
  follow(endpoint: string, onItem: (item: { seq: number; entry: string }, cursor: number) => void): () => Promise<void>
  dispose(): Promise<void>
}

/**
 * Open a window whose socket goes through the faulty proxy and whose requests go to the Host directly.
 * @param options - the Host's and the proxy's addresses and the browser cookie.
 * @returns the connected window.
 */
export async function openSoakWindow({ origin, socketUrl, cookie }: SoakWindowOptions): Promise<SoakWindow> {
  const ctx = new Context()
  await ctx.plugin({
    apply: (scope: Context) => {
      installConnection(scope, {
        interactions: 'answer',
        transport: {
          ownsHost: true,
          fetch: (input, init) => {
            const headers = new Headers(init.headers)
            headers.set('cookie', cookie)
            return fetch(new URL(input, `${origin}/`), { ...init, headers })
          },
          streamBaseUrl: socketUrl,
          createWebSocket: url => new WebSocket(url, { headers: { cookie, host: new URL(origin).host } }),
        },
        recovery: { backoffBaseMs: 20, backoffMaxMs: 60 },
      })
    },
  })
  ctx.provide('typert', { contexts: { getClient: () => ({ resolve: () => ctx }) } } as never)
  await ctx.plugin({ inject: ['typert', 'connection'], apply: applyGatewayClient })
  const connection = ctx.get('connection') as ConnectionHandle
  await vi.waitFor(() => { if (connection.generation.getSnapshot() === undefined) throw new Error('not connected yet') })
  const states: Array<ConnectionState | undefined> = [connection.state.getSnapshot()]
  connection.state.subscribe(() => { states.push(connection.state.getSnapshot()) })
  return {
    states,
    generation: () => connection.generation.getSnapshot()?.id,
    call: (path, endpoint, payload) => connection.rpc.call(path, endpoint, payload),
    answer(event, listener) {
      const remote = ctx.get('remote') as { $on(event: string, listener: (request: { prompt: string }) => Promise<string>): () => void }
      remote.$on(event, listener)
    },
    follow(endpoint, onItem) {
      const mux = new RemoteStreamMuxClient(path => connection.openWebSocket(path), true)
      let cursor = 0
      const stream = new RemoteStream(connection, {
        name: 'soak follow',
        open: (signal) => {
          mux.start()
          return mux.open(endpoint, { args: { after: cursor } }, signal) as AsyncIterable<{ seq: number; entry: string }>
        },
        ended: () => new Error('soak follow ended'),
      })
      const following = (async () => {
        for await (const item of stream) {
          item.accept()
          onItem(item.value, cursor)
          cursor = item.value.seq
        }
      })()
      return async () => { await stream.dispose(); await following; await mux.close() }
    },
    dispose: () => ctx.fiber.dispose(),
  }
}
