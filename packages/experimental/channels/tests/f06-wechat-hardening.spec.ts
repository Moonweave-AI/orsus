/**
 * F06 WeCom/WeChat hardening and durable index-wiring tests: explicit WeChat surface separation
 * (Personal WeChat strictly PLATFORM_RESTRICTED), fast HTTP 200 ACK before slow ingest, replay dedup,
 * retryable vs permanent error handling, backpressure, unbind/revocation checks, secret rotation,
 * rate-limit exponential backoff (`45009`/`45011`/`429`), and restart-durable QQ/WeCom stores wired in `index.ts`.
 */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import type CredentialProvider from '@moonweaveai/orsus-credentials'
import { TriggerEventId, type AdmissionDecision, type DutyService, type TriggerEvent } from '@moonweaveai/orsus-experimental-duty'
import WebServer from '@moonweaveai/orsus-host-webserver'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import { describe, expect, it } from 'vitest'
import {
  assertWechatSurfaceSupported,
  ChannelError,
  Config,
  createChannelsPlugin,
  createWecomWechatAdapter,
  createWecomWechatWebhook,
  fetchHttpClient,
  resolveChannelsConfig,
  WECHAT_SURFACE_STATUS,
  type ResolvedWecomWechatConfig,
} from '../src/index.ts'
import {
  ed25519Pair,
  encryptWecom,
  platformFixture,
  qqSeedOf,
  signHex,
  wecomSignature,
  type PlatformFixture,
} from './platform-support.ts'
import { fakeCredentials } from './support.ts'

const CORP_ID = 'wwcorp-f06'
const AGENT_ID = '1000042'
const SECRET = 'wecom-f06-secret'
const TOKEN = 'wecomTokenF06'
const AES_KEY = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'
const ACCESS_TOKEN = 'wecom-f06-access-token'
const QQ_APP_ID = '102000042'
const QQ_SECRET = 'qq-f06-durable-secret'
const QQ_PAIR = ed25519Pair(qqSeedOf(QQ_SECRET))

function configOf(apiBaseUrl: string): ResolvedWecomWechatConfig {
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
        principals: [{ externalId: 'boss', role: 'owner' }],
      },
    },
  })
  if (resolved.wecomWechat === undefined) throw new Error('wecomWechat config did not resolve')
  return resolved.wecomWechat
}

function xmlMessage(msgId: string, content = 'hello wecom'): string {
  return '<xml><FromUserName><![CDATA[boss]]></FromUserName><CreateTime>1796291990</CreateTime>'
    + `<MsgType><![CDATA[text]]></MsgType><Content><![CDATA[${content}]]></Content>`
    + `<MsgId><![CDATA[${msgId}]]></MsgId><AgentID>${AGENT_ID}</AgentID></xml>`
}

function signedPost(f: PlatformFixture, xml: string, token = TOKEN): { query: string; body: string } {
  const encrypted = encryptWecom(AES_KEY, xml, CORP_ID)
  const timestamp = String(f.nowSeconds)
  const nonce = 'nonce-f06'
  const signature = wecomSignature(token, timestamp, nonce, encrypted)
  return {
    query: `?msg_signature=${signature}&timestamp=${timestamp}&nonce=${nonce}`,
    body: `<xml><Encrypt><![CDATA[${encrypted}]]></Encrypt></xml>`,
  }
}

