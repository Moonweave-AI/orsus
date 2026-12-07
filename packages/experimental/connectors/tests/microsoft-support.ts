/** Microsoft test world: a Graph-shaped loopback server and the account under test. */

import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { credentialReader } from '../src/credential.ts'
import type { ConnectorAccount } from '../src/index.ts'
import { createMicrosoftAccount, resolveMicrosoftConfig, type ConfigInput as MicrosoftConfigInput } from '../src/microsoft.ts'
import { bootConnectors, fixture, LoopbackServer, type BootOptions, type Recorded, type Reply, type World } from './harness.ts'

export type Routes = Record<string, (request: Recorded) => Reply | Promise<Reply>>

/** A booted Microsoft account and its server. */
export interface MicrosoftWorld {
  readonly world: World
  readonly server: LoopbackServer
  readonly routes: Routes
  readonly account: ConnectorAccount
  readonly config: MicrosoftConfigInput
  rebuild(): ConnectorAccount
  close(): Promise<void>
}

/** Replace the `GRAPH` placeholder of a recorded fixture with the loopback base URL. */
export function withGraph(value: JsonValue, base: string): JsonValue {
  return JSON.parse(JSON.stringify(value).replaceAll('GRAPH', base)) as JsonValue
}

/**
 * Boot a Microsoft account against a loopback server.
 * @param options - config overrides, route overrides, and boot options.
 */
export async function startMicrosoft(options: {
  config?: MicrosoftConfigInput
  routes?: Routes
  boot?: BootOptions
  register?: boolean
} = {}): Promise<MicrosoftWorld> {
  let base = ''
  const graph = (name: string): JsonValue => withGraph(fixture(name), `${base}/v1.0`)
  const routes: Routes = {
    'POST /v1.0/subscriptions': request => ({ status: 201, body: graph((request.json() as { resource: string }).resource.startsWith('me/events') ? 'microsoft/subscription-calendar.json' : 'microsoft/subscription-mail.json') }),
    'PATCH /v1.0/subscriptions/sub-mail': () => ({ body: graph('microsoft/subscription-mail.json') }),
    'PATCH /v1.0/subscriptions/sub-cal': () => ({ body: graph('microsoft/subscription-calendar.json') }),
    'GET /v1.0/me/mailFolders/inbox/messages/delta': request => ({
      body: graph(request.query.$deltatoken === 'base' ? 'microsoft/delta-mail-page-1.json' : request.query.$skiptoken === 'p2' ? 'microsoft/delta-mail-page-2.json' : 'microsoft/delta-baseline.json'),
    }),
    'GET /v1.0/me/calendarView/delta': request => ({
      body: request.query.$deltatoken === 'cal-base' ? graph('microsoft/delta-calendar.json') : { value: [], '@odata.deltaLink': `${base}/v1.0/me/calendarView/delta?$deltatoken=cal-base` },
    }),
    'GET /v1.0/me/messages': () => ({ body: { value: [graph('microsoft/message-full.json')] } }),
    'GET /v1.0/me/messages/m-1': () => ({ body: graph('microsoft/message-full.json') }),
    'POST /v1.0/me/messages': () => ({ status: 201, body: { id: 'draft-1' } }),
    'POST /v1.0/me/messages/draft-1/send': () => ({ status: 202 }),
    'GET /v1.0/me/events': () => ({ body: { value: [graph('microsoft/event-full.json')] } }),
    'GET /v1.0/me/events/ev-1': () => ({ body: graph('microsoft/event-full.json') }),
    'POST /v1.0/me/events': () => ({ status: 201, body: { id: 'ev-new' } }),
    'POST /v1.0/me/events/ev-1/accept': () => ({ status: 202 }),
    'POST /v1.0/me/events/ev-1/decline': () => ({ status: 202 }),
    'POST /v1.0/me/events/ev-1/tentativelyAccept': () => ({ status: 202 }),
    ...options.routes,
  }
  const server = await LoopbackServer.start(async (request) => {
    const route = routes[`${request.method} ${request.path}`]
    return route === undefined ? { status: 404, body: { error: `no route ${request.method} ${request.path}` } } : route(request)
  })
  base = server.url
  const world = await bootConnectors({ secrets: { MS_TOKEN: 'ms-token-1', MS_STATE: 'state-secret', ...options.boot?.secrets }, ...options.boot })
  const config: MicrosoftConfigInput = {
    enabled: true,
    instance: 'm1',
    accessTokenCredential: 'MS_TOKEN',
    clientStateCredential: 'MS_STATE',
    notificationUrl: 'https://push.example.com/connectors/m1',
    graphBaseUrl: `${server.url}/v1.0`,
    ...options.config,
  }
  const rebuild = (): ConnectorAccount => createMicrosoftAccount({
    spec: resolveMicrosoftConfig(config),
    host: world.connectors.host,
    secret: credentialReader(world.ctx.credentials),
  })
  const account = rebuild()
  if (options.register !== false) await world.add(account)
  return { world, server, routes, account, config, rebuild, close: async () => { await world.dispose(); await server.close() } }
}
