import { createCipheriv } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import {
  ChannelError,
  channelThreadIdOf,
  createWecomWechatAdapter,
  createWecomWechatWebhook,
  decryptWecom,
  fetchHttpClient,
  resolveChannelsConfig,
  WECOM_WECHAT_ADAPTER_ID,
  wecomAesKey,
  type ChannelHttpClient,
  type ResolvedWecomWechatConfig,
} from '../src/index.ts'
import { encodingAesKeyOf, encryptWecom, platformFixture, wecomSignature, type PlatformFixture } from './platform-support.ts'
import { envelopeOf, fakeAgent } from './support.ts'

const TOKEN = 'wecomCallbackToken1'
const AES_KEY = encodingAesKeyOf('wecom-callback')
const CORP_ID = 'ww-test-corp'
const AGENT_ID = '1000002'
const SECRET = 'corp-app-secret-value'
const SECRETS = [TOKEN, AES_KEY, SECRET, 'wecom-access-token-value']

const credentialValues = {
  WECOM_CORP_ID: CORP_ID,
  WECOM_AGENT_ID: AGENT_ID,
  WECOM_SECRET: SECRET,
  WECOM_TOKEN: TOKEN,
  WECOM_AES_KEY: AES_KEY,
}

function configOf(apiBaseUrl: string, overrides: Record<string, unknown> = {}): ResolvedWecomWechatConfig {
  const resolved = resolveChannelsConfig({
    adapters: {
      wecomWechat: {
        enabled: true,
        path: '/wecom',
        corpIdCredential: 'WECOM_CORP_ID',
        agentIdCredential: 'WECOM_AGENT_ID',
        secretCredential: 'WECOM_SECRET',
        tokenCredential: 'WECOM_TOKEN',
        encodingAesKeyCredential: 'WECOM_AES_KEY',
        apiBaseUrl,
        principals: [{ externalId: 'boss', role: 'owner' }, { externalId: 'alice', role: 'member' }],
        ...overrides,
      },
    },
  })
  if (resolved.wecomWechat === undefined) throw new Error('wecom config did not resolve')
  return resolved.wecomWechat
}

interface Options {
  http?: ChannelHttpClient
  overrides?: Record<string, unknown>
  ingest?: Parameters<typeof createWecomWechatWebhook>[0]['ingest']
}

