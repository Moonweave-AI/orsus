import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type CredentialProvider from '@moonweaveai/cantilune-credentials'
import { TriggerEventId, type AdmissionDecision, type DutyService, type TriggerEvent } from '@moonweaveai/cantilune-experimental-duty'
import WebServer from '@moonweaveai/cantilune-host-webserver'
import ApprovalService from '@moonweaveai/cantilune-user-approval'
import { afterEach, describe, expect, it } from 'vitest'
import * as ChannelsModule from '../src/index.ts'
import { channelThreadIdOf, checkWecomReadiness, resolveChannelsConfig } from '../src/index.ts'
import { encodingAesKeyOf, encryptWecom, wecomSignature } from './platform-support.ts'
import { envelopeOf, fakeCredentials, fakePlatformApi, type FakePlatformApi } from './support.ts'

const TOKEN = 'liveFlowToken9'
const AES_KEY = encodingAesKeyOf('wecom-live-flow')
const CORP_ID = 'ww-live-flow-corp'
const SECRET = 'live-flow-app-secret'
const values = { WECOM_CORP_ID: CORP_ID, WECOM_AGENT_ID: '1000009', WECOM_SECRET: SECRET, WECOM_TOKEN: TOKEN, WECOM_AES_KEY: AES_KEY }

let context: Context | undefined
let api: FakePlatformApi | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await api?.close()
  api = undefined
})

describe('WeCom live flow against a local WeCom server', () => {
  it('verifies the URL, admits an encrypted member message, and replies through the app message API', { timeout: 60_000 }, async () => {
    api = await fakePlatformApi()
    api.replies.set('/cgi-bin/gettoken', { status: 200, body: JSON.stringify({ errcode: 0, access_token: 'live-flow-access-token', expires_in: 7200 }) })
    api.replies.set('/cgi-bin/message/send', { status: 200, body: JSON.stringify({ errcode: 0, msgid: 'live-1' }) })
    const delivered: TriggerEvent[] = []
    const ctx = new Context()
    context = ctx
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(ApprovalService)
    const credentials = fakeCredentials(values)
    ctx.provide('credentials', { resolve: credentials.resolve } as Partial<CredentialProvider> as CredentialProvider)
    const duties: Partial<DutyService> = {
      deliver: async (event): Promise<AdmissionDecision> => {
        delivered.push(event)
        return { decision: 'dropped', eventId: TriggerEventId(event.id), reason: 'no-route' }
      },
    }
    ctx.provide('duties', duties as DutyService)
    const config = {
      adapters: {
        wecomWechat: {
          enabled: true,
          path: '/channels/wecom',
          corpIdCredential: 'WECOM_CORP_ID',
          agentIdCredential: 'WECOM_AGENT_ID',
          secretCredential: 'WECOM_SECRET',
          tokenCredential: 'WECOM_TOKEN',
          encodingAesKeyCredential: 'WECOM_AES_KEY',
          apiBaseUrl: api.baseUrl,
          principals: [{ externalId: 'boss', role: 'owner' as const }],
        },
      },
    }
    const readiness = resolveChannelsConfig(config).wecomWechat
    if (readiness === undefined) throw new Error('config did not resolve')
    expect(await checkWecomReadiness(readiness, credentials)).toEqual({ ready: true, missing: [], invalid: [] })
    await ctx.plugin(ChannelsModule, config)
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    const port = ctx.webServer.port
    const base = `http://127.0.0.1:${String(port)}/channels/wecom`
    const now = String(Math.floor(Date.now() / 1000))
    const nonce = 'live-nonce'

    const echoCipher = encryptWecom(AES_KEY, 'echo-live', CORP_ID)
    const echo = await fetch(`${base}?msg_signature=${wecomSignature(TOKEN, now, nonce, echoCipher)}&timestamp=${now}&nonce=${nonce}&echostr=${encodeURIComponent(echoCipher)}`)
    expect(await echo.text()).toBe('echo-live')

    const xml = `<xml><ToUserName><![CDATA[${CORP_ID}]]></ToUserName><FromUserName><![CDATA[boss]]></FromUserName><CreateTime>${now}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[status please]]></Content><MsgId>9001</MsgId><AgentID>1000009</AgentID></xml>`
    const cipher = encryptWecom(AES_KEY, xml, CORP_ID)
    const url = `${base}?msg_signature=${wecomSignature(TOKEN, now, nonce, cipher)}&timestamp=${now}&nonce=${nonce}`
    const body = `<xml><Encrypt><![CDATA[${cipher}]]></Encrypt></xml>`
    const forged = await fetch(`${base}?msg_signature=${'0'.repeat(40)}&timestamp=${now}&nonce=${nonce}`, { method: 'POST', body })
    expect(forged.status).toBe(401)
    expect((await fetch(url, { method: 'POST', body })).status).toBe(200)
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.trust).toBe('untrusted')
    expect(envelopeOf(delivered[0] as TriggerEvent).data).toMatchObject({ principal: 'owner', text: 'status please' })

    const result = await ctx.channels.send({ threadId: channelThreadIdOf('wecom-wechat', 'boss'), text: 'All good.' })
    expect(result).toEqual({ status: 'sent', route: 'routine', messageId: 'boss:live-1' })
    expect(api.requests.map(request => request.url.split('?')[0])).toEqual(['/cgi-bin/gettoken', '/cgi-bin/message/send'])
    expect(JSON.parse(api.requests[1]?.body ?? '{}')).toMatchObject({ touser: 'boss', agentid: 1_000_009, text: { content: 'All good.' } })
  })
})

describe('WeCom readiness check', () => {
  const resolved = resolveChannelsConfig({
    adapters: {
      wecomWechat: {
        enabled: true,
        path: '/w',
        corpIdCredential: 'WECOM_CORP_ID',
        agentIdCredential: 'WECOM_AGENT_ID',
        secretCredential: 'WECOM_SECRET',
        tokenCredential: 'WECOM_TOKEN',
        encodingAesKeyCredential: 'WECOM_AES_KEY',
      },
    },
  }).wecomWechat
  if (resolved === undefined) throw new Error('config did not resolve')

  it('is ready when every credential is well formed', async () => {
    expect(await checkWecomReadiness(resolved, fakeCredentials(values))).toEqual({ ready: true, missing: [], invalid: [] })
  })

  it('reports missing names and malformed values by name only', async () => {
    const result = await checkWecomReadiness(resolved, fakeCredentials({
      WECOM_AGENT_ID: 'ag-x9',
      WECOM_SECRET: 'has space',
      WECOM_TOKEN: 'x',
      WECOM_AES_KEY: 'short-secret-key-value',
    }))
    expect(result.ready).toBe(false)
    expect(result.missing).toEqual(['WECOM_CORP_ID'])
    expect(result.invalid.map(problem => problem.name)).toEqual(['WECOM_AGENT_ID', 'WECOM_SECRET', 'WECOM_TOKEN', 'WECOM_AES_KEY'])
    const text = JSON.stringify(result)
    for (const secret of ['has space', 'short-secret-key-value', 'ag-x9']) expect(text).not.toContain(secret)
  })

  it('rejects a 43-character key that is not base64', async () => {
    const result = await checkWecomReadiness(resolved, fakeCredentials({ ...values, WECOM_AES_KEY: '!'.repeat(43) }))
    expect(result.invalid.map(problem => problem.name)).toEqual(['WECOM_AES_KEY'])
  })
})
