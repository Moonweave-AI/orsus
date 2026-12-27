/** Real request encoding, challenge verification and signed callbacks with in-memory HTTPS endpoints. */
import { createHmac } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { pushServiceApps } from '../src/apps/push-services.ts'
import { createWebSubGateway } from '../src/apps/websub-gateway.ts'
import { appContext, run } from './support/app-server.ts'

const baseUrl = 'https://127.0.0.1'
const push = pushServiceApps.find(app => app.id === 'web-push')!
const websub = pushServiceApps.find(app => app.id === 'websub')!
const account = {
  appId: 'd3b9ba32-3db9-4af4-b7b7-a1a55e288f55',
  userId: 'f329f91b-9c4d-41bb-b991-40cffb9067ee',
  subscriptionId: '3f565bce-14dd-4f35-a998-9fb58867214b',
  token: 'fixture-key', device: 'laptop',
}
const message = { device: 'laptop', title: 'Launch', text: 'Ready.' }
const user = (type = 'ChromePush', enabled = true) => ({
  identity: { onesignal_id: account.userId },
  subscriptions: [{ id: account.subscriptionId, type, enabled, app_id: account.appId, token: 'private-push-token' }],
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('reports only the bound device and sends an approved browser notification once', async () => {
  const notificationId = 'dcfcc9f8-6a0d-4699-8404-a3ce8476fead'
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.headers).toMatchObject({ authorization: 'Key fixture-key' })
    if (init.method === 'GET') {
      expect(url).toBe(baseUrl + '/apps/' + account.appId + '/users/by/onesignal_id/' + account.userId)
      return Response.json(user())
    }
    expect(url).toBe(baseUrl + '/notifications?c=push')
    expect(init.method).toBe('POST')
    if (typeof init.body !== 'string') throw new Error('Expected a JSON notification body')
    expect(JSON.parse(init.body)).toEqual({
      app_id: account.appId, include_subscription_ids: [account.subscriptionId], isAnyWeb: true,
      headings: { en: message.title }, contents: { en: message.text },
    })
    return Response.json({ id: notificationId })
  })
  vi.stubGlobal('fetch', fetch)
  const context = appContext(push, { baseUrl, values: account })
  expect(await push.check(context)).toEqual({ account: 'laptop' })
  expect((await run(push, 'subscription.status', {}, context)).data).toEqual([{ device: 'laptop', type: 'ChromePush', enabled: true }])
  expect(push.operations.find(item => item.id === 'notifications.send')?.effect).toBe('send')
  expect(await run(push, 'notifications.send', message, context)).toEqual({
    preview: 'Web Push · laptop\nLaunch\n\nReady.', data: { notificationId, accepted: true, device: 'laptop' },
  })
  expect(fetch).toHaveBeenCalledTimes(4)
})

it.each([user('AndroidPush'), user('ChromePush', false), user('Email')])('refuses a disabled or non-browser subscription', async (row) => {
  const fetch = vi.fn(async () => Response.json(row))
  vi.stubGlobal('fetch', fetch)
  const context = appContext(push, { baseUrl, values: account })
  await expect(run(push, 'notifications.send', message, context)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  expect(fetch).toHaveBeenCalledOnce()
})

it('rejects destination changes and treats malformed provider receipts as uncertain', async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => Response.json(init.method === 'GET' ? user() : { id: '' }))
  vi.stubGlobal('fetch', fetch)
  const context = appContext(push, { baseUrl, values: account })
  await expect(run(push, 'notifications.send', { ...message, device: 'other' }, context)).rejects.toThrow()
  await expect(run(push, 'notifications.send', { ...message, included_segments: ['All'] }, context)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
  await expect(run(push, 'notifications.send', message, context)).rejects.toMatchObject({ uncertain: true })
  expect(fetch).toHaveBeenCalledTimes(2)
})

const config = {
  feed: 'news', hub: 'https://hub.example/hub', topic: 'https://news.example/feed.xml',
  callback: baseUrl + '/callback/' + 'a'.repeat(40), token: 'b'.repeat(40), secret: 'c'.repeat(40),
  maxBytes: 1024, verificationMs: 60_000, requestMs: 3000,
}