async function fixture(options: Options = {}): Promise<PlatformFixture & { config: ResolvedWecomWechatConfig }> {
  let config: ResolvedWecomWechatConfig | undefined
  const f = await platformFixture(credentialValues, '/wecom', ({ h, api, credentials, logger }) => {
    config = configOf(api.baseUrl, options.overrides)
    return {
      adapter: createWecomWechatAdapter({ config, credentials, http: options.http ?? fetchHttpClient, clock: h.clock }),
      principals: config.principals,
      handler: createWecomWechatWebhook({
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

function messageXml(fields: Record<string, string> = {}): string {
  const all: Record<string, string> = {
    ToUserName: CORP_ID,
    FromUserName: 'alice',
    CreateTime: '1796291990',
    MsgType: 'text',
    Content: 'hello from wechat',
    MsgId: '5001',
    AgentID: AGENT_ID,
    ...fields,
  }
  return `<xml>${Object.entries(all).map(([tag, value]) => `<${tag}><![CDATA[${value}]]></${tag}>`).join('')}</xml>`
}

interface SignedQuery {
  query: string
  timestamp: string
  nonce: string
}

interface QueryOverrides {
  timestamp?: string
  signature?: string
  extra?: string
}

function signedQuery(f: PlatformFixture, encrypted: string, overrides: QueryOverrides = {}): SignedQuery {
  const timestamp = overrides.timestamp ?? String(f.nowSeconds)
  const nonce = 'nonce-abc'
  const signature = overrides.signature ?? wecomSignature(TOKEN, timestamp, nonce, encrypted)
  return { query: `?msg_signature=${signature}&timestamp=${timestamp}&nonce=${nonce}${overrides.extra ?? ''}`, timestamp, nonce }
}

async function postMessage(
  f: PlatformFixture,
  xml: string,
  overrides: { timestamp?: string; signature?: string; receiveId?: string; method?: string } = {},
): Promise<{ status: number; text: string }> {
  const encrypted = encryptWecom(AES_KEY, xml, overrides.receiveId ?? CORP_ID)
  const { query } = signedQuery(f, encrypted, overrides)
  return f.fetch({
    method: overrides.method ?? 'POST',
    headers: { 'content-type': 'text/xml' },
    body: `<xml><ToUserName><![CDATA[${CORP_ID}]]></ToUserName><Encrypt><![CDATA[${encrypted}]]></Encrypt><AgentID><![CDATA[${AGENT_ID}]]></AgentID></xml>`,
  }, query)
}

describe('WeCom callback cryptography', () => {
  it('decrypts what the platform layout carries and rejects damaged ciphertext', () => {
    const key = wecomAesKey(AES_KEY)
    if (key === undefined) throw new Error('test key is invalid')
    const encrypted = encryptWecom(AES_KEY, messageXml(), CORP_ID)
    expect(decryptWecom(key, encrypted)).toEqual({ message: messageXml(), receiveId: CORP_ID })
    expect(decryptWecom(key, '')).toBeUndefined()
    expect(decryptWecom(key, Buffer.from('short').toString('base64'))).toBeUndefined()
    const other = wecomAesKey(encodingAesKeyOf('another-key'))
    if (other === undefined) throw new Error('test key is invalid')
    expect(decryptWecom(other, encrypted)).toBeUndefined()
  })

  it('rejects a padding byte outside 1 to 32 and a length field beyond the plaintext', () => {
    const key = wecomAesKey(AES_KEY)
    if (key === undefined) throw new Error('test key is invalid')
    // 64 bytes whose last byte is 0 or 33 decrypts to invalid padding; encrypting raw bytes needs the same cipher.
    for (const bad of [0, 33]) {
      const plain = Buffer.alloc(64, bad)
      const cipher = createRawCipher(key, plain)
      expect(decryptWecom(key, cipher)).toBeUndefined()
    }
    const inconsistent = Buffer.concat([Buffer.alloc(16), Buffer.from([0, 0, 0, 200]), Buffer.from('hi'), Buffer.alloc(10, 10)])
    expect(decryptWecom(key, createRawCipher(key, inconsistent))).toBeUndefined()
    // A block that is all padding leaves no room for the length field.
    expect(decryptWecom(key, createRawCipher(key, Buffer.alloc(32, 32)))).toBeUndefined()
  })

  it('rejects an invalid EncodingAESKey', () => {
    expect(wecomAesKey('short')).toBeUndefined()
    expect(wecomAesKey('!'.repeat(43))).toBeUndefined()
    expect(wecomAesKey(AES_KEY)?.byteLength).toBe(32)
  })
})

function createRawCipher(key: Buffer, plain: Buffer): string {
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString('base64')
}

describe('WeCom callback without a request URL', () => {
  it('refuses a request that carries no query', async () => {
    const f = await fixture()
    const handler = createWecomWechatWebhook({
      config: f.config,
      credentials: f.credentials,
      clock: f.h.clock,
      ingest: async () => undefined,
      logger: f.logger,
    })
    const written: number[] = []
    const request: Partial<IncomingMessage> = { method: 'GET' }
    const response: Partial<ServerResponse> = {
      writeHead: (status: number) => { written.push(status); return response as ServerResponse },
      end: () => response as ServerResponse,
    }
    await handler(request as IncomingMessage, response as ServerResponse)
    expect(written).toEqual([400])
  })
})

describe('WeCom URL verification', () => {
  async function verify(
    f: PlatformFixture,
    echo: string,
    overrides: QueryOverrides = {},
    receiveId = CORP_ID,
  ): Promise<{ status: number; text: string }> {
    const encrypted = encryptWecom(AES_KEY, echo, receiveId)
    const { query } = signedQuery(f, encrypted, overrides)
    return f.fetch({ method: 'GET' }, `${query}&echostr=${encodeURIComponent(encrypted)}`)
  }

  it('answers the decrypted echo string when the signature, window, and receiver match', async () => {
    const f = await fixture()
    expect(await verify(f, 'echo-4711')).toMatchObject({ status: 200, text: 'echo-4711' })
  })

  it('accepts an echo string whose base64 plus signs arrived unencoded', async () => {
    const f = await fixture()
    let echo = ''
    let encrypted = ''
    for (let attempt = 0; !encrypted.includes('+'); attempt++) {
      echo = `echo-${attempt}-${'x'.repeat(attempt)}`
      encrypted = encryptWecom(AES_KEY, echo, CORP_ID)
    }
    const { query } = signedQuery(f, encrypted)
    const response = await f.fetch({ method: 'GET' }, `${query}&echostr=${encrypted}`)
    expect(response).toMatchObject({ status: 200, text: echo })
  })

  it.each([
    ['a wrong signature', { signature: 'a'.repeat(40) }, 401],
    ['a stale timestamp', { timestamp: '1700000000' }, 401],
  ])('refuses %s', async (_label, overrides, status) => {
    const f = await fixture()
    expect((await verify(f, 'echo', overrides)).status).toBe(status)
  })

  it('refuses a payload addressed to another receiver and an undecryptable payload', async () => {
    const f = await fixture()
    expect((await verify(f, 'echo', {}, 'another-corp')).status).toBe(401)
    const broken = Buffer.from('not a cipher').toString('base64')
    const { query } = signedQuery(f, broken)
    expect((await f.fetch({ method: 'GET' }, `${query}&echostr=${encodeURIComponent(broken)}`)).status).toBe(400)
  })

  it('refuses incomplete queries, repeated parameters, and unsupported methods', async () => {
    const f = await fixture()
    expect((await f.fetch({ method: 'GET' }, '?timestamp=1&nonce=2')).status).toBe(400)
    const encrypted = encryptWecom(AES_KEY, 'echo', CORP_ID)
    const { query } = signedQuery(f, encrypted)
    expect((await f.fetch({ method: 'GET' }, query)).status).toBe(400)
    expect((await f.fetch({ method: 'GET' }, `${query}&echostr=${encodeURIComponent(encrypted)}&nonce=again`)).status).toBe(400)
    const put = await f.fetch({ method: 'PUT' })
    expect(put.status).toBe(405)
    expect(put.headers.get('allow')).toBe('GET, POST')
  })
})

describe('WeCom callback messages', () => {
  it('admits a text message from a listed member as an untrusted channel event', async () => {
    const f = await fixture()
    const { status } = await postMessage(f, messageXml())
    expect(status).toBe(200)
    expect(f.h.delivered).toHaveLength(1)
    const trigger = f.h.delivered[0]
    expect(trigger?.kind).toBe('channel')
    expect(trigger?.trust).toBe('untrusted')
    expect(trigger?.origin).toEqual({ source: 'wecom-wechat', ref: '5001' })
    expect(trigger?.occurredAt.toISOString()).toBe('2026-12-03T09:59:50.000Z')
    expect(envelopeOf(trigger as NonNullable<typeof trigger>).data).toMatchObject({ principal: 'member', text: 'hello from wechat', sender: { id: 'wecom-wechat/alice' } })
    expect(f.logger.warnings).toEqual([])
  })

  it('maps the configured owner', async () => {
    const f = await fixture()
    await postMessage(f, messageXml({ FromUserName: 'boss' }))
    expect(envelopeOf(f.h.delivered[0] as NonNullable<(typeof f.h.delivered)[0]>).data.principal).toBe('owner')
  })

  it.each([
    ['an unlisted sender such as an external contact', { FromUserName: 'wmExternalContact' }],
    ['a message of another type', { MsgType: 'image' }],
    ['a message for another agent', { AgentID: '999' }],
    ['a blank text', { Content: '   ' }],
    ['a message without an id', { MsgId: '' }],
    ['a message without a send time', { CreateTime: 'soon' }],
  ])('acknowledges and drops %s', async (_label, fields) => {
    const f = await fixture()
    expect((await postMessage(f, messageXml(fields))).status).toBe(200)
    expect(f.h.delivered).toEqual([])
    expect(f.h.service.identities().map(identity => identity.externalId).sort()).toEqual(['alice', 'boss'])
  })

  it('drops a message whose sender field is missing', async () => {
    const f = await fixture()
    expect((await postMessage(f, messageXml().replace(/<FromUserName>.*?<\/FromUserName>/, ''))).status).toBe(200)
    expect(f.h.delivered).toEqual([])
  })

  it('reads fields that are not wrapped in CDATA', async () => {
    const f = await fixture()
    const xml = '<xml><FromUserName>alice</FromUserName><CreateTime>1796291990</CreateTime><MsgType>text</MsgType><Content>plain</Content><MsgId>7</MsgId><AgentID>1000002</AgentID></xml>'
    expect((await postMessage(f, xml)).status).toBe(200)
    expect(f.h.delivered).toHaveLength(1)
  })

  it.each([
    ['a wrong signature', { signature: 'b'.repeat(40) }],
    ['a signature of another Token', { signature: wecomSignature('otherToken', '1', 'nonce-abc', 'x') }],
    ['a timestamp outside the replay window', { timestamp: '1796291000' }],
    ['a timestamp in the far future', { timestamp: '1796292700' }],
    ['a non-numeric timestamp', { timestamp: 'now' }],
  ])('refuses %s before decrypting or admitting anything', async (_label, overrides) => {
    const f = await fixture()
    expect((await postMessage(f, messageXml(), overrides)).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it('refuses a tampered ciphertext and a ciphertext for another receiver', async () => {
    const f = await fixture()
    const encrypted = encryptWecom(AES_KEY, messageXml(), CORP_ID)
    const { query } = signedQuery(f, encrypted)
    const tampered = `${encrypted.slice(0, 10)}${encrypted[10] === 'A' ? 'B' : 'A'}${encrypted.slice(11)}`
    expect((await f.fetch({ method: 'POST', body: `<xml><Encrypt>${tampered}</Encrypt></xml>` }, query)).status).toBe(401)
    expect((await postMessage(f, messageXml(), { receiveId: 'another-corp' })).status).toBe(401)
    expect(f.h.delivered).toEqual([])
  })

  it('refuses an authentic body that does not decrypt', async () => {
    const f = await fixture()
    const garbage = Buffer.alloc(32, 1).toString('base64')
    const { query } = signedQuery(f, garbage)
    expect((await f.fetch({ method: 'POST', body: `<xml><Encrypt>${garbage}</Encrypt></xml>` }, query)).status).toBe(400)
  })

  it('refuses bodies without an Encrypt field, incomplete queries, invalid UTF-8, and oversized bodies', async () => {
    const f = await fixture({ overrides: { maxBodyBytes: 300 } })
    const { query } = signedQuery(f, 'x')
    expect((await f.fetch({ method: 'POST', body: '<xml></xml>' }, query)).status).toBe(400)
    expect((await f.fetch({ method: 'POST', body: '<xml></xml>' }, '')).status).toBe(400)
    expect((await f.fetch({ method: 'POST', body: new Uint8Array([0xff, 0xfe]) }, query)).status).toBe(400)
    expect((await f.fetch({ method: 'POST', body: `<xml><Encrypt>${'A'.repeat(400)}</Encrypt></xml>` }, query)).status).toBe(413)
    expect(f.h.delivered).toEqual([])
  })

  it.each([
    ['a missing Token', 'WECOM_TOKEN'],
    ['a missing EncodingAESKey', 'WECOM_AES_KEY'],
    ['a missing corp id', 'WECOM_CORP_ID'],
    ['a missing agent id', 'WECOM_AGENT_ID'],
  ])('answers 503 for %s', async (_label, name) => {
    const f = await fixture()
    f.credentials.values.delete(name)
    expect((await postMessage(f, messageXml())).status).toBe(503)
    expect(f.h.delivered).toEqual([])
  })

  it.each([
    ['an invalid EncodingAESKey', 'WECOM_AES_KEY', 'short'],
    ['a non-numeric agent id', 'WECOM_AGENT_ID', 'agent'],
    ['an empty Token', 'WECOM_TOKEN', ''],
    ['an empty corp id', 'WECOM_CORP_ID', ''],
  ])('answers 503 for %s', async (_label, name, value) => {
    const f = await fixture()
    f.credentials.values.set(name, value)
    expect((await postMessage(f, messageXml())).status).toBe(503)
  })

  it('acknowledges quickly before async admission and logs permanent refusals and unexpected failures without leaking secrets', async () => {
    const refused = await fixture({ ingest: async () => { throw new ChannelError('too big', 'CHANNEL_MESSAGE_REJECTED') } })
    expect((await postMessage(refused, messageXml())).status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(refused.logger.warnings).toEqual(['channels: wecom-wechat message was not admitted (CHANNEL_MESSAGE_REJECTED)'])

    const broken = await fixture({ ingest: async () => { throw new Error(`boom ${SECRET}`) } })
    expect((await postMessage(broken, messageXml())).status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(broken.logger.warnings).toEqual(['channels: wecom-wechat webhook failed (unexpected error)'])
    expect(JSON.stringify(broken.logger.warnings)).not.toContain(SECRET)
  })
})

describe('WeCom outbound', () => {
  async function threadFor(f: PlatformFixture, userId: string): Promise<ReturnType<typeof channelThreadIdOf>> {
    await postMessage(f, messageXml({ FromUserName: userId, MsgId: `m-${userId}` }))
    return channelThreadIdOf(WECOM_WECHAT_ADAPTER_ID, userId)
  }

  function script(f: PlatformFixture): void {
    f.api.replies.set('/cgi-bin/gettoken', { status: 200, body: JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: 'wecom-access-token-value', expires_in: 7200 }) })
    f.api.replies.set('/cgi-bin/message/send', { status: 200, body: JSON.stringify({ errcode: 0, errmsg: 'ok', msgid: 'msg-9' }) })
  }

  it('sends a reply to the owner through the app message API without approval', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'boss')

    const result = await f.h.service.send({ threadId, text: 'Done.' })

    expect(result).toEqual({ status: 'sent', route: 'routine', messageId: 'boss:msg-9' })
    expect(f.h.approvals).toEqual([])
    expect(f.api.requests.map(request => `${request.method} ${request.url.split('?')[0]}`)).toEqual(['GET /cgi-bin/gettoken', 'POST /cgi-bin/message/send'])
    expect(f.api.requests[0]?.url).toBe(`/cgi-bin/gettoken?corpid=${CORP_ID}&corpsecret=${SECRET}`)
    expect(f.api.requests[1]?.url).toBe('/cgi-bin/message/send?access_token=wecom-access-token-value')
    expect(JSON.parse(f.api.requests[1]?.body ?? '{}')).toEqual({ touser: 'boss', msgtype: 'text', agentid: 1_000_002, text: { content: 'Done.' } })
  })

  it('sends to a member only after approval shows the exact text', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'alice')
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

  it('refuses text beyond the byte-safe limit before asking', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'boss')
    await expect(f.h.service.send({ threadId, text: '字'.repeat(683) })).rejects.toMatchObject({ code: 'CHANNEL_MESSAGE_INVALID' })
    expect(f.api.requests).toEqual([])
    await expect(f.h.service.send({ threadId, text: '字'.repeat(682) })).resolves.toMatchObject({ status: 'sent' })
  })

  it.each([
    ['WECOM_CORP_ID'],
    ['WECOM_SECRET'],
    ['WECOM_AGENT_ID'],
  ])('reports a missing %s without leaking any credential value', async (name) => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'boss')
    f.credentials.values.delete(name)
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught as ChannelError)
    expect(error).toMatchObject({ code: 'CHANNEL_CREDENTIAL_UNAVAILABLE', message: `credential '${name}' is unavailable` })
  })

  it('refuses an agent id that is not a number', async () => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'boss')
    f.credentials.values.set('WECOM_AGENT_ID', 'agent-one')
    await expect(f.h.service.send({ threadId, text: 'hi' })).rejects.toMatchObject({
      code: 'CHANNEL_CREDENTIAL_UNAVAILABLE',
      message: "credential 'WECOM_AGENT_ID' is not a numeric agent id",
    })
  })

  it.each([
    ['a refused token request', '/cgi-bin/gettoken', { status: 200, body: JSON.stringify({ errcode: 40013, errmsg: 'invalid corpid' }) }],
    ['a token request answered with an error status', '/cgi-bin/gettoken', { status: 500, body: '{}' }],
    ['a send refused by the platform', '/cgi-bin/message/send', { status: 200, body: JSON.stringify({ errcode: 60011, errmsg: 'no privilege' }) }],
    ['a send to an invalid user', '/cgi-bin/message/send', { status: 200, body: JSON.stringify({ errcode: 0, msgid: 'x', invaliduser: 'boss' }) }],
    ['a body that is not JSON', '/cgi-bin/message/send', { status: 200, body: 'oops' }],
  ])('fails closed on %s and keeps secrets out of the error', async (_label, path, reply) => {
    const f = await fixture()
    script(f)
    const threadId = await threadFor(f, 'boss')
    f.api.replies.set(path, reply)
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe('CHANNEL_SEND_FAILED')
    for (const secret of SECRETS) expect((error as ChannelError).message).not.toContain(secret)
    expect(f.h.service.thread(threadId)?.lastOutboundAt).toBeUndefined()
  })

  it('hides transport errors that could name the URL', async () => {
    const f = await fixture({ http: async (request) => { throw new Error(`connect failed ${request.url}`) } })
    const threadId = await threadFor(f, 'boss')
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught as ChannelError)
    expect(error).toMatchObject({ code: 'CHANNEL_SEND_FAILED', message: 'WeCom access token request did not complete' })
    expect((error as ChannelError).cause).toBeUndefined()

    let calls = 0
    const second = await fixture({
      http: async (request) => {
        if (++calls === 1) return { status: 200, body: JSON.stringify({ errcode: 0, access_token: 'wecom-access-token-value' }) }
        throw new Error(`connect failed ${request.url}`)
      },
    })
    const secondThread = await threadFor(second, 'boss')
    const sendError = await second.h.service.send({ threadId: secondThread, text: 'hi' }).catch((caught: unknown) => caught as ChannelError)
    expect(sendError).toMatchObject({ code: 'CHANNEL_SEND_FAILED', message: 'WeCom message send did not complete' })
    expect((sendError as ChannelError).message).not.toContain('wecom-access-token-value')
  })

  it('aborts a request that outlives the configured timeout', async () => {
    const f = await fixture({ overrides: { requestTimeoutMs: 50 } })
    const threadId = await threadFor(f, 'boss')
    f.api.hang = true
    const pending = f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught)
    for (let attempt = 0; attempt < 200 && f.api.requests.length === 0; attempt++) await new Promise(resolve => setTimeout(resolve, 5))
    await f.h.clock.advance(50)
    expect(await pending).toMatchObject({ code: 'CHANNEL_SEND_FAILED' })
  })

  it('describes itself without credentials', async () => {
    const f = await fixture()
    expect(f.h.service.listAdapters()).toEqual(['wecom-wechat'])
    expect(createWecomWechatAdapter({ config: f.config, credentials: f.credentials, http: fetchHttpClient, clock: f.h.clock }).describe()).toBe('WeCom WeChat app')
  })
})
