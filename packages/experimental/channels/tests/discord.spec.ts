import { describe, expect, it } from 'vitest'
import {
  ChannelError,
  channelThreadIdOf,
  createDiscordAdapter,
  createDiscordWebhook,
  DISCORD_ADAPTER_ID,
  ed25519PublicKeyFromHex,
  fetchHttpClient,
  resolveChannelsConfig,
  verifyEd25519,
  type ChannelHttpClient,
  type ResolvedDiscordConfig,
} from '../src/index.ts'
import { ed25519Pair, platformFixture, postRaw, seedOf, signHex, type PlatformFixture } from './platform-support.ts'
import { envelopeOf, fakeAgent } from './support.ts'

const pair = ed25519Pair(seedOf('discord-application'))
const otherPair = ed25519Pair(seedOf('discord-attacker'))
const BOT_TOKEN = 'discord-bot-token-value'
const SECRETS = [BOT_TOKEN, pair.publicKeyHex]

const OWNER = '100000000000000001'
const MEMBER = '100000000000000002'
const STRANGER = '100000000000000003'

function configOf(apiBaseUrl: string, overrides: Record<string, unknown> = {}): ResolvedDiscordConfig {
  const resolved = resolveChannelsConfig({
    adapters: {
      discord: {
        enabled: true,
        path: '/discord',
        botTokenCredential: 'DISCORD_BOT_TOKEN',
        publicKeyCredential: 'DISCORD_PUBLIC_KEY',
        apiBaseUrl,
        principals: [{ externalId: OWNER, role: 'owner' }, { externalId: MEMBER, role: 'member' }],
        ...overrides,
      },
    },
  })
  if (resolved.discord === undefined) throw new Error('discord config did not resolve')
  return resolved.discord
}

interface Options {
  http?: ChannelHttpClient
  overrides?: Record<string, unknown>
  ingest?: Parameters<typeof createDiscordWebhook>[0]['ingest']
}

async function fixture(options: Options = {}): Promise<PlatformFixture & { config: ResolvedDiscordConfig }> {
  let config: ResolvedDiscordConfig | undefined
  const f = await platformFixture(
    { DISCORD_BOT_TOKEN: BOT_TOKEN, DISCORD_PUBLIC_KEY: pair.publicKeyHex },
    '/discord',
    ({ h, api, credentials, logger }) => {
      config = configOf(api.baseUrl, options.overrides)
      return {
        adapter: createDiscordAdapter({ config, credentials, http: options.http ?? fetchHttpClient, clock: h.clock }),
        principals: config.principals,
        handler: createDiscordWebhook({
          config,
          credentials,
          clock: h.clock,
          ingest: options.ingest ?? ((adapter, message) => h.service.ingest(adapter, message)),
          logger,
        }),
      }
    },
  )
  if (config === undefined) throw new Error('fixture did not build')
  return Object.assign(f, { config })
}

const DISCORD_EPOCH = 1_420_070_400_000n

/** A snowflake whose embedded time is `msBefore` milliseconds before the fake clock. */
function snowflake(f: PlatformFixture, msBefore = 10_000, sequence = 0n): string {
  return String(((BigInt(f.nowSeconds) * 1000n - BigInt(msBefore) - DISCORD_EPOCH) << 22n) + sequence)
}

