/** Search metadata through the production HTTP adapter with local provider fixtures. */
import { expect, it } from 'vitest'
import { mediaSearchApps } from '../src/apps/media-search.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const asset = 'https://assets.example/private-file.jpg'
const fixtures = [
  {
    id: 'openverse', path: '/v1/images/', parameter: 'q', size: 'page_size', authorization: undefined,
    body: { page_count: 2, results: [{ title: 'Hill', creator: 'Jo', url: asset, foreign_landing_url: 'https://example.org/hill',
      license: 'by', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by/4.0/' }] },
    expected: { title: 'Hill', url: 'https://example.org/hill', license: 'BY 4.0', credit: 'Jo' },
  },
  {
    id: 'wikimedia-commons', path: '/w/api.php', parameter: 'gsrsearch', size: 'gsrlimit', authorization: undefined,
    body: { batchcomplete: true, continue: { gsroffset: 1 }, query: { pages: [
      { pageid: 2, index: 2, title: 'File:Second.jpg' },
      { pageid: 1, index: 1, title: 'File:First.jpg', imageinfo: [{ extmetadata: {
        Artist: { value: '<a href="https://example.org/">Sam &amp; Li</a>' }, LicenseShortName: { value: 'CC BY' },
      } }] },
    ] } },
    expected: { credit: 'Sam & Li', license: 'CC BY', url: 'https://commons.wikimedia.org/?curid=1' },
  },
  {
    id: 'arena', path: '/v3/search', parameter: 'query', size: 'per', authorization: 'Bearer fixture',
    body: { data: [{ id: 36, title: null, type: 'Image', user: { name: 'Alex' }, image: { url: asset } }], meta: { has_more_pages: true } },
    expected: { credit: 'Are.na', collector: 'Alex', url: 'https://www.are.na/block/36' },
  },
  {
    id: 'pexels', path: '/v1/search', parameter: 'query', size: 'per_page', authorization: 'fixture',
    body: { photos: [{ url: 'https://www.pexels.com/photo/hill-1/', photographer: 'Bo',
      photographer_url: 'https://www.pexels.com/@bo/', src: { original: asset } }], total_results: 9 },
    expected: { credit: 'Bo · Pexels', profile: 'https://www.pexels.com/@bo/', licenseUrl: 'https://www.pexels.com/license/' },
  },
  {
    id: 'unsplash', path: '/search/photos', parameter: 'query', size: 'per_page', authorization: 'Client-ID fixture',
    body: { total_pages: 4, results: [{ links: { html: 'https://unsplash.com/photos/hill' }, urls: { raw: asset },
      user: { name: 'Bo', links: { html: 'https://unsplash.com/@bo' } } }] },
    expected: { credit: 'Bo · Unsplash', profile: 'https://unsplash.com/@bo?utm_source=orsus&utm_medium=referral',
      url: 'https://unsplash.com/photos/hill?utm_source=orsus&utm_medium=referral' },
  },
  {
    id: 'sketchfab', path: '/v3/search', parameter: 'q', size: 'count', authorization: undefined,
    body: { next: 'https://example.org/page/2', results: [{ name: 'Town', viewerUrl: 'https://sketchfab.com/3d-models/town',
      user: { displayName: 'Jo', profileUrl: 'https://sketchfab.com/jo' }, license: { label: 'CC Attribution' } }] },
    expected: { title: 'Town', credit: 'Jo', license: 'CC Attribution' },
  },
]

it.each(fixtures)('$id sends one bounded search and returns source metadata only', async (fixture) => {
  const app = mediaSearchApps.find(item => item.id === fixture.id)!
  const server = await appServer(({ path, method }) => method === 'GET' && path === fixture.path ? { json: fixture.body } : undefined)
  const context = appContext(app, { baseUrl: server.url, maxItems: 1, values: { token: 'fixture' } })
  await app.check(context)
  const action = app.operations[0]!
  expect(action.effect).toBe('read')
  const result = await run(app, action.id, { query: 'black & white' }, context)
  expect(result).toMatchObject({ more: true, data: [fixture.expected] })
  expect(JSON.stringify(result)).not.toContain(asset)
  expect(server.received).toHaveLength(2)
  const request = server.received[1]!
  expect(request.query.get(fixture.parameter)).toBe('black & white')
  expect(request.query.get(fixture.size)).toBe('1')
  expect(request.headers['authorization']).toBe(fixture.authorization)
  expect(request.query.toString()).not.toContain('fixture')
  if (app.id === 'wikimedia-commons') expect(request.headers['user-agent']).toContain('Orsus/')
  await expect(run(app, action.id, { query: 'x', limit: 21 }, context)).rejects.toThrow()
  expect(server.received).toHaveLength(2)
})

it('distinguishes empty Wikimedia searches from a busy API that replies HTTP 200', async () => {
  const app = mediaSearchApps.find(item => item.id === 'wikimedia-commons')!
  const server = await appServer(({ query }) => ({ json: query.get('gsrsearch') === 'none'
    ? { batchcomplete: true } : { error: { code: 'cirrussearch-too-busy-error' } } }))
  const context = appContext(app, { baseUrl: server.url })
  await expect(run(app, 'files.search', { query: 'none' }, context)).resolves.toMatchObject({ data: [], more: false })
  await expect(app.check(context)).rejects.toMatchObject({ problem: 'server-error' })
})

it('refuses an off-site Unsplash profile and never follows the link', async () => {
  const app = mediaSearchApps.find(item => item.id === 'unsplash')!
  const server = await appServer(() => ({ json: { total_pages: 1, results: [{ links: { html: 'https://unsplash.com/photos/hill' },
    user: { name: 'Bo', links: { html: asset } } }] } }))
  await expect(app.check(appContext(app, { baseUrl: server.url, values: { token: 'fixture' } }))).rejects.toMatchObject({ problem: 'bad-answer' })
  expect(server.received).toHaveLength(1)
})

it('omits Openverse results without a source page even if a file URL exists', async () => {
  const app = mediaSearchApps.find(item => item.id === 'openverse')!
  const server = await appServer(() => ({ json: { page_count: 1, results: [{ foreign_landing_url: null, url: asset, license: 'by' }] } }))
  const ctx = appContext(app, { baseUrl: server.url })
  await expect(run(app, 'images.search', { query: 'hill' }, ctx)).resolves.toEqual({ data: [], more: false })
  expect(server.received).toHaveLength(1)
})

it('does not attribute a license to a Sketchfab model without one', async () => {
  const app = mediaSearchApps.find(item => item.id === 'sketchfab')!
  const server = await appServer(() => ({ json: { results: [{ name: 'Prototype', viewerUrl: 'https://sketchfab.com/3d-models/prototype',
    user: { displayName: 'Li', profileUrl: 'https://sketchfab.com/li' }, license: null }] } }))
  const ctx = appContext(app, { baseUrl: server.url })
  const result = await run(app, 'models.search', { query: 'prototype' }, ctx)
  expect(result.data).toEqual([{ title: 'Prototype', url: 'https://sketchfab.com/3d-models/prototype', profile: 'https://sketchfab.com/li', credit: 'Li' }])
})

it('handles provider refusal without reporting a successful Are.na search', async () => {
  const app = mediaSearchApps.find(item => item.id === 'arena')!
  const server = await appServer(() => ({ status: 403, json: { error: 'premium' } }))
  await expect(app.check(appContext(app, { baseUrl: server.url, values: { token: 'fixture' } }))).rejects.toMatchObject({ problem: 'forbidden' })
})
