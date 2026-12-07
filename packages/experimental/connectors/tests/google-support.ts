/** Google test world: signing keys, a Google-shaped loopback server, and the account under test. */

import { generateKeyPairSync, sign, type JsonWebKey, type KeyObject } from 'node:crypto'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { createGoogleAccount, resolveGoogleConfig, type ConfigInput as GoogleConfigInput } from '../src/google.ts'
import { credentialReader } from '../src/credential.ts'
import type { ConnectorAccount } from '../src/index.ts'
import { bootConnectors, fixture, LoopbackServer, START, type BootOptions, type Recorded, type Reply, type World } from './harness.ts'

export const AUDIENCE = 'https://push.example.com/connectors/g1'
export const SERVICE_ACCOUNT = 'push@demo.iam.gserviceaccount.com'
export const KID = 'key-1'

/** An RSA signing key pair whose public half Google's key endpoint serves. */
export class Signer {
  private readonly privateKey: KeyObject
  readonly jwk: JsonWebKey

  constructor(readonly kid = KID) {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
    this.privateKey = pair.privateKey
    this.jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }
  }

  /**
   * Sign arbitrary claims, for tokens whose payload is not an object.
   * @param payload - JSON value placed in the payload.
   */
  raw(payload: unknown): string {
    const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
    const head = part({ alg: 'RS256', kid: this.kid })
    const body = part(payload)
    return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), this.privateKey).toString('base64url')}`
  }

  /**
   * Sign a compact token.
   * @param claims - claim overrides on top of valid defaults.
   * @param header - header overrides.
   */
  token(claims: Record<string, JsonValue> = {}, header: Record<string, JsonValue> = {}): string {
    const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
    const head = part({ alg: 'RS256', kid: this.kid, ...header })
    const body = part({
      iss: 'https://accounts.google.com',
      aud: AUDIENCE,
      email: SERVICE_ACCOUNT,
      email_verified: true,
      exp: Math.floor(START.getTime() / 1000) + 3600,
      ...claims,
    })
    return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), this.privateKey).toString('base64url')}`
  }
}

export type Routes = Record<string, (request: Recorded) => Reply | Promise<Reply>>

/** A booted Google account and its server. */
export interface GoogleWorld {
  readonly world: World
  readonly server: LoopbackServer
  readonly signer: Signer
  readonly routes: Routes
  readonly account: ConnectorAccount
  readonly config: GoogleConfigInput
  /** Build another account over the same service, for restart tests. */
  rebuild(): ConnectorAccount
  close(): Promise<void>
}

const GMAIL = '/gmail/v1/users/me'
const CALENDAR = '/calendar/v3'

/**
 * Boot a Google account against a loopback server.
 * @param options - config overrides, route overrides, and boot options.
 */
export async function startGoogle(options: {
  config?: GoogleConfigInput
  routes?: Routes
  boot?: BootOptions
  register?: boolean
} = {}): Promise<GoogleWorld> {
  const signer = new Signer()
  const routes: Routes = {
    ['GET /certs']: () => ({ body: { keys: [signer.jwk as JsonValue] } }),
    [`POST ${GMAIL}/watch`]: () => ({ body: fixture('google/watch.json') }),
    [`GET ${GMAIL}/history`]: request => ({ body: fixture(request.query.pageToken === 'page-2' ? 'google/history-page-2.json' : 'google/history-page-1.json') }),
    [`GET ${GMAIL}/messages/m-1`]: request => ({ body: fixture(request.query.format === 'full' ? 'google/message-m-1-full.json' : 'google/message-m-1.json') }),
    [`GET ${GMAIL}/messages/m-2`]: () => ({ body: fixture('google/message-m-2.json') }),
    [`GET ${GMAIL}/messages/m-3`]: () => ({ body: fixture('google/message-m-3.json') }),
    [`GET ${GMAIL}/profile`]: () => ({ body: fixture('google/profile.json') }),
    [`GET ${GMAIL}/messages`]: () => ({ body: fixture('google/messages-list.json') }),
    [`POST ${GMAIL}/drafts`]: () => ({ body: { id: 'd-1' } }),
    [`GET ${GMAIL}/drafts/d-1`]: () => ({ body: fixture('google/draft.json') }),
    [`POST ${GMAIL}/drafts/send`]: () => ({ body: { id: 'sent-1' } }),
    [`POST ${CALENDAR}/calendars/primary/events/watch`]: () => ({ body: fixture('google/calendar-watch.json') }),
    [`GET ${CALENDAR}/calendars/primary/events`]: request => ({ body: fixture(request.query.syncToken === undefined ? 'google/calendar-initial.json' : 'google/calendar-changes.json') }),
    [`POST ${CALENDAR}/channels/stop`]: () => ({ body: {} }),
    [`GET ${CALENDAR}/calendars/primary/events/ev-1`]: () => ({ body: fixture('google/calendar-event.json') }),
    [`PATCH ${CALENDAR}/calendars/primary/events/ev-1`]: () => ({ body: {} }),
    [`POST ${CALENDAR}/calendars/primary/events`]: () => ({ body: { id: 'ev-new' } }),
    ...options.routes,
  }
  const server = await LoopbackServer.start(async (request) => {
    const route = routes[`${request.method} ${request.path}`]
    return route === undefined ? { status: 404, body: { error: `no route ${request.method} ${request.path}` } } : route(request)
  })
  const world = await bootConnectors({ secrets: { GOOGLE_TOKEN: 'access-token-1', GOOGLE_CHANNEL_TOKEN: 'channel-secret', ...options.boot?.secrets }, ...options.boot })
  const config: GoogleConfigInput = {
    enabled: true,
    instance: 'g1',
    accessTokenCredential: 'GOOGLE_TOKEN',
    emailAddress: 'owner@example.com',
    pubsubTopic: 'projects/demo/topics/gmail',
    pubsubAudience: AUDIENCE,
    pubsubServiceAccount: SERVICE_ACCOUNT,
    pubsubKeysUrl: `${server.url}/certs`,
    gmailBaseUrl: `${server.url}/gmail/v1`,
    calendarBaseUrl: `${server.url}${CALENDAR}`,
    calendarAddress: AUDIENCE,
    calendarTokenCredential: 'GOOGLE_CHANNEL_TOKEN',
    ...options.config,
  }
  const rebuild = (): ConnectorAccount => createGoogleAccount({
    spec: resolveGoogleConfig(config),
    host: world.connectors.host,
    secret: credentialReader(world.ctx.credentials),
  })
  const account = rebuild()
  if (options.register !== false) await world.add(account)
  return {
    world, server, signer, routes, account, config, rebuild,
    close: async () => {
      await world.dispose()
      await server.close()
    },
  }
}

/** The valid Pub/Sub push request for the mailbox. */
export function mailPush(signer: Signer, claims: Record<string, JsonValue> = {}, body: JsonValue = fixture('google/pubsub-push.json')) {
  return { headers: { authorization: `Bearer ${signer.token(claims)}` }, body }
}

/** A Calendar channel push. */
export function channelPush(headers: Record<string, string>) {
  return { headers: { 'x-goog-channel-id': 'id-1', 'x-goog-channel-token': 'channel-secret', 'x-goog-resource-state': 'exists', ...headers } }
}
