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

  it('exercises default dedup/sequence stores, retryable ChannelError recovery, onAsyncSettled isolation, abort backoff, and mid-flight unbind', async () => {
    // 1. Default memory dedup (clock expiry) + onAsyncSettled throwing + CHANNEL_CLOSED retry + queued unbind.
    const admitted: string[] = []
    const settled: Array<{ messageId: string; status: string }> = []
    const gate = Promise.withResolvers<undefined>()
    let active = true
    let closedAttempts = 0
    const f = await platformFixture({ QQ_APP_ID: APP_ID, QQ_APP_SECRET: APP_SECRET }, '/qq', ({ h, api, credentials, logger }) => {
      const config = configOf(api.baseUrl)
      return {
        adapter: createQqAdapter({ config, credentials, http: fetchHttpClient, clock: h.clock }),
        principals: config.principals,
        handler: createQqWebhook({
          config,
          credentials,
          clock: h.clock,
          dedupTtlSeconds: 60,
          isActive: () => active,
          onAsyncSettled: (entry) => {
            settled.push(entry)
            if (entry.messageId === 'msg-throw-cb') throw new Error('observer boom')
          },
          ingest: async (_adapter, message) => {
            if (message.messageId === 'msg-gate') await gate.promise
            if (message.messageId === 'msg-closed' && closedAttempts === 0) {
              closedAttempts += 1
              throw new ChannelError('closed', 'CHANNEL_CLOSED')
            }
            if (message.messageId === 'msg-rejected') {
              throw new ChannelError('bad', 'CHANNEL_MESSAGE_REJECTED')
            }
            admitted.push(message.messageId)
          },
          logger,
        }),
      }
    })

    // Throwing observer does NOT delete dedup or poison subsequent events.
    const throwCbBody = eventBody('msg-throw-cb')
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, throwCbBody), body: throwCbBody })).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'msg-throw-cb') ? true : undefined))
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, throwCbBody), body: throwCbBody })).status).toBe(200)
    const afterThrowBody = eventBody('msg-after-throw')
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, afterThrowBody), body: afterThrowBody })).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'msg-after-throw') ? true : undefined))
    expect(admitted).toEqual(['msg-throw-cb', 'msg-after-throw'])

    // CHANNEL_CLOSED frees dedup for retry; CHANNEL_MESSAGE_REJECTED stays deduped until clock TTL expires.
    const closedBody = eventBody('msg-closed')
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, closedBody), body: closedBody })).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'msg-closed' && s.status === 'error') ? true : undefined))
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, closedBody), body: closedBody })).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'msg-closed' && s.status === 'admitted') ? true : undefined))

    const rejBody = eventBody('msg-rejected')
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, rejBody), body: rejBody })).status).toBe(200)
    await waitFor(() => (settled.some(s => s.messageId === 'msg-rejected') ? true : undefined))
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, rejBody), body: rejBody })).status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(settled.filter(s => s.messageId === 'msg-rejected')).toHaveLength(1)

    // Unbind while queued skips ingest cleanly.
    const gateBody = eventBody('msg-gate')
    const queuedBody = eventBody('msg-queued-unbind')
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, gateBody), body: gateBody })).status).toBe(200)
    expect((await f.fetch({ method: 'POST', headers: signedHeaders(f, queuedBody), body: queuedBody })).status).toBe(200)
    active = false
    gate.resolve(undefined)
    await waitFor(() => (settled.some(s => s.messageId === 'msg-queued-unbind') ? true : undefined))
    expect(admitted).not.toContain('msg-queued-unbind')

    // 1b. Default memory dedup store respects clock-based TTL expiry (no Date.now() mixing).
    let dedupNowMs = f.h.clock.now().getTime()
    const skewedClock = { ...f.h.clock, now: () => new Date(dedupNowMs) }
    let expiryHits = 0
    const expirySettled: string[] = []
    const expiryFixture = await platformFixture({ QQ_APP_ID: APP_ID, QQ_APP_SECRET: APP_SECRET }, '/qq', ({ api, credentials, logger }) => {
      const config = configOf(api.baseUrl)
      return {
        adapter: createQqAdapter({ config, credentials, http: fetchHttpClient, clock: skewedClock }),
        principals: config.principals,
        handler: createQqWebhook({
          config,
          credentials,
          clock: skewedClock,
          dedupTtlSeconds: 60,
          onAsyncSettled: (entry) => { expirySettled.push(entry.messageId) },
          ingest: async () => { expiryHits += 1 },
          logger,
        }),
      }
    })
    const ttlBody = eventBody('msg-ttl')
    const ttlHeaders = (tsSeconds: number) => ({
      'content-type': 'application/json',
      'x-signature-timestamp': String(tsSeconds),
      'x-signature-ed25519': signHex(pair.privateKey, `${String(tsSeconds)}${ttlBody}`),
    })
    expect((await expiryFixture.fetch({ method: 'POST', headers: ttlHeaders(Math.floor(dedupNowMs / 1000)), body: ttlBody })).status).toBe(200)
    await waitFor(() => (expirySettled.length === 1 ? true : undefined))
    // Before TTL expires (30s later): duplicate suppressed.
    dedupNowMs += 30_000
    expect((await expiryFixture.fetch({ method: 'POST', headers: ttlHeaders(Math.floor(dedupNowMs / 1000)), body: ttlBody })).status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(expiryHits).toBe(1)
    // After TTL expires (61s total): same id admitted again.
    dedupNowMs += 31_000
    expect((await expiryFixture.fetch({ method: 'POST', headers: ttlHeaders(Math.floor(dedupNowMs / 1000)), body: ttlBody })).status).toBe(200)
    await waitFor(() => (expirySettled.length === 2 ? true : undefined))
    expect(expiryHits).toBe(2)

    // 2. Default memory sequence store handles negative clock skew; waitWithClock abort fires during non-zero backoff.
    let skewMs = 0
    const seqClock = { ...f.h.clock, now: () => new Date(f.h.clock.now().getTime() + skewMs) }
    const defaultSeqs: number[] = []
    const seqAdapter = createQqAdapter({
      config: configOf(f.api.baseUrl),
      credentials: f.credentials,
      clock: seqClock,
      retryBaseDelayMs: 50,
      http: async (request) => {
        if (request.url.endsWith('/app/getAppAccessToken')) {
          return { status: 200, body: JSON.stringify({ access_token: ACCESS_TOKEN }) }
        }
        defaultSeqs.push((JSON.parse(request.body ?? '{}') as { msg_seq: number }).msg_seq)
        return { status: 200, body: JSON.stringify({ id: 'ok' }) }
      },
    })
    await seqAdapter.send({ conversationId: OWNER, recipient: { externalId: OWNER }, text: 'a', inReplyTo: 's1' }, new AbortController().signal)
    skewMs = -10_000
    await seqAdapter.send({ conversationId: OWNER, recipient: { externalId: OWNER }, text: 'b', inReplyTo: 's1' }, new AbortController().signal)
    expect(defaultSeqs[1]).toBeGreaterThan(defaultSeqs[0] as number)

    const abortController = new AbortController()
    const abortingAdapter = createQqAdapter({
      config: configOf(f.api.baseUrl),
      credentials: f.credentials,
      clock: f.h.clock,
      retryBaseDelayMs: 5_000,
      http: async (request) => {
        if (request.url.endsWith('/app/getAppAccessToken')) {
          return { status: 200, body: JSON.stringify({ access_token: ACCESS_TOKEN }) }
        }
        setTimeout(() => { abortController.abort() }, 10)
        return { status: 429, body: JSON.stringify({ code: 40034100 }) }
      },
    })
    await expect(abortingAdapter.send({
      conversationId: OWNER,
      recipient: { externalId: OWNER },
      text: 'c',
      inReplyTo: 's2',
    }, abortController.signal)).rejects.toMatchObject({ code: 'CHANNEL_SEND_FAILED', message: expect.stringContaining('aborted') as string })

    // Unbind during rate-limit retry stops before the retry HTTP call.
    let sendActive = true
    let retryCalls = 0
    const unbindingAdapter = createQqAdapter({
      config: configOf(f.api.baseUrl),
      credentials: f.credentials,
      clock: f.h.clock,
      retryBaseDelayMs: 0,
      isActive: () => sendActive,
      http: async (request) => {
        if (request.url.endsWith('/app/getAppAccessToken')) {
          return { status: 200, body: JSON.stringify({ access_token: ACCESS_TOKEN }) }
        }
        retryCalls += 1
        sendActive = false
        return { status: 429, body: JSON.stringify({ code: 40034100 }) }
      },
    })
    await expect(unbindingAdapter.send({
      conversationId: OWNER,
      recipient: { externalId: OWNER },
      text: 'd',
      inReplyTo: 's3',
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CHANNEL_CREDENTIAL_UNAVAILABLE' })
    expect(retryCalls).toBe(1)
  })
})
