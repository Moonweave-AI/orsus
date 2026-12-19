import { describe, expect, it } from 'vitest'
import {
  ChannelError,
  channelThreadIdOf,
  createQqAdapter,
  createQqWebhook,
  fetchHttpClient,
  QQ_ADAPTER_ID,
  qqKeyPairFromSecret,
  resolveChannelsConfig,
  signEd25519Hex,
  type ChannelHttpClient,
  type ResolvedQqConfig,
} from '../src/index.ts'
import { ed25519Pair, platformFixture, postRaw, qqSeedOf, signHex, type PlatformFixture } from './platform-support.ts'
import { envelopeOf, fakeAgent } from './support.ts'

const APP_SECRET = 'qq-bot-app-secret-test'
const APP_ID = '102000001'
const ACCESS_TOKEN = 'qq-access-token-value'
const SECRETS = [APP_SECRET, ACCESS_TOKEN]
const pair = ed25519Pair(qqSeedOf(APP_SECRET))
const otherPair = ed25519Pair(qqSeedOf('some-other-secret-entirely'))

const OWNER = 'OPENIDOWNER0001'
const MEMBER = 'OPENIDMEMBER0002'

function configOf(apiBaseUrl: string, overrides: Record<string, unknown> = {}): ResolvedQqConfig {
  const resolved = resolveChannelsConfig({
    adapters: {
      qq: {
        enabled: true,
        path: '/qq',
        appIdCredential: 'QQ_APP_ID',
        appSecretCredential: 'QQ_APP_SECRET',
        apiBaseUrl,
        tokenUrl: `${apiBaseUrl}/app/getAppAccessToken`,
        principals: [{ externalId: OWNER, role: 'owner' }],
        ...overrides,
      },
    },
  })
  if (resolved.qq === undefined) throw new Error('qq config did not resolve')
  return resolved.qq
}

interface Options {
  http?: ChannelHttpClient
  overrides?: Record<string, unknown>
  ingest?: Parameters<typeof createQqWebhook>[0]['ingest']
}

async function fixture(options: Options = {}): Promise<PlatformFixture & { config: ResolvedQqConfig }> {
  let config: ResolvedQqConfig | undefined
  const f = await platformFixture({ QQ_APP_ID: APP_ID, QQ_APP_SECRET: APP_SECRET }, '/qq', ({ h, api, credentials, logger }) => {
    config = configOf(api.baseUrl, options.overrides)
    return {
      adapter: createQqAdapter({ config, credentials, http: options.http ?? fetchHttpClient, clock: h.clock }),
      principals: config.principals,
      handler: createQqWebhook({
        config,
        credentials,
        clock: h.clock,
        ingest: options.ingest ?? ((adapter, message) => h.service.ingest(adapter, message)),
        logger,
      }),
    }
  })
  if (config === undefined) throw new Error('fixture did not build')
  return Object.assign(f, { config })
}

function eventBody(data: Record<string, unknown> = {}, envelope: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: 'EVENT:1',
    op: 0,
    t: 'C2C_MESSAGE_CREATE',
    d: {
      id: 'ROBOT1.0_message-1',
      content: 'hello bot',
      timestamp: '2026-12-03T17:59:50+08:00',
      author: { user_openid: MEMBER },
      ...data,
    },
    ...envelope,
  })
}

interface SignOptions {
  timestamp?: string
  key?: typeof pair
  signature?: string
}

function signedHeaders(f: PlatformFixture, body: string, options: SignOptions = {}): Record<string, string> {
  const timestamp = options.timestamp ?? String(f.nowSeconds)
  return {
    'content-type': 'application/json',
    'x-signature-timestamp': timestamp,
    'x-signature-ed25519': options.signature ?? signHex((options.key ?? pair).privateKey, `${timestamp}${body}`),
  }
}

async function post(f: PlatformFixture, body: string, options: SignOptions = {}): Promise<{ status: number; text: string }> {
  return f.fetch({ method: 'POST', headers: signedHeaders(f, body, options), body })
}

function challenge(f: PlatformFixture, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ op: 13, d: { plain_token: 'Arq0D5A61EyWvpnVhs', event_ts: String(f.nowSeconds), ...overrides } })
}

describe('QQ key derivation', () => {
  it('matches an independent derivation of the repeated-secret seed', () => {
    const derived = qqKeyPairFromSecret(APP_SECRET)
    expect(signEd25519Hex(derived.privateKey, 'text')).toBe(signHex(pair.privateKey, 'text'))
    const short = qqKeyPairFromSecret('abc')
    expect(signEd25519Hex(short.privateKey, 'text')).toBe(signHex(ed25519Pair(qqSeedOf('abc')).privateKey, 'text'))
  })
})