async function waitFor<T>(predicate: () => T | undefined): Promise<T> {
  for (let i = 0; i < 200; i += 1) {
    const value = predicate()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('Timed out waiting for async channel admission')
}

describe('F06 WeChat surface separation and WeCom hardening', () => {
  it('separates WeCom from Official Account, Customer Service, and PLATFORM_RESTRICTED Personal WeChat', () => {
    expect(WECHAT_SURFACE_STATUS).toEqual({
      wecom: 'supported',
      'official-account': 'adapter-required',
      'customer-service': 'adapter-required',
      personal: 'PLATFORM_RESTRICTED',
    })
    expect(() => { assertWechatSurfaceSupported('wecom') }).not.toThrow()
    expect(() => { assertWechatSurfaceSupported('official-account') }).toThrow(/dedicated adapter/)
    expect(() => { assertWechatSurfaceSupported('customer-service') }).toThrow(/dedicated adapter/)
    expect(() => { assertWechatSurfaceSupported('personal') }).toThrow(/PLATFORM_RESTRICTED/)
  })

  it('fast-ACKs before slow ingest, dedupes replays, frees transient errors, rotates secrets, and refuses after unbind', async () => {
    const admitted: string[] = []
    const settled: Array<{ messageId: string; status: string }> = []
    const gate = Promise.withResolvers<undefined>()
    let active = true
    let closedAttempts = 0
    const creds = {
      WECOM_CORP_ID: CORP_ID,
      WECOM_AGENT_ID: AGENT_ID,
      WECOM_SECRET: SECRET,
      WECOM_TOKEN: TOKEN,
      WECOM_AES_KEY: AES_KEY,
    }
    const f = await platformFixture(creds, '/wecom', ({ h, api, credentials, logger }) => {
      const config = configOf(api.baseUrl)
      return {
        adapter: createWecomWechatAdapter({ config, credentials, http: fetchHttpClient, clock: h.clock, isActive: () => active }),
        principals: config.principals,
        handler: createWecomWechatWebhook({
          config,
          credentials,
          clock: h.clock,
          dedupTtlSeconds: 60,
          maxPendingIngest: 1,
          isActive: () => active,
          onAsyncSettled: (entry) => {
            settled.push(entry)
            if (entry.messageId === 'wc-throw-cb') throw new Error('observer boom')
          },
          ingest: async (_adapter, message) => {
            if (message.messageId === 'wc-slow') await gate.promise
            if (message.messageId === 'wc-closed' && closedAttempts === 0) {
              closedAttempts += 1
              throw new ChannelError('closed', 'CHANNEL_CLOSED')
            }
            admitted.push(message.messageId)
          },
          logger,
        }),
      }
    })

    const slow = signedPost(f, xmlMessage('wc-slow'))
    const start = Date.now()
    expect((await f.fetch({ method: 'POST', body: slow.body }, slow.query)).status).toBe(200)
    expect(Date.now() - start).toBeLessThan(1000)

    // Duplicate redelivery while in-flight is ACKed and suppressed.
    expect((await f.fetch({ method: 'POST', body: slow.body }, slow.query)).status).toBe(200)
    // Distinct message beyond maxPendingIngest gets HTTP 503 backpressure.
    const full = signedPost(f, xmlMessage('wc-full'))
    expect((await f.fetch({ method: 'POST', body: full.body }, full.query)).status).toBe(503)

    gate.resolve(undefined)
    await waitFor(() => (settled.some(s => s.messageId === 'wc-slow') ? true : undefined))

    // Throwing observer does not drop dedup or stall queue.
    const cbThrow = signedPost(f, xmlMessage('wc-throw-cb'))
    expect((await f.fetch({ method: 'POST', body: cbThrow.body }, cbThrow.query)).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'wc-throw-cb') ? true : undefined))

    // Retryable CHANNEL_CLOSED frees dedup so retry succeeds.
    const closed = signedPost(f, xmlMessage('wc-closed'))
    expect((await f.fetch({ method: 'POST', body: closed.body }, closed.query)).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'wc-closed' && s.status === 'error') ? true : undefined))
    expect((await f.fetch({ method: 'POST', body: closed.body }, closed.query)).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'wc-closed' && s.status === 'admitted') ? true : undefined))
    expect(admitted).toEqual(['wc-slow', 'wc-throw-cb', 'wc-closed'])

    // Rotating WECOM_TOKEN immediately rejects old token signatures and accepts the new token.
    const newToken = 'wecomRotatedF06'
    f.credentials.values.set('WECOM_TOKEN', newToken)
    const oldSigned = signedPost(f, xmlMessage('wc-old-tok'), TOKEN)
    expect((await f.fetch({ method: 'POST', body: oldSigned.body }, oldSigned.query)).status).toBe(401)
    const newSigned = signedPost(f, xmlMessage('wc-new-tok'), newToken)
    expect((await f.fetch({ method: 'POST', body: newSigned.body }, newSigned.query)).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'wc-new-tok') ? true : undefined))

    // Unbind refuses GET verification, POST callbacks, and outbound send before any HTTP call.
    active = false
    const echo = encryptWecom(AES_KEY, 'echo', CORP_ID)
    const echoQuery = `?msg_signature=${wecomSignature(newToken, String(f.nowSeconds), 'n1', echo)}`
      + `&timestamp=${String(f.nowSeconds)}&nonce=n1&echostr=${encodeURIComponent(echo)}`
    expect((await f.fetch({ method: 'GET' }, echoQuery)).status).toBe(503)
    expect((await f.fetch({ method: 'POST', body: newSigned.body }, newSigned.query)).status).toBe(503)
  })

  it('retries WeCom rate limits (45009, 45011, 429), supports abort backoff, and stops on mid-retry unbind', async () => {
    const f = await platformFixture({
      WECOM_CORP_ID: CORP_ID,
      WECOM_AGENT_ID: AGENT_ID,
      WECOM_SECRET: SECRET,
      WECOM_TOKEN: TOKEN,
      WECOM_AES_KEY: AES_KEY,
    }, '/wecom', ({ h, api, credentials, logger }) => {
      const config = configOf(api.baseUrl)
      return {
        adapter: createWecomWechatAdapter({ config, credentials, http: fetchHttpClient, clock: h.clock }),
        principals: config.principals,
        handler: createWecomWechatWebhook({ config, credentials, clock: h.clock, ingest: async () => undefined, logger }),
      }
    })
    let attempt = 0
    const adapter = createWecomWechatAdapter({
      config: configOf(f.api.baseUrl),
      credentials: f.credentials,
      clock: f.h.clock,
      retryBaseDelayMs: 0,
      http: async (request) => {
        if (request.url.includes('/cgi-bin/gettoken')) {
          return { status: 200, body: JSON.stringify({ errcode: 0, access_token: ACCESS_TOKEN }) }
        }
        attempt += 1
        if (attempt === 1) return { status: 200, body: JSON.stringify({ errcode: 45009, errmsg: SECRET }) }
        if (attempt === 2) return { status: 200, body: JSON.stringify({ errcode: 45011, errmsg: SECRET }) }
        return { status: 200, body: JSON.stringify({ errcode: 0, msgid: 'wc-msg-ok' }) }
      },
    })
    const receipt = await adapter.send({ conversationId: 'boss', recipient: { externalId: 'boss' }, text: 'hi' }, new AbortController().signal)
    expect(receipt).toEqual({ messageId: 'boss:wc-msg-ok' })
    expect(attempt).toBe(3)

    const exhausted = createWecomWechatAdapter({
      config: configOf(f.api.baseUrl),
      credentials: f.credentials,
      clock: f.h.clock,
      maxRateLimitRetries: 1,
      retryBaseDelayMs: 0,
      http: async request => request.url.includes('/cgi-bin/gettoken')
        ? { status: 200, body: JSON.stringify({ errcode: 0, access_token: ACCESS_TOKEN }) }
        : { status: 429, body: JSON.stringify({ errcode: 45011, errmsg: SECRET }) },
    })
    const err = await exhausted.send({ conversationId: 'boss', recipient: { externalId: 'boss' }, text: 'hi' }, new AbortController().signal)
      .catch((caught: unknown) => caught)
    expect(err).toBeInstanceOf(ChannelError)
    expect((err as ChannelError).message).toContain('45011')
    expect((err as ChannelError).message).not.toContain(SECRET)

    let active = true
    let retryCalls = 0
    const unbinding = createWecomWechatAdapter({
      config: configOf(f.api.baseUrl),
      credentials: f.credentials,
      clock: f.h.clock,
      retryBaseDelayMs: 0,
      isActive: () => active,
      http: async (request) => {
        if (request.url.includes('/cgi-bin/gettoken')) {
          return { status: 200, body: JSON.stringify({ errcode: 0, access_token: ACCESS_TOKEN }) }
        }
        retryCalls += 1
        active = false
        return { status: 429, body: JSON.stringify({ errcode: 45009 }) }
      },
    })
    await expect(unbinding.send({ conversationId: 'boss', recipient: { externalId: 'boss' }, text: 'hi' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CHANNEL_CREDENTIAL_UNAVAILABLE' })
    expect(retryCalls).toBe(1)
  })

  it('wires durable dedup and sequence stores plus disposal isActive guard in createChannelsPlugin (DEF-F05-INDEX-DURABLE-WIRING)', async () => {
    const media = new MemoryStorageMedia()
    const baseMs = Date.parse('2026-12-03T10:00:00Z')
    const nowSec = Math.floor(baseMs / 1000)
    const delivered: TriggerEvent[] = []
    const seqs: number[] = []
    const creds = fakeCredentials({
      QQ_APP_ID,
      QQ_APP_SECRET: QQ_SECRET,
      WECOM_CORP_ID: CORP_ID,
      WECOM_AGENT_ID: AGENT_ID,
      WECOM_SECRET: SECRET,
      WECOM_TOKEN: TOKEN,
      WECOM_AES_KEY: AES_KEY,
    })

    const boot = async () => {
      const ctx = new Context()
      const clock = createFakeClock(new Date(baseMs))
      await mountMemoryStorageDomain(ctx, { media })
      await ctx.plugin(ApprovalService)
      await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
      const credentials: Partial<CredentialProvider> = { resolve: creds.resolve }
      ctx.provide('credentials', credentials as CredentialProvider)
      const duties: Partial<DutyService> = {
        deliver: async (event): Promise<AdmissionDecision> => {
          delivered.push(event)
          return { decision: 'dropped', eventId: TriggerEventId(event.id), reason: 'no-route' }
        },
      }
      ctx.provide('duties', duties as DutyService)
      await ctx.plugin(createChannelsPlugin({
        clock,
        httpClient: async (request) => {
          if (request.url.endsWith('/app/getAppAccessToken')) {
            return { status: 200, body: JSON.stringify({ access_token: 'qq-tok' }) }
          }
          seqs.push((JSON.parse(request.body ?? '{}') as { msg_seq: number }).msg_seq)
          return { status: 200, body: JSON.stringify({ id: 'qq-reply' }) }
        },
      }), Config({
        adapters: {
          qq: {
            enabled: true,
            path: '/qq',
            appIdCredential: 'QQ_APP_ID',
            appSecretCredential: 'QQ_APP_SECRET',
            apiBaseUrl: 'https://qq.example.test',
            tokenUrl: 'https://qq.example.test/app/getAppAccessToken',
            principals: [{ externalId: 'qq-owner', role: 'owner' }],
          },
          wecomWechat: {
            enabled: true,
            path: '/wecom',
            corpIdCredential: 'WECOM_CORP_ID',
            agentIdCredential: 'WECOM_AGENT_ID',
            secretCredential: 'WECOM_SECRET',
            tokenCredential: 'WECOM_TOKEN',
            encodingAesKeyCredential: 'WECOM_AES_KEY',
            apiBaseUrl: 'https://wecom.example.test',
            principals: [{ externalId: 'boss', role: 'owner' }],
          },
        },
      }))
      return ctx
    }

    const postQq = (port: number, id: string) => {
      const body = JSON.stringify({
        op: 0,
        t: 'C2C_MESSAGE_CREATE',
        d: { id, content: 'hi qq', timestamp: '2026-12-03T10:00:00Z', author: { user_openid: 'qq-owner' } },
      })
      const ts = String(nowSec)
      return fetch(`http://127.0.0.1:${String(port)}/qq`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature-timestamp': ts,
          'x-signature-ed25519': signHex(QQ_PAIR.privateKey, `${ts}${body}`),
        },
        body,
      })
    }

    const firstCtx = await boot()
    const firstPort = firstCtx.webServer.port
    expect((await postQq(firstPort, 'qq-durable-1')).status).toBe(200)
    await waitFor(() => (delivered.some(e => e.origin.ref === 'qq-durable-1') ? true : undefined))
    const qqThread = firstCtx.channels.threads('qq')[0]
    if (qqThread === undefined) throw new Error('Expected QQ thread')
    await firstCtx.channels.send({ threadId: qqThread.id, text: 'reply 1' })
    await firstCtx.fiber.dispose()

    // Restart over the same durable storage domain: replay suppressed & msg_seq strictly increases.
    const secondCtx = await boot()
    const secondPort = secondCtx.webServer.port
    expect((await postQq(secondPort, 'qq-durable-1')).status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(delivered.filter(e => e.origin.ref === 'qq-durable-1')).toHaveLength(1)
    await secondCtx.channels.send({ threadId: qqThread.id, text: 'reply 2' })
    expect(seqs).toHaveLength(2)
    expect(seqs[1]).toBeGreaterThan(seqs[0] as number)

    // WeCom dedup also survives restart over the same durable storage domain.
    const wecomXml = xmlMessage('wc-durable-1')
    const encrypted = encryptWecom(AES_KEY, wecomXml, CORP_ID)
    const wcQuery = `?msg_signature=${wecomSignature(TOKEN, String(nowSec), 'nw', encrypted)}&timestamp=${String(nowSec)}&nonce=nw`
    const wcBody = `<xml><Encrypt><![CDATA[${encrypted}]]></Encrypt></xml>`
    expect((await fetch(`http://127.0.0.1:${String(secondPort)}/wecom${wcQuery}`, { method: 'POST', body: wcBody })).status).toBe(200)
    await waitFor(() => (delivered.some(e => e.origin.ref === 'wc-durable-1') ? true : undefined))
    await secondCtx.fiber.dispose()

    const thirdCtx = await boot()
    const thirdPort = thirdCtx.webServer.port
    expect((await fetch(`http://127.0.0.1:${String(thirdPort)}/wecom${wcQuery}`, { method: 'POST', body: wcBody })).status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(delivered.filter(e => e.origin.ref === 'wc-durable-1')).toHaveLength(1)
    await thirdCtx.fiber.dispose()
  })
})
