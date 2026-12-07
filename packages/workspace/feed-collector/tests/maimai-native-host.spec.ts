/** Native phone verification reaches private Host collection and retained search/read without browser-cookie fallbacks. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../src/index.ts'

it('uses verified native grants for six source lanes, subscriptions and retained items, then fences them after logout', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const requests: URL[] = []
  const fetcher = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url)
    expect(url.origin).toBe('https://open.taou.com')
    requests.push(url)
    if (url.pathname.endsWith('/send_reg_login_code_v3')) return Response.json({ result: 'ok', error_code: 0 })
    if (url.pathname.endsWith('/verify_reg_login_code_v3')) {
      const body = init?.body
      if (typeof body !== 'string') throw new Error('Expected the native form body')
      expect(new URLSearchParams(body).get('code')).toBe('123456')
      return Response.json({ result: 'ok', type: '1', info: { token: 'fixture-private-token', user: { mmid: 'fixture-mmid', realname: 'Native owner' } } })
    }
    expect(url.searchParams.get('access_token')).toBe('fixture-private-token')
    expect(url.searchParams.get('u')).toBe('fixture-mmid')
    if (url.pathname.endsWith('/banner_state')) return Response.json({ result: 'ok', data: { sub_state: true } })
    if (url.pathname.includes('/feed/')) return Response.json({ result: 'ok', feeds: [{ id: 12345678,
      efid: 'native_article_12345', style1: { title: 'Native article', copy_text: 'Visible native text', header: { name: 'Author' } } }] })
    return Response.json({ result: 'ok', data: [{ ejid: 'native_job_123456', position: 'Native engineer', company: 'Employer' }] })
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain)
    ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    vi.stubGlobal('fetch', fetcher)
    try { await ctx.plugin(FeedController, FeedController.Config({})) }
    finally { vi.unstubAllGlobals() }
    const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
    const feeds = ctx.extend({ invocation }).feedController
    const social = feeds.catalog().find(value => value.name === '脉脉')!
    const jobs = feeds.catalog().find(value => value.name === '脉脉招聘')!
    const alias = feeds.catalog().find(value => value.name === '脉脉职场动态')!
    expect(social.accountFlows).toEqual(expect.arrayContaining(['F1', 'F2']))
    expect(await feeds.maimaiNativeConnection()).toEqual({ ok: true, value: null })
    for (const source of [social, jobs, alias]) {
      expect(await feeds.read(source.id, 'F1')).toEqual({ status: 'unavailable' })
      expect(await feeds.read(source.id, 'F2')).toEqual({ status: 'unavailable' })
    }
    expect(fetcher).not.toHaveBeenCalled()
    expect(await ctx.feedController.beginMaimaiNative('86', '13800000000')).toEqual({ ok: false, code: 'unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
    const started = await feeds.beginMaimaiNative('86', '13800000000')
    if (!started.ok) throw new Error('Expected an owner OTP attempt')
    expect(started.value.status).toBe('otp-sent')
    expect(JSON.stringify(started)).not.toContain('13800000000')
    expect(await feeds.maimaiNativeConnection()).toEqual({ ok: true, value: null })
    expect(await feeds.finishMaimaiNative(started.value.state, '123456')).toEqual({ ok: true,
      value: { kind: 'connected', connection: { account: 'Native owner' } } })
    expect(await feeds.maimaiNativeConnection()).toEqual({ ok: true, value: { account: 'Native owner' } })
    const refs = []
    for (const source of [social, jobs, alias]) for (const flow of ['F1', 'F2'] as const) {
      const result = await feeds.read(source.id, flow)
      if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected a native retained item')
      refs.push(result.items[0].ref)
      expect(await feeds.readItem(result.items[0].ref)).toMatchObject({ status: 'ok' })
    }
    expect(requests.map(url => url.pathname)).toEqual(expect.arrayContaining([
      '/maimai/feed/v5/focus_feed', '/maimai/feed/v6/follow_feed', '/maimai/job/v3/recommend_list', '/maimai/job/v3/job_sub/job_list',
    ]))
    expect(new Set(refs).size).toBe(6)
    const found = await feeds.search({ source: social.id, mode: 'collected', query: 'native' })
    if (found.status !== 'ok') throw new Error('Expected private retained matches')
    expect(found.items.map(hit => ({ source: hit.source, title: hit.item.title }))).toEqual([
      { source: social.id, title: 'Native article' }, { source: social.id, title: 'Native article' },
    ])
    expect(await ctx.feedController.search({ source: social.id, mode: 'collected', query: 'native' })).toEqual({ status: 'unavailable' })
    await feeds.upsertSubscription({ source: social.id, flow: 'F2', enabled: true })
    await expect.poll(async () => (await feeds.listSubscriptions()).items[0]?.snapshot).toMatchObject({ items: [{ title: 'Native article' }] })
    const reconnect = await feeds.beginMaimaiNative('86', '13800000001', true)
    if (!reconnect.ok) throw new Error('Expected reconnect attempt')
    expect(await feeds.cancelMaimaiNative(reconnect.value.state)).toEqual({ ok: true, value: true })
    expect(await feeds.finishMaimaiNative(reconnect.value.state, '123456')).toEqual({ ok: false, code: 'expired' })
    expect(await feeds.maimaiNativeConnection()).toEqual({ ok: true, value: { account: 'Native owner' } })
    expect(await feeds.disconnectMaimaiNative()).toEqual({ ok: true, value: true })
    expect(await feeds.maimaiNativeConnection()).toEqual({ ok: true, value: null })
    for (const ref of refs) expect(await feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.search({ source: social.id, mode: 'collected', query: 'native' })).toMatchObject({ status: 'ok', items: [] })
    expect((await feeds.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
  } finally { await peer.dispose(); await ctx.fiber.dispose(); vi.unstubAllGlobals() }
})
