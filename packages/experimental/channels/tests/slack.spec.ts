import { describe, expect, it } from 'vitest'
import {
  ChannelError,
  channelThreadIdOf,
  createSlackAdapter,
  createSlackWebhook,
  fetchHttpClient,
  resolveChannelsConfig,
  SLACK_ADAPTER_ID,
  type ChannelHttpClient,
  type ResolvedSlackConfig,
} from '../src/index.ts'
import { hmacHex, platformFixture, postRaw, type PlatformFixture } from './platform-support.ts'
import { envelopeOf, fakeAgent } from './support.ts'

const SIGNING_SECRET = 'slack-signing-secret-for-tests'
const BOT_TOKEN = 'xoxb-test-bot-token-value'
const SECRETS = [SIGNING_SECRET, BOT_TOKEN]

function configOf(apiBaseUrl: string, overrides: Record<string, unknown> = {}): ResolvedSlackConfig {
  const resolved = resolveChannelsConfig({
    adapters: {
      slack: {
        enabled: true,
        path: '/slack/events',
        botTokenCredential: 'SLACK_BOT_TOKEN',
        signingSecretCredential: 'SLACK_SIGNING_SECRET',
        apiBaseUrl,
        principals: [{ externalId: 'U0OWNER01', role: 'owner' }, { externalId: 'U0MEMBER1', role: 'member' }],
        ...overrides,
      },
    },
  })
  if (resolved.slack === undefined) throw new Error('slack config did not resolve')
  return resolved.slack
}

interface Options {
  http?: ChannelHttpClient
  overrides?: Record<string, unknown>
  ingest?: Parameters<typeof createSlackWebhook>[0]['ingest']
}

