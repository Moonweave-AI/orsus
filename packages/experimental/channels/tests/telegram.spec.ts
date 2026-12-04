import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { connect } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ChannelError,
  channelThreadIdOf,
  createTelegramAdapter,
  createTelegramWebhook,
  fetchHttpClient,
  resolveChannelsConfig,
  TELEGRAM_ADAPTER_ID,
  type ChannelHttpClient,
  type ResolvedTelegramConfig,
} from '../src/index.ts'
import { fakeAgent, fakeCredentials, fakeTelegramApi, harness, recordingLogger, type FakeTelegramApi, type ServiceHarness } from './support.ts'

const SECRET = 'webhook-secret_1'
const BOT_TOKEN = '123456:bot-token-value'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function configOf(apiBaseUrl: string, overrides: Record<string, unknown> = {}): ResolvedTelegramConfig {
  const resolved = resolveChannelsConfig({
    adapters: {
      telegram: {
        enabled: true,
        path: '/tg',
        botTokenCredential: 'TG_BOT_TOKEN',
        secretTokenCredential: 'TG_SECRET',
        apiBaseUrl,
        principals: [{ externalId: '1001', role: 'owner' }, { externalId: '1002', role: 'member' }],
        ...overrides,
      },
    },
  })
  if (resolved.telegram === undefined) throw new Error('telegram config did not resolve')
  return resolved.telegram
}

interface Fixture {
  h: ServiceHarness
  api: FakeTelegramApi
  server: Server
  url: string
  credentials: ReturnType<typeof fakeCredentials>
  logger: ReturnType<typeof recordingLogger>
  config: ResolvedTelegramConfig
  handled: Array<Promise<void>>
}

async function fixture(options: { http?: ChannelHttpClient; overrides?: Record<string, unknown>; ingest?: Parameters<typeof createTelegramWebhook>[0]['ingest'] } = {}): Promise<Fixture> {
  const h = await harness()
  cleanups.push(async () => { await h.service.dispose(); await h.ctx.fiber.dispose() })
  const api = await fakeTelegramApi()
  cleanups.push(() => api.close())
  const config = configOf(api.baseUrl, options.overrides)
  const credentials = fakeCredentials({ TG_BOT_TOKEN: BOT_TOKEN, TG_SECRET: SECRET })
  const logger = recordingLogger()
  h.service.registerAdapter(createTelegramAdapter({ config, credentials, http: options.http ?? fetchHttpClient, clock: h.clock }))
  await h.service.syncPrincipals(TELEGRAM_ADAPTER_ID, config.principals)
  const handler = createTelegramWebhook({
    config,
    credentials,
    ingest: options.ingest ?? ((adapter, message) => h.service.ingest(adapter, message)),
    logger,
  })
  const handled: Array<Promise<void>> = []
  const server = createServer((request, response) => { handled.push(handler(request, response)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => { resolve() }) }))
  const { port } = server.address() as AddressInfo
  return { h, api, server, url: `http://127.0.0.1:${port}/tg`, credentials, logger, config, handled }
}

function update(overrides: Record<string, unknown> = {}, message: Record<string, unknown> = {}): string {
  return JSON.stringify({
    update_id: 1,
    message: {
      message_id: 5,
      date: 1_764_756_000,
      text: 'hello bot',
      from: { id: 1002, is_bot: false, first_name: 'Grace', last_name: 'Hopper', username: 'grace' },
      chat: { id: 1002, type: 'private' },
      ...message,
    },
    ...overrides,
  })
}

async function post(f: Fixture, body: string, headers: Record<string, string> = { 'x-telegram-bot-api-secret-token': SECRET }): Promise<{ status: number; text: string }> {
  const response = await fetch(f.url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })
  return { status: response.status, text: await response.text() }
}

