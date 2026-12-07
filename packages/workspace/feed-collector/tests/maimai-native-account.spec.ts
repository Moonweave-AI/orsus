import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAccountError } from '../src/account-errors.ts'
import { MaimaiNativeAccount } from '../src/maimai-native-account.ts'
import { maimaiNativeMobile, resolveMaimaiNativeClient, type MaimaiNativeClient } from '../src/maimai-native-protocol.ts'
import { parseMaimaiNativePage } from '../src/maimai-native-collections.ts'

function formBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a text form request body')
  return body
}

function requestAddress(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing provider request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const client: MaimaiNativeClient = { userAgent: 'Cantilune/fixture', channel: 'fixture', system: 'macOS fixture', device: 'Cantilune Desktop',
  network: 'wifi', openType: 'icon', density: 1, screenWidth: 1280, screenHeight: 720, isEmulator: true,
  launchId: '10000000-0000-4000-8000-000000000001', sessionId: '20000000-0000-4000-8000-000000000002',
  launchCount: 1, loginCount: 0, maxResponseBytes: 1_048_576 }

function fixture() {
  const records = new Map<string, CredentialRecord>()
  const store = {
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key))
      if (next) records.set(key, next)
      return records.get(key)
    },
  }
  const requests: { url: URL; init: RequestInit | undefined }[] = []
  const replies: (() => Response | Promise<Response>)[] = []
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(requestAddress(input))
    expect(url.origin).toBe('https://open.taou.com')
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('X-Maimai-Reqid')).toMatch(/^[a-f0-9]{32}$/)
    expect(new Headers(init?.headers).get('user-agent')).toBe('Cantilune/fixture')
    requests.push({ url, init })
    const reply = replies.shift()
    if (!reply) throw new Error('Missing mocked provider response')
    return reply()
  })
  const lifetime = new AbortController()
  const account = () => new MaimaiNativeAccount(store, lifetime.signal, client, 1000, 60_000, fetcher)
  const json = (value: unknown) => replies.push(() => Response.json(value))
  const sent = () => json({ result: 'ok', error_code: 0 })
  const granted = (mmid = 'fixture-owner', token = 'fixture-private-access') => json({ result: 'ok', type: '1',
    info: { token, user: { mmid, id: 42, realname: 'Fixture owner' } } })
  return { records, store, account, requests, replies, json, sent, granted, fetcher, lifetime }
}

afterEach(() => vi.restoreAllMocks())

it('derives Desktop metadata without an Android identity, caller token or user SDK configuration', () => {
  const resolved = resolveMaimaiNativeClient({ width: 1280, height: 720, scaleFactor: 2 }, 1_048_576)
  expect(resolved).toMatchObject({ channel: 'Cantilune', openType: 'icon', isEmulator: true, network: 'unknown', screenWidth: 1280,
    screenHeight: 720, density: 2, maxResponseBytes: 1_048_576 })
  expect(resolved.userAgent).toContain('Cantilune Desktop')
  expect(resolved.device).toContain('Cantilune Desktop')
  expect(resolveMaimaiNativeClient(undefined, 1_048_576)).toMatchObject({ screenWidth: 0, screenHeight: 0 })
  expect(() => resolveMaimaiNativeClient({ width: -1, height: 720, scaleFactor: 2 }, 1_048_576)).toThrow()
})

