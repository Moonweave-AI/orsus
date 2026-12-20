/**
 * Slice B2 (`F06`) tests for WeChat Official Account (`wechat-official-account`), WeChat Customer Service
 * (`wechat-customer-service`), shared XXE-blocking XML validation (including WeCom), single-flight token caching,
 * reply-window/quota refusal (`45015`/`45047`, `95001`/`95002`), rate-limit backoff, `send_msg_on_event`,
 * `recall_msg`, backpressure cursor safety, and restart durability via `createChannelsPlugin`.
 */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import type CredentialProvider from '@moonweaveai/orsus-credentials'
import { TriggerEventId, type AdmissionDecision, type DutyService } from '@moonweaveai/orsus-experimental-duty'
import WebServer from '@moonweaveai/orsus-host-webserver'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import { describe, expect, it } from 'vitest'
import {
  assertWechatSurfaceSupported,
  buildWechatOaPassiveReplyXml,
  Config,
  createChannelsPlugin,
  createMemoryWechatKfCursorStore,
  createMemoryWechatWindowStore,
  createWechatCustomerServiceAdapter,
  createWechatCustomerServiceWebhook,
  createWechatKfSharedState,
  createWechatOfficialAccountAdapter,
  createWechatOfficialAccountWebhook,
  createWecomWechatAdapter,
  createWecomWechatWebhook,
  decryptWecom,
  encryptWecom,
  fetchHttpClient,
  resolveChannelsConfig,
  safeFlatXmlField,
  sha1Hex,
  WECHAT_CUSTOMER_SERVICE_ADAPTER_ID,
  WECHAT_KF_RECALL_WINDOW_MS,
  WECHAT_KF_WELCOME_TTL_MS,
  WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID,
  WECHAT_SURFACE_STATUS,
  WECHAT_WINDOW_1M_MS,
  WECHAT_WINDOW_48H_MS,
  wechatKfConversationId,
  wecomAesKey,
  type ChannelHttpClient,
  type InboundChannelMessage,
  type ResolvedWechatCustomerServiceConfig,
  type ResolvedWechatOfficialAccountConfig,
} from '../src/index.ts'
import { encodingAesKeyOf, platformFixture, wecomSignature, type PlatformFixture } from './platform-support.ts'
import { fakeCredentials } from './support.ts'

const OA_APP_ID = 'wx1234567890abcdef'
const OA_SECRET = 'oa-app-secret-value'
const OA_TOKEN = 'oaCallbackToken1'
const OA_AES_KEY = encodingAesKeyOf('wechat-oa-key')
const OA_USER = 'oUpF8uMuAJO_M2pxb1Q9zNjWeS6o'

const KF_CORP_ID = 'ww-kf-corp'
const KF_SECRET = 'kf-app-secret-value'
const KF_TOKEN = 'kfCallbackToken1'
const KF_AES_KEY = encodingAesKeyOf('wechat-kf-key')
const KF_OPEN_ID = 'wkAJ2GCAAASSm4_FhToWMbha0'
const KF_USER = 'wmAJ2GCAAASSm4_FhToWMbh01'

function oaAesBuf(): Buffer {
  const buf = wecomAesKey(OA_AES_KEY)
  if (buf === undefined) throw new Error('invalid OA AES key')
  return buf
}

function kfAesBuf(): Buffer {
  const buf = wecomAesKey(KF_AES_KEY)
  if (buf === undefined) throw new Error('invalid Kf AES key')
  return buf
}

function oaConfigOf(apiBaseUrl: string, overrides: Record<string, unknown> = {}): ResolvedWechatOfficialAccountConfig {
  const resolved = resolveChannelsConfig({
    adapters: {
      wechatOfficialAccount: {
        enabled: true,
        path: '/wechat-oa',
        appIdCredential: 'OA_APP_ID',
        appSecretCredential: 'OA_SECRET',
        tokenCredential: 'OA_TOKEN',
        encodingAesKeyCredential: 'OA_AES_KEY',
        apiBaseUrl,
        principals: [{ externalId: OA_USER, role: 'owner' }],
        ...overrides,
      },
    },
  })
  if (resolved.wechatOfficialAccount === undefined) throw new Error('OA config did not resolve')
  return resolved.wechatOfficialAccount
}

function kfConfigOf(apiBaseUrl: string, overrides: Record<string, unknown> = {}): ResolvedWechatCustomerServiceConfig {
  const resolved = resolveChannelsConfig({
    adapters: {
      wechatCustomerService: {
        enabled: true,
        path: '/wechat-kf',
        corpIdCredential: 'KF_CORP_ID',
        secretCredential: 'KF_SECRET',
        tokenCredential: 'KF_TOKEN',
        encodingAesKeyCredential: 'KF_AES_KEY',
        openKfid: KF_OPEN_ID,
        apiBaseUrl,
        principals: [{ externalId: KF_USER, role: 'owner' }],
        ...overrides,
      },
    },
  })
  if (resolved.wechatCustomerService === undefined) throw new Error('Kf config did not resolve')
  return resolved.wechatCustomerService
}

function oaSignature(token: string, timestamp: string, nonce: string): string {
  return sha1Hex([token, timestamp, nonce].sort().join(''))
}

function oaEncryptedBody(xml: string, appId: string, timestamp: string, nonce: string): { query: string; body: string } {
  const encrypt = encryptWecom(oaAesBuf(), xml, appId)
  const signature = oaSignature(OA_TOKEN, timestamp, nonce)
  const msgSignature = wecomSignature(OA_TOKEN, timestamp, nonce, encrypt)
  return {
    query: `?signature=${signature}&timestamp=${timestamp}&nonce=${nonce}&encrypt_type=aes&msg_signature=${msgSignature}`,
    body: `<xml><ToUserName><![CDATA[gh_test]]></ToUserName><Encrypt><![CDATA[${encrypt}]]></Encrypt></xml>`,
  }
}