describe('QQ callback validation', () => {
  it('answers the challenge with a signature over event_ts and plain_token', async () => {
    const f = await fixture()
    const response = await f.fetch({ method: 'POST', headers: { 'content-type': 'application/json' }, body: challenge(f) })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.text)).toEqual({
      plain_token: 'Arq0D5A61EyWvpnVhs',
      signature: signHex(pair.privateKey, `${f.nowSeconds}Arq0D5A61EyWvpnVhs`),
    })
    expect(f.h.delivered).toEqual([])
  })

  it.each([
    ['a plain token that could be JSON', { plain_token: '{"op":0}' }],
    ['a plain token with a quote', { plain_token: 'a"b' }],
    ['an empty plain token', { plain_token: '' }],
    ['a plain token that is too long', { plain_token: 'a'.repeat(129) }],
    ['a non-numeric event_ts', { event_ts: '12ab' }],
    ['a stale event_ts', { event_ts: '1700000000' }],
    ['an event_ts far ahead', { event_ts: '1796299999' }],
  ])('refuses %s so the signature cannot be forged into an event', async (_label, overrides) => {
    const f = await fixture()
    expect((await f.fetch({ method: 'POST', body: challenge(f, overrides) })).status).toBe(400)
  })

  it('refuses a challenge without data', async () => {
    const f = await fixture()
    expect((await f.fetch({ method: 'POST', body: JSON.stringify({ op: 13 }) })).status).toBe(400)
  })
})