it('issues a native credential from OTP and uses the same identity and installation in all four native collections', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  expect(attempt.status).toBe('otp-sent')
  expect(JSON.stringify(attempt)).not.toContain('13800000000')
  const send = f.requests[0]!
  expect(send.url.pathname).toBe('/maimai/account/v5/send_reg_login_code_v3')
  expect(send.init?.method).toBe('GET')
  expect(Object.fromEntries(send.url.searchParams)).toMatchObject({ mobile: '+86-13800000000', refresh_captcha: '0', yidun_error_code: '0',
    voice: '0', appid: '3', version: '6.7.66', ver_code: 'android_60766', isEmulator: '1', device: 'Cantilune Desktop', android_id: '' })
  f.granted()
  expect(await account.finish(attempt.state, '123456')).toEqual({ kind: 'connected', connection: { account: 'Fixture owner' } })
  const verify = f.requests[1]!
  expect(verify.url.pathname).toBe('/maimai/account/v5/verify_reg_login_code_v3')
  expect(verify.url.searchParams.get('need_script')).toBe('1')
  expect(verify.url.searchParams.get('udid')).toBe(send.url.searchParams.get('udid'))
  expect(verify.init?.method).toBe('POST')
  expect(Object.fromEntries(new URLSearchParams(formBody(verify.init?.body)))).toEqual({ mobile: '+86-13800000000', code: '123456',
    reg_way: '1', dev_type: '3', info_type: '2', new_fr: '1', stage: 'complete_uinfo', token_type: '0', cnt: '0', launch_cnt: '1' })
  const key = await account.accountKey()
  expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const restarted = f.account()
  expect(await restarted.connection()).toEqual({ account: 'Fixture owner' })
  expect(await restarted.accountKey()).toBe(key)
  const paths = { recommendations: 'feed/v5/focus_feed', following: 'feed/v6/follow_feed',
    'job-recommendations': 'job/v3/recommend_list', 'job-subscriptions': 'job/v3/job_sub/job_list' } as const
  for (const [collection, path] of Object.entries(paths)) {
    f.json({ result: 'ok', feeds: [{ id: 'native-item' }] })
    expect(await restarted.read(collection as keyof typeof paths, { page: '0' }, new AbortController().signal, key!))
      .toMatchObject({ result: 'ok', feeds: [{ id: 'native-item' }] })
    const read = f.requests.at(-1)!.url
    expect(read.pathname).toBe('/maimai/' + path)
    expect(read.searchParams.get('u')).toBe('fixture-owner')
    expect(read.searchParams.get('access_token')).toBe('fixture-private-access')
    expect(read.searchParams.get('udid')).toBe(send.url.searchParams.get('udid'))
  }
  expect(JSON.stringify([...f.records.values()])).toContain('fixture-private-access')
  expect(JSON.stringify(await restarted.connection())).not.toContain('fixture-private-access')
  expect(JSON.stringify([...f.records.values()])).not.toContain('13800000000')
  expect(await restarted.read('following', {}, new AbortController().signal, 'obsolete')).toBeNull()
  expect(f.replies).toHaveLength(0)
})

it('keeps image challenge transaction tokens private and excludes them from OTP verification', async () => {
  const f = fixture()
  const account = f.account()
  f.json({ result: 'ok', captcha: 'provider-image', placeholder: 'Image text', token: 'initial-transaction', retry_token: 'retry-transaction' })
  const challenge = await account.begin('86', '13800000000')
  expect(challenge).toMatchObject({ status: 'challenge', challenge: { kind: 'image', image: 'provider-image' } })
  expect(JSON.stringify(challenge)).not.toContain('transaction')
  await expect(account.finish(challenge.state, '123456')).rejects.toMatchObject({ code: 'invalid-input' })
  f.sent()
  expect((await account.answerChallenge(challenge.state, { kind: 'image', answer: 'abcd' })).status).toBe('otp-sent')
  expect(f.requests[1]!.url.searchParams.get('cptoken')).toBe('retry-transaction')
  expect(f.requests[1]!.url.searchParams.get('cpval')).toBe('abcd')
  f.granted()
  await account.finish(challenge.state, '123456')
  expect(formBody(f.requests[2]!.init?.body)).not.toContain('transaction')
  expect(new URLSearchParams(formBody(f.requests[2]!.init?.body)).has('token')).toBe(false)
})

