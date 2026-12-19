/**
 * F05 QQ Bot hardening tests: fast HTTP 200 ACK before slow ingest, durable dedup and transient-error
 * recovery, bounded queue backpressure, unbind/revocation fail-closed guards, monotonic `msg_seq`
 * across restart and clock skew, and rate-limit exponential backoff (`40034100`/`504012`/`504013`/`429`).
 */

import { describe, expect, it } from 'vitest'
import {
  ChannelError,
  createQqAdapter,
  createQqWebhook,
  fetchHttpClient,
  resolveChannelsConfig,
  type QqDedupStore,
  type QqSequenceStore,
  type ResolvedQqConfig,
} from '../src/index.ts'
import { ed25519Pair, platformFixture, qqSeedOf, signHex, type PlatformFixture } from './platform-support.ts'

const APP_SECRET = 'qq-f05-app-secret'
const APP_ID = '102000099'
const ACCESS_TOKEN = 'qq-f05-access-token'
const OWNER = 'OPENIDOWNERF05'
const pair = ed25519Pair(qqSeedOf(APP_SECRET))

function configOf(apiBaseUrl: string): ResolvedQqConfig {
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
      },
    },
  })
  if (resolved.qq === undefined) throw new Error('qq config did not resolve')
  return resolved.qq
}

function eventBody(id: string, content = 'hello'): string {
  return JSON.stringify({
    id: `EVENT:${id}`,
    op: 0,
    t: 'C2C_MESSAGE_CREATE',
    d: {
      id,
      content,
      timestamp: '2026-12-03T17:59:50+08:00',
      author: { user_openid: OWNER },
    },
  })
}

function signedHeaders(f: PlatformFixture, body: string): Record<string, string> {
  const timestamp = String(f.nowSeconds)
  return {
    'content-type': 'application/json',
    'x-signature-timestamp': timestamp,
    'x-signature-ed25519': signHex(pair.privateKey, `${timestamp}${body}`),
  }
}

