/** Public headlines and credentialed media operations use the production transport against local HTTP responses. */
import { expect, it } from 'vitest'
import { mediaNewsApps } from '../src/apps/media-news.ts'
import { appContext, appServer, run } from './support/app-server.ts'

function find(id: string) {
  const app = mediaNewsApps.find(row => row.id === id)
  if (!app) throw new Error(id)
  return app
}

const weekly = '<a href="/contents/123?source=133"><header class="nfzm-content-item__title"><h5>深度 &amp; 报道</h5></header></a>'
const phoenix = '<a href="//news.ifeng.com/c/Test" title="资讯" target="_blank">资讯</a>'

it.each([
  ['southern-weekly', '/contents', weekly, '深度 & 报道', 'https://www.infzm.com/contents/123'],
  ['ifeng', '/', phoenix, '资讯', 'https://news.ifeng.com/c/Test'],
])('extracts only editorial entries from %s and refuses an unavailable index', async (id, path, article, title, url) => {
  const app = find(id)
  let body = '<a href="https://example.org">Other</a>' + article.repeat(2)
  const server = await appServer(() => ({ body }))
  const context = appContext(app, { baseUrl: server.url })
  await app.check(context)
  expect(await run(app, 'entries.list', {}, context)).toMatchObject({ data: [{ title, url }], more: false })
  expect(server.received[0]?.path).toBe(path)
  if (id === 'southern-weekly') expect(server.received[0]?.query.get('term_id')).toBe('202')
  body = '<html>Sign in</html>'
  await expect(app.check(context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
})

it.each([
  ['dw', 'UCknLrEdhRCp1aegoMqRaCZg'],
  ['afp', 'UC86dbj-lbDks_hZ5gRKL49Q'],
])('reads the official %s Atom metadata without requesting video assets', async (id, channel) => {
  const app = find(id)
  const entry = '<entry><title>Report</title><link rel="alternate" href="https://www.youtube.com/watch?v=1"/>'
    + '<published>2026-12-26T03:00:00Z</published><media:thumbnail url="https://example.com/asset"/></entry>'
  const body = '<feed xmlns:media="http://search.yahoo.com/mrss/"><title>News</title>' + entry + '</feed>'
  const server = await appServer(() => ({ body }))
  const result = await run(app, 'entries.list', {}, appContext(app, { baseUrl: server.url }))
  expect(result.data).toEqual([{ title: 'Report', url: 'https://www.youtube.com/watch?v=1', published: '2026-12-26T03:00:00.000Z' }])
  expect(server.received).toHaveLength(1)
  expect(server.received[0]?.query.get('channel_id')).toBe(channel)
})

it.each([
  ['financial-times', 'www.ft.com', '/world'],
  ['gamespot', 'www.gamespot.com', '/feeds/mashup/'],
])('limits %s RSS and drops links to other origins', async (id, host, path) => {
  const app = find(id)
  const items = ['elsewhere.test/1', host + '/2', host + '/3'].map(target =>
    `<item><title><![CDATA[News]]></title><link>https://${target}</link></item>`).join('')
  const server = await appServer(() => ({ body: '<rss><channel><title>Stream</title>' + items + '</channel></rss>' }))
  const result = await run(app, 'entries.list', {}, appContext(app, { baseUrl: server.url, maxItems: 1 }))
  expect(result).toMatchObject({ data: [{ url: 'https://' + host + '/2' }], more: true })
  expect(server.received[0]?.path).toBe(path)
  if (id === 'financial-times') expect(server.received[0]?.query.get('format')).toBe('rss')
})

it('reads only the authorized Xigua account and rejects a provider error in HTTP 200', async () => {
  const app = find('xigua')
  const item = { title: 'Work', create_time: 1571075129, statistics: { play_count: 5, comment_count: 2 }, cover: 'private' }
  let code = 0
  const server = await appServer(() => ({ json: { data: { error_code: code, list: [item], cursor: 4, has_more: true } } }))
  const context = appContext(app, { baseUrl: server.url, values: { token: 'sample', openId: 'owner' } })
  const result = await run(app, 'videos.list', { cursor: 2 }, context)
  expect(result).toMatchObject({ more: true, data: [{ title: 'Work', plays: 5, comments: 2, nextCursor: 4 }] })
  expect(JSON.stringify(result)).not.toContain('private')
  const first = server.received[0]
  expect(first?.path).toBe('/xigua/video/list/')
  expect(first?.headers['access-token']).toBe('sample')
  expect(first?.query.get('open_id')).toBe('owner')
  expect(first?.query.get('cursor')).toBe('2')
  await expect(run(app, 'videos.list', { openId: 'other' }, context)).rejects.toThrow()
  code = 2100005
  await expect(app.check(context)).rejects.toThrow()
})

it('uses workspace authorization and returns only Mobbin references, excluding signed image links', async () => {
  const app = find('mobbin')
  const screen = { app_name: 'Sample', platform: 'ios', mobbin_url: 'https://mobbin.com/screens/1', image_url: 'private' }
  const server = await appServer(() => ({ json: { screens: [screen] } }))
  const context = appContext(app, { baseUrl: server.url, values: { token: 'sample' }, maxItems: 3 })
  const result = await run(app, 'screens.search', { query: 'Login', platform: 'ios' }, context)
  expect(result.data).toEqual([{ title: 'Sample', platform: 'ios', url: screen.mobbin_url }])
  expect(server.received[0]?.headers['authorization']).toBe('Bearer sample')
  expect(server.received[0]?.path).toBe('/v1/screens/search')
  expect(JSON.parse(server.received[0]?.body.toString() ?? '')).toEqual({ query: 'Login', platform: 'ios', mode: 'standard', limit: 3 })
  screen.mobbin_url = 'https://example.org/signed-image'
  await expect(app.check(context)).rejects.toThrow()
})

it('watches an editorial directory without announcing the initial list or repeating the same link', async () => {
  const app = find('southern-weekly')
  let body = weekly
  const server = await appServer(() => ({ body }))
  const context = appContext(app, { baseUrl: server.url })
  const poll = app.events?.poll
  if (!poll) throw new Error('No publisher poll')
  const seed = await poll(context, undefined)
  expect(seed.events).toEqual([])
  body += weekly.replace('/123', '/456')
  const next = await poll(context, seed.cursor)
  expect(next.events).toMatchObject([{ trigger: 'entry.published', url: 'https://www.infzm.com/contents/456' }])
  expect((await poll(context, next.cursor)).events).toEqual([])
})

const publicSources = ['southern-weekly', 'ifeng', 'afp', 'dw', 'financial-times', 'gamespot']
it.skipIf(process.env['ORSUS_MEDIA_NEWS_LIVE'] !== '1').each(publicSources)('reads the public %s index', async (id) => {
  const app = find(id)
  if (app.server.kind !== 'fixed' || app.auth[0]?.kind !== 'none') throw new Error(id)
  const context = appContext(app, { baseUrl: app.server.url, maxItems: 3, signal: AbortSignal.timeout(12_000) })
  const result = await run(app, 'entries.list', {}, context)
  expect(Array.isArray(result.data) && result.data.length > 0 && result.data.length <= 3).toBe(true)
}, 15_000)
