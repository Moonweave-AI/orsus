/** Keyless Host fixture with real Connection, Gateway, and an ephemeral HTTP socket. */

import { createServer } from 'node:http'
import { once } from 'node:events'
import { Context } from '@moonweaveai/cordis'
import SessionStore from '@moonweaveai/cantilune-session'
import { WatchdogFixtureSessionQuery } from './harness.ts'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import * as Connection from '@moonweaveai/cantilune-client-connection'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import TypertGateway from '@moonweaveai/cantilune-api-gateway'
import RemoteAccess from '@moonweaveai/cantilune-api-remote-access'
import type { WebRoute, WebServer } from '@moonweaveai/cantilune-host-webserver'

export const WATCHDOG_FIXTURE_TOKEN = 'a'.repeat(64)
export async function mountWatchdogTransportHost(listen = true) {
  const ctx = new Context()
  ctx.provide('credentials', {
    readRecord: async () => undefined,
    modifyRecord: async (_key: string, write: (current: undefined) => Promise<unknown>) => write(undefined),
  } as never)
  const routes = new Map<string, WebRoute>()
  let requestEntered: (() => void) | undefined
  const webServer: Pick<WebServer, 'register' | 'registerUpgrade' | 'tapIndex' | 'port' | 'host' | 'protocol'> = {
    host: '127.0.0.1',
    protocol: 'http:',
    port: 0,
    tapIndex: () => () => {},
    registerUpgrade: () => () => {},
    register(route) {
      routes.set(route.path, route)
      return () => { routes.delete(route.path) }
    },
  }
  ctx.provide('webServer', webServer as WebServer)
  const server = createServer((request, response) => {
    const route = routes.get('/api')
    if (route === undefined) {
      response.writeHead(404).end()
      return
    }
    const responseWork = route.handler(request, response)
    requestEntered?.()
    requestEntered = undefined
    void Promise.resolve(responseWork).catch((error: unknown) => {
      response.destroy(error instanceof Error ? error : new Error(String(error)))
    })
  })
  ctx.effect(() => () => new Promise<void>((resolve, reject) => {
    if (!server.listening) { resolve(); return }
    server.close((error) => { if (error) reject(error); else resolve() })
  }))
  if (listen) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  const address = server.address()
  if (listen && (address === null || typeof address === 'string')) throw new Error('missing fixture TCP address')
  await ctx.plugin(SessionStore)
  await ctx.plugin(WatchdogFixtureSessionQuery)
  await ctx.plugin(Connection)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const url = `http://127.0.0.1:${address !== null && typeof address !== 'string' ? address.port : 1}`
  return {
    ctx,
    url,
    nextRequest(): Promise<void> {
      return new Promise<void>((resolve) => { requestEntered = resolve })
    },
  }
}
