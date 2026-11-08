/** Native subscribed-company membership is required before collecting BOSS job updates. */
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { wave7JobsFeeds } from '../../src/feed-sources/wave7/jobs.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const command = wave7JobsFeeds[0]!.commands.F2!
if (command.driver !== 'local' || !command.authPage) throw new Error('Missing BOSS native subscribed-company reader')
const read = command.read
const auth = command.authPage
const brand = 'abcDEF12345'

function evaluatePage<T>(fn: string | ((...args: never[]) => T | Promise<T>), ...args: never[]): Promise<T> {
  if (typeof fn !== 'function') return Promise.reject(new Error('Expected document evaluator'))
  return Promise.resolve(fn(...args))
}
function pageFor(selected = brand) {
  const dom = new JSDOM(`<input id="encryptBrandId" value="${selected}"><h1>Example company</h1><h2>在招职位</h2><ul><li><a href="https://www.zhipin.com/job_detail/jobABC123.html"><span class="job-name">Backend engineer</span></a></li></ul>`, { url: `https://www.zhipin.com/companys/${brand}.html` })
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('Node', dom.window.Node)
  vi.stubGlobal('NodeFilter', dom.window.NodeFilter)
  Reflect.set(globalThis, '_PAGE', { isLogin: true, uid: '4242' })
  return feedPageFixture({ evaluate: evaluatePage, goto: async () => {} })
}
function subscribed(hasVip = true, subscribe = true) {
  return Response.json({ code: 0, zpData: { hasVip, subscribe } })
}
afterEach(() => { Reflect.deleteProperty(globalThis, '_PAGE'); vi.unstubAllGlobals() })

it('collects actual openings only for the selected native subscribed employer and verifies membership twice', async () => {
  const page = pageFor()
  const sessionFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    expect(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).toBe('https://www.zhipin.com/wapi/zpitem/web/geekVip/getSubscribeYellow')
    expect(init?.method).toBe('POST')
    if (typeof init?.body !== 'string') throw new Error('Expected form body')
    expect(new URLSearchParams(init.body).get('encryptBrandId')).toBe(brand)
    return subscribed()
  })
  await expect(auth.verifyActor(page)).resolves.toBe('4242')
  await expect(read({ page, actor: '4242', args: { employer: brand, limit: 20 }, fetch, sessionFetch })).resolves.toEqual([
    { id: 'jobABC123', title: 'Backend engineer', url: 'https://www.zhipin.com/job_detail/jobABC123.html' },
  ])
  expect(sessionFetch).toHaveBeenCalledTimes(2)
})

it('rejects an interest bookmark, absent paid entitlement, or malformed state instead of treating those as subscription delivery', async () => {
  const page = pageFor()
  const sessionFetch = vi.fn<typeof fetch>()
  for (const response of [subscribed(true, false), subscribed(false, true), Response.json({ code: 0, zpData: { cardList: [] } })]) {
    sessionFetch.mockReset().mockResolvedValue(response)
    await expect(read({ page, actor: '4242', args: { employer: brand, limit: 20 }, fetch, sessionFetch })).rejects.toThrow()
    expect(sessionFetch).toHaveBeenCalledTimes(1)
  }
})

it('contains wrong-company and switched-account reads and preserves platform sign-out', async () => {
  const sessionFetch = vi.fn<typeof fetch>().mockImplementation(async () => subscribed())
  await expect(read({ page: pageFor('wrongBrand1'), actor: '4242', args: { employer: brand, limit: 20 }, fetch, sessionFetch })).rejects.toThrow('different subscribed company')
  sessionFetch.mockClear()
  await expect(read({ page: pageFor(), actor: 'another-account', args: { employer: brand, limit: 20 }, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(sessionFetch).not.toHaveBeenCalled()
  const page = pageFor()
  sessionFetch.mockImplementation(async () => {
    if (sessionFetch.mock.calls.length === 2) Reflect.set(globalThis, '_PAGE', { isLogin: true, uid: '5151' })
    return subscribed()
  })
  await expect(read({ page, actor: '4242', args: { employer: brand, limit: 20 }, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  pageFor()
  sessionFetch.mockResolvedValue(Response.json({ code: 7 }))
  await expect(read({ page, actor: '4242', args: { employer: brand, limit: 20 }, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})