describe('Telegram webhook', () => {
  it('admits a private text message when the secret token matches', async () => {
    const f = await fixture()
    const { status } = await post(f, update())
    expect(status).toBe(200)
    expect(f.h.delivered).toHaveLength(1)
    const trigger = f.h.delivered[0]
    expect(trigger?.kind).toBe('channel')
    expect(trigger?.trust).toBe('untrusted')
    expect(trigger?.origin).toEqual({ source: 'telegram', ref: '1002:5' })
    expect(trigger?.occurredAt.toISOString()).toBe('2025-12-03T10:00:00.000Z')
    const [block] = trigger?.payload ?? []
    const envelope = JSON.parse(block?.type === 'text' ? block.text : '{}') as { data: { principal: string; text: string; sender: { name: string } } }
    expect(envelope.data).toMatchObject({ principal: 'member', text: 'hello bot', sender: { name: 'Grace Hopper' } })
    expect(f.logger.warnings).toEqual([])
  })

  it('maps the configured owner and an unrecorded sender', async () => {
    const f = await fixture()
    await post(f, update({}, { from: { id: 1001, is_bot: false, username: 'boss' }, chat: { id: 1001, type: 'private' }, message_id: 6 }))
    await post(f, update({}, { from: { id: 2002, is_bot: false, first_name: '' }, chat: { id: 2002, type: 'private' }, message_id: 7 }))
    const principals = f.h.delivered.map((event) => {
      const [block] = event.payload
      return (JSON.parse(block?.type === 'text' ? block.text : '{}') as { data: { principal: string; sender: Record<string, unknown> } }).data
    })
    expect(principals.map(data => data.principal)).toEqual(['owner', 'unknown'])
    expect(principals[0]?.sender['name']).toBe('boss')
    expect(principals[1]?.sender).not.toHaveProperty('name')
    expect(f.h.delivered.map(event => event.trust)).toEqual(['untrusted', 'untrusted'])
  })

  it.each([
    ['no header', {}],
    ['wrong token', { 'x-telegram-bot-api-secret-token': 'wrong' }],
    ['token with a different length', { 'x-telegram-bot-api-secret-token': `${SECRET}x` }],
    ['empty token', { 'x-telegram-bot-api-secret-token': '' }],
  ])('refuses a delivery with %s before reading the body or admitting anything', async (_label, headers) => {
    const f = await fixture()
    const { status } = await post(f, update(), headers)
    expect(status).toBe(401)
    expect(f.h.delivered).toEqual([])
    expect(f.h.service.identities()).toHaveLength(2)
  })

  it('refuses a repeated header', async () => {
    const f = await fixture()
    const status = await new Promise<number>((resolve, reject) => {
      const { port } = f.server.address() as AddressInfo
      const req = httpRequest({ host: '127.0.0.1', port, path: '/tg', method: 'POST' }, (response) => {
        response.resume()
        resolve(response.statusCode ?? 0)
      })
      req.setHeader('x-telegram-bot-api-secret-token', [SECRET, SECRET])
      req.on('error', reject)
      req.end(update())
    })
    expect(status).toBe(401)
  })

  it('answers 503 when the secret credential is missing or malformed', async () => {
    const f = await fixture()
    f.credentials.values.delete('TG_SECRET')
    expect((await post(f, update())).status).toBe(503)
    f.credentials.values.set('TG_SECRET', 'has spaces')
    expect((await post(f, update(), { 'x-telegram-bot-api-secret-token': 'has spaces' })).status).toBe(503)
    expect(f.h.delivered).toEqual([])
  })

  it('refuses other methods, oversized bodies, broken JSON, and bodies that are not updates', async () => {
    const f = await fixture({ overrides: { maxBodyBytes: 200 } })
    const get = await fetch(f.url, { headers: { 'x-telegram-bot-api-secret-token': SECRET } })
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
    expect((await post(f, update({}, { text: 'x'.repeat(400) }))).status).toBe(413)
    expect((await post(f, '{not json')).status).toBe(400)
    expect((await post(f, '[]')).status).toBe(400)
    expect((await post(f, JSON.stringify({ message: { chat: 'x' } }))).status).toBe(400)
    const invalidUtf8 = await fetch(f.url, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': SECRET }, body: new Uint8Array([0xff, 0xfe]) })
    expect(invalidUtf8.status).toBe(400)
    expect(f.h.delivered).toEqual([])
  })

  it('treats a connection that closes mid-body as an aborted request', async () => {
    const f = await fixture()
    const { port } = f.server.address() as AddressInfo
    const socket = connect(port, '127.0.0.1')
    await new Promise<void>(resolve => socket.once('connect', resolve))
    socket.write(`POST /tg HTTP/1.1\r\nHost: x\r\ncontent-type: application/json\r\nx-telegram-bot-api-secret-token: ${SECRET}\r\ncontent-length: 500\r\n\r\n{"update`)
    await new Promise(resolve => setTimeout(resolve, 20))
    socket.destroy()
    await vi.waitFor(() => { expect(f.handled).toHaveLength(1) })
    await Promise.all(f.handled)
    expect(f.h.delivered).toEqual([])
  })

  it('acknowledges and drops updates that are not a private text message from a person', async () => {
    const f = await fixture()
    const dropped = [
      JSON.stringify({ update_id: 2, edited_message: { message_id: 1 } }),
      update({}, { chat: { id: 5, type: 'group' } }),
      update({}, { from: { id: 9, is_bot: true } }),
      update({}, { from: undefined }),
      update({}, { text: undefined }),
      update({}, { text: '  ' }),
    ]
    for (const body of dropped) expect((await post(f, body)).status).toBe(200)
    expect(f.h.delivered).toEqual([])
  })

  it('acknowledges a message that admission refuses and reports other failures as retryable', async () => {
    const refused = await fixture({ overrides: {}, ingest: async () => { throw new ChannelError('too big', 'CHANNEL_MESSAGE_REJECTED') } })
    expect((await post(refused, update())).status).toBe(200)
    expect(refused.logger.warnings).toEqual(['channels: telegram message was not admitted (CHANNEL_MESSAGE_REJECTED)'])

    const closed = await fixture({ ingest: async () => { throw new ChannelError('closed', 'CHANNEL_CLOSED') } })
    expect((await post(closed, update())).status).toBe(503)
    expect(closed.logger.warnings).toEqual(['channels: telegram webhook failed (CHANNEL_CLOSED)'])

    const broken = await fixture({ ingest: async () => { throw new Error(`boom ${BOT_TOKEN}`) } })
    expect((await post(broken, update())).status).toBe(503)
    expect(broken.logger.warnings).toEqual(['channels: telegram webhook failed (unexpected error)'])
    expect(JSON.stringify(broken.logger.warnings)).not.toContain(BOT_TOKEN)
  })
})

describe('Telegram outbound', () => {
  async function threadFor(f: Fixture, userId: number): Promise<ReturnType<typeof channelThreadIdOf>> {
    await post(f, update({}, { from: { id: userId, is_bot: false, first_name: 'X' }, chat: { id: userId, type: 'private' }, message_id: 11 }))
    return channelThreadIdOf('telegram', String(userId))
  }

  it('sends a reply to the owner through sendMessage without approval', async () => {
    const f = await fixture()
    const threadId = await threadFor(f, 1001)

    const result = await f.h.service.send({ threadId, text: 'Done.' })

    expect(result).toEqual({ status: 'sent', route: 'routine', messageId: '1001:77' })
    expect(f.h.approvals).toEqual([])
    expect(f.api.requests).toHaveLength(1)
    expect(f.api.requests[0]?.url).toBe(`/bot${BOT_TOKEN}/sendMessage`)
    expect(f.api.requests[0]?.contentType).toBe('application/json')
    expect(JSON.parse(f.api.requests[0]?.body ?? '{}')).toEqual({ chat_id: '1001', text: 'Done.' })
  })

  it('sends to a member only after approval shows the exact text', async () => {
    const f = await fixture()
    const threadId = await threadFor(f, 1002)
    f.h.approve.outcome = 'rejected'
    expect(await f.h.service.send({ threadId, text: 'secret plan', agent: fakeAgent() })).toEqual({ status: 'denied', outcome: 'rejected' })
    expect(f.api.requests).toEqual([])
    expect(f.h.approvals[0]?.reason).toContain('Exact text:\nsecret plan')
    expect(f.h.approvals[0]?.reason).not.toContain(BOT_TOKEN)

    f.h.approve.outcome = 'allowed-once'
    expect(await f.h.service.send({ threadId, text: 'secret plan', agent: fakeAgent() })).toMatchObject({ status: 'sent', route: 'approved' })
    expect(f.api.requests).toHaveLength(1)
  })

  it('refuses text beyond the Telegram limit before asking', async () => {
    const f = await fixture()
    const threadId = await threadFor(f, 1001)
    await expect(f.h.service.send({ threadId, text: 'x'.repeat(4097) })).rejects.toMatchObject({ code: 'CHANNEL_MESSAGE_INVALID' })
    expect(f.api.requests).toEqual([])
  })

  it('reports a missing bot token without leaking the credential value', async () => {
    const f = await fixture()
    const threadId = await threadFor(f, 1001)
    f.credentials.values.delete('TG_BOT_TOKEN')
    await expect(f.h.service.send({ threadId, text: 'hi' })).rejects.toMatchObject({
      code: 'CHANNEL_CREDENTIAL_UNAVAILABLE',
      message: "credential 'TG_BOT_TOKEN' is unavailable",
    })
  })

  it.each([
    ['an error status', { status: 429, body: '{"ok":false}' }],
    ['a body that is not JSON', { status: 200, body: 'oops' }],
    ['ok false', { status: 200, body: '{"ok":false,"description":"chat not found"}' }],
  ])('fails closed on %s and keeps the token out of the error', async (_label, response) => {
    const f = await fixture()
    const threadId = await threadFor(f, 1001)
    Object.assign(f.api.respond, response)
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe('CHANNEL_SEND_FAILED')
    expect((error as ChannelError).message).not.toContain(BOT_TOKEN)
    expect(f.h.service.thread(threadId)?.lastOutboundAt).toBeUndefined()
  })

  it('hides transport errors that could name the URL', async () => {
    const f = await fixture({ http: async (request) => { throw new Error(`connect failed ${request.url}`) } })
    const threadId = await threadFor(f, 1001)
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught as ChannelError)
    expect(error).toMatchObject({ code: 'CHANNEL_SEND_FAILED', message: 'Telegram sendMessage did not complete' })
    expect((error as ChannelError).cause).toBeUndefined()
  })

  it('aborts a request that outlives the configured timeout', async () => {
    const f = await fixture({ overrides: { requestTimeoutMs: 50 } })
    const threadId = await threadFor(f, 1001)
    f.api.respond.hang = true
    const pending = f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught)
    for (let attempt = 0; attempt < 200 && f.api.requests.length === 0; attempt++) await new Promise(resolve => setTimeout(resolve, 5))
    await f.h.clock.advance(50)
    expect(await pending).toMatchObject({ code: 'CHANNEL_SEND_FAILED' })
  })

  it('describes itself without credentials', async () => {
    const f = await fixture()
    expect(f.h.service.listAdapters()).toEqual(['telegram'])
    expect(createTelegramAdapter({ config: f.config, credentials: f.credentials, http: fetchHttpClient, clock: f.h.clock }).describe()).toBe('Telegram bot')
  })
})
