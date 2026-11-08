/** Current jobs from a company in the signed-in Lagou account's native first following page. */
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor } from '../../feed-descriptor.ts'

const origin = 'https://www.lagou.com'
const identityUrl = `${origin}/s/subscribe.html`
const followingUrl = 'https://m.lagou.com/wn/mine/followCompany'

function documentActor() {
  if (location.origin === 'https://passport.lagou.com') return null
  if (location.origin !== 'https://www.lagou.com' || location.pathname !== '/s/subscribe.html') {
    throw new Error('Lagou account page unavailable')
  }
  const user = document.querySelector<HTMLInputElement>('input#userid[name="userid"]')
  if (!user || !document.querySelector('form#subForm')) throw new Error('Lagou account identity unavailable')
  if (!user.value && document.querySelector('.passport .login')) return null
  if (!/^[1-9][0-9]{0,15}$/.test(user.value)) throw new Error('Lagou account identity unavailable')
  return user.value
}

const actor: FeedPageActor = {
  url: identityUrl,
  verifyActor: page => page.evaluate(documentActor),
}

function membership(company: string) {
  if (location.origin !== 'https://m.lagou.com' || location.pathname !== '/wn/mine/followCompany'
    || location.search || location.hash) throw new Error('Lagou opened another following page')
  const field = (value: unknown, key: string): unknown =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? Reflect.get(value, key) : undefined
  const data: unknown = JSON.parse(document.querySelector('#__NEXT_DATA__')?.textContent ?? 'null')
  if (field(data, 'page') !== '/mine/followCompany') throw new Error('Lagou following document unavailable')
  const props = field(data, 'props')
  const login = field(field(props, 'props'), 'isLogin')
  if (login === false) return null
  if (login !== true) throw new Error('Lagou following account unavailable')
  const list: unknown = field(field(props, 'pageProps'), 'list')
  if (!Array.isArray(list) || list.length > 15) throw new Error('Lagou native following first page unavailable')
  const entries: readonly unknown[] = list
  const ids = new Set<string>()
  let name: string | undefined
  for (const entry of entries) {
    const rawId = field(entry, 'companyId')
    const id = typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId) : rawId
    const title = field(entry, 'companyShortName')
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,9}$/.test(id) || ids.has(id)
      || typeof title !== 'string' || !title.trim()) throw new Error('Lagou following company identity unavailable')
    ids.add(id)
    if (id === company) name = title.trim()
  }
  if (!name) throw new Error('Select a company in the native first following page')
  return name
}

function companyJobs({ company, name }: { company: string; name: string }) {
  if (location.origin !== 'https://www.lagou.com' || location.pathname !== `/gongsi/j${company}.html`
    || location.search || location.hash) throw new Error('Lagou opened another company job page')
  const field = (value: unknown, key: string): unknown =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? Reflect.get(value, key) : undefined
  const data: unknown = JSON.parse(document.querySelector('#companyInfoData')?.textContent ?? 'null')
  if (field(data, 'companyId') !== Number(company) || field(field(data, 'coreInfo'), 'companyId') !== Number(company)
    || field(field(data, 'coreInfo'), 'companyShortName') !== name) throw new Error('Lagou company identity changed')
  const container = document.querySelector('.posfilterlist_container .item_con_list_container')
  const cards = container?.querySelectorAll('.item_con_list > li.con_list_item')
  if (!cards?.length) return null
  if (cards.length > 10 || container?.querySelector('.pages .number.current')?.textContent.trim() !== '1') {
    throw new Error('Lagou native first job page unavailable')
  }
  const rows: { id: string; title: string; url: string; summary: string }[] = []
  const ids = new Set<string>()
  for (const card of cards) {
    const id = card.getAttribute('data-positionid')
    const title = card.getAttribute('data-positionname')?.trim()
    const link = card.querySelector<HTMLAnchorElement>('a.position_link')
    const url = link && URL.parse(link.href)
    if (!id || !/^[1-9][0-9]{0,15}$/.test(id) || ids.has(id) || !title || card.getAttribute('data-company') !== name
      || url?.origin !== 'https://www.lagou.com' || url.username || url.password || url.search || url.hash
      || url.pathname !== `/wn/jobs/${id}.html` || link?.getAttribute('data-lg-webtj-_search_type') !== 'company_position') {
      throw new Error('Lagou company job identity unavailable')
    }
    const salary = card.querySelector('.item_salary')?.textContent.trim()
    const detail = card.querySelector('.item_detail')?.textContent.replace(/\s+/gu, ' ').trim()
    if (!salary || !detail) throw new Error('Lagou company job summary unavailable')
    ids.add(id)
    rows.push({ id, title, url: url.href, summary: `${name} · ${salary} · ${detail}` })
  }
  return rows
}

/** Require native following membership around the company's first job page; descriptions remain summaries. */
export const lagouSubscribedCompanyFeed = defineFeedSource('拉勾招聘', origin, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: identityUrl, authPage: actor,
    networkOrigins: [origin, 'https://m.lagou.com'], args: {},
    input: { kind: 'account', argument: 'company', pattern: '[1-9][0-9]{0,9}' },
    parameters: [{ name: 'company', required: true }],
    async read({ page, args, actor: expectedActor }) {
      if (!page) throw new FeedAuthRequiredError()
      const company = args.company
      if (typeof company !== 'string' || !/^[1-9][0-9]{0,9}$/.test(company)) throw new Error('Select a native followed company ID')
      await page.goto(identityUrl)
      const before = await actor.verifyActor(page)
      if (!before || expectedActor !== undefined && expectedActor !== before) throw new FeedAuthRequiredError()
      await page.goto(followingUrl)
      const name = await page.evaluate(membership, company)
      if (!name) throw new FeedAuthRequiredError()
      await page.goto(`${origin}/gongsi/j${company}.html`)
      await page.wait({ selector: '.posfilterlist_container .item_con_list_container .item_con_list > li.con_list_item' })
      const rows = await page.evaluate(companyJobs, { company, name })
      if (!rows) throw new FeedUnavailableError('Lagou did not render the native company job page')
      await page.goto(followingUrl)
      if (await page.evaluate(membership, company) !== name) throw new FeedAuthRequiredError()
      await page.goto(identityUrl)
      if (await actor.verifyActor(page) !== before) throw new FeedAuthRequiredError()
      return rows
    },
  },
})