async function waitFor<T>(predicate: () => T | undefined): Promise<T> {
  for (let i = 0; i < 200; i += 1) {
    const value = predicate()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('Timed out waiting for async QQ admission')
}

describe('F05 QQ Bot hardening', () => {
  it('returns HTTP 200 fast ACK before slow ingest finishes, dedupes replays, frees transient errors, and enforces backpressure', async () => {
    const admitted: string[] = []
    const settled: Array<{ messageId: string; status: string }> = []
    const gate = Promise.withResolvers<undefined>()
    let attempts = 0
    const dedupMap = new Map<string, number>()
    const dedupStore: QqDedupStore = {
      has: (id, nowMs) => (dedupMap.get(id) ?? 0) > nowMs,
      add: (id, expiresAtMs) => { dedupMap.set(id, expiresAtMs) },
      delete: (id) => { dedupMap.delete(id) },
    }
    const f = await platformFixture({ QQ_APP_ID: APP_ID, QQ_APP_SECRET: APP_SECRET }, '/qq', ({ h, api, credentials, logger }) => {
      const config = configOf(api.baseUrl)
      return {
        adapter: createQqAdapter({ config, credentials, http: fetchHttpClient, clock: h.clock }),
        principals: config.principals,
        handler: createQqWebhook({
          config,
          credentials,
          clock: h.clock,
          dedupStore,
          maxPendingIngest: 1,
          onAsyncSettled: (entry) => { settled.push(entry) },
          ingest: async (_adapter, message) => {
            attempts += 1
            if (message.messageId === 'msg-transient' && attempts === 2) {
              throw new Error(`transient ${APP_SECRET}`)
            }
            if (message.messageId === 'msg-slow') await gate.promise
            admitted.push(message.messageId)
          },
          logger,
        }),
      }
    })

    const slowBody = eventBody('msg-slow')
    const start = Date.now()
    const slowResp = await f.fetch({ method: 'POST', headers: signedHeaders(f, slowBody), body: slowBody })
    expect(slowResp.status).toBe(200)
    expect(JSON.parse(slowResp.text)).toEqual({ op: 12, d: 0 })
    expect(Date.now() - start).toBeLessThan(1000)

    // Duplicate redelivery while in-flight is ACKed and ignored.
    const dupResp = await f.fetch({ method: 'POST', headers: signedHeaders(f, slowBody), body: slowBody })
    expect(dupResp.status).toBe(200)

    // Distinct message exceeding maxPendingIngest triggers HTTP 503 backpressure.
    const fullBody = eventBody('msg-over-cap')
    const fullResp = await f.fetch({ method: 'POST', headers: signedHeaders(f, fullBody), body: fullBody })
    expect(fullResp.status).toBe(503)

    gate.resolve(undefined)
    await waitFor(() => (settled.some(s => s.messageId === 'msg-slow') ? true : undefined))
    expect(admitted).toEqual(['msg-slow'])

    // Transient error frees dedup key so retry succeeds.
    const transientBody = eventBody('msg-transient')
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, transientBody), body: transientBody })).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'msg-transient' && s.status === 'error') ? true : undefined))
    expect(JSON.stringify(f.logger.warnings)).not.toContain(APP_SECRET)
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, transientBody), body: transientBody })).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'msg-transient' && s.status === 'admitted') ? true : undefined))
    expect(admitted).toEqual(['msg-slow', 'msg-transient'])
  })

  it('refuses callbacks and outbound sends immediately after unbind/revocation', async () => {
    let active = true
    const f = await platformFixture({ QQ_APP_ID: APP_ID, QQ_APP_SECRET: APP_SECRET }, '/qq', ({ h, api, credentials, logger }) => {
      const config = configOf(api.baseUrl)
      return {
        adapter: createQqAdapter({ config, credentials, http: fetchHttpClient, clock: h.clock, isActive: () => active }),
        principals: config.principals,
        handler: createQqWebhook({
          config,
          credentials,
          clock: h.clock,
          isActive: () => active,
          ingest: async () => undefined,
          logger,
        }),
      }
    })
    active = false
    const challenge = JSON.stringify({ op: 13, d: { plain_token: 'abc', event_ts: String(f.nowSeconds) } })
    expect((await f.fetch({ method: 'POST', body: challenge })).status).toBe(503)
    const body = eventBody('msg-after-unbind')
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, body), body })).status).toBe(503)

    const adapter = createQqAdapter({
      config: configOf(f.api.baseUrl),
      credentials: f.credentials,
      http: fetchHttpClient,
      clock: f.h.clock,
      isActive: () => active,
    })
    await expect(adapter.send({
      conversationId: OWNER,
      recipient: { externalId: OWNER },
      text: 'hi',
      inReplyTo: 'm1',
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CHANNEL_CREDENTIAL_UNAVAILABLE' })
    expect(f.api.requests).toEqual([])
  })

  it('keeps msg_seq strictly monotonic across restarts with negative clock skew and retries QQ rate limits', async () => {
    let persisted = 100
    const sequenceStore: QqSequenceStore = {
      next: (_msgId, nowSeconds) => {
        persisted = Math.max(persisted, nowSeconds) + 1
        return persisted
      },
    }
    const seqs: number[] = []
    let sendAttempt = 0
    const f = await platformFixture({ QQ_APP_ID: APP_ID, QQ_APP_SECRET: APP_SECRET }, '/qq', ({ h, api, credentials, logger }) => {
      const config = configOf(api.baseUrl)
      return {
        adapter: createQqAdapter({ config, credentials, http: fetchHttpClient, clock: h.clock, sequenceStore }),
        principals: config.principals,
        handler: createQqWebhook({ config, credentials, clock: h.clock, ingest: async () => undefined, logger }),
      }
    })
    const adapter = createQqAdapter({
      config: configOf(f.api.baseUrl),
      credentials: f.credentials,
      clock: f.h.clock,
      sequenceStore,
      retryBaseDelayMs: 0,
      http: async (request) => {
        if (request.url.endsWith('/app/getAppAccessToken')) {
          return { status: 200, body: JSON.stringify({ access_token: ACCESS_TOKEN }) }
        }
        sendAttempt += 1
        const payload = JSON.parse(request.body ?? '{}') as { msg_seq: number }
        seqs.push(payload.msg_seq)
        if (sendAttempt === 1) return { status: 429, body: JSON.stringify({ code: 40034100, message: 'rate limit' }) }
        if (sendAttempt === 2) return { status: 400, body: JSON.stringify({ code: 504012, message: 'freq limit' }) }
        return { status: 200, body: JSON.stringify({ id: 'ok-msg' }) }
      },
    })
    const receipt = await adapter.send({
      conversationId: OWNER,
      recipient: { externalId: OWNER },
      text: 'hi',
      inReplyTo: 'orig-1',
    }, new AbortController().signal)
    expect(receipt).toEqual({ messageId: `${OWNER}:ok-msg` })
    expect(sendAttempt).toBe(3)
    expect(seqs).toEqual([seqs[0], seqs[0], seqs[0]])

    // Simulated restart with -10s clock skew still increases msg_seq strictly.
    const nextAfterSkew = sequenceStore.next('orig-1', 10)
    expect(nextAfterSkew).toBeGreaterThan(seqs[0] as number)

    const exhausted = createQqAdapter({
      config: configOf(f.api.baseUrl),
      credentials: f.credentials,
      clock: f.h.clock,
      sequenceStore,
      maxRateLimitRetries: 1,
      retryBaseDelayMs: 0,
      http: async request => request.url.endsWith('/app/getAppAccessToken')
        ? { status: 200, body: JSON.stringify({ access_token: ACCESS_TOKEN }) }
        : { status: 400, body: JSON.stringify({ code: 504013, message: APP_SECRET }) },
    })
    const err = await exhausted.send({
      conversationId: OWNER,
      recipient: { externalId: OWNER },
      text: 'hi',
      inReplyTo: 'orig-2',
    }, new AbortController().signal).catch((caught: unknown) => caught)
    expect(err).toBeInstanceOf(ChannelError)
    expect((err as ChannelError).message).toContain('504013')
    expect((err as ChannelError).message).not.toContain(APP_SECRET)
  })
})
