/** Native following membership and account fences surround the selected company's first job page. */
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { CDPBridge } from '@jackwener/opencli/browser/cdp'
import { expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { lagouSubscribedCompanyFeed } from '../../src/feed-sources/wave7/lagou-subscription-updates.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { attachFeedCdp } from '../../src/feed-cdp.ts'

const origin = 'https://www.lagou.com'
const identity = `${origin}/s/subscribe.html`
const following = 'https://m.lagou.com/wn/mine/followCompany'
const company = '62'
const name = '字节跳动'
const job = '12597881'
const title = 'Android开发工程师-移动OS'

function command() {
  const reader = lagouSubscribedCompanyFeed.commands.F2
  if (reader?.driver !== 'local' || !reader.authPage) throw new Error('Missing Lagou followed-company reader')
  return { reader, authPage: reader.authPage }
}

function browser(options: {
  member?: boolean
  afterMember?: boolean
  actor?: string
  afterActor?: string
  loggedIn?: boolean
  page?: string
  wrongJob?: boolean
  company?: number
  duplicate?: boolean
  captured?: boolean
  delayed?: boolean
} = {}) {
  const windows: JSDOM[] = []
  const navigations: string[] = []
  let delayedHtml: string | undefined
  const wait = vi.fn(async ({ selector }: { selector: string }) => {
    expect(selector).toBe('.posfilterlist_container .item_con_list_container .item_con_list > li.con_list_item')
    if (delayedHtml) {
      active.window.document.body.innerHTML = delayedHtml
      delayedHtml = undefined
    }
    if (!active.window.document.querySelector(selector)) throw new Error('Native job cards did not render')
  })
  let active = new JSDOM('', { url: identity, runScripts: 'outside-only' })
  windows.push(active)
  let identities = 0
  let memberships = 0
  const goto = async (url: string) => {
    navigations.push(url)
    let html = ''
    if (url === identity) {
      identities++
      const actor = identities > 1 ? options.afterActor ?? options.actor ?? '12345' : options.actor ?? '12345'
      html = `<form id="subForm"></form><input id="userid" name="userid" value="${actor}"><ul class="passport"><a class="login"></a></ul>`
    } else if (url === following) {
      memberships++
      const member = memberships > 1 ? options.afterMember ?? options.member ?? true : options.member ?? true
      const list = member ? [{ companyId: 62, companyShortName: name, positionNum: 586 }] : []
      html = `<script id="__NEXT_DATA__">${JSON.stringify({ page: '/mine/followCompany', props: {
        props: { isLogin: options.loggedIn ?? true }, pageProps: { list },
      } })}</script>`
    } else if (url === `${origin}/gongsi/j62.html`) {
      const card = `<li class="con_list_item" data-positionid="${job}" data-positionname="${title}" data-company="${name}">
        <a class="position_link" href="${origin}/wn/jobs/${options.wrongJob ? '12599561' : job}.html"
          data-lg-webtj-_search_type="company_position">${title} [ 北京 ]</a>
        <span class="item_salary">30k-60k</span><p class="item_detail">经验3-5年 / 本科 / 全职 <span>2026-11-07 更新</span></p></li>`
      html = `<script id="companyInfoData">${JSON.stringify({ companyId: options.company ?? 62,
        coreInfo: { companyId: options.company ?? 62, companyShortName: name } })}</script>
        <div class="posfilterlist_container"><div class="item_con_list_container"><ul class="item_con_list">${card}${options.duplicate ? card : ''}</ul>
        <div class="pages"><span class="number current">${options.page ?? '1'}</span></div></div></div>
        <aside><a href="${origin}/wn/jobs/999.html">Unrelated recommendation</a></aside>`
      if (options.captured) html = readFileSync(new URL('./fixtures/lagou-company-firstpage.html', import.meta.url), 'utf8')
      if (options.delayed) { delayedHtml = html; html = '<div id="positionsLoading">加载中...</div>' }
    } else throw new Error('Unexpected fixture navigation')
    active = new JSDOM(html, { url, runScripts: 'outside-only' })
    windows.push(active)
  }
  const page = feedPageFixture({ goto, wait,
    evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
      active.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  return { page, goto, navigations, wait, dispose: () => { windows.forEach((window) => { window.window.close() }) } }
}

it('collects actual job identities after native following membership, preserving provider summaries', async () => {
  const { reader } = command()
  const fixture = browser()
  try {
    expect(await reader.read({ page: fixture.page, args: { company }, fetch, actor: '12345' })).toEqual([
      { id: job, title, url: `${origin}/wn/jobs/${job}.html`, summary: `${name} · 30k-60k · 经验3-5年 / 本科 / 全职 2026-11-07 更新` },
    ])
    expect(fixture.navigations).toEqual([identity, following, `${origin}/gongsi/j62.html`, following, identity])
    expect(reader.authentication).toBe('required')
    expect(reader.authCookies).toBeUndefined()
    expect(fixture.wait).toHaveBeenCalledTimes(1)
  } finally { fixture.dispose() }
})

it('rejects guests, missing or removed following membership, account changes and substituted job pages', async () => {
  for (const options of [
    { loggedIn: false }, { member: false }, { afterMember: false }, { afterActor: '98765' },
    { wrongJob: true }, { company: 63 }, { page: '2' }, { duplicate: true },
  ]) {
    const fixture = browser(options)
    try { await expect(command().reader.read({ page: fixture.page, args: { company }, fetch, actor: '12345' })).rejects.toThrow() }
    finally { fixture.dispose() }
  }
  const fixture = browser()
  try {
    await expect(command().reader.read({ page: fixture.page, args: { company }, fetch, actor: 'other' }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fixture.navigations).toEqual([identity])
  } finally { fixture.dispose() }
})

it('waits for the ten native job cards captured from the current guest company page', async () => {
  const fixture = browser({ captured: true, delayed: true })
  try {
    const rows = await command().reader.read({ page: fixture.page, args: { company }, fetch, actor: '12345' })
    if (!Array.isArray(rows)) throw new Error('Expected native job rows')
    const items: readonly unknown[] = rows
    expect(rows).toHaveLength(10)
    expect(items[0]).toMatchObject({ id: job, title, url: `${origin}/wn/jobs/${job}.html` })
    expect(items[0]).toHaveProperty('summary', expect.stringContaining('30k-60k'))
  } finally { fixture.dispose() }
})

it('supports the maintained selector wait through the normal Desktop CDP proxy', async () => {
  const dom = new JSDOM('<body></body>', { runScripts: 'outside-only' })
  const debuggerApi = new class extends EventEmitter {
    attached = false
    attach() { this.attached = true }
    detach() { this.attached = false }
    isAttached() { return this.attached }
    async sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown> {
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'owned-fixture' }
      if (method !== 'Runtime.evaluate') return {}
      const expression = params?.expression
      if (typeof expression !== 'string') throw new Error('Expected a CDP evaluation')
      const pending: unknown = dom.window.eval(expression)
      expect(dom.window.document.querySelector('.native-job')).toBeNull()
      dom.window.document.body.innerHTML = '<article class="native-job">Native job</article>'
      return { result: { value: await pending } }
    }
  }()
  const contents = Object.assign(new EventEmitter(), { debugger: debuggerApi, isDestroyed: () => false })
  const transport = await attachFeedCdp(contents, new AbortController().signal, 64_000)
  const bridge = new CDPBridge()
  try {
    const page = await bridge.connect({ cdpEndpoint: transport.endpoint })
    await page.wait({ selector: '.native-job' })
    expect(dom.window.document.querySelector('.native-job')?.textContent).toBe('Native job')
  } finally { await transport.close(); await bridge.close(); dom.window.close() }
  expect(debuggerApi.isAttached()).toBe(false)
})

it('retains the same job ID and summary through the ordinary Host account and worker', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === '拉勾招聘')
  if (!source) throw new Error('Missing Lagou source')
  const { reader, authPage } = command()
  expect(source.commands.F2).toBe(reader)
  const fixture = browser()
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'readInput', args: {} },
    service: 'feedController', signal, uplink: async function* () {},
  }
  await fixture.goto(identity)
  const key = await feedPageActorKey(source.id, authPage, fixture.page)
  const read = vi.fn<DesktopFeedProvider['read']>(async (selected, flow, input, cancellation, accountKey) => {
    expect([selected, flow, input]).toEqual([source.id, 'F2', company])
    if (!accountKey) throw new Error('Expected native account fence')
    const items = await runFeedCommand(source, reader, fixture.page, 20, 4096, input,
      { signal: cancellation ?? signal, timeoutMs: 1000, accountKey })
    return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
  })
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: source.id, flows: ['F2'], inputFlows: { F2: 'account' }, autoFlows: ['F2'], loginFlows: ['F2'],
      canConnect: true, nativeDetail: false, nativeSearch: false }],
    accountKey: async () => key, read,
    search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  })
  try {
    const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = await host.readInput(source.id, 'F2', company)
    expect(result).toMatchObject({ status: 'ok', items: [{ id: job, title }] })
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected retained native job reference')
    const ref = result.items[0].ref
    expect(await host.search({ mode: 'collected', query: title, source: source.id }))
      .toMatchObject({ status: 'ok', items: [{ ref, item: { id: job } }] })
    expect(await host.readItem(ref)).toMatchObject({ status: 'ok', hit: { ref, item: { id: job } }, content: { kind: 'summary' } })
    expect(read).toHaveBeenCalledTimes(1)
  } finally { fixture.dispose(); await peer.dispose(); await ctx.fiber.dispose() }
})