function command(f: PlatformFixture, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: snowflake(f),
    type: 2,
    data: { name: 'ask', options: [{ type: 3, name: 'message', value: 'hello bot' }] },
    member: { user: { id: MEMBER, username: 'grace', global_name: 'Grace Hopper' } },
    ...overrides,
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

describe('Discord interactions endpoint', () => {
  it('answers PING with PONG', async () => {
    const f = await fixture()
    const response = await post(f, JSON.stringify({ id: snowflake(f), type: 1 }))
    expect(response.status).toBe(200)
    expect(JSON.parse(response.text)).toEqual({ type: 1 })
    expect(f.h.delivered).toEqual([])
  })

  it('admits a command text as an untrusted channel event and acknowledges privately', async () => {
    const f = await fixture()
    const response = await post(f, command(f))
    expect(response.status).toBe(200)
    expect(JSON.parse(response.text)).toEqual({ type: 4, data: { content: 'Received.', flags: 64 } })
    expect(f.h.delivered).toHaveLength(1)
    const trigger = f.h.delivered[0]
    expect(trigger?.kind).toBe('channel')
    expect(trigger?.trust).toBe('untrusted')
    expect(trigger?.origin.source).toBe('discord')
    expect(trigger?.occurredAt.toISOString()).toBe('2026-12-03T09:59:50.000Z')
    expect(envelopeOf(trigger as NonNullable<typeof trigger>).data).toMatchObject({ principal: 'member', text: 'hello bot', sender: { name: 'Grace Hopper' } })
    expect(f.logger.warnings).toEqual([])
  })

  it('uses the configured acknowledgement text', async () => {
    const f = await fixture({ overrides: { acknowledgementText: 'Got it' } })
    expect(JSON.parse((await post(f, command(f))).text)).toEqual({ type: 4, data: { content: 'Got it', flags: 64 } })
  })

  it('maps the owner and an unrecorded sender, and reads a direct-message user and nested options', async () => {
    const f = await fixture()
    await post(f, command(f, { id: snowflake(f, 9000), member: undefined, user: { id: OWNER, username: 'boss' } }))
    await post(f, command(f, {
      id: snowflake(f, 8000),
      member: { user: { id: STRANGER, username: '', global_name: null } },
      data: { name: 'ask', options: [{ type: 1, name: 'sub', options: [{ type: 4, name: 'count', value: 3 }, { type: 3, name: 'text', value: 'nested' }] }] },
    }))
    const data = f.h.delivered.map(event => envelopeOf(event).data)
    expect(data.map(item => item.principal)).toEqual(['owner', 'unknown'])
    expect(data[0]?.sender.name).toBe('boss')
    expect(data[1]?.sender).not.toHaveProperty('name')
    expect(data[1]?.text).toBe('nested')
  })

  it('acknowledges and drops invocations that carry no text from a person', async () => {
    const f = await fixture()
    const dropped = [
      command(f, { data: { name: 'ping' } }),
      command(f, { data: { name: 'ask', options: [{ type: 4, name: 'count', value: 3 }, { type: 3, name: 'text', value: 7 }] } }),
      command(f, { data: { name: 'ask', options: [{ type: 3, name: 'text', value: '  ' }] } }),
      command(f, { member: { user: { id: MEMBER, bot: true } } }),
      command(f, { member: undefined }),
    ]
    for (const body of dropped) expect((await post(f, body)).status).toBe(200)
    expect(f.h.delivered).toEqual([])
  })

  it.each([
    ['a signature of another key', { key: otherPair }],
    ['an empty signature', { signature: '' }],
    ['a signature that is not hex', { signature: 'z'.repeat(128) }],
    ['a signature of the wrong length', { signature: 'ab'.repeat(32) }],
  ])('answers 401 for %s before parsing or admitting anything', async (_label, options) => {
    const f = await fixture()
    expect((await post(f, command(f), options)).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it('answers 401 for a body changed after signing and a timestamp that was not signed', async () => {
    const f = await fixture()
    const body = command(f)
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, body), body: command(f, { id: snowflake(f, 1) }) })).status).toBe(401)
    const headers = signedHeaders(f, body)
    headers['x-signature-timestamp'] = String(f.nowSeconds - 1)
    expect((await f.fetch({ method: 'POST', headers, body })).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it.each([
    ['older than the replay window', (now: number) => String(now - 301)],
    ['further ahead than the replay window', (now: number) => String(now + 301)],
    ['not a number', () => 'soon'],
  ])('refuses a timestamp %s even with a valid signature', async (_label, timestampOf) => {
    const f = await fixture()
    expect((await post(f, command(f), { timestamp: timestampOf(f.nowSeconds) })).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it('refuses missing and repeated headers', async () => {
    const f = await fixture()
    const body = command(f)
    const headers = signedHeaders(f, body)
    expect((await f.fetch({ method: 'POST', body })).status).toBe(401)
    expect((await f.fetch({ method: 'POST', body, headers: { 'x-signature-ed25519': headers['x-signature-ed25519'] as string } })).status).toBe(401)
    expect((await f.fetch({ method: 'POST', body, headers: { 'x-signature-timestamp': headers['x-signature-timestamp'] as string } })).status).toBe(401)
    expect(await postRaw(f, { ...headers, 'x-signature-ed25519': [headers['x-signature-ed25519'] as string, headers['x-signature-ed25519'] as string] }, body)).toBe(401)
    expect(await postRaw(f, { ...headers, 'x-signature-timestamp': [String(f.nowSeconds), String(f.nowSeconds)] }, body)).toBe(401)
  })

  it('answers 503 when the public key is missing or malformed', async () => {
    const f = await fixture()
    f.credentials.values.delete('DISCORD_PUBLIC_KEY')
    expect((await post(f, command(f))).status).toBe(503)
    f.credentials.values.set('DISCORD_PUBLIC_KEY', 'not-a-key')
    expect((await post(f, command(f))).status).toBe(503)
    expect(f.h.delivered).toEqual([])
  })

  it('refuses other methods, oversized bodies, broken JSON, and unsupported interactions', async () => {
    const f = await fixture({ overrides: { maxBodyBytes: 400 } })
    const get = await f.fetch({ method: 'GET' })
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
    expect((await post(f, command(f, { data: { name: 'x'.repeat(500) } }))).status).toBe(413)
    expect((await post(f, '{not json')).status).toBe(400)
    expect((await post(f, '[]')).status).toBe(400)
    expect((await post(f, JSON.stringify({ id: 'abc', type: 2 }))).status).toBe(400)
    expect((await post(f, JSON.stringify({ id: snowflake(f), type: 3 }))).status).toBe(400)
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, ''), body: new Uint8Array([0xff, 0xfe]) })).status).toBe(400)
    expect(f.h.delivered).toEqual([])
  })

  it('acknowledges a message that admission refuses and reports other failures as retryable', async () => {
    const refused = await fixture({ ingest: async () => { throw new ChannelError('too big', 'CHANNEL_MESSAGE_REJECTED') } })
    expect((await post(refused, command(refused))).status).toBe(200)
    expect(refused.logger.warnings).toEqual(['channels: discord message was not admitted (CHANNEL_MESSAGE_REJECTED)'])

    const broken = await fixture({ ingest: async () => { throw new Error(`boom ${BOT_TOKEN}`) } })
    expect((await post(broken, command(broken))).status).toBe(503)
    expect(broken.logger.warnings).toEqual(['channels: discord webhook failed (unexpected error)'])
    expect(JSON.stringify(broken.logger.warnings)).not.toContain(BOT_TOKEN)
  })
})

