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
import { describe, expect, it, vi } from 'vitest'
import {
  assertWechatSurfaceSupported,
  ChannelError,
  channelThreadDomainSpec,
  Config,
  createChannelsPlugin,
  createQqWebhook,
  createWecomWechatAdapter,
  createWecomWechatWebhook,
  fetchHttpClient,
  openChannelThreadDomain,
  resolveChannelsConfig,
  WECHAT_SURFACE_STATUS,
  type ResolvedQqConfig,
  type ResolvedWecomWechatConfig,
  type WebhookDedupStore,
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

function qqConfigOf(apiBaseUrl: string): ResolvedQqConfig {
  const resolved = resolveChannelsConfig({
    adapters: {
      qq: {
        enabled: true,
        path: '/qq',
        appIdCredential: 'QQ_APP_ID',
        appSecretCredential: 'QQ_APP_SECRET',
        apiBaseUrl,
        tokenUrl: `${apiBaseUrl}/app/getAppAccessToken`,
        principals: [{ externalId: 'qq-owner', role: 'owner' }],
      },
    },
  })
  if (resolved.qq === undefined) throw new Error('qq config did not resolve')
  return resolved.qq
}

function postQqMessage(port: number, nowSec: number, id: string): Promise<Response> {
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

function boundPort(ctx: Context): number {
  const port = ctx.webServer.port
  if (port === undefined) throw new Error('Expected bound webServer port')
  return port
}

function spyThreadCursors(
  ctx: Context,
  onPut: (
    key: string,
    row: { cursor: string; updatedAt: number },
    write: () => Promise<void>,
  ) => Promise<void>,
  onClose?: () => void,
): void {
  const rawOpen = ctx.storageDomain.open.bind(ctx.storageDomain)
  ctx.storageDomain.open = async (spec) => {
    const domain = await rawOpen(spec)
    if (spec.name !== channelThreadDomainSpec.name) return domain
    const cursorTable = domain.table('cursors')
    const rawPut = cursorTable.put.bind(cursorTable)
    vi.spyOn(cursorTable, 'put').mockImplementation((key, row) => onPut(
      key,
      row as { cursor: string; updatedAt: number },
      () => rawPut(key, row),
    ))
    const rawTable = domain.table.bind(domain)
    vi.spyOn(domain, 'table').mockImplementation((name) => {
      if (name === 'cursors') return cursorTable
      return rawTable(name)
    })
    if (onClose !== undefined) {
      const rawClose = domain.close.bind(domain)
      vi.spyOn(domain, 'close').mockImplementation(async () => {
        onClose()
        await rawClose()
      })
    }
    return domain
  }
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

    const firstCtx = await boot()
    const firstPort = boundPort(firstCtx)
    expect((await postQqMessage(firstPort, nowSec, 'qq-durable-1')).status).toBe(200)
    await waitFor(() => (delivered.some(e => e.origin.ref === 'qq-durable-1') ? true : undefined))
    const qqThread = firstCtx.channels.threads('qq')[0]
    if (qqThread === undefined) throw new Error('Expected QQ thread')
    await firstCtx.channels.send({ threadId: qqThread.id, text: 'reply 1' })
    await firstCtx.fiber.dispose()

    // Restart over the same durable storage domain: replay suppressed & msg_seq strictly increases.
    const secondCtx = await boot()
    const secondPort = boundPort(secondCtx)
    expect((await postQqMessage(secondPort, nowSec, 'qq-durable-1')).status).toBe(200)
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

  it('serializes durable cursor writes FIFO, catches sync put throws, and drains before close (DEF-F06-01)', async () => {
    const media = new MemoryStorageMedia()
    const baseMs = Date.parse('2026-12-03T10:00:00Z')
    const nowSec = Math.floor(baseMs / 1000)
    const delivered: TriggerEvent[] = []
    const warnings: string[] = []
    const seqs: number[] = []
    const dedupGate = Promise.withResolvers<undefined>()
    const seqGate = Promise.withResolvers<undefined>()
    let gatedDedup = false
    let gatedSeq = false
    let throwNextDedup = false
    const inFlight = new Map<string, number>()
    const maxInFlight = new Map<string, number>()
    const written = new Map<string, string[]>()
    let activePutsAtClose = -1
    const creds = fakeCredentials({ QQ_APP_ID, QQ_APP_SECRET: QQ_SECRET })

    const ctx = new Context()
    vi.spyOn(ctx.logger, 'warn').mockImplementation((...args: readonly unknown[]) => {
      warnings.push(String(args[0]))
    })
    await mountMemoryStorageDomain(ctx, { media })
    spyThreadCursors(
      ctx,
      (key, row, write) => {
        const nextInFlight = (inFlight.get(key) ?? 0) + 1
        inFlight.set(key, nextInFlight)
        maxInFlight.set(key, Math.max(maxInFlight.get(key) ?? 0, nextInFlight))
        const history = written.get(key) ?? []
        history.push(row.cursor)
        written.set(key, history)
        let gate: Promise<undefined> = Promise.resolve(undefined)
        if (key === 'dedup:qq' && !gatedDedup) {
          gatedDedup = true
          gate = dedupGate.promise
        } else if (key === 'seq:qq' && !gatedSeq) {
          gatedSeq = true
          gate = seqGate.promise
        }
        return gate
          .then(() => write())
          .finally(() => { inFlight.set(key, (inFlight.get(key) ?? 1) - 1) })
      },
      () => {
        activePutsAtClose = [...inFlight.values()].reduce((sum, count) => sum + count, 0)
      },
    )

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
    const channelsFiber = await ctx.plugin(createChannelsPlugin({
      clock: createFakeClock(new Date(baseMs)),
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
      },
    }))

    const port = boundPort(ctx)
    expect((await postQqMessage(port, nowSec, 'qq-fifo-1')).status).toBe(200)
    expect((await postQqMessage(port, nowSec, 'qq-fifo-2')).status).toBe(200)
    await waitFor(() => (delivered.length === 2 ? true : undefined))
    expect(maxInFlight.get('dedup:qq')).toBe(1)

    const qqThread = ctx.channels.threads('qq')[0]
    if (qqThread === undefined) throw new Error('Expected QQ thread')
    await Promise.all([
      ctx.channels.send({ threadId: qqThread.id, text: 'reply 1' }),
      ctx.channels.send({ threadId: qqThread.id, text: 'reply 2' }),
    ])
    expect(maxInFlight.get('seq:qq')).toBe(1)

    const disposePromise = channelsFiber.dispose()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(activePutsAtClose).toBe(-1)
    dedupGate.resolve(undefined)
    seqGate.resolve(undefined)
    await disposePromise
    expect(activePutsAtClose).toBe(0)
    await ctx.fiber.dispose()

    const lastDedup = written.get('dedup:qq')?.at(-1) ?? ''
    expect(lastDedup).toContain('qq-fifo-1')
    expect(lastDedup).toContain('qq-fifo-2')
    expect(Number(written.get('seq:qq')?.at(-1))).toBe(Math.max(...seqs))

    // Verify synchronous throw from table.put is caught and warned without breaking webhook ACK.
    const ctx2 = new Context()
    vi.spyOn(ctx2.logger, 'warn').mockImplementation((...args: readonly unknown[]) => {
      warnings.push(String(args[0]))
    })
    await mountMemoryStorageDomain(ctx2, { media })
    spyThreadCursors(ctx2, (key, _row, write) => {
      if (key === 'dedup:qq' && throwNextDedup) {
        throwNextDedup = false
        throw new Error('sync disk failure')
      }
      return write()
    })
    await ctx2.plugin(ApprovalService)
    await ctx2.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    ctx2.provide('credentials', credentials as CredentialProvider)
    ctx2.provide('duties', duties as DutyService)
    await ctx2.plugin(createChannelsPlugin({
      clock: createFakeClock(new Date(baseMs)),
      httpClient: async () => ({ status: 200, body: JSON.stringify({ id: 'qq-reply' }) }),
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
      },
    }))
    throwNextDedup = true
    expect((await postQqMessage(boundPort(ctx2), nowSec, 'qq-sync-err')).status).toBe(200)
    await waitFor(() => (warnings.some(msg => msg.includes("failed to persist durable dedup cursor 'dedup:qq'")) ? true : undefined))
    await ctx2.fiber.dispose()
  })

  it('re-checks isActive after async credential resolution for QQ POST and WeCom GET/POST (DEF-F06-02)', async () => {
    const qqCreds = fakeCredentials({ QQ_APP_ID, QQ_APP_SECRET: QQ_SECRET })
    let qqActive = true
    let qqDedupAdds = 0
    const qqDedup: WebhookDedupStore = {
      has: () => false,
      add: () => { qqDedupAdds += 1 },
      delete: () => undefined,
    }
    const qqFixture = await platformFixture({ QQ_APP_ID, QQ_APP_SECRET: QQ_SECRET }, '/qq', ({ h, api, logger }) => {
      const config = qqConfigOf(api.baseUrl)
      return {
        adapter: createWecomWechatAdapter({ config: configOf(api.baseUrl), credentials: qqCreds, http: fetchHttpClient, clock: h.clock }),
        principals: config.principals,
        handler: createQqWebhook({
          config,
          credentials: {
            resolve: async (ref) => {
              const value = await qqCreds.resolve(ref)
              qqActive = false
              return value
            },
          },
          clock: h.clock,
          dedupStore: qqDedup,
          isActive: () => qqActive,
          ingest: async () => undefined,
          logger,
        }),
      }
    })
    const qqBody = JSON.stringify({
      op: 0,
      t: 'C2C_MESSAGE_CREATE',
      d: { id: 'qq-toctou', content: 'hi', timestamp: '2026-12-03T10:00:00Z', author: { user_openid: 'qq-owner' } },
    })
    const qqTs = String(qqFixture.nowSeconds)
    const qqRes = await qqFixture.fetch({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature-timestamp': qqTs,
        'x-signature-ed25519': signHex(QQ_PAIR.privateKey, `${qqTs}${qqBody}`),
      },
      body: qqBody,
    })
    expect(qqRes.status).toBe(503)
    expect(qqDedupAdds).toBe(0)

    const wcCreds = fakeCredentials({
      WECOM_CORP_ID: CORP_ID,
      WECOM_AGENT_ID: AGENT_ID,
      WECOM_SECRET: SECRET,
      WECOM_TOKEN: TOKEN,
      WECOM_AES_KEY: AES_KEY,
    })
    let wcActive = true
    let wcDedupAdds = 0
    const wcDedup: WebhookDedupStore = {
      has: () => false,
      add: () => { wcDedupAdds += 1 },
      delete: () => undefined,
    }
    const wcFixture = await platformFixture({}, '/wecom', ({ h, api, logger }) => {
      const config = configOf(api.baseUrl)
      return {
        adapter: createWecomWechatAdapter({ config, credentials: wcCreds, http: fetchHttpClient, clock: h.clock }),
        principals: config.principals,
        handler: createWecomWechatWebhook({
          config,
          credentials: {
            resolve: async (ref) => {
              const value = await wcCreds.resolve(ref)
              if (ref === 'WECOM_AES_KEY') wcActive = false
              return value
            },
          },
          clock: h.clock,
          dedupStore: wcDedup,
          isActive: () => wcActive,
          ingest: async () => undefined,
          logger,
        }),
      }
    })
    const echo = encryptWecom(AES_KEY, 'echo', CORP_ID)
    const echoQuery = `?msg_signature=${wecomSignature(TOKEN, String(wcFixture.nowSeconds), 'n2', echo)}`
      + `&timestamp=${String(wcFixture.nowSeconds)}&nonce=n2&echostr=${encodeURIComponent(echo)}`
    expect((await wcFixture.fetch({ method: 'GET' }, echoQuery)).status).toBe(503)

    wcActive = true
    const wcPost = signedPost(wcFixture, xmlMessage('wc-toctou'))
    expect((await wcFixture.fetch({ method: 'POST', body: wcPost.body }, wcPost.query)).status).toBe(503)
    expect(wcDedupAdds).toBe(0)
  })

  it('warns and falls back on oversized/non-numeric seq:qq and non-array dedup cursor JSON (DEF-F06-03)', async () => {
    const media = new MemoryStorageMedia()
    const baseMs = Date.parse('2026-12-03T10:00:00Z')
    const nowSec = Math.floor(baseMs / 1000)
    const creds = fakeCredentials({
      QQ_APP_ID,
      QQ_APP_SECRET: QQ_SECRET,
      WECOM_CORP_ID: CORP_ID,
      WECOM_AGENT_ID: AGENT_ID,
      WECOM_SECRET: SECRET,
      WECOM_TOKEN: TOKEN,
      WECOM_AES_KEY: AES_KEY,
    })

    const seed = async (seqValue: string, dedupValue: string) => {
      const ctx = new Context()
      await mountMemoryStorageDomain(ctx, { media })
      const domain = await openChannelThreadDomain(ctx.storageDomain)
      await domain.table('cursors').put('seq:qq', { cursor: seqValue, updatedAt: baseMs })
      await domain.table('cursors').put('dedup:wecom-wechat', { cursor: dedupValue, updatedAt: baseMs })
      await domain.close()
      await ctx.fiber.dispose()
    }

    const runWithSeed = async (seqValue: string, dedupValue: string) => {
      await seed(seqValue, dedupValue)
      const warnings: string[] = []
      const seqs: number[] = []
      const delivered: TriggerEvent[] = []
      const ctx = new Context()
      vi.spyOn(ctx.logger, 'warn').mockImplementation((...args: readonly unknown[]) => {
        warnings.push(String(args[0]))
      })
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
        clock: createFakeClock(new Date(baseMs)),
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

      const port = boundPort(ctx)
      const ts = String(nowSec)
      expect((await postQqMessage(port, nowSec, `qq-seed-${seqValue}`)).status).toBe(200)
      await waitFor(() => (delivered.some(e => e.origin.ref === `qq-seed-${seqValue}`) ? true : undefined))
      const qqThread = ctx.channels.threads('qq')[0]
      if (qqThread === undefined) throw new Error('Expected QQ thread')
      await ctx.channels.send({ threadId: qqThread.id, text: 'reply' })

      const wecomXml = xmlMessage(`wc-seed-${seqValue}`)
      const encrypted = encryptWecom(AES_KEY, wecomXml, CORP_ID)
      const wcQuery = `?msg_signature=${wecomSignature(TOKEN, ts, 'ns', encrypted)}&timestamp=${ts}&nonce=ns`
      expect((await fetch(`http://127.0.0.1:${String(port)}/wecom${wcQuery}`, {
        method: 'POST',
        body: `<xml><Encrypt><![CDATA[${encrypted}]]></Encrypt></xml>`,
      })).status).toBe(200)
      await waitFor(() => (delivered.some(e => e.origin.ref === `wc-seed-${seqValue}`) ? true : undefined))

      await ctx.fiber.dispose()
      return { warnings, seqs }
    }

    const oversized = await runWithSeed('1000000000000000000000000000000', '{}')
    expect(oversized.warnings.some(msg => msg.includes("ignored invalid durable sequence cursor 'seq:qq'"))).toBe(true)
    expect(oversized.warnings.some(msg => msg.includes("ignored non-array durable dedup cursor 'dedup:wecom-wechat'"))).toBe(true)
    expect(oversized.seqs).toEqual([(nowSec % 2_147_483_000) + 1])

    const nonNumeric = await runWithSeed('abc', '{}')
    expect(nonNumeric.warnings.some(msg => msg.includes("ignored invalid durable sequence cursor 'seq:qq'"))).toBe(true)
    expect(nonNumeric.seqs).toEqual([(nowSec % 2_147_483_000) + 1])
  })
})
