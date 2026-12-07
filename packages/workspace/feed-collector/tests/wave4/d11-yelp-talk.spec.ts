/** Yelp Talk through the owner-facing Host collector and its retained item API. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'

const origin = 'https://www.yelp.com'
const forum = '/talk/la/category/Food'
const page2 = '?results_pagestart=20'
const topic = '/topic/los-angeles-seasonal-menus'
const title = 'Where can I find seasonal menus?'
const opening = 'The downtown market changes its menu every week.'
const row = (href: string, label: string) => `<li><div class="media-story"><h3 class="topic-title"><a href="${href}">${label}</a></h3>
  <div class="talk-display-message" title="Latest Reply">Seasonal pastries <div><small class="subtle-text">four hours ago</small></div></div></div></li>`
const list = (rows: string) => `<div class="topics-list"><ul>${rows}</ul></div>`
const canonical = (path: string) => `<link rel="canonical" href="${origin}${path}">`
const page = (query: string, rows: string, next = '') => `${canonical(forum + query)}
  <a class="titled-nav_link is-active" href="${forum}">Food</a><div class="talk-conversations">
  ${list(rows)}${next && `<a class="next pagination-links_anchor" href="${next}">Next</a>`}</div>`
const detail = (path: string) => `${canonical(path)}<div class="talk-thread">
  <ol class="beginning-replies"><li><div class="topic-reply"><p class="message-text">${opening}</p></div></li>
  <li><div class="topic-reply"><p class="message-text">A reply must stay out of the opening message.</p></div></li></ol></div>`
const search = (query: string, body: string) => `<title>Talk - Search Results - Yelp</title>
  <form action="/message_board_search"><input name="talk_query" value="${query}"></form>${body}`

let ctx: Context
let owner: Peer
let feeds: FeedController

beforeEach(() => {
  ctx = new Context()
  owner = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
    service: 'feedController', signal: new AbortController().signal,
    uplink: async function* () {},
  }
  feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await owner.dispose()
  await ctx.fiber.dispose()
})

function source() {
  const row = feeds.catalog().find(entry => entry.name === 'Yelp')
  if (!row) throw new Error('Missing Yelp feed')
  return row.id
}

it('reads selected Talk pages in provider order, deduplicates retained topics, and opens the original message', async () => {
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(requestUrl(input))
    if (url.pathname === topic) return new Response(detail(topic))
    if (url.search) return new Response(page(page2, row(topic, title) + row('/topic/los-angeles-bakeries', 'Bakeries'))
      .replace(canonical(forum + page2), canonical('/talk/la/category' + page2 + '%2FFood'))
      + '<div class="page-of-pages">Page 2 of 5</div>')
    return new Response(page('', row(topic, title), forum + page2))
  })
  vi.stubGlobal('fetch', request)
  const id = source()
  const snapshot = await feeds.readInput(id, 'F3', origin + forum)
  expect(snapshot).toMatchObject({
    status: 'ok', items: [
      { id: 'talk:los-angeles-seasonal-menus', title, url: origin + topic, summary: 'Seasonal pastries' },
      { id: 'talk:los-angeles-bakeries', title: 'Bakeries' },
    ],
  })
  expect(request.mock.calls.map(([url]) => url)).toEqual([origin + forum, origin + forum + page2])
  const retained = await feeds.search({ source: id, flow: 'F3', mode: 'collected', query: 'seasonal pastries' })
  const expectedItem: unknown = expect.objectContaining({ title })
  const expectedItems: unknown = expect.arrayContaining([expect.objectContaining({ item: expectedItem })])
  expect(retained).toMatchObject({ status: 'ok', items: expectedItems })
  if (retained.status !== 'ok' || !retained.items[0]) throw new Error('Missing retained conversation')
  await expect(feeds.readItem(retained.items[0].ref)).resolves.toMatchObject({
    status: 'ok', content: { kind: 'full', text: opening },
  })
})

it('rejects a different city, category, or pagination link before retaining the selected forum', async () => {
  const request = vi.fn<typeof fetch>(async () => new Response(
    page('', row(topic, title), '/talk/nyc/category/Food' + page2)))
  vi.stubGlobal('fetch', request)
  const id = source()
  await expect(feeds.readInput(id, 'F3', 'https://elsewhere.test' + forum)).resolves.toMatchObject({ status: 'failed' })
  expect(request).not.toHaveBeenCalled()
  await expect(feeds.readInput(id, 'F3', origin + forum)).resolves.toMatchObject({ status: 'failed' })
  expect(request).toHaveBeenCalledOnce()
  request.mockResolvedValueOnce(new Response(page('', row(topic, title)).replaceAll(forum, '/talk/la/category/Travel')))
  await expect(feeds.readInput(id, 'F3', origin + forum)).resolves.toMatchObject({ status: 'failed' })
})

it('reads the San Francisco alias only when the bare Talk page confirms that city', async () => {
  const sfTopic = row('/topic/san-francisco-pat%C3%A9', title)
  const document = page('', sfTopic).replace(canonical(forum), canonical('/talk'))
    .replace(forum, '/talk/sf')
  const request = vi.fn<typeof fetch>(async (input) => {
    expect(requestUrl(input)).toBe(origin + '/talk')
    return new Response(document)
  })
  vi.stubGlobal('fetch', request)
  const id = source()
  await expect(feeds.readInput(id, 'F3', 'sf')).resolves.toMatchObject({
    status: 'ok', items: [{ id: 'talk:san-francisco-pat%C3%A9', url: origin + '/topic/san-francisco-pat%C3%A9' }],
  })
  request.mockResolvedValueOnce(new Response(document.replace('/talk/sf', '/talk/la')))
  await expect(feeds.readInput(id, 'F3', 'sf')).resolves.toMatchObject({ status: 'failed' })
  request.mockResolvedValueOnce(new Response(document.replace('pat%C3%A9', 'pat%2Fother')))
  await expect(feeds.readInput(id, 'F3', 'sf')).resolves.toMatchObject({ status: 'failed' })
})

it('searches Talk with its native query and keeps summary coverage when a detail response names another topic', async () => {
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(requestUrl(input))
    if (url.pathname === topic) return new Response(detail('/topic/another-topic'))
    const query = url.searchParams.get('talk_query')
    expect(url.pathname).toBe('/message_board_search')
    if (query === 'no-match') return new Response(search(query, '<div class="no-search-results">Sorry, we didn\'t find anything.</div>'))
    expect(query).toBe('seasonal & menus')
    return new Response(search(query!, list(row(topic, title) + row(topic, title))))
  })
  vi.stubGlobal('fetch', request)
  const id = source()
  const result = await feeds.search({ source: id, flow: 'F3', mode: 'native', query: 'seasonal & menus' })
  expect(result).toMatchObject({ status: 'ok', items: [{ item: { title } }] })
  if (result.status !== 'ok' || !result.items[0]) throw new Error('Missing Yelp Talk search result')
  await expect(feeds.readItem(result.items[0].ref)).resolves.toMatchObject({
    status: 'ok', content: { kind: 'summary', text: 'Seasonal pastries' },
  })
  await expect(feeds.search({ source: id, flow: 'F3', mode: 'native', query: 'no-match' }))
    .resolves.toMatchObject({ status: 'ok', items: [] })
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