function subscriber(hubStatus = 202) {
  let state: unknown
  const store = { read: () => state, write: (next: unknown) => { state = structuredClone(next) } }
  const hub = vi.fn(async (_request: Request) => new Response(null, { status: hubStatus }))
  const serve = (request: Request) => createWebSubGateway(config, store)(request)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init)
    return url === config.hub ? hub(request) : serve(request)
  })
  const context = appContext(websub, { baseUrl, values: { feed: config.feed, token: config.token } })
  const change = (mode: string) => run(websub, 'subscription.change', { feed: config.feed, mode }, context)
  const verify = (mode: string, topic = config.topic) => serve(new Request(config.callback + '?' + new URLSearchParams({
    'hub.topic': topic, 'hub.mode': mode, 'hub.challenge': 'one-use', 'hub.lease_seconds': '60',
  }).toString()))
  const deliver = (body: string, signature?: string) => serve(new Request(config.callback, {
    method: 'POST', body, headers: signature === undefined ? {} : { 'x-hub-signature': signature },
  }))
  return { hub, context, change, verify, deliver, serve }
}

it('records a WebSub subscription only after a matching challenge, then reports signed deliveries and cancellation', async () => {
  const { hub, context, change, verify, deliver, serve } = subscriber()
  expect((await serve(new Request(baseUrl + '/status'))).status).toBe(401)
  expect(await websub.check(context)).toEqual({ account: 'news' })
  const poll = websub.events!.poll!
  const initial = await poll(context, undefined)
  expect(initial.events).toEqual([])
  expect((await verify('subscribe')).status).toBe(404)
  expect((await change('subscribe')).preview).toContain('subscribe · news')
  const request = hub.mock.calls[0]![0]
  expect(request.headers.get('authorization')).toBeNull()
  expect(request.headers.get('content-type')).toContain('application/x-www-form-urlencoded')
  expect(Object.fromEntries(new URLSearchParams(await request.text()))).toEqual({
    'hub.mode': 'subscribe', 'hub.callback': config.callback, 'hub.topic': config.topic, 'hub.secret': config.secret,
  })
  await expect(change('unsubscribe')).rejects.toMatchObject({ status: 409 })
  expect((await verify('subscribe', 'https://other.example')).status).toBe(404)
  expect((await verify('unsubscribe')).status).toBe(404)
  expect((await run(websub, 'subscription.status', {}, context)).data).toMatchObject([{ active: false, pending: 'subscribe' }])
  expect(await (await verify('subscribe')).text()).toBe('one-use')
  expect((await verify('subscribe')).status).toBe(404)
  const body = '<feed>private information</feed>'
  const signature = 'sha256=' + createHmac('sha256', config.secret).update(body).digest('hex')
  expect((await deliver(body)).status).toBe(403)
  expect((await deliver(body + '!', signature)).status).toBe(403)
  expect((await deliver('a'.repeat(1025), signature)).status).toBe(413)
  expect((await deliver(body, signature)).status).toBe(204)
  const update = await poll(context, initial.cursor)
  expect(update.events).toMatchObject([{ trigger: 'feed.updated', data: { count: 1, feed: 'news' } }])
  expect(JSON.stringify(update)).not.toContain('private')
  expect((await poll(context, update.cursor)).events).toEqual([])
  const current = await run(websub, 'subscription.status', {}, context)
  expect(current.data).toMatchObject([{ active: true, deliveries: 1, pending: null }])
  for (const hidden of [config.callback, config.secret, config.token, config.topic, body]) {
    expect(JSON.stringify(current)).not.toContain(hidden)
  }
  await change('unsubscribe')
  expect((await verify('unsubscribe')).status).toBe(200)
  expect((await deliver(body, signature)).status).toBe(410)
})

it('disallows expired intent and deliveries after lease expiry', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { change, verify, deliver } = subscriber()
  await change('subscribe')
  vi.setSystemTime(Date.now() + 61_000)
  expect((await verify('subscribe')).status).toBe(404)
  await change('subscribe')
  expect((await verify('subscribe')).status).toBe(200)
  vi.setSystemTime(Date.now() + 61_000)
  expect((await deliver('expired')).status).toBe(410)
})

it('rejects unexpected feed names, cleartext and unconfirmed hub responses', async () => {
  const { context, change, hub, verify } = subscriber(200)
  const cleartext = appContext(websub, { baseUrl: 'http://127.0.0.1', values: { token: config.token, feed: 'news' } })
  await expect(websub.check(cleartext)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
  await expect(run(websub, 'subscription.change', { feed: 'other', mode: 'subscribe' }, context)).rejects.toThrow()
  expect(hub).not.toHaveBeenCalled()
  await expect(change('subscribe')).rejects.toMatchObject({ uncertain: true })
  expect((await verify('subscribe')).status).toBe(404)
})