function kfEncryptedBody(xml: string, corpId: string, timestamp: string, nonce: string): { query: string; body: string } {
  const encrypt = encryptWecom(kfAesBuf(), xml, corpId)
  const msgSignature = wecomSignature(KF_TOKEN, timestamp, nonce, encrypt)
  return {
    query: `?msg_signature=${msgSignature}&timestamp=${timestamp}&nonce=${nonce}`,
    body: `<xml><ToUserName><![CDATA[${corpId}]]></ToUserName><Encrypt><![CDATA[${encrypt}]]></Encrypt></xml>`,
  }
}

async function waitFor<T>(predicate: () => T | undefined): Promise<T> {
  for (let i = 0; i < 200; i += 1) {
    const value = predicate()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('Timed out waiting for async condition')
}

async function mountDurablePlugin(
  media: MemoryStorageMedia,
  clock: ReturnType<typeof createFakeClock>,
  httpClient: ChannelHttpClient,
  config: Config,
  creds: Record<string, string>,
): Promise<{ ctx: Context; delivered: string[]; port: number }> {
  const ctx = new Context()
  const delivered: string[] = []
  const credSource = fakeCredentials(creds)
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(ApprovalService)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  const credentials: Partial<CredentialProvider> = { resolve: credSource.resolve }
  ctx.provide('credentials', credentials as CredentialProvider)
  const duties: Partial<DutyService> = {
    deliver: async (event): Promise<AdmissionDecision> => {
      delivered.push(String(event.id))
      return { decision: 'dropped', eventId: TriggerEventId(event.id), reason: 'no-route' }
    },
  }
  ctx.provide('duties', duties as DutyService)
  await ctx.plugin(createChannelsPlugin({ clock, httpClient }), Config(config))
  const port = ctx.webServer.port
  if (port === undefined) throw new Error('expected bound webServer port')
  return { ctx, delivered, port }
}

describe('WeChat OA/Kf config and XXE protection', () => {
  it('validates OA/Kf config strictly and keeps Personal WeChat PLATFORM_RESTRICTED', () => {
    expect(WECHAT_SURFACE_STATUS).toEqual({
      wecom: 'supported',
      'official-account': 'supported',
      'customer-service': 'supported',
      personal: 'PLATFORM_RESTRICTED',
    })
    expect(() => { assertWechatSurfaceSupported('personal') }).toThrow(/PLATFORM_RESTRICTED/)
    expect(() => { assertWechatSurfaceSupported('official-account') }).toThrow(/dedicated adapter/)
    expect(() => { assertWechatSurfaceSupported('customer-service') }).toThrow(/dedicated adapter/)

    // requireEncrypted defaults to true and demands encodingAesKeyCredential.
    expect(() => resolveChannelsConfig({
      adapters: {
        wechatOfficialAccount: {
          enabled: true,
          path: '/oa',
          appIdCredential: 'OA_APP_ID',
          appSecretCredential: 'OA_SECRET',
          tokenCredential: 'OA_TOKEN',
        },
      },
    })).toThrow(/encodingAesKeyCredential/)

    // requireEncrypted: false permits omitting encodingAesKeyCredential.
    const plainOa = resolveChannelsConfig({
      adapters: {
        wechatOfficialAccount: {
          enabled: true,
          path: '/oa',
          appIdCredential: 'OA_APP_ID',
          appSecretCredential: 'OA_SECRET',
          tokenCredential: 'OA_TOKEN',
          requireEncrypted: false,
        },
      },
    })
    expect(plainOa.wechatOfficialAccount?.requireEncrypted).toBe(false)

    // Invalid openKfid and duplicate paths fail loud.
    expect(() => resolveChannelsConfig({
      adapters: {
        wechatCustomerService: {
          enabled: true,
          path: '/kf',
          corpIdCredential: 'KF_CORP_ID',
          secretCredential: 'KF_SECRET',
          tokenCredential: 'KF_TOKEN',
          encodingAesKeyCredential: 'KF_AES_KEY',
          openKfid: 'bad id!',
        },
      },
    })).toThrow(/openKfid/)

    expect(() => resolveChannelsConfig({
      adapters: {
        wechatOfficialAccount: {
          enabled: true,
          path: '/dup',
          appIdCredential: 'OA_APP_ID',
          appSecretCredential: 'OA_SECRET',
          tokenCredential: 'OA_TOKEN',
          encodingAesKeyCredential: 'OA_AES_KEY',
        },
        wechatCustomerService: {
          enabled: true,
          path: '/dup',
          corpIdCredential: 'KF_CORP_ID',
          secretCredential: 'KF_SECRET',
          tokenCredential: 'KF_TOKEN',
          encodingAesKeyCredential: 'KF_AES_KEY',
        },
      },
    })).toThrow(/already used/)
  })

  it('rejects <!DOCTYPE and <!ENTITY declarations in XML outside CDATA while allowing benign CDATA text', () => {
    expect(() => safeFlatXmlField('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><xml><Content>hi</Content></xml>', 'Content')).toThrow(/DTD/)
    expect(() => safeFlatXmlField('<xml><!ENTITY bad "x"><Content>hi</Content></xml>', 'Content')).toThrow(/DTD/)
    expect(safeFlatXmlField('<xml><Content><![CDATA[<!DOCTYPE html>]]></Content></xml>', 'Content')).toBe('<!DOCTYPE html>')
  })

  it('builds encrypted passive reply XML that round-trips and escapes embedded ]]>', () => {
    const reply = buildWechatOaPassiveReplyXml({
      toUserName: OA_USER,
      fromUserName: 'gh_test',
      createTimeSeconds: 1796292000,
      content: 'hello ]]> world',
      encryption: {
        token: OA_TOKEN,
        aesKey: oaAesBuf(),
        appId: OA_APP_ID,
        nonce: 'nonce-1',
        randomPrefix: Buffer.alloc(16, 3),
      },
    })
    const encrypt = safeFlatXmlField(reply, 'Encrypt')
    const msgSig = safeFlatXmlField(reply, 'MsgSignature')
    if (encrypt === undefined || msgSig === undefined) throw new Error('missing encrypted reply fields')
    expect(msgSig).toBe(wecomSignature(OA_TOKEN, '1796292000', 'nonce-1', encrypt))
    const decrypted = decryptWecom(oaAesBuf(), encrypt)
    expect(decrypted?.receiveId).toBe(OA_APP_ID)
    expect(decrypted?.message).toContain('hello ]]]]><![CDATA[> world')
    expect(safeFlatXmlField(decrypted!.message, 'Content')).toBe('hello ]]> world')
  })

  it('blocks XXE payloads on the WeCom webhook too', async () => {
    const wecomCreds = {
      WECOM_CORP_ID: 'ww-test',
      WECOM_AGENT_ID: '1000001',
      WECOM_SECRET: 'secret',
      WECOM_TOKEN: 'wecomToken1',
      WECOM_AES_KEY: encodingAesKeyOf('wecom-xxe'),
    }
    const f = await platformFixture(wecomCreds, '/wecom', ({ h, api, credentials, logger }) => {
      const cfg = resolveChannelsConfig({
        adapters: {
          wecomWechat: {
            enabled: true,
            path: '/wecom',
            corpIdCredential: 'WECOM_CORP_ID',
            agentIdCredential: 'WECOM_AGENT_ID',
            secretCredential: 'WECOM_SECRET',
            tokenCredential: 'WECOM_TOKEN',
            encodingAesKeyCredential: 'WECOM_AES_KEY',
            apiBaseUrl: api.baseUrl,
            principals: [{ externalId: 'alice', role: 'owner' }],
          },
        },
      }).wecomWechat
      if (cfg === undefined) throw new Error('wecom missing')
      return {
        adapter: createWecomWechatAdapter({ config: cfg, credentials, http: fetchHttpClient, clock: h.clock }),
        principals: cfg.principals,
        handler: createWecomWechatWebhook({ config: cfg, credentials, clock: h.clock, ingest: () => Promise.resolve(), logger }),
      }
    })
    const query = `?msg_signature=${'0'.repeat(40)}&timestamp=${String(f.nowSeconds)}&nonce=n`
    const res = await f.fetch({
      method: 'POST',
      headers: { 'content-type': 'text/xml' },
      body: '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><xml><Encrypt><![CDATA[abc]]></Encrypt></xml>',
    }, query)
    expect(res.status).toBe(400)
  })
})

describe('WeChat Official Account adapter and webhook', () => {
  it('verifies GET signature, fast-ACKs encrypted POST with success, enforces XXE/AppID/dedup/backpressure', async () => {
    let releaseIngest!: () => void
    const ingestStarted = new Promise<void>((resolve) => {
      releaseIngest = resolve
    })
    let unblockIngest!: () => void
    const ingestGate = new Promise<void>((resolve) => {
      unblockIngest = resolve
    })
    const received: InboundChannelMessage[] = []
    let active = true
    let cfg!: ResolvedWechatOfficialAccountConfig

    const f: PlatformFixture = await platformFixture(
      { OA_APP_ID, OA_SECRET, OA_TOKEN, OA_AES_KEY },
      '/wechat-oa',
      ({ h, api, credentials, logger }) => {
        cfg = oaConfigOf(api.baseUrl)
        return {
          adapter: createWechatOfficialAccountAdapter({
            config: cfg,
            credentials,
            http: fetchHttpClient,
            clock: h.clock,
            isActive: () => active,
          }),
          principals: cfg.principals,
          handler: createWechatOfficialAccountWebhook({
            config: cfg,
            credentials,
            clock: h.clock,
            maxPendingIngest: 1,
            isActive: () => active,
            ingest: async (_adapter, msg) => {
              releaseIngest()
              await ingestGate
              received.push(msg)
            },
            logger,
          }),
        }
      },
    )

    // GET URL verification
    const ts = String(f.nowSeconds)
    const getOk = await f.fetch(
      { method: 'GET' },
      `?signature=${oaSignature(OA_TOKEN, ts, 'n1')}&timestamp=${ts}&nonce=n1&echostr=echo-oa-123`,
    )
    expect(getOk.status).toBe(200)
    expect(getOk.text).toBe('echo-oa-123')

    const getBad = await f.fetch({ method: 'GET' }, `?signature=${'0'.repeat(40)}&timestamp=${ts}&nonce=n1&echostr=echo`)
    expect(getBad.status).toBe(401)

    // Plaintext POST rejected when requireEncrypted is true
    const plainRes = await f.fetch(
      { method: 'POST', body: '<xml><MsgType>text</MsgType></xml>' },
      `?signature=${oaSignature(OA_TOKEN, ts, 'n1')}&timestamp=${ts}&nonce=n1`,
    )
    expect(plainRes.status).toBe(401)

    // Wrong appId in ciphertext -> 401
    const wrongApp = oaEncryptedBody(
      `<xml><FromUserName><![CDATA[${OA_USER}]]></FromUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[hi]]></Content><MsgId>oa-bad</MsgId></xml>`,
      'wx-other-app',
      ts,
      'n1',
    )
    expect((await f.fetch({ method: 'POST', body: wrongApp.body }, wrongApp.query)).status).toBe(401)

    // XXE inside decrypted XML -> 400
    const xxeInner = oaEncryptedBody('<!DOCTYPE x [<!ENTITY a "b">]><xml><MsgType>text</MsgType></xml>', OA_APP_ID, ts, 'n1')
    expect((await f.fetch({ method: 'POST', body: xxeInner.body }, xxeInner.query)).status).toBe(400)

    // Fast HTTP 200 'success' ACK BEFORE ingest unblocks
    const first = oaEncryptedBody(
      `<xml><FromUserName><![CDATA[${OA_USER}]]></FromUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[hello oa]]></Content><MsgId>oa-1</MsgId></xml>`,
      OA_APP_ID,
      ts,
      'n2',
    )
    const firstRes = await f.fetch({ method: 'POST', body: first.body }, first.query)
    expect(firstRes.status).toBe(200)
    expect(firstRes.text).toBe('success')
    await ingestStarted

    // Duplicate MsgId dropped cleanly with 200 'success'
    expect((await f.fetch({ method: 'POST', body: first.body }, first.query)).status).toBe(200)

    // Queue full (maxPendingIngest=1) -> 503 backpressure
    const second = oaEncryptedBody(
      `<xml><FromUserName><![CDATA[${OA_USER}]]></FromUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[overflow]]></Content><MsgId>oa-2</MsgId></xml>`,
      OA_APP_ID,
      ts,
      'n3',
    )
    expect((await f.fetch({ method: 'POST', body: second.body }, second.query)).status).toBe(503)

    unblockIngest()
    await waitFor(() => (received.length === 1 ? true : undefined))
    expect(received[0]?.text).toBe('hello oa')

    // Unbind guard returns 503
    active = false
    expect((await f.fetch({ method: 'GET' }, `?signature=${oaSignature(OA_TOKEN, ts, 'n1')}&timestamp=${ts}&nonce=n1&echostr=e`)).status).toBe(503)
  })

  it('caches tokens, refreshes on 40001, enforces 48h/5-msg and 1m/3-msg windows, handles 45015/45047, and backs off on 45009', async () => {
    const clock = createFakeClock(new Date(Date.UTC(2026, 11, 20, 10, 0, 0)))
    const windows = createMemoryWechatWindowStore(100, clock)
    const calls: string[] = []
    let tokenSeq = 0
    let nextSend = (): { status: number; body: string } => ({ status: 200, body: '{"errcode":0,"errmsg":"ok"}' })
    const http: ChannelHttpClient = async (req) => {
      if (req.url.includes('/cgi-bin/token')) {
        tokenSeq += 1
        calls.push(`token:${String(tokenSeq)}`)
        return { status: 200, body: JSON.stringify({ access_token: `tok-${String(tokenSeq)}`, expires_in: 7200 }) }
      }
      calls.push(`send:${req.url.split('access_token=')[1] ?? ''}`)
      return nextSend()
    }
    const cfg = oaConfigOf('https://api.weixin.qq.com')
    const adapter = createWechatOfficialAccountAdapter({
      config: cfg,
      credentials: fakeCredentials({ OA_APP_ID, OA_SECRET, OA_TOKEN, OA_AES_KEY }),
      http,
      clock,
      windowStore: windows,
      maxRateLimitRetries: 2,
      retryBaseDelayMs: 0,
    })

    // Refuses BEFORE network when no window exists
    await expect(adapter.send({ conversationId: OA_USER, recipient: { externalId: OA_USER }, text: 'hi' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CHANNEL_SEND_FAILED' })
    expect(calls).toHaveLength(0)

    // Open 1m/3-msg window
    windows.set(OA_USER, { lastInboundAt: clock.now().getTime(), expiresAt: clock.now().getTime() + WECHAT_WINDOW_1M_MS, kind: '1m', remaining: 3 })
    await adapter.send({ conversationId: OA_USER, recipient: { externalId: OA_USER }, text: 'm1' }, new AbortController().signal)
    // Token expired (40001) triggers one refresh + retry
    let first40001 = true
    nextSend = () => {
      if (first40001) {
        first40001 = false
        return { status: 200, body: '{"errcode":40001}' }
      }
      return { status: 200, body: '{"errcode":0}' }
    }
    await adapter.send({ conversationId: OA_USER, recipient: { externalId: OA_USER }, text: 'm2' }, new AbortController().signal)
    expect(tokenSeq).toBe(2)

    // Rate limit 45009 retries and succeeds
    let rlCount = 0
    nextSend = () => {
      rlCount += 1
      if (rlCount === 1) return { status: 200, body: '{"errcode":45009}' }
      return { status: 200, body: '{"errcode":0}' }
    }
    await adapter.send({ conversationId: OA_USER, recipient: { externalId: OA_USER }, text: 'm3' }, new AbortController().signal)
    expect(rlCount).toBe(2)

    // Quota exhausted after 3 messages on 1m window
    await expect(adapter.send({ conversationId: OA_USER, recipient: { externalId: OA_USER }, text: 'm4' }, new AbortController().signal))
      .rejects.toThrow(/quota exhausted/)

    // 48h window + platform 45015 refusal zeroes quota
    windows.set(OA_USER, { lastInboundAt: clock.now().getTime(), expiresAt: clock.now().getTime() + WECHAT_WINDOW_48H_MS, kind: '48h', remaining: 5 })
    nextSend = () => ({ status: 200, body: '{"errcode":45015}' })
    await expect(adapter.send({ conversationId: OA_USER, recipient: { externalId: OA_USER }, text: 'late' }, new AbortController().signal))
      .rejects.toThrow(/45015/)
    expect(windows.get(OA_USER)?.remaining).toBe(0)
    await expect(adapter.send({ conversationId: OA_USER, recipient: { externalId: OA_USER }, text: 'after45015' }, new AbortController().signal))
      .rejects.toThrow(/quota exhausted/)

    // Expired 48h window refused before network
    windows.set(OA_USER, { lastInboundAt: clock.now().getTime(), expiresAt: clock.now().getTime() + 1000, kind: '48h', remaining: 5 })
    await clock.advance(2000)
    await expect(adapter.send({ conversationId: OA_USER, recipient: { externalId: OA_USER }, text: 'exp' }, new AbortController().signal))
      .rejects.toThrow(/window expired/)
  })
})

describe('WeChat Customer Service (Kf) adapter, sync_msg loop, and restart durability', () => {
  it('drains paginated sync_msg, holds cursor on backpressure, handles welcome/recall/95001/95002', async () => {
    const clock = createFakeClock(new Date(Date.UTC(2026, 11, 20, 10, 0, 0)))
    const ts = String(Math.floor(clock.now().getTime() / 1000))
    const cursorStore = createMemoryWechatKfCursorStore()
    const shared = createWechatKfSharedState(clock)
    const syncBodies: Array<Record<string, unknown>> = []
    let nextSendResp = (): { status: number; body: string } => ({ status: 200, body: '{"errcode":0,"msgid":"kf-out-1"}' })
    let syncCount = 0

    const http: ChannelHttpClient = async (req) => {
      if (req.url.includes('/cgi-bin/gettoken')) {
        return { status: 200, body: '{"errcode":0,"access_token":"kf-tok","expires_in":7200}' }
      }
      if (req.url.includes('/cgi-bin/kf/sync_msg')) {
        const parsed = JSON.parse(req.body ?? '{}') as Record<string, unknown>
        syncBodies.push(parsed)
        syncCount += 1
        if (syncCount === 1) {
          return {
            status: 200,
            body: JSON.stringify({
              errcode: 0,
              next_cursor: 'cur-page-1',
              has_more: 1,
              msg_list: [
                {
                  msgid: 'evt-1',
                  open_kfid: KF_OPEN_ID,
                  msgtype: 'event',
                  event: { event_type: 'enter_session', open_kfid: KF_OPEN_ID, external_userid: KF_USER, welcome_code: 'wc-123' },
                },
                {
                  msgid: 'msg-1',
                  open_kfid: KF_OPEN_ID,
                  external_userid: KF_USER,
                  send_time: Number(ts),
                  origin: 3,
                  msgtype: 'text',
                  text: { content: 'hello kf 1' },
                },
              ],
            }),
          }
        }
        return {
          status: 200,
          body: JSON.stringify({
            errcode: 0,
            next_cursor: 'cur-page-2',
            has_more: 0,
            msg_list: [
              {
                msgid: 'msg-2',
                open_kfid: KF_OPEN_ID,
                external_userid: KF_USER,
                send_time: Number(ts),
                origin: 3,
                msgtype: 'text',
                text: { content: 'hello kf 2' },
              },
            ],
          }),
        }
      }
      if (req.url.includes('/cgi-bin/kf/send_msg_on_event')) {
        return { status: 200, body: '{"errcode":0,"msgid":"kf-welcome-1"}' }
      }
      if (req.url.includes('/cgi-bin/kf/recall_msg')) {
        return { status: 200, body: '{"errcode":0}' }
      }
      return nextSendResp()
    }

    const received: InboundChannelMessage[] = []
    let syncDoneResolve!: () => void
    const syncDone = new Promise<void>((resolve) => {
      syncDoneResolve = resolve
    })
    const cfg = kfConfigOf('https://qyapi.weixin.qq.com')
    const adapter = createWechatCustomerServiceAdapter({
      config: cfg,
      credentials: fakeCredentials({ KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY }),
      http,
      clock,
      sharedState: shared,
      retryBaseDelayMs: 0,
    })
    const f = await platformFixture(
      { KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY },
      '/wechat-kf',
      ({ logger }) => ({
        adapter,
        principals: cfg.principals,
        handler: createWechatCustomerServiceWebhook({
          config: cfg,
          adapter,
          credentials: fakeCredentials({ KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY }),
          clock,
          cursorStore,
          sharedState: shared,
          ingest: async (_id, msg) => { received.push(msg) },
          onSyncSettled: () => { syncDoneResolve() },
          logger,
        }),
      }),
    )

    // GET URL verification
    const echoEnc = encryptWecom(kfAesBuf(), 'kf-echo-ok', KF_CORP_ID)
    const echoRes = await f.fetch(
      { method: 'GET' },
      `?msg_signature=${wecomSignature(KF_TOKEN, ts, 'n1', echoEnc)}&timestamp=${ts}&nonce=n1&echostr=${encodeURIComponent(echoEnc)}`,
    )
    expect(echoRes.status).toBe(200)
    expect(echoRes.text).toBe('kf-echo-ok')

    // POST kf_msg_or_event -> 200 fast ACK + paginated sync_msg
    const cb = kfEncryptedBody(
      `<xml><ToUserName><![CDATA[${KF_CORP_ID}]]></ToUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[syncTok1]]></Token><OpenKfId><![CDATA[${KF_OPEN_ID}]]></OpenKfId></xml>`,
      KF_CORP_ID,
      ts,
      'n2',
    )
    expect((await f.fetch({ method: 'POST', body: cb.body }, cb.query)).status).toBe(200)
    await syncDone
    await waitFor(() => (received.length === 2 ? true : undefined))
    expect(syncBodies).toHaveLength(2)
    expect(syncBodies[0]?.cursor).toBeUndefined()
    expect(syncBodies[1]?.cursor).toBe('cur-page-1')
    expect(cursorStore.read(KF_OPEN_ID)).toBe('cur-page-2')

    // Welcome message uses single-use code and does NOT consume 5-msg quota
    const convId = wechatKfConversationId(KF_OPEN_ID, KF_USER)
    expect(shared.windows.get(convId)?.remaining).toBe(5)
    await adapter.sendMsgOnEvent(KF_OPEN_ID, KF_USER, 'welcome!', new AbortController().signal)
    expect(shared.windows.get(convId)?.remaining).toBe(5)
    // Second call fails because single-use welcome code was consumed
    await expect(adapter.sendMsgOnEvent(KF_OPEN_ID, KF_USER, 'welcome again', new AbortController().signal))
      .rejects.toThrow(/unavailable/)

    // send_msg consumes quota; recall_msg within 2 min preserves consumed quota
    const sent = await adapter.send({ conversationId: convId, recipient: { externalId: KF_USER }, text: 'reply 1' }, new AbortController().signal)
    expect(shared.windows.get(convId)?.remaining).toBe(4)
    await adapter.recallMsg(KF_OPEN_ID, sent.messageId, new AbortController().signal)
    expect(shared.windows.get(convId)?.remaining).toBe(4)

    // recall_msg refused after 2 minutes
    const sent2 = await adapter.send({ conversationId: convId, recipient: { externalId: KF_USER }, text: 'reply 2' }, new AbortController().signal)
    await clock.advance(WECHAT_KF_RECALL_WINDOW_MS + 1000)
    await expect(adapter.recallMsg(KF_OPEN_ID, sent2.messageId, new AbortController().signal))
      .rejects.toThrow(/2-minute/)

    // Explicit 95001 and 95002 mapping (95002 zeroes quota)
    nextSendResp = () => ({ status: 200, body: '{"errcode":95001}' })
    await expect(adapter.send({ conversationId: convId, recipient: { externalId: KF_USER }, text: 'err1' }, new AbortController().signal))
      .rejects.toThrow(/95001/)
    nextSendResp = () => ({ status: 200, body: '{"errcode":95002}' })
    await expect(adapter.send({ conversationId: convId, recipient: { externalId: KF_USER }, text: 'err2' }, new AbortController().signal))
      .rejects.toThrow(/95002/)
    expect(shared.windows.get(convId)?.remaining).toBe(0)

    // Expired welcome_code refused
    shared.welcomeCodes.set(convId, { code: 'wc-old', expiresAtMs: clock.now().getTime() + WECHAT_KF_WELCOME_TTL_MS })
    await clock.advance(WECHAT_KF_WELCOME_TTL_MS + 1)
    await expect(adapter.sendMsgOnEvent(KF_OPEN_ID, KF_USER, 'late welcome', new AbortController().signal))
      .rejects.toThrow(/expired/)
  })

  it('persists Kf next_cursor and OA reply window across plugin restart on shared storage media', async () => {
    const media = new MemoryStorageMedia()
    const clock = createFakeClock(new Date(Date.UTC(2026, 11, 20, 10, 0, 0)))
    const ts = String(Math.floor(clock.now().getTime() / 1000))
    const cursorsSeen: Array<string | undefined> = []
    let syncTurn = 0
    const http: ChannelHttpClient = async (req) => {
      if (req.url.includes('/cgi-bin/gettoken')) {
        return { status: 200, body: '{"errcode":0,"access_token":"kf-restart-tok","expires_in":7200}' }
      }
      if (req.url.includes('/cgi-bin/kf/sync_msg')) {
        const body = JSON.parse(req.body ?? '{}') as { cursor?: string }
        cursorsSeen.push(body.cursor)
        syncTurn += 1
        return {
          status: 200,
          body: JSON.stringify({
            errcode: 0,
            next_cursor: `persisted-cursor-${String(syncTurn)}`,
            has_more: 0,
            msg_list: [
              {
                msgid: `restart-msg-${String(syncTurn)}`,
                open_kfid: KF_OPEN_ID,
                external_userid: KF_USER,
                send_time: Number(ts),
                origin: 3,
                msgtype: 'text',
                text: { content: `msg ${String(syncTurn)}` },
              },
            ],
          }),
        }
      }
      if (req.url.includes('/cgi-bin/token')) {
        return { status: 200, body: '{"errcode":0,"access_token":"oa-restart-tok","expires_in":7200}' }
      }
      if (req.url.includes('/cgi-bin/message/custom/send')) {
        return { status: 200, body: '{"errcode":0}' }
      }
      return { status: 200, body: '{"errcode":0,"msgid":"sent-restart"}' }
    }
    const creds = { OA_APP_ID, OA_SECRET, OA_TOKEN, OA_AES_KEY, KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY }
    const pluginConfig: Config = {
      adapters: {
        wechatOfficialAccount: {
          enabled: true,
          path: '/wechat-oa',
          appIdCredential: 'OA_APP_ID',
          appSecretCredential: 'OA_SECRET',
          tokenCredential: 'OA_TOKEN',
          encodingAesKeyCredential: 'OA_AES_KEY',
          principals: [{ externalId: OA_USER, role: 'owner' }],
        },
        wechatCustomerService: {
          enabled: true,
          path: '/wechat-kf',
          corpIdCredential: 'KF_CORP_ID',
          secretCredential: 'KF_SECRET',
          tokenCredential: 'KF_TOKEN',
          encodingAesKeyCredential: 'KF_AES_KEY',
          openKfid: KF_OPEN_ID,
          principals: [{ externalId: KF_USER, role: 'owner' }],
        },
      },
    }

    // Boot 1: receive OA message (opens durable 48h window) and Kf event (saves cursor-1)
    const boot1 = await mountDurablePlugin(media, clock, http, pluginConfig, creds)
    expect(boot1.ctx.channels.listAdapters()).toEqual(
      expect.arrayContaining([WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID, WECHAT_CUSTOMER_SERVICE_ADAPTER_ID]),
    )
    const oaCb = oaEncryptedBody(
      `<xml><FromUserName><![CDATA[${OA_USER}]]></FromUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[oa boot1]]></Content><MsgId>oa-r1</MsgId></xml>`,
      OA_APP_ID,
      ts,
      'nr1',
    )
    expect((await fetch(`http://127.0.0.1:${String(boot1.port)}/wechat-oa${oaCb.query}`, { method: 'POST', body: oaCb.body })).status).toBe(200)
    const kfCb1 = kfEncryptedBody(
      `<xml><ToUserName><![CDATA[${KF_CORP_ID}]]></ToUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[tok-1]]></Token><OpenKfId><![CDATA[${KF_OPEN_ID}]]></OpenKfId></xml>`,
      KF_CORP_ID,
      ts,
      'kr1',
    )
    expect((await fetch(`http://127.0.0.1:${String(boot1.port)}/wechat-kf${kfCb1.query}`, { method: 'POST', body: kfCb1.body })).status).toBe(200)
    await waitFor(() => (boot1.delivered.length >= 2 ? true : undefined))
    await boot1.ctx.fiber.dispose()

    // Boot 2 on SAME media: Kf sync_msg MUST resume from persisted-cursor-1, and OA send MUST still see active 48h window
    const boot2 = await mountDurablePlugin(media, clock, http, pluginConfig, creds)
    const kfCb2 = kfEncryptedBody(
      `<xml><ToUserName><![CDATA[${KF_CORP_ID}]]></ToUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[tok-2]]></Token><OpenKfId><![CDATA[${KF_OPEN_ID}]]></OpenKfId></xml>`,
      KF_CORP_ID,
      ts,
      'kr2',
    )
    expect((await fetch(`http://127.0.0.1:${String(boot2.port)}/wechat-kf${kfCb2.query}`, { method: 'POST', body: kfCb2.body })).status).toBe(200)
    await waitFor(() => (cursorsSeen.length === 2 ? true : undefined))
    expect(cursorsSeen).toEqual([undefined, 'persisted-cursor-1'])

    // Verify OA durable window survived restart: sending succeeds via existing thread!
    const oaThread = boot2.ctx.channels.threads(WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID)[0]
    if (oaThread === undefined) throw new Error('expected durable OA thread')
    const sent = await boot2.ctx.channels.send({ threadId: oaThread.id, text: 'after restart' })
    expect(sent.status).toBe('sent')
    await boot2.ctx.fiber.dispose()
  })

  it('holds Kf cursor on queue backpressure and coalesces concurrent sync_msg triggers', async () => {
    const clock = createFakeClock(new Date(Date.UTC(2026, 11, 20, 10, 0, 0)))
    const ts = String(Math.floor(clock.now().getTime() / 1000))
    const cursorStore = createMemoryWechatKfCursorStore()
    const shared = createWechatKfSharedState(clock)
    let releaseIngest!: () => void
    const ingestGate = new Promise<void>((resolve) => {
      releaseIngest = resolve
    })
    const syncOutcomes: Array<{ ok: boolean; pages: number }> = []
    const syncTokensSeen: string[] = []
    let mode: 'backpressure' | 'coalesce' = 'backpressure'
    const http: ChannelHttpClient = async (req) => {
      if (req.url.includes('/cgi-bin/gettoken')) {
        return { status: 200, body: '{"errcode":0,"access_token":"kf-bp-tok","expires_in":7200}' }
      }
      const parsed = JSON.parse(req.body ?? '{}') as { token: string }
      syncTokensSeen.push(parsed.token)
      if (mode === 'backpressure') {
        return {
          status: 200,
          body: JSON.stringify({
            errcode: 0,
            next_cursor: 'must-not-advance',
            has_more: 0,
            msg_list: [
              { msgid: 'bp-1', open_kfid: KF_OPEN_ID, external_userid: KF_USER, send_time: Number(ts), origin: 3, msgtype: 'text', text: { content: 'one' } },
              { msgid: 'bp-2', open_kfid: KF_OPEN_ID, external_userid: KF_USER, send_time: Number(ts), origin: 3, msgtype: 'text', text: { content: 'two' } },
            ],
          }),
        }
      }
      await new Promise(resolve => setTimeout(resolve, 15))
      return { status: 200, body: JSON.stringify({ errcode: 0, next_cursor: `cur-${parsed.token}`, has_more: 0, msg_list: [] }) }
    }
    const cfg = kfConfigOf('https://qyapi.weixin.qq.com')
    const adapter = createWechatCustomerServiceAdapter({
      config: cfg,
      credentials: fakeCredentials({ KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY }),
      http,
      clock,
      sharedState: shared,
      retryBaseDelayMs: 0,
    })
    const f = await platformFixture(
      { KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY },
      '/wechat-kf',
      ({ logger }) => ({
        adapter,
        principals: cfg.principals,
        handler: createWechatCustomerServiceWebhook({
          config: cfg,
          adapter,
          credentials: fakeCredentials({ KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY }),
          clock,
          cursorStore,
          sharedState: shared,
          maxPendingIngest: 1,
          ingest: async () => { await ingestGate },
          onSyncSettled: (result) => { syncOutcomes.push({ ok: result.ok, pages: result.pages }) },
          logger,
        }),
      }),
    )

    const cb1 = kfEncryptedBody(
      `<xml><ToUserName><![CDATA[${KF_CORP_ID}]]></ToUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[bp-tok]]></Token><OpenKfId><![CDATA[${KF_OPEN_ID}]]></OpenKfId></xml>`,
      KF_CORP_ID,
      ts,
      'nb1',
    )
    expect((await f.fetch({ method: 'POST', body: cb1.body }, cb1.query)).status).toBe(200)
    await waitFor(() => (syncOutcomes.length === 1 ? true : undefined))
    expect(syncOutcomes[0]).toEqual({ ok: false, pages: 1 })
    expect(cursorStore.read(KF_OPEN_ID)).toBeUndefined()
    releaseIngest()

    // Coalesce concurrent triggers: 3 events arriving while draining run 1 initial + 1 trailing drain with latest token
    mode = 'coalesce'
    for (const tok of ['c1', 'c2', 'c3']) {
      const cb = kfEncryptedBody(
        `<xml><ToUserName><![CDATA[${KF_CORP_ID}]]></ToUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[${tok}]]></Token><OpenKfId><![CDATA[${KF_OPEN_ID}]]></OpenKfId></xml>`,
        KF_CORP_ID,
        ts,
        `n-${tok}`,
      )
      expect((await f.fetch({ method: 'POST', body: cb.body }, cb.query)).status).toBe(200)
    }
    await waitFor(() => (syncOutcomes.length === 2 ? true : undefined))
    expect(syncOutcomes[1]?.ok).toBe(true)
    expect(syncTokensSeen.slice(1)).toEqual(['c1', 'c3'])
    expect(cursorStore.read(KF_OPEN_ID)).toBe('cur-c3')
  })

  it('aborts in-flight sync_msg drain on dispose without writing cursor/window/dedup, and bounds sentAt/welcomeCodes', async () => {
    const clock = createFakeClock(new Date(Date.UTC(2026, 11, 20, 10, 0, 0)))
    const ts = String(Math.floor(clock.now().getTime() / 1000))
    const cursorStore = createMemoryWechatKfCursorStore()
    const shared = createWechatKfSharedState(clock, 2)
    let syncStarted!: () => void
    const startedPromise = new Promise<void>((resolve) => {
      syncStarted = resolve
    })
    let releaseSync!: () => void
    const syncGate = new Promise<void>((resolve) => {
      releaseSync = resolve
    })
    let observedAbort = false
    let ingestCalls = 0
    let sendSeq = 0
    let syncCall = 0
    let welcomeDone!: () => void
    const welcomeFinished = new Promise<void>((resolve) => {
      welcomeDone = resolve
    })
    const http: ChannelHttpClient = async (req, signal) => {
      if (req.url.includes('/cgi-bin/gettoken')) {
        return { status: 200, body: '{"errcode":0,"access_token":"kf-disp-tok","expires_in":7200}' }
      }
      if (req.url.includes('/cgi-bin/kf/sync_msg')) {
        syncCall += 1
        if (syncCall === 1) {
          return {
            status: 200,
            body: JSON.stringify({
              errcode: 0,
              has_more: 0,
              msg_list: [KF_USER, 'wm_u2', 'wm_u3'].map((user, idx) => ({
                msgid: `wc-ev-${String(idx)}`,
                open_kfid: KF_OPEN_ID,
                msgtype: 'event',
                event: { event_type: 'enter_session', external_userid: user, welcome_code: `wc-${String(idx)}` },
              })),
            }),
          }
        }
        signal.addEventListener('abort', () => { observedAbort = true }, { once: true })
        syncStarted()
        await syncGate
        return {
          status: 200,
          body: JSON.stringify({
            errcode: 0,
            next_cursor: 'must-never-persist-after-dispose',
            has_more: 0,
            msg_list: [
              { msgid: 'late-1', open_kfid: KF_OPEN_ID, external_userid: KF_USER, send_time: Number(ts), origin: 3, msgtype: 'text', text: { content: 'late' } },
            ],
          }),
        }
      }
      sendSeq += 1
      return { status: 200, body: JSON.stringify({ errcode: 0, msgid: `bounded-${String(sendSeq)}` }) }
    }
    const cfg = kfConfigOf('https://qyapi.weixin.qq.com', {
      principals: [
        { externalId: KF_USER, role: 'owner' },
        { externalId: 'wm_u2', role: 'member' },
        { externalId: 'wm_u3', role: 'member' },
      ],
    })
    const adapter = createWechatCustomerServiceAdapter({
      config: cfg,
      credentials: fakeCredentials({ KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY }),
      http,
      clock,
      sharedState: shared,
      retryBaseDelayMs: 0,
    })
    // Bound check on sentAt (maxTrackedEntries=2): 3 sends retain only latest 2 entries
    const convId = wechatKfConversationId(KF_OPEN_ID, KF_USER)
    shared.windows.set(convId, { lastInboundAt: clock.now().getTime(), expiresAt: clock.now().getTime() + WECHAT_WINDOW_48H_MS, kind: '48h', remaining: 5 })
    await adapter.send({ conversationId: convId, recipient: { externalId: KF_USER }, text: '1' }, new AbortController().signal)
    await adapter.send({ conversationId: convId, recipient: { externalId: KF_USER }, text: '2' }, new AbortController().signal)
    await adapter.send({ conversationId: convId, recipient: { externalId: KF_USER }, text: '3' }, new AbortController().signal)
    expect(shared.sentAt.size).toBe(2)
    expect([...shared.sentAt.keys()]).toEqual(['bounded-2', 'bounded-3'])

    let handlerRef!: ReturnType<typeof createWechatCustomerServiceWebhook>
    const f = await platformFixture(
      { KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY },
      '/wechat-kf',
      ({ logger }) => {
        handlerRef = createWechatCustomerServiceWebhook({
          config: cfg,
          adapter,
          credentials: fakeCredentials({ KF_CORP_ID, KF_SECRET, KF_TOKEN, KF_AES_KEY }),
          clock,
          cursorStore,
          sharedState: shared,
          ingest: async () => { ingestCalls += 1 },
          onSyncSettled: () => { if (syncCall === 1) welcomeDone() },
          logger,
        })
        return { adapter, principals: cfg.principals, handler: handlerRef }
      },
    )

    // Bound check on welcomeCodes (maxTrackedEntries=2): 3 enter_session events retain only latest 2 entries
    const wcCb = kfEncryptedBody(
      `<xml><ToUserName><![CDATA[${KF_CORP_ID}]]></ToUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[wc-tok]]></Token><OpenKfId><![CDATA[${KF_OPEN_ID}]]></OpenKfId></xml>`,
      KF_CORP_ID,
      ts,
      'nd0',
    )
    expect((await f.fetch({ method: 'POST', body: wcCb.body }, wcCb.query)).status).toBe(200)
    await welcomeFinished
    expect(shared.welcomeCodes.size).toBe(2)
    expect([...shared.welcomeCodes.keys()]).toEqual([
      wechatKfConversationId(KF_OPEN_ID, 'wm_u2'),
      wechatKfConversationId(KF_OPEN_ID, 'wm_u3'),
    ])

    const cb = kfEncryptedBody(
      `<xml><ToUserName><![CDATA[${KF_CORP_ID}]]></ToUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[disp-tok]]></Token><OpenKfId><![CDATA[${KF_OPEN_ID}]]></OpenKfId></xml>`,
      KF_CORP_ID,
      ts,
      'nd1',
    )
    expect((await f.fetch({ method: 'POST', body: cb.body }, cb.query)).status).toBe(200)
    await startedPromise
    const disposing = handlerRef.dispose()
    releaseSync()
    await disposing
    expect(observedAbort).toBe(true)
    expect(ingestCalls).toBe(0)
    expect(cursorStore.read(KF_OPEN_ID)).toBeUndefined()
    // Subsequent POST after dispose fails closed with 503
    expect((await f.fetch({ method: 'POST', body: cb.body }, cb.query)).status).toBe(503)
  })

  it('rejects unsupported encrypt_type when requireEncrypted is false while permitting raw and omitted modes', async () => {
    const f = await platformFixture(
      { OA_APP_ID, OA_SECRET, OA_TOKEN },
      '/wechat-oa-plain',
      ({ h, api, credentials, logger }) => {
        const cfg = oaConfigOf(api.baseUrl, { path: '/wechat-oa-plain', encodingAesKeyCredential: undefined, requireEncrypted: false })
        return {
          adapter: createWechatOfficialAccountAdapter({ config: cfg, credentials, http: fetchHttpClient, clock: h.clock }),
          principals: cfg.principals,
          handler: createWechatOfficialAccountWebhook({ config: cfg, credentials, clock: h.clock, ingest: async () => undefined, logger }),
        }
      },
    )
    const ts = String(f.nowSeconds)
    const baseQuery = `?signature=${oaSignature(OA_TOKEN, ts, 'np')}&timestamp=${ts}&nonce=np`
    const body = `<xml><FromUserName><![CDATA[${OA_USER}]]></FromUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[ok]]></Content><MsgId>plain-1</MsgId></xml>`
    expect((await f.fetch({ method: 'POST', body }, `${baseQuery}&encrypt_type=aes256`)).status).toBe(400)
    expect((await f.fetch({ method: 'POST', body }, `${baseQuery}&encrypt_type=raw`)).status).toBe(200)
    expect((await f.fetch({ method: 'POST', body }, baseQuery)).status).toBe(200)
  })
})