it('waits for provider Yidun validation and never declares OTP delivery from a challenge', async () => {
  const f = fixture()
  const account = f.account()
  f.json({ result: 'ok', yidun_captcha_id: 'provider-captcha' })
  const challenge = await account.begin('1', '2025550100')
  expect(challenge.status).toBe('challenge')
  await expect(account.answerChallenge(challenge.state, { kind: 'image', answer: 'abcd' })).rejects.toMatchObject({ code: 'invalid-input' })
  expect(f.fetcher).toHaveBeenCalledTimes(1)
  f.sent()
  const result = await account.answerChallenge(challenge.state, { kind: 'yidun', validation: 'provider-widget-result' })
  expect(result.status).toBe('otp-sent')
  expect(f.requests[1]!.url.searchParams.get('yidun_captcha_id')).toBe('provider-captcha')
  expect(f.requests[1]!.url.searchParams.get('yidun_validate')).toBe('provider-widget-result')
  expect(f.records.size).toBe(0)
})

it.each(['0', '2'])('does not save a grant for native login branch %s', async (type) => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  f.json({ result: 'ok', type, info: { token: 'not-a-complete-login' } })
  expect(await account.finish(attempt.state, '123456')).toEqual({ kind: type === '0' ? 'registration-required' : 'verification-required' })
  expect(await account.accountKey()).toBeNull()
  expect(f.records.size).toBe(0)
})

it('uses the native raw current_user fallback and LoginInfo numeric identity when mmid is empty', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  f.json({ result: 'ok', type: '1', info: { token: 'fallback-private-token', user: null, current_user: { mmid: '', id: 42, tid: 'fallback-tid', username: 'Owner 42' } } })
  expect(await account.finish(attempt.state, '123456')).toEqual({ kind: 'connected', connection: { account: 'Owner 42' } })
  f.json({ result: 'ok', feeds: [] })
  await account.read('following', {}, new AbortController().signal)
  expect(f.requests.at(-1)!.url.searchParams.get('u')).toBe('42')
})

it('rejects missing account identity, invalid JSON, provider denial and redirects without storing a provisional token', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  f.json({ result: 'ok', type: '1', info: { token: 'private-but-ownerless' } })
  await expect(account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'protocol' })
  f.replies.push(() => new Response('<html>login</html>'))
  await expect(account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'protocol' })
  f.json({ result: 'error', error_code: 21011, error_msg: 'private provider text' })
  await expect(account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'denied' })
  f.replies.push(() => new Response(null, { status: 302, headers: { location: 'https://foreign.invalid' } }))
  await expect(account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'protocol' })
  expect(f.records.size).toBe(0)
})

it('preserves a connected generation after a rejected replacement and replaces it only on a complete OTP response', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const first = await account.begin('86', '13800000000')
  f.granted()
  await account.finish(first.state, '123456')
  const previous = await account.accountKey()
  await expect(account.begin('86', '13900000000')).rejects.toMatchObject({ code: 'already-connected' })
  f.sent()
  const next = await account.begin('86', '13900000000', true)
  f.replies.push(() => new Response(null, { status: 401 }))
  await expect(account.finish(next.state, '123456')).rejects.toMatchObject({ code: 'reconnect-required' })
  expect(await account.accountKey()).toBe(previous)
  f.granted('different-owner', 'different-private-access')
  await account.finish(next.state, '123456')
  expect(await account.accountKey()).not.toBe(previous)
  expect(JSON.stringify([...f.records.values()])).toContain('different-private-access')
  expect(JSON.stringify([...f.records.values()])).not.toContain('fixture-private-access')
})

it('fences a late OTP reply after disconnection and keeps an unrelated stale attempt from consuming the active one', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  await expect(account.finish('maimai.stale', '123456')).rejects.toMatchObject({ code: 'expired' })
  let resolveReply: (response: Response) => void = () => { throw new Error('reply not requested') }
  let requested: () => void = () => { throw new Error('request not observed') }
  const started = new Promise<void>((resolve) => { requested = resolve })
  f.replies.push(() => { requested(); return new Promise((resolve) => { resolveReply = resolve }) })
  const finishing = account.finish(attempt.state, '123456')
  await started
  expect(await account.disconnect()).toBe(true)
  resolveReply(Response.json({ result: 'ok', type: '1', info: { token: 'late-private-token', user: { mmid: 'late-owner' } } }))
  await expect(finishing).rejects.toBeDefined()
  expect(await account.accountKey()).toBeNull()
  expect(JSON.stringify([...f.records.values()])).not.toContain('late-private-token')
})

