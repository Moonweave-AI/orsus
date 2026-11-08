import { createHash, webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { feedPageFixture } from '../feed-page-fixture.ts'
import type { IPage } from '@jackwener/opencli/types'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feeds } from '../../src/feed-sources/wave2/b15.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function page(methods: { evaluate?: unknown }): IPage {
  return feedPageFixture({ goto: async () => {}, evaluate: async () => '', fetchJson: async () => ({}), ...methods })
}

const source = (name: string) => {
  const found = feeds.find(entry => entry.sourceName === name)
  if (!found) throw new Error(`Missing ${name}`)
  return found
}

const local = (name: string, flow: 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6') => {
  const command = source(name).commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing ${name} ${flow}`)
  return command
}

describe('wave 2 group b15 desktop readers', () => {
  it('reads exact Proton senders and native starred mail from the signed-in window', async () => {
    const sender = 'publisher@example.com'
    const exact = local('Proton Mail', 'F5')
    const following = local('Proton Mail', 'F2')
    const starred = local('Proton Mail', 'F6')
    const payload = { localID: '0', messages: [
      { id: 'msg-1', subject: ' 选定发件人 ', time: 1_700_000_000, sender },
      { id: 'msg-2', subject: 'Other sender', sender: 'other-publisher@example.com' },
      { id: '', subject: 'blank' },
    ] }
    const publishedAt = new Date(1_700_000_000 * 1000).toISOString()
    const evaluate = async (code: unknown) => {
      expect(code).toContain('url.searchParams.set("From", "publisher@example.com")')
      return payload
    }
    for (const selected of [exact, following]) {
      expect(await selected.read({ page: page({ evaluate }), args: { sender }, fetch })).toEqual([
        { id: 'msg-1', title: '选定发件人', url: 'https://mail.proton.me/u/0/inbox/msg-1', publishedAt, summary: `Proton Mail · ${sender}` },
      ])
    }
    const native = source('Proton Mail').search?.command
    if (!native || native.driver !== 'local') throw new Error('Missing Proton search')
    const hits = await native.read({ page: page({ evaluate: async (code: unknown) => {
      expect(code).toContain('url.searchParams.set("Keyword", "selected report")')
      return payload
    } }), args: { query: 'selected report' }, fetch })
    expect(hits).toHaveLength(2)
    expect(await starred.read({ page: page({ evaluate: async () => ({ ...payload, messages: [payload.messages[0]] }) }), args: {},
      fetch })).toEqual([
      { id: 'msg-1', title: '选定发件人', url: 'https://mail.proton.me/u/0/starred/msg-1', publishedAt, summary: `Proton Mail · ${sender}` },
    ])
    await expect(exact.read({ page: null, args: { sender }, fetch })).rejects.toThrow('Proton Mail requires a signed-in page')
    await expect(starred.read({ page: page({ evaluate: async () => ({ failure: 'auth' }) }), args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(exact.read({ page: page({ evaluate: async () => ({ failure: 'http', status: 500 }) }), args: { sender }, fetch })).rejects.toThrow('Proton Mail returned HTTP 500')
    await expect(starred.read({ page: page({ evaluate: async () => ({ failure: 'client' }) }), args: {}, fetch })).rejects.toThrow('Invalid Proton Mail messages')
    await expect(exact.read({ page: page({ evaluate: async () => ({ localID: '0' }) }), args: { sender }, fetch })).rejects.toThrow('Invalid Proton Mail messages')
  })

  it('uses the loaded Proton account slot and verifies it with the current user endpoint before retaining mail', async () => {
    const proton = source('Proton Mail')
    const actor = proton.commands.F2?.authPage
    if (!actor) throw new Error('Missing Proton account check')
    for (const command of [proton.commands.F5, proton.commands.F6, proton.search?.command]) {
      expect(command?.authPage).toBe(actor)
    }
    const location = new URL('https://mail.proton.me/u/4/inbox')
    const script = 'https://mail.proton.me/assets/static/index.fixture.js'
    const uid = 'private-fixture-session-uid'
    const userId = 'owner-fixture-user-id'
    let stored: { UID: string; UserID: string } | undefined = { UID: uid, UserID: userId }
    const getItem = vi.fn((key: string) => key === 'ps-4' && stored ? JSON.stringify(stored) : null)
    const transport = vi.fn<typeof fetch>(async () => { throw new Error('Unexpected Proton request') })
    const context = () => page({ evaluate: async (program: string): Promise<unknown> => runInNewContext(program, {
      location, document: { scripts: [{ src: 'https://other.example/assets/static/index.bad.js' }, { src: script }] },
      localStorage: { getItem }, URL, fetch: transport, AbortSignal, TextDecoder, TextEncoder, crypto: webcrypto,
    }) })
    const asset = () => new Response('APP_NAME:"proton-mail",APP_VERSION:"6.0.99"')
    const currentUser = (id: string) => Response.json({ Code: 1000, User: { ID: id, Name: 'Private name' } })
    transport.mockResolvedValueOnce(asset()).mockResolvedValueOnce(currentUser(userId))
    const digest = createHash('sha256').update(JSON.stringify(['4', userId])).digest('hex')
    await expect(actor.verifyActor(context())).resolves.toBe(digest)
    expect(getItem).toHaveBeenCalledWith('ps-4')
    expect(transport.mock.calls.map(([url]) => url)).toEqual([script, 'https://mail.proton.me/api/core/v4/users'])
    expect(transport.mock.calls[1]?.[1]).toMatchObject({ credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { accept: 'application/vnd.protonmail.v1+json', 'x-pm-uid': uid, 'x-pm-appversion': 'web-mail@6.0.99' } })

    transport.mockResolvedValueOnce(asset()).mockResolvedValueOnce(currentUser('other-owner'))
    await expect(actor.verifyActor(context())).resolves.toBeNull()
    transport.mockResolvedValueOnce(asset()).mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(actor.verifyActor(context())).resolves.toBeNull()
    transport.mockResolvedValueOnce(asset()).mockResolvedValueOnce(new Response(null, { status: 403 }))
    await expect(actor.verifyActor(context())).rejects.toThrow('account verification unavailable')
    transport.mockResolvedValueOnce(asset()).mockImplementationOnce(async () => {
      stored = { UID: 'new-session', UserID: 'other-owner' }
      return currentUser(userId)
    })
    await expect(actor.verifyActor(context())).resolves.toBeNull()
    transport.mockClear()
    stored = undefined
    await expect(actor.verifyActor(context())).resolves.toBeNull()
    expect(transport).not.toHaveBeenCalled()
  })

  it('reads Zhaopin discovery, salary rank, newest jobs, and one company', async () => {
    const html = `<script>__INITIAL_STATE__=${JSON.stringify({ positionList: [
      { number: 'CC1J2', name: ' 商务经理 ', positionURL: 'https://www.zhaopin.com/jobdetail/CC1J2.htm', publishTime: '2026-11-04 19:34:37' },
      { number: 'CC3', name: '无链接' },
      { number: 'bad', name: '坏编号', positionURL: 'https://www.zhaopin.com/jobdetail/bad.htm' },
      { name: '缺编号' },
      'row',
    ] })};</script>`
    const fetch = async () => new Response(html, { status: 200 })
    expect(await local('智联招聘', 'F1').read({ page: null, args: {}, fetch })).toEqual([
      { id: 'CC1J2', title: '商务经理', url: 'https://www.zhaopin.com/jobdetail/CC1J2.htm', publishedAt: '2026-11-04 19:34:37' },
    ])
    expect(await local('智联招聘', 'F4').read({ page: null, args: {}, fetch })).toEqual([
      { id: 'CC1J2', title: '商务经理', url: 'https://www.zhaopin.com/jobdetail/CC1J2.htm', publishedAt: '2026-11-04 19:34:37' },
    ])
    await expect(local('智联招聘', 'F5').read({ page: null, args: {}, fetch: async () => new Response('<html></html>', { status: 200 }) })).rejects.toThrow('Invalid Zhaopin jobs')
    await expect(local('智联招聘', 'F1').read({ page: null, args: {}, fetch: async () => new Response('', { status: 403 }) })).rejects.toThrow('Zhaopin jobs returned HTTP 403')
    const company = local('智联招聘', 'F2')
    const companyHtml = '<a href="https://www.zhaopin.com/jobdetail/CC9J8.htm" class="hot-job__title"> 城市经理 </a><a href="https://www.zhaopin.com/jobdetail/CC9J8.htm" class="hot-job__title">   </a>'
    expect(await company.read({ page: null, args: { company: 'CZ639587180' }, fetch: async () => new Response(companyHtml, { status: 200 }) })).toEqual([
      { id: 'CC9J8', title: '城市经理', url: 'https://www.zhaopin.com/jobdetail/CC9J8.htm' },
    ])
    await expect(company.read({ page: null, args: { company: 'nope' }, fetch })).rejects.toThrow('Invalid Zhaopin company')
    await expect(company.read({ page: null, args: { company: 'CZ639587180' }, fetch: async () => new Response('<html></html>', { status: 200 }) })).rejects.toThrow('Invalid Zhaopin company jobs')
  })

  it('reads Liepin recommendations, the Beijing board, and company jobs', async () => {
    const board = '<a href="https://www.liepin.com/job/1986456071.shtml"><span class=\'jobcard2-title ellipsis-1\'> 高级设计经理 </span></a>https://www.liepin.com/job/11.shtml'
    const company = 'https://www.liepin.com/job/1986509173.shtml"><div class="name"> 新零售校招生 </div>'
    const fetch = async (url: string | URL | Request) => new Response(requestUrl(url).includes('/company/') ? company : board, { status: 200 })
    expect(await local('猎聘', 'F1').read({ page: null, args: {}, fetch })).toEqual([
      { id: '1986456071', title: '高级设计经理', url: 'https://www.liepin.com/job/1986456071.shtml' },
    ])
    expect(await local('猎聘', 'F4').read({ page: null, args: {}, fetch })).toEqual([
      { id: '1986456071', title: '高级设计经理', url: 'https://www.liepin.com/job/1986456071.shtml' },
    ])
    expect(await local('猎聘', 'F5').read({ page: null, args: {}, fetch })).toEqual([
      { id: '1986509173', title: '新零售校招生', url: 'https://www.liepin.com/job/1986509173.shtml' },
    ])
    const followed = local('猎聘', 'F2')
    expect(await followed.read({ page: null, args: { company: '2174886' }, fetch })).toEqual([
      { id: '1986509173', title: '新零售校招生', url: 'https://www.liepin.com/job/1986509173.shtml' },
    ])
    await expect(followed.read({ page: null, args: { company: 'xiaomi' }, fetch })).rejects.toThrow('Invalid Liepin company')
    await expect(local('猎聘', 'F1').read({ page: null, args: {}, fetch: async () => new Response('<html></html>', { status: 200 }) })).rejects.toThrow('Invalid Liepin jobs')
    await expect(local('猎聘', 'F5').read({ page: null, args: {}, fetch: async () => new Response('', { status: 406 }) })).rejects.toThrow('Liepin company jobs returned HTTP 406')
  })

  it('reads Gfan featured headlines, the article stream, and the phone section', async () => {
    const home = '<div class="nav-content"><div class="item"><a href="https://www.gfan.com/info/604073.html"> 小米18 </a></div><div class="item"><a href="https://www.gfan.com/info/1.html">  </a></div></div><div class="headline-content"><a href="https://www.gfan.com/info/605278.html"><p class="text"> 捷途上市 </p></a></div>'
    const phone = '<a class="item" href="https://www.gfan.com/info/605264.html"><div class="title"> 同价位旗舰 </div><div class="title"> </div></a>'
    const fetch = async (url: string | URL | Request) => new Response(requestUrl(url).includes('phone') ? phone : home, { status: 200 })
    expect(await local('机锋论坛', 'F4').read({ page: null, args: {}, fetch })).toEqual([
      { id: '604073', title: '小米18', url: 'https://www.gfan.com/info/604073.html' },
    ])
    expect(await local('机锋论坛', 'F5').read({ page: null, args: {}, fetch })).toEqual([
      { id: '605278', title: '捷途上市', url: 'https://www.gfan.com/info/605278.html' },
    ])
    expect(await local('机锋论坛', 'F3').read({ page: null, args: {}, fetch })).toEqual([
      { id: '605264', title: '同价位旗舰', url: 'https://www.gfan.com/info/605264.html' },
    ])
    await expect(local('机锋论坛', 'F4').read({ page: null, args: {}, fetch: async () => new Response('<html></html>', { status: 200 }) })).rejects.toThrow('Invalid Gfan headlines')
    await expect(local('机锋论坛', 'F3').read({ page: null, args: {}, fetch: async () => new Response('', { status: 404 }) })).rejects.toThrow('Gfan section returned HTTP 404')
  })

  it('reads the public chapter catalog for the selected Zhihu salt column', async () => {
    const column = local('知乎盐选', 'F2')
    expect(column.browser).toBe(false)
    expect(column.authentication).toBe('anonymous')
    const args = { well: '1171093166768975872' }
    const catalog = `//api.zhihu.com/remix/well/${args.well}/catalog?limit=20&offset=`
    const chapter = (index: number) => {
      const id = `117109944015166${String(index).padStart(4, '0')}`
      const url = `https://www.zhihu.com/market/manuscript?business_id=${args.well}&track_id=${id}&sku_type=paid_column&request_source=catalog`
      return { id, title: ` 章节 ${index} `, published_at: 1_571_990_639, section_cell: { id: '1250857461760245760', url } }
    }
    const first = { data: Array.from({ length: 20 }, (_, index) => chapter(index)), extra: { type: 'paid_column' },
      paging: { is_end: false, limit: 20, offset: 0, next: `${catalog}20` } }
    const last = { data: [chapter(19), chapter(20)], extra: first.extra,
      paging: { is_end: true, limit: 20, offset: 20, next: '' } }
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json(last))
    const rows = await column.read({ page: null, args, fetch: request })
    expect(request.mock.calls.map(([url]) => requestUrl(url))).toEqual([`https:${catalog}0`, `https:${catalog}20`])
    expect(rows).toHaveLength(21)
    expect(rows).toContainEqual({ id: chapter(20).id, title: '章节 20',
      url: `https://www.zhihu.com/market/paid_column/${args.well}/section/${chapter(20).id}`,
      publishedAt: new Date(1_571_990_639 * 1000).toISOString() })
    const unrelated = { ...first, paging: { ...first.paging, next: `https://other.example${catalog.slice('//api.zhihu.com'.length)}20` } }
    await expect(column.read({ page: null, args, fetch: async () => Response.json(unrelated) })).rejects.toThrow('Invalid Zhihu salt continuation')
    const foreign = { ...first, data: [{ ...chapter(0), section_cell: { ...chapter(0).section_cell,
      url: chapter(0).section_cell.url.replace(args.well, '1171093166768975873') } }] }
    await expect(column.read({ page: null, args, fetch: async () => Response.json(foreign) })).rejects.toThrow('Invalid Zhihu salt chapter')
    await expect(column.read({ page: null, args, fetch: async () => Response.json({ ...first, extra: { type: 'training' } }) })).rejects.toThrow('Invalid Zhihu salt column')
    await expect(column.read({ page: null, args, fetch: async () => new Response('', { status: 403 }) })).rejects.toThrow('Zhihu salt column returned HTTP 403')
    await expect(column.read({ page: null, args, fetch: async () => new Response('not JSON') })).rejects.toThrow('Invalid Zhihu salt column')
    await expect(column.read({ page: null, args: { well: 'bad' }, fetch })).rejects.toThrow('Invalid Zhihu salt column')
  })
})