async function fixture(options: Options = {}): Promise<PlatformFixture & { config: ResolvedSlackConfig }> {
  let config: ResolvedSlackConfig | undefined
  const f = await platformFixture(
    { SLACK_BOT_TOKEN: BOT_TOKEN, SLACK_SIGNING_SECRET: SIGNING_SECRET },
    '/slack/events',
    ({ h, api, credentials, logger }) => {
      config = configOf(api.baseUrl, options.overrides)
      return {
        adapter: createSlackAdapter({ config, credentials, http: options.http ?? fetchHttpClient, clock: h.clock }),
        principals: config.principals,
        handler: createSlackWebhook({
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

function eventBody(event: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: 'event_callback',
    event: { type: 'message', channel_type: 'im', user: 'U0MEMBER1', text: 'hello bot', channel: 'D0CHANNEL1', ts: '1796291990.000200', ...event },
  })
}

interface SignOptions {
  timestamp?: string
  secret?: string
  signature?: string
}

function signedHeaders(f: PlatformFixture, body: string, options: SignOptions = {}): Record<string, string> {
  const timestamp = options.timestamp ?? String(f.nowSeconds)
  return {
    'content-type': 'application/json',
    'x-slack-request-timestamp': timestamp,
    'x-slack-signature': options.signature ?? `v0=${hmacHex(options.secret ?? SIGNING_SECRET, `v0:${timestamp}:${body}`)}`,
  }
}

async function post(f: PlatformFixture, body: string, options: SignOptions = {}): Promise<{ status: number; text: string }> {
  return f.fetch({ method: 'POST', headers: signedHeaders(f, body, options), body })
}

describe('Slack events endpoint', () => {
  it('admits a direct message from a person as an untrusted channel event', async () => {
    const f = await fixture()
    expect((await post(f, eventBody())).status).toBe(200)
    expect(f.h.delivered).toHaveLength(1)
    const trigger = f.h.delivered[0]
    expect(trigger?.kind).toBe('channel')
    expect(trigger?.trust).toBe('untrusted')
    expect(trigger?.origin).toEqual({ source: 'slack', ref: 'D0CHANNEL1:1796291990.000200' })
    expect(trigger?.occurredAt.toISOString()).toBe('2026-12-03T09:59:50.000Z')
    expect(envelopeOf(trigger as NonNullable<typeof trigger>).data).toMatchObject({ principal: 'member', text: 'hello bot', sender: { id: 'slack/U0MEMBER1' } })
    expect(f.logger.warnings).toEqual([])
  })

  it('maps the configured owner and an unrecorded sender', async () => {
    const f = await fixture()
    await post(f, eventBody({ user: 'U0OWNER01', ts: '1796291991.000100' }))
    await post(f, eventBody({ user: 'U0STRANGE', ts: '1796291992.000100' }))
    expect(f.h.delivered.map(event => envelopeOf(event).data.principal)).toEqual(['owner', 'unknown'])
    expect(f.h.delivered.map(event => event.trust)).toEqual(['untrusted', 'untrusted'])
  })

  it('answers the url_verification challenge after checking the signature', async () => {
    const f = await fixture()
    const body = JSON.stringify({ type: 'url_verification', challenge: 'challenge-xyz' })
    const ok = await post(f, body)
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.text)).toEqual({ challenge: 'challenge-xyz' })
    expect((await post(f, body, { secret: 'forged' })).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it.each([
    ['a signature of another secret', { secret: 'another-secret' }],
    ['a signature without the version prefix', { signature: hmacHex(SIGNING_SECRET, 'x') }],
    ['an empty signature', { signature: '' }],
    ['a signature for another timestamp', { signature: `v0=${hmacHex(SIGNING_SECRET, 'v0:1:x')}` }],
  ])('refuses %s before parsing or admitting anything', async (_label, options) => {
    const f = await fixture()
    expect((await post(f, eventBody(), options)).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it('refuses a body that was changed after signing', async () => {
    const f = await fixture()
    const body = eventBody()
    const headers = signedHeaders(f, body)
    expect((await f.fetch({ method: 'POST', headers, body: eventBody({ text: 'tampered' }) })).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it.each([
    ['older than the replay window', (now: number) => String(now - 301)],
    ['further ahead than the replay window', (now: number) => String(now + 301)],
    ['not a number', () => 'yesterday'],
  ])('refuses a timestamp %s even with a valid signature', async (_label, timestampOf) => {
    const f = await fixture()
    expect((await post(f, eventBody(), { timestamp: timestampOf(f.nowSeconds) })).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it('accepts a timestamp at the edge of the window and honors a narrower configured window', async () => {
    const f = await fixture({ overrides: { replayWindowSeconds: 10 } })
    expect((await post(f, eventBody(), { timestamp: String(f.nowSeconds - 10) })).status).toBe(200)
    expect((await post(f, eventBody(), { timestamp: String(f.nowSeconds - 11) })).status).toBe(401)
  })

  it('refuses missing headers and repeated headers', async () => {
    const f = await fixture()
    const body = eventBody()
    const headers = signedHeaders(f, body)
    expect((await f.fetch({ method: 'POST', body })).status).toBe(401)
    expect((await f.fetch({ method: 'POST', body, headers: { 'x-slack-request-timestamp': headers['x-slack-request-timestamp'] as string } })).status).toBe(401)
    expect((await f.fetch({ method: 'POST', body, headers: { 'x-slack-signature': headers['x-slack-signature'] as string } })).status).toBe(401)
    expect(await postRaw(f, { ...headers, 'x-slack-request-timestamp': [String(f.nowSeconds), String(f.nowSeconds)] }, body)).toBe(401)
    expect(await postRaw(f, { ...headers, 'x-slack-signature': [headers['x-slack-signature'] as string, headers['x-slack-signature'] as string] }, body)).toBe(401)
  })

  it('answers 503 when the signing secret is missing or empty', async () => {
    const f = await fixture()
    f.credentials.values.delete('SLACK_SIGNING_SECRET')
    expect((await post(f, eventBody())).status).toBe(503)
    f.credentials.values.set('SLACK_SIGNING_SECRET', '')
    expect((await post(f, eventBody())).status).toBe(503)
    expect(f.h.delivered).toEqual([])
  })

  it('refuses other methods, oversized bodies, broken JSON, and bodies that are not events', async () => {
    const f = await fixture({ overrides: { maxBodyBytes: 300 } })
    const get = await f.fetch({ method: 'GET' })
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
    expect((await post(f, eventBody({ text: 'x'.repeat(400) }))).status).toBe(413)
    expect((await post(f, '{not json')).status).toBe(400)
    expect((await post(f, '[]')).status).toBe(400)
    expect((await post(f, JSON.stringify({ type: 'app_rate_limited' }))).status).toBe(400)
    const invalidUtf8 = new Uint8Array([0xff, 0xfe])
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, ''), body: invalidUtf8 })).status).toBe(400)
    expect(f.h.delivered).toEqual([])
  })

  it('acknowledges and drops events that are not a direct message from a person', async () => {
    const f = await fixture()
    const dropped: Record<string, unknown>[] = [
      { type: 'app_mention' },
      { channel_type: 'channel' },
      { subtype: 'message_changed' },
      { bot_id: 'B0BOT' },
      { user: undefined },
      { text: undefined },
      { text: '  ' },
      { channel: undefined },
      { ts: undefined },
      { ts: 'not-a-time' },
    ]
    for (const override of dropped) expect((await post(f, eventBody(override))).status).toBe(200)
    expect(f.h.delivered).toEqual([])
  })

  it('acknowledges a message that admission refuses and reports other failures as retryable', async () => {
    const refused = await fixture({ ingest: async () => { throw new ChannelError('too big', 'CHANNEL_MESSAGE_REJECTED') } })
    expect((await post(refused, eventBody())).status).toBe(200)
    expect(refused.logger.warnings).toEqual(['channels: slack message was not admitted (CHANNEL_MESSAGE_REJECTED)'])

    const broken = await fixture({ ingest: async () => { throw new Error(`boom ${SIGNING_SECRET}`) } })
    expect((await post(broken, eventBody())).status).toBe(503)
    expect(broken.logger.warnings).toEqual(['channels: slack webhook failed (unexpected error)'])
    expect(JSON.stringify(broken.logger.warnings)).not.toContain(SIGNING_SECRET)
  })
})

describe('Slack outbound', () => {
  async function threadFor(f: PlatformFixture, user: string): Promise<ReturnType<typeof channelThreadIdOf>> {
    await post(f, eventBody({ user, channel: `D-${user}`, ts: '1796291990.000300' }))
    return channelThreadIdOf(SLACK_ADAPTER_ID, `D-${user}`)
  }

  function script(f: PlatformFixture): void {
    f.api.replies.set('/api/chat.postMessage', { status: 200, body: JSON.stringify({ ok: true, channel: 'D-U0OWNER01', ts: '1796292000.000100' }) })
  }

  it('sends a reply to the owner through chat.postMessage without approval', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'U0OWNER01')

    const result = await f.h.service.send({ threadId, text: 'Done.' })

    expect(result).toEqual({ status: 'sent', route: 'routine', messageId: 'D-U0OWNER01:1796292000.000100' })
    expect(f.h.approvals).toEqual([])
    expect(f.api.requests).toHaveLength(1)
    expect(f.api.requests[0]).toMatchObject({ method: 'POST', url: '/api/chat.postMessage' })
    expect(f.api.requests[0]?.headers.authorization).toBe(`Bearer ${BOT_TOKEN}`)
    expect(JSON.parse(f.api.requests[0]?.body ?? '{}')).toEqual({ channel: 'D-U0OWNER01', text: 'Done.' })
  })

  it('sends to a member only after approval shows the exact text', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'U0MEMBER1')
    f.h.approve.outcome = 'rejected'
    expect(await f.h.service.send({ threadId, text: 'secret plan', agent: fakeAgent() })).toEqual({ status: 'denied', outcome: 'rejected' })
    expect(f.api.requests).toEqual([])
    expect(f.h.approvals[0]?.capability).toBe('external-send')
    expect(f.h.approvals[0]?.reason).toContain('Exact text:\nsecret plan')
    for (const secret of SECRETS) expect(f.h.approvals[0]?.reason).not.toContain(secret)

    f.h.approve.outcome = 'allowed-once'
    expect(await f.h.service.send({ threadId, text: 'secret plan', agent: fakeAgent() })).toMatchObject({ status: 'sent', route: 'approved' })
    expect(f.api.requests).toHaveLength(1)
  })

  it('refuses text beyond the Slack limit before asking', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'U0OWNER01')
    await expect(f.h.service.send({ threadId, text: 'x'.repeat(4001) })).rejects.toMatchObject({ code: 'CHANNEL_MESSAGE_INVALID' })
    expect(f.api.requests).toEqual([])
  })

  it('reports a missing bot token without leaking the credential value', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'U0OWNER01')
    f.credentials.values.delete('SLACK_BOT_TOKEN')
    await expect(f.h.service.send({ threadId, text: 'hi' })).rejects.toMatchObject({
      code: 'CHANNEL_CREDENTIAL_UNAVAILABLE',
      message: "credential 'SLACK_BOT_TOKEN' is unavailable",
    })
  })

  it.each([
    ['an error status', { status: 429, body: '{"ok":false}' }],
    ['a body that is not JSON', { status: 200, body: 'oops' }],
    ['ok false', { status: 200, body: '{"ok":false,"error":"channel_not_found"}' }],
  ])('fails closed on %s and keeps secrets out of the error', async (_label, response) => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'U0OWNER01')
    f.api.replies.set('/api/chat.postMessage', response)
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe('CHANNEL_SEND_FAILED')
    for (const secret of SECRETS) expect((error as ChannelError).message).not.toContain(secret)
    expect(f.h.service.thread(threadId)?.lastOutboundAt).toBeUndefined()
  })

  it('hides transport errors that could name the URL or the token', async () => {
    const f = await fixture({ http: async (request) => { throw new Error(`connect failed ${request.url} ${request.headers['authorization']}`) } })
    const threadId = await threadFor(f, 'U0OWNER01')
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught as ChannelError)
    expect(error).toMatchObject({ code: 'CHANNEL_SEND_FAILED', message: 'Slack chat.postMessage did not complete' })
    expect((error as ChannelError).cause).toBeUndefined()
  })

  it('aborts a request that outlives the configured timeout', async () => {
    const f = await fixture({ overrides: { requestTimeoutMs: 50 } })
    const threadId = await threadFor(f, 'U0OWNER01')
    f.api.hang = true
    const pending = f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught)
    for (let attempt = 0; attempt < 200 && f.api.requests.length === 0; attempt++) await new Promise(resolve => setTimeout(resolve, 5))
    await f.h.clock.advance(50)
    expect(await pending).toMatchObject({ code: 'CHANNEL_SEND_FAILED' })
  })

  it('describes itself without credentials', async () => {
    const f = await fixture()
    expect(f.h.service.listAdapters()).toEqual(['slack'])
    expect(createSlackAdapter({ config: f.config, credentials: f.credentials, http: fetchHttpClient, clock: f.h.clock }).describe()).toBe('Slack app')
  })
})