it('validates entry inputs and expires attempts before another provider operation', async () => {
  const f = fixture()
  const account = f.account()
  expect(() => maimaiNativeMobile('+86', '13800000000')).toThrow()
  await expect(account.begin('86', 'secret phone')).rejects.toMatchObject({ code: 'invalid-input' })
  expect(f.fetcher).not.toHaveBeenCalled()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  vi.spyOn(Date, 'now').mockReturnValue(new Date(attempt.expiresAt).getTime())
  await expect(account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'expired' })
  expect(f.fetcher).toHaveBeenCalledTimes(1)
})

it('collects exact first pages with POST recommendation flags and stable native article/discussion/posting links', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  f.granted()
  await account.finish(attempt.state, '123456')
  const key = (await account.accountKey())!
  const post = { id: 12345678, efid: 'native_article_12345', style1: { title: 'Native article', copy_text: 'Visible article text', header: { name: 'Author' } } }
  const gossip = { id: 23456789, egid: '0123456789abcdef0123456789abcdef', copy_text: 'Native discussion', author_info: { name: 'Anonymous' } }
  f.json({ result: 'ok', feeds: [post, gossip, post], remain: 1, page: 1 })
  const recommended = await account.collect('recommendations', new AbortController().signal, key, 2)
  expect(recommended).toMatchObject([{ id: '12345678', title: 'Native article', content: { format: 'text', truncated: true } },
    { id: 'gossip:23456789', title: 'Native discussion' }])
  expect(recommended?.[0]?.url).toBe('https://maimai.cn/article/detail?fid=12345678&efid=native_article_12345')
  const recoRequest = f.requests.at(-1)!
  expect(recoRequest.init?.method).toBe('POST')
  expect(new URLSearchParams(formBody(recoRequest.init?.body)).get('expose_infos')).toBe('{}')
  expect(Object.fromEntries(recoRequest.url.searchParams)).toMatchObject({ page: '0', count: '2', page_version: '15', content_merged: '1' })
  f.json({ result: 'ok', feeds: [gossip] })
  expect(await account.collect('following', new AbortController().signal, key, 2)).toMatchObject([{ id: 'gossip:23456789' }])
  expect(Object.fromEntries(f.requests.at(-1)!.url.searchParams)).toMatchObject({ page: '0', page_version: '10' })
  expect(f.requests.at(-1)!.init?.method).toBe('GET')
  const job = { ejid: 'native_job_123456', position: 'Native engineer', company: 'Publisher employer', salary_info: '20-30K', province: '北京' }
  f.json({ result: 'ok', data: [job] })
  const jobs = await account.collect('job-recommendations', new AbortController().signal, key, 2)
  expect(jobs).toMatchObject([{ id: 'native_job_123456', title: 'Native engineer', url: 'https://maimai.cn/jobs/job_detail?ejid=native_job_123456' }])
  f.json({ result: 'ok', data: { sub_state: 1 } })
  f.json({ result: 'ok', data: [job] })
  f.json({ result: 'ok', data: { sub_state: 1 } })
  expect(await account.collect('job-subscriptions', new AbortController().signal, key, 2)).toEqual(jobs)
  expect(Object.fromEntries(f.requests.at(-2)!.url.searchParams)).toMatchObject({ type: '1', page_size: '2' })
  expect(f.requests.at(-2)!.init?.method).toBe('GET')
  expect(f.requests.at(-1)!.url.pathname).toBe('/maimai/job/v3/job_sub/banner_state')
})

it('rejects empty pages, roster substitution, wrong collection fields and unusable native identities', () => {
  for (const value of [{ result: 'ok', feeds: [] }, { result: 'ok', data: [{ mmid: 'followed-user' }] },
    { result: 'error', feeds: [] }, { result: 'ok', feeds: [{ id: 123, efid: 'valid_article_id', style1: {} }] }]) {
    expect(() => parseMaimaiNativePage('following', value, 20)).toThrow()
  }
  expect(() => parseMaimaiNativePage('job-subscriptions', { result: 'ok', data: [{ ejid: '../../foreign', position: 'wrong' }] }, 20)).toThrow()
  expect(() => parseMaimaiNativePage('job-recommendations', { result: 'ok', data: [{ ejid: 'native_job_123456', position: '  ' }] }, 20)).toThrow()
})