describe('QQ callback events', () => {
  it('admits a private text message as an untrusted channel event and acknowledges', async () => {
    const f = await fixture()
    const response = await post(f, eventBody())
    expect(response.status).toBe(200)
    expect(JSON.parse(response.text)).toEqual({ op: 12, d: 0 })
    expect(f.h.delivered).toHaveLength(1)
    const trigger = f.h.delivered[0]
    expect(trigger?.kind).toBe('channel')
    expect(trigger?.trust).toBe('untrusted')
    expect(trigger?.origin).toEqual({ source: 'qq', ref: 'ROBOT1.0_message-1' })
    expect(trigger?.occurredAt.toISOString()).toBe('2026-12-03T09:59:50.000Z')
    expect(envelopeOf(trigger as NonNullable<typeof trigger>).data).toMatchObject({ principal: 'unknown', text: 'hello bot', sender: { id: `qq/${MEMBER}` } })
    expect(f.logger.warnings).toEqual([])
  })

  it('maps the configured owner', async () => {
    const f = await fixture()
    await post(f, eventBody({ author: { user_openid: OWNER } }))
    expect(envelopeOf(f.h.delivered[0] as NonNullable<(typeof f.h.delivered)[0]>).data.principal).toBe('owner')
  })

  it.each([
    ['another event type', { t: 'GROUP_AT_MESSAGE_CREATE' }, {}],
    ['another opcode', { op: 11 }, {}],
    ['a blank text', {}, { content: '  ' }],
    ['a message without an author', {}, { author: undefined }],
    ['a message with an unreadable time', {}, { timestamp: 'yesterday' }],
  ])('acknowledges and drops %s', async (_label, envelope, data) => {
    const f = await fixture()
    expect((await post(f, eventBody(data, envelope))).status).toBe(200)
    expect(f.h.delivered).toEqual([])
  })

  it.each([
    ['a signature of another key', { key: otherPair }],
    ['an empty signature', { signature: '' }],
    ['a signature that is not hex', { signature: 'q'.repeat(128) }],
  ])('answers 401 for %s before admitting anything', async (_label, options) => {
    const f = await fixture()
    expect((await post(f, eventBody(), options)).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it('answers 401 for a body changed after signing and for unsigned bodies, whatever they contain', async () => {
    const f = await fixture()
    const body = eventBody()
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, body), body: eventBody({ content: 'tampered' }) })).status).toBe(401)
    expect((await f.fetch({ method: 'POST', body })).status).toBe(401)
    expect((await f.fetch({ method: 'POST', body: 'not json' })).status).toBe(401)
    expect((await f.fetch({ method: 'POST', headers: { 'x-signature-ed25519': signedHeaders(f, body)['x-signature-ed25519'] as string }, body })).status).toBe(401)
    const headers = signedHeaders(f, body)
    expect(await postRaw(f, { ...headers, 'x-signature-ed25519': [headers['x-signature-ed25519'] as string, headers['x-signature-ed25519'] as string] }, body)).toBe(401)
    expect(await postRaw(f, { ...headers, 'x-signature-timestamp': [String(f.nowSeconds), String(f.nowSeconds)] }, body)).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it.each([
    ['older than the replay window', (now: number) => String(now - 301)],
    ['further ahead than the replay window', (now: number) => String(now + 301)],
    ['not a number', () => 'later'],
  ])('refuses a timestamp %s even with a valid signature', async (_label, timestampOf) => {
    const f = await fixture()
    expect((await post(f, eventBody(), { timestamp: timestampOf(f.nowSeconds) })).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it('answers 400 for a signed body that is not a callback payload', async () => {
    const f = await fixture()
    expect((await post(f, 'not json')).status).toBe(400)
    expect((await post(f, '[]')).status).toBe(400)
  })

  it('answers 503 when the bot secret is missing or empty', async () => {
    const f = await fixture()
    f.credentials.values.delete('QQ_APP_SECRET')
    expect((await post(f, eventBody())).status).toBe(503)
    f.credentials.values.set('QQ_APP_SECRET', '')
    expect((await post(f, eventBody())).status).toBe(503)
    expect(f.h.delivered).toEqual([])
  })

  it('refuses other methods, oversized bodies, and invalid UTF-8', async () => {
    const f = await fixture({ overrides: { maxBodyBytes: 300 } })
    const get = await f.fetch({ method: 'GET' })
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
    expect((await post(f, eventBody({ content: 'x'.repeat(400) }))).status).toBe(413)
    expect((await f.fetch({ method: 'POST', body: new Uint8Array([0xff, 0xfe]) })).status).toBe(400)
  })

  it('acknowledges quickly before async admission and logs permanent refusals and unexpected failures without leaking secrets', async () => {
    const refused = await fixture({ ingest: async () => { throw new ChannelError('too big', 'CHANNEL_MESSAGE_REJECTED') } })
    expect((await post(refused, eventBody())).status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(refused.logger.warnings).toEqual(['channels: qq message was not admitted (CHANNEL_MESSAGE_REJECTED)'])

    const broken = await fixture({ ingest: async () => { throw new Error(`boom ${APP_SECRET}`) } })
    expect((await post(broken, eventBody())).status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(broken.logger.warnings).toEqual(['channels: qq webhook failed (unexpected error)'])
    expect(JSON.stringify(broken.logger.warnings)).not.toContain(APP_SECRET)
  })
})

describe('QQ outbound', () => {
  async function threadFor(f: PlatformFixture, openid: string, messageId = 'ROBOT1.0_message-1'): Promise<ReturnType<typeof channelThreadIdOf>> {
    await post(f, eventBody({ author: { user_openid: openid }, id: messageId }))
    return channelThreadIdOf(QQ_ADAPTER_ID, openid)
  }

  function script(f: PlatformFixture, openid: string): void {
    f.api.replies.set('/app/getAppAccessToken', { status: 200, body: JSON.stringify({ access_token: ACCESS_TOKEN, expires_in: '7200' }) })
    f.api.replies.set(`/v2/users/${openid}/messages`, { status: 200, body: JSON.stringify({ id: 'ROBOT1.0_reply', timestamp: 1 }) })
  }

  it('sends a passive reply to the owner with a fresh access token and no approval', async () => {
    const f = await fixture()
    script(f, OWNER)
    const threadId = await threadFor(f, OWNER, 'ROBOT1.0_owner-message')

    const result = await f.h.service.send({ threadId, text: 'Done.' })
    await f.h.service.send({ threadId, text: 'Second.' })

    expect(result).toEqual({ status: 'sent', route: 'routine', messageId: `${OWNER}:ROBOT1.0_reply` })
    expect(f.h.approvals).toEqual([])
    expect(f.api.requests.map(request => request.url)).toEqual([
      '/app/getAppAccessToken',
      `/v2/users/${OWNER}/messages`,
      '/app/getAppAccessToken',
      `/v2/users/${OWNER}/messages`,
    ])
    expect(JSON.parse(f.api.requests[0]?.body ?? '{}')).toEqual({ appId: APP_ID, clientSecret: APP_SECRET })
    expect(f.api.requests[1]?.headers.authorization).toBe(`QQBot ${ACCESS_TOKEN}`)
    expect(f.api.requests[1]?.headers['x-union-appid']).toBe(APP_ID)
    const first = JSON.parse(f.api.requests[1]?.body ?? '{}') as { content: string; msg_type: number; msg_id: string; msg_seq: number }
    const second = JSON.parse(f.api.requests[3]?.body ?? '{}') as { msg_seq: number }
    expect(first).toMatchObject({ content: 'Done.', msg_type: 0, msg_id: 'ROBOT1.0_owner-message' })
    expect(second.msg_seq).toBeGreaterThan(first.msg_seq)
  })

  it('sends to a non-owner only after approval shows the exact text', async () => {
    const f = await fixture()
    script(f, MEMBER)
    const threadId = await threadFor(f, MEMBER)
    f.h.approve.outcome = 'rejected'
    expect(await f.h.service.send({ threadId, text: 'secret plan', agent: fakeAgent() })).toEqual({ status: 'denied', outcome: 'rejected' })
    expect(f.api.requests).toEqual([])
    expect(f.h.approvals[0]?.capability).toBe('external-send')
    expect(f.h.approvals[0]?.reason).toContain('Exact text:\nsecret plan')
    for (const secret of SECRETS) expect(f.h.approvals[0]?.reason).not.toContain(secret)

    f.h.approve.outcome = 'allowed-once'
    expect(await f.h.service.send({ threadId, text: 'secret plan', agent: fakeAgent() })).toMatchObject({ status: 'sent', route: 'approved' })
    expect(f.api.requests).toHaveLength(2)
  })

  it('refuses text beyond the QQ limit before asking', async () => {
    const f = await fixture()
    script(f, OWNER)
    const threadId = await threadFor(f, OWNER)
    await expect(f.h.service.send({ threadId, text: 'x'.repeat(2001) })).rejects.toMatchObject({ code: 'CHANNEL_MESSAGE_INVALID' })
    expect(f.api.requests).toEqual([])
  })

  it('refuses a reply that has no received message to answer', async () => {
    const f = await fixture()
    const adapter = createQqAdapter({ config: f.config, credentials: f.credentials, http: fetchHttpClient, clock: f.h.clock })
    await expect(adapter.send({ conversationId: OWNER, recipient: { externalId: OWNER }, text: 'hi' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CHANNEL_SEND_FAILED' })
    expect(f.api.requests).toEqual([])
  })

  it.each([['QQ_APP_ID'], ['QQ_APP_SECRET']])('reports a missing %s without leaking any credential value', async (name) => {
    const f = await fixture()
    script(f, OWNER)
    const threadId = await threadFor(f, OWNER)
    f.credentials.values.delete(name)
    await expect(f.h.service.send({ threadId, text: 'hi' })).rejects.toMatchObject({
      code: 'CHANNEL_CREDENTIAL_UNAVAILABLE',
      message: `credential '${name}' is unavailable`,
    })
  })

  it.each([
    ['a refused token request', '/app/getAppAccessToken', { status: 401, body: '{"code":100007}' }],
    ['a token answer without a token', '/app/getAppAccessToken', { status: 200, body: '{}' }],
    ['a refused message', `/v2/users/${OWNER}/messages`, { status: 400, body: '{"code":304023}' }],
    ['a body that is not JSON', `/v2/users/${OWNER}/messages`, { status: 200, body: 'oops' }],
  ])('fails closed on %s and keeps secrets out of the error', async (_label, path, reply) => {
    const f = await fixture()
    script(f, OWNER)
    const threadId = await threadFor(f, OWNER)
    f.api.replies.set(path, reply)
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe('CHANNEL_SEND_FAILED')
    for (const secret of SECRETS) expect((error as ChannelError).message).not.toContain(secret)
    expect(f.h.service.thread(threadId)?.lastOutboundAt).toBeUndefined()
  })

  it('hides transport errors that could name the URL, the secret, or the token', async () => {
    const f = await fixture({ http: async (request) => { throw new Error(`connect failed ${request.url} ${request.body ?? ''}`) } })
    const threadId = await threadFor(f, OWNER)
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught as ChannelError)
    expect(error).toMatchObject({ code: 'CHANNEL_SEND_FAILED', message: 'QQ access token request did not complete' })
    expect((error as ChannelError).cause).toBeUndefined()

    let calls = 0
    const second = await fixture({
      http: async (request) => {
        if (++calls === 1) return { status: 200, body: JSON.stringify({ access_token: ACCESS_TOKEN }) }
        throw new Error(`connect failed ${request.url} ${request.headers['authorization']}`)
      },
    })
    const secondThread = await threadFor(second, OWNER)
    const sendError = await second.h.service.send({ threadId: secondThread, text: 'hi' }).catch((caught: unknown) => caught as ChannelError)
    expect(sendError).toMatchObject({ code: 'CHANNEL_SEND_FAILED', message: 'QQ message send did not complete' })
  })

  it('aborts a request that outlives the configured timeout', async () => {
    const f = await fixture({ overrides: { requestTimeoutMs: 50 } })
    const threadId = await threadFor(f, OWNER)
    f.api.hang = true
    const pending = f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught)
    for (let attempt = 0; attempt < 200 && f.api.requests.length === 0; attempt++) await new Promise(resolve => setTimeout(resolve, 5))
    await f.h.clock.advance(50)
    expect(await pending).toMatchObject({ code: 'CHANNEL_SEND_FAILED' })
  })

  it('describes itself without credentials', async () => {
    const f = await fixture()
    expect(f.h.service.listAdapters()).toEqual(['qq'])
    expect(createQqAdapter({ config: f.config, credentials: f.credentials, http: fetchHttpClient, clock: f.h.clock }).describe()).toBe('QQ bot')
  })
})