describe('Discord signature primitives', () => {
  it('verifies a generated key pair and rejects malformed keys and signatures', () => {
    const key = ed25519PublicKeyFromHex(pair.publicKeyHex)
    if (key === undefined) throw new Error('test key is invalid')
    expect(verifyEd25519(key, 'text', signHex(pair.privateKey, 'text'))).toBe(true)
    expect(verifyEd25519(key, 'other', signHex(pair.privateKey, 'text'))).toBe(false)
    expect(verifyEd25519(key, 'text', 'ab'.repeat(10))).toBe(false)
    expect(ed25519PublicKeyFromHex('abcd')).toBeUndefined()
    expect(ed25519PublicKeyFromHex('zz'.repeat(32))).toBeUndefined()
  })
})

describe('Discord outbound', () => {
  async function threadFor(f: PlatformFixture, userId: string): Promise<ReturnType<typeof channelThreadIdOf>> {
    await post(f, command(f, { id: snowflake(f, 5000, BigInt(userId.slice(-2))), member: { user: { id: userId, username: 'x' } } }))
    return channelThreadIdOf(DISCORD_ADAPTER_ID, userId)
  }

  function script(f: PlatformFixture): void {
    f.api.replies.set('/users/@me/channels', { status: 200, body: JSON.stringify({ id: 'dm-channel-1' }) })
    f.api.replies.set('/channels/dm-channel-1/messages', { status: 200, body: JSON.stringify({ id: 'message-77' }) })
  }

  it('sends a reply to the owner as a direct message without approval', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, OWNER)

    const result = await f.h.service.send({ threadId, text: 'Done.' })

    expect(result).toEqual({ status: 'sent', route: 'routine', messageId: `${OWNER}:message-77` })
    expect(f.h.approvals).toEqual([])
    expect(f.api.requests.map(request => request.url)).toEqual(['/users/@me/channels', '/channels/dm-channel-1/messages'])
    expect(JSON.parse(f.api.requests[0]?.body ?? '{}')).toEqual({ recipient_id: OWNER })
    expect(JSON.parse(f.api.requests[1]?.body ?? '{}')).toEqual({ content: 'Done.', allowed_mentions: { parse: [] } })
    for (const request of f.api.requests) {
      expect(request.headers.authorization).toBe(`Bot ${BOT_TOKEN}`)
      expect(request.headers['user-agent']).toMatch(/^DiscordBot \(/)
    }
  })

  it('accepts a 201 answer', async () => {
    const f = await fixture()
    script(f)
    f.api.replies.set('/users/@me/channels', { status: 201, body: JSON.stringify({ id: 'dm-channel-1' }) })
    const threadId = await threadFor(f, OWNER)
    await expect(f.h.service.send({ threadId, text: 'hi' })).resolves.toMatchObject({ status: 'sent' })
  })

  it('sends to a member only after approval shows the exact text', async () => {
    const f = await fixture()
    script(f)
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

  it('refuses text beyond the Discord limit before asking', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, OWNER)
    await expect(f.h.service.send({ threadId, text: 'x'.repeat(2001) })).rejects.toMatchObject({ code: 'CHANNEL_MESSAGE_INVALID' })
    expect(f.api.requests).toEqual([])
  })

  it('reports a missing bot token without leaking the credential value', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, OWNER)
    f.credentials.values.delete('DISCORD_BOT_TOKEN')
    await expect(f.h.service.send({ threadId, text: 'hi' })).rejects.toMatchObject({
      code: 'CHANNEL_CREDENTIAL_UNAVAILABLE',
      message: "credential 'DISCORD_BOT_TOKEN' is unavailable",
    })
  })

  it.each([
    ['a refused channel request', '/users/@me/channels', { status: 403, body: '{"message":"Missing Access"}' }],
    ['a channel answer without an id', '/users/@me/channels', { status: 200, body: '{}' }],
    ['a refused message', '/channels/dm-channel-1/messages', { status: 403, body: '{"message":"Cannot send messages to this user"}' }],
    ['a body that is not JSON', '/channels/dm-channel-1/messages', { status: 200, body: 'oops' }],
  ])('fails closed on %s and keeps secrets out of the error', async (_label, path, reply) => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, OWNER)
    f.api.replies.set(path, reply)
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe('CHANNEL_SEND_FAILED')
    for (const secret of SECRETS) expect((error as ChannelError).message).not.toContain(secret)
    expect(f.h.service.thread(threadId)?.lastOutboundAt).toBeUndefined()
  })

  it('hides transport errors that could name the URL or the token', async () => {
    const f = await fixture({ http: async (request) => { throw new Error(`connect failed ${request.url} ${request.headers['authorization']}`) } })
    const threadId = await threadFor(f, OWNER)
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught as ChannelError)
    expect(error).toMatchObject({ code: 'CHANNEL_SEND_FAILED', message: 'Discord direct-message channel request did not complete' })
    expect((error as ChannelError).cause).toBeUndefined()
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
    expect(f.h.service.listAdapters()).toEqual(['discord'])
    expect(createDiscordAdapter({ config: f.config, credentials: f.credentials, http: fetchHttpClient, clock: f.h.clock }).describe()).toBe('Discord bot')
  })
})