it('refreshes expired provider image challenges without claiming delivery from the refresh response', async () => {
  const f = fixture()
  const account = f.account()
  f.json({ result: 'error', error_code: 30029 })
  f.json({ result: 'ok', captcha: 'refreshed-image', retry_token: 'fresh-transaction' })
  expect(await account.begin('86', '13800000000')).toMatchObject({ status: 'challenge', challenge: { kind: 'image', image: 'refreshed-image' } })
  expect(f.requests[1]!.url.searchParams.get('refresh_captcha')).toBe('1')
  const empty = fixture()
  empty.json({ result: 'error', error_code: 30029 })
  empty.sent()
  await expect(empty.account().begin('86', '13800000000')).rejects.toMatchObject({ code: 'protocol' })
})

it('cancels the exact pending attempt while preserving the connected account', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const first = await account.begin('86', '13800000000')
  f.granted()
  await account.finish(first.state, '123456')
  const original = await account.accountKey()
  f.sent()
  const replacing = await account.begin('86', '13900000000', true)
  expect(account.cancelAttempt(first.state)).toBe(false)
  expect(account.cancelAttempt(replacing.state)).toBe(true)
  await expect(account.finish(replacing.state, '123456')).rejects.toMatchObject({ code: 'expired' })
  expect(await account.accountKey()).toBe(original)
  expect(await account.connection()).toEqual({ account: 'Fixture owner' })
})

it('settles a committed replacement as connected when lifetime cancellation arrives before the store reply', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const first = await account.begin('86', '13800000000')
  f.granted()
  await account.finish(first.state, '123456')
  const original = await account.accountKey()
  f.sent()
  const second = await account.begin('86', '13900000000', true)
  f.granted('second-owner', 'second-private-token')
  const committed = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const originalModify = f.store.modifyRecord
  vi.spyOn(f.store, 'modifyRecord').mockImplementation(async (key, update) => {
    const saved = await originalModify(key, update)
    committed.resolve(undefined)
    await release.promise
    return saved
  })
  const finishing = account.finish(second.state, '123456')
  await committed.promise
  expect(account.cancelAttempt(second.state)).toBe(false)
  f.lifetime.abort()
  release.resolve(undefined)
  expect(await finishing).toEqual({ kind: 'connected', connection: { account: 'Fixture owner' } })
  expect(await account.accountKey()).toBeNull()
  expect(await account.connection()).toBeUndefined()
  const restarted = new MaimaiNativeAccount(f.store, new AbortController().signal, client, 1000, 60_000, f.fetcher)
  const current = await restarted.accountKey()
  expect(current).not.toBeNull()
  expect(current).not.toBe(original)
  expect(JSON.stringify([...f.records.values()])).toContain('second-private-token')
})

it('does not return native data that settles after disconnection', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  f.granted()
  await account.finish(attempt.state, '123456')
  const key = (await account.accountKey())!
  const requested = Promise.withResolvers<undefined>()
  const response = Promise.withResolvers<Response>()
  f.replies.push(() => { requested.resolve(undefined); return response.promise })
  const reading = account.read('following', {}, new AbortController().signal, key)
  await requested.promise
  await account.disconnect()
  response.resolve(Response.json({ result: 'ok', feeds: [{ id: 'private-late-item' }] }))
  expect(await reading).toBeNull()
})

it('does not accept recommendation fallback when the subscription state is missing, inactive or changes during collection', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  f.granted()
  await account.finish(attempt.state, '123456')
  const key = (await account.accountKey())!
  for (const sub_state of [undefined, 0, false, '0', 'unfamiliar']) {
    f.json({ result: 'ok', data: { sub_state } })
    await expect(account.collect('job-subscriptions', new AbortController().signal, key, 20)).rejects.toMatchObject({ code: 'unavailable' })
    expect(f.requests.at(-1)!.url.pathname).toBe('/maimai/job/v3/job_sub/banner_state')
  }
  f.json({ result: 'ok', data: { sub_state: true } })
  f.json({ result: 'ok', data: [{ ejid: 'native_job_123456', position: 'A job' }] })
  f.json({ result: 'ok', data: { sub_state: false } })
  await expect(account.collect('job-subscriptions', new AbortController().signal, key, 20)).rejects.toMatchObject({ code: 'unavailable' })
})

it('refuses to construct an account with a non-positive request or attempt bound', () => {
  const f = fixture()
  for (const [request, attempt] of [[0, 60_000], [1000, 0], [1.5, 60_000], [1000, Number.NaN]] as const) {
    expect(() => new MaimaiNativeAccount(f.store, f.lifetime.signal, client, request, attempt, f.fetcher)).toThrow(FeedAccountError)
  }
})

it('rejects a second begin, finish or disconnect while one is already running', async () => {
  const f = fixture()
  const account = f.account()
  let release: () => void = () => {}
  f.replies.push(() => new Promise<Response>((resolve) => { release = () => { resolve(Response.json({ result: 'ok', error_code: 0 })) } }))
  const first = account.begin('86', '13800000000')
  await vi.waitFor(() => { expect(f.fetcher).toHaveBeenCalledTimes(1) })
  await expect(account.begin('86', '13900000000')).rejects.toMatchObject({ code: 'busy' })
  release()
  const attempt = await first
  let verify: () => void = () => {}
  f.replies.push(() => new Promise<Response>((resolve) => {
    verify = () => { resolve(Response.json({ result: 'ok', type: '1', info: { token: 't', user: { mmid: 'm', id: 1, realname: 'Owner' } } })) }
  }))
  const finishing = account.finish(attempt.state, '123456')
  await vi.waitFor(() => { expect(f.fetcher).toHaveBeenCalledTimes(2) })
  await expect(account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'busy' })
  await expect(account.answerChallenge(attempt.state, { kind: 'yidun', validation: 'v' })).rejects.toMatchObject({ code: 'busy' })
  verify()
  await finishing
  const disconnecting = account.disconnect()
  await expect(account.disconnect()).rejects.toMatchObject({ code: 'busy' })
  await expect(disconnecting).resolves.toBe(true)
})

it('rejects a challenge answer for an attempt that is not waiting on a challenge', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  await expect(account.answerChallenge(attempt.state, { kind: 'yidun', validation: 'v' })).rejects.toMatchObject({ code: 'invalid-input' })
  expect(f.fetcher).toHaveBeenCalledTimes(1)
})

it('settles a replacement as expired when the stored grant is gone after the write', async () => {
  const f = fixture()
  const store = { readRecord: f.store.readRecord,
    modifyRecord: async (...args: Parameters<typeof f.store.modifyRecord>) => {
      const saved = await f.store.modifyRecord(...args)
      f.records.clear()
      return saved
    } }
  const account = new MaimaiNativeAccount(store, f.lifetime.signal, client, 1000, 60_000, f.fetcher)
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  f.granted()
  await expect(account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'expired' })
  expect(await account.connection()).toBeUndefined()
})

it('drops a read whose grant generation changed while the request was in flight', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  f.granted()
  await account.finish(attempt.state, '123456')
  const key = (await account.accountKey())!
  f.replies.push(() => {
    f.records.clear()
    return Response.json({ result: 'ok', feeds: [] })
  })
  expect(await account.read('following', {}, new AbortController().signal, key)).toBeNull()
})

it('reports a failing subscription lookup while the account stays connected', async () => {
  const f = fixture()
  const account = f.account()
  f.sent()
  const attempt = await account.begin('86', '13800000000')
  f.granted()
  await account.finish(attempt.state, '123456')
  const key = (await account.accountKey())!
  f.json({ result: 'ok', data: [{ ejid: 'native_job_123456', position: 'A job' }] })
  f.json({ result: 'error', error_code: 1 })
  await expect(account.collect('job-subscriptions', new AbortController().signal, key, 20)).rejects.toBeInstanceOf(FeedAccountError)
})
