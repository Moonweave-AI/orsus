import { expect, it, vi } from 'vitest'
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedFlow } from '../../src/types.ts'
import type { FeedInputAdapter } from '../../src/input-routes.ts'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a13.ts'

const published = '2026-11-05T08:40:58.980Z'
const offsetTime = '2026-11-04T09:29:02+00:00'
const hash = '7e21fd330776141bc101fd07b4b597997ff19630'
const origin = 'https://community.nodebb.org'

function parser(sourceName: string, flow: FeedFlow): (body: string) => readonly unknown[] {
  const route = publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)
  if (!route?.parse) throw new Error(`missing parser ${sourceName} ${flow}`)
  return route.parse
}

function adapter(name: string): FeedInputAdapter {
  const found = inputSources.get(name)
  if (!found?.readFixed && name !== 'Hashnode' && name !== 'NodeBB论坛通用') throw new Error(`missing adapter ${name}`)
  if (!found) throw new Error(`missing adapter ${name}`)
  return found
}

async function readFixed(name: string, url: string, fetch: typeof globalThis.fetch): Promise<readonly unknown[]> {
  const read = adapter(name).readFixed
  if (!read) throw new Error(`missing reader ${name}`)
  return read(new URL(url), fetch)
}

it('publishes fixed routes and does not replace PeerTube or Lemmy inputs', () => {
  expect(publicRoutes.map(route => [route.sourceName, route.flow, route.url, route.userAgent])).toEqual([
    ['PeerTube', 'F3', 'https://framatube.org/feeds/videos.xml?isLocal=true&sort=-publishedAt', DEFAULT_USER_AGENT],
    ['PeerTube', 'F4', 'https://framatube.org/feeds/videos.xml?sort=-trending', DEFAULT_USER_AGENT],
    ['Lemmy', 'F4', 'https://lemmy.world/feeds/all.xml?sort=TopDay', DEFAULT_USER_AGENT],
    ['NodeBB论坛通用', 'F4', 'https://community.nodebb.org/api/popular', DEFAULT_USER_AGENT],
    ['Crates.io', 'F4', 'https://crates.io/api/v1/crates?page=1&per_page=10&sort=recent-downloads', DEFAULT_USER_AGENT],
    ['Docker Hub', 'F4', 'https://hub.docker.com/v2/repositories/library/?page_size=10&ordering=pull_count', DEFAULT_USER_AGENT],
    ['Docker Hub', 'F5', 'https://hub.docker.com/v2/repositories/library/?page_size=10&ordering=last_updated', DEFAULT_USER_AGENT],
    ['Flathub', 'F4', 'https://flathub.org/api/v2/collection/popular?page=1&per_page=10', DEFAULT_USER_AGENT],
    ['Flathub', 'F5', 'https://flathub.org/api/v2/collection/recently-updated?page=1&per_page=10', DEFAULT_USER_AGENT],
    ['Civitai', 'F1', 'https://civitai.com/api/v1/models?limit=10&sort=Newest&nsfw=false', DEFAULT_USER_AGENT],
    ['Civitai', 'F4', 'https://civitai.com/api/v1/models?limit=10&sort=Most%20Downloaded&period=Week&nsfw=false', DEFAULT_USER_AGENT],
  ])
  expect(publicRoutes.filter(route => route.parse).map(route => route.parse)).toContain(publicRoutes.find(route => route.sourceName === 'Docker Hub' && route.flow === 'F5')?.parse)
  expect(inputSources.has('PeerTube')).toBe(false)
  expect(inputSources.has('Lemmy')).toBe(false)
})

it('parses NodeBB popular topics and drops malformed rows', () => {
  const parse = parser('NodeBB论坛通用', 'F4')
  expect(parse(JSON.stringify({ topics: [
    null, [], 1,
    { tid: '180', title: 'Nope', slug: '180/nope', lastposttime: 1_792_827_676_597 },
    { tid: 1.5, title: 'Nope', slug: '180/nope', lastposttime: 1_792_827_676_597 },
    { tid: 0, title: 'Nope', slug: '180/nope', lastposttime: 1_792_827_676_597 },
    { tid: 180, title: '   ', slug: '180/nope', lastposttime: 1_792_827_676_597 },
    { tid: 180, title: 'Bad slug', slug: '180/../x', lastposttime: 1_792_827_676_597 },
    { tid: 180, title: 'Bad time', slug: '180/bad-time', lastposttime: '1792827676597' },
    { tid: 180, title: 'Small time', slug: '180/small-time', lastposttime: 1 },
    { tid: 180, title: 'Huge time', slug: '180/huge-time', lastposttime: 10_000_000_000_001 },
    { tid: 180, title: 'Float time', slug: '180/float-time', lastposttime: 1_792_827_676_597.5 },
    { tid: 180, title: ' Who is using NodeBB? ', slug: '180/who-is-using-nodebb', lastposttime: 1_792_827_676_597 },
    { tid: 18545, title: 'Dots', slug: '18545/nodebb-v4.0.0-federate', lastposttime: 1_745_100_043_710 },
  ] }))).toEqual([
    { id: '180:1792827676597', title: 'Who is using NodeBB?', url: 'https://community.nodebb.org/topic/180/who-is-using-nodebb', publishedAt: '2026-10-24T07:41:16.597Z' },
    { id: '18545:1745100043710', title: 'Dots', url: 'https://community.nodebb.org/topic/18545/nodebb-v4.0.0-federate', publishedAt: '2025-04-19T22:00:43.710Z' },
  ])
  expect(() => parse('{}')).toThrow('Invalid NodeBB popular topics')
  expect(() => parse('[]')).toThrow('Invalid NodeBB popular topics')
  expect(() => parse('{"topics":{}}')).toThrow('Invalid NodeBB popular topics')
})

it('resolves NodeBB user posts and keeps posts on that origin', async () => {
  const source = adapter('NodeBB论坛通用')
  expect(source.resolve('https://community.nodebb.org/user/julian', 'F5')?.href).toBe('https://community.nodebb.org/api/user/julian/posts')
  expect(source.resolve('https://forum.example/user/node-bb/', 'F5')?.href).toBe('https://forum.example/api/user/node-bb/posts')
  for (const input of ['http://forum.example/user/julian', 'https://user:pass@forum.example/user/julian', 'https://forum.example:444/user/julian', 'https://forum.example/user/julian?x=1', 'https://forum.example/user/julian#x', 'https://forum.example/topic/1', 'https://forum.example/user/', 'https://forum.example/user/-bad', `https://forum.example/user/${'a'.repeat(65)}`, 'julian']) {
    expect(source.resolve(input, 'F5')).toBeUndefined()
  }
  expect(source.resolve('https://forum.example/user/julian', 'F4')).toBeUndefined()
  const read = source.read
  if (!read) throw new Error('missing NodeBB reader')
  const posts = await read(new URL('https://community.nodebb.org/api/user/julian/posts'), async () => JSON.stringify({ posts: [
    null, [],
    { pid: '1', topic: { title: 'T' }, timestampISO: published, url: `${origin}/post/1` },
    { pid: 1.5, topic: { title: 'T' }, timestampISO: published, url: `${origin}/post/1` },
    { pid: 0, topic: { title: 'T' }, timestampISO: published, url: `${origin}/post/1` },
    { pid: 1, topic: [], timestampISO: published, url: `${origin}/post/1` },
    { pid: 1, topic: { title: 'T' }, timestampISO: 'now', url: `${origin}/post/1` },
    { pid: 1, topic: { title: 'T' }, timestampISO: published },
    { pid: 1, topic: { title: 'T' }, timestampISO: published, url: 'not a url' },
    { pid: 1, topic: { title: 'T' }, timestampISO: published, url: 'https://evil.example/post/1' },
    { pid: 1, topic: { title: 'T' }, timestampISO: published, url: `${origin}/topic/1` },
    { pid: 1, topic: { title: 'T' }, timestampISO: published, url: `${origin}/post/1?x=1` },
    { pid: 1, topic: { title: 'T' }, timestampISO: published, url: `${origin}/post/1#x` },
    { pid: 1, topic: { title: 'T' }, timestampISO: published, url: 'https://user@community.nodebb.org/post/1' },
    { pid: 1, topic: { title: 'T' }, timestampISO: published, url: 'https://:secret@community.nodebb.org/post/1' },
    { pid: 1, topic: { title: 'T' }, timestampISO: published, url: 'https://community.nodebb.org:444/post/1' },
    { pid: 108271, topic: { title: ' Improving support ' }, timestampISO: published, url: `${origin}/post/108271` },
  ] }))
  expect(posts).toEqual([{ id: '108271', title: 'Improving support', url: `${origin}/post/108271`, publishedAt: published }])
  await expect(read(new URL(`${origin}/api/user/julian/posts`), async () => '{}')).rejects.toThrow('Invalid NodeBB posts')
})

it('parses crate rankings and selected versions', async () => {
  const parse = parser('Crates.io', 'F4')
  expect(parse(JSON.stringify({ crates: [
    null, 1,
    { name: '../bad', updated_at: published, description: 'nope' },
    { name: 'serde', updated_at: 'now', description: 'nope' },
    { name: 'blank', updated_at: '   ' },
    { name: 'missing' },
    { name: 'serde', updated_at: published, description: ' Serialization ' },
    { name: 'empty-doc', updated_at: offsetTime, description: '   ' },
    { name: 'number-doc', updated_at: published, description: 12 },
  ] }))).toEqual([
    { id: `serde:${published}`, title: 'serde', url: 'https://crates.io/crates/serde', publishedAt: published, summary: 'Serialization' },
    { id: `empty-doc:${offsetTime}`, title: 'empty-doc', url: 'https://crates.io/crates/empty-doc', publishedAt: offsetTime },
    { id: `number-doc:${published}`, title: 'number-doc', url: 'https://crates.io/crates/number-doc', publishedAt: published },
  ])
  expect(() => parse('{}')).toThrow('Invalid crates.io ranking')
  const source = adapter('Crates.io')
  expect(source.resolve('serde', 'F2')?.href).toBe('https://crates.io/api/v1/crates/serde/versions?per_page=10')
  expect(source.resolve('../bad', 'F2')).toBeUndefined()
  expect(source.resolve('serde', 'F4')).toBeUndefined()
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ versions: [
    { crate: 'serde', num: '1..2', created_at: published, yanked: false },
    { crate: 'serde', num: '@@@', created_at: published },
    { crate: 'serde', num: '1.0.0', created_at: published, yanked: true },
    { crate: '../bad', num: '1.0.0', created_at: published },
    { crate: 'serde', created_at: published },
    { crate: 'serde', num: '1.0.229', created_at: 'yesterday' },
    { crate: 'serde', num: '1.0.229', created_at: published, yanked: false },
  ] }))
  expect(await readFixed('Crates.io', 'https://crates.io/api/v1/crates/serde/versions?per_page=10', fetch)).toEqual([
    { id: 'serde:1.0.229', title: 'serde 1.0.229', url: 'https://crates.io/crates/serde/1.0.229', publishedAt: published },
  ])
  await expect(readFixed('Crates.io', 'https://crates.io/api/v1/crates/serde/versions', vi.fn<typeof globalThis.fetch>(async () => new Response('no', { status: 503 })))).rejects.toThrow('crates.io returned HTTP 503')
  await expect(readFixed('Crates.io', 'https://crates.io/api/v1/crates/serde/versions', vi.fn<typeof globalThis.fetch>(async () => Response.json({})))).rejects.toThrow('Invalid crates.io versions')
})

it('parses Docker Hub catalogs and image tags', async () => {
  const parse = parser('Docker Hub', 'F4')
  expect(parse).toBe(parser('Docker Hub', 'F5'))
  expect(parse(JSON.stringify({ results: [
    { name: 'BAD', namespace: 'library', last_updated: published },
    { name: 'nginx', namespace: 'BAD', last_updated: published },
    { name: 'nginx', namespace: 'library', last_updated: 'yesterday' },
    { namespace: 'library', last_updated: published },
    { name: 'nginx', last_updated: published },
    { name: 'nginx', namespace: 'library', last_updated: published, description: ' Official build ' },
    { name: 'nginx', namespace: 'bitnami', last_updated: offsetTime, description: '   ' },
  ] }))).toEqual([
    { id: `library/nginx:${published}`, title: 'nginx', url: 'https://hub.docker.com/_/nginx', publishedAt: published, summary: 'Official build' },
    { id: `bitnami/nginx:${offsetTime}`, title: 'nginx', url: 'https://hub.docker.com/r/bitnami/nginx', publishedAt: offsetTime },
  ])
  expect(() => parse('{}')).toThrow('Invalid Docker Hub catalog')
  const source = adapter('Docker Hub')
  expect(source.resolve('nginx', 'F2')?.href).toBe('https://hub.docker.com/v2/repositories/library/nginx/tags?page_size=10&ordering=last_updated')
  expect(source.resolve('bitnami/nginx', 'F2')?.href).toBe('https://hub.docker.com/v2/repositories/bitnami/nginx/tags?page_size=10&ordering=last_updated')
  expect(source.resolve('BAD', 'F2')).toBeUndefined()
  expect(source.resolve('bitnami/nginx/latest', 'F2')).toBeUndefined()
  expect(source.resolve('nginx', 'F4')).toBeUndefined()
  const tags = { results: [
    { name: '1..2', last_updated: published },
    { name: '@@@', last_updated: published },
    { name: 'latest', last_updated: 'yesterday' },
    { last_updated: published },
    { name: 'stable-trixie-perl', last_updated: published },
  ] }
  expect(await readFixed('Docker Hub', 'https://hub.docker.com/v2/repositories/library/nginx/tags?page_size=10&ordering=last_updated', vi.fn<typeof globalThis.fetch>(async () => Response.json(tags)))).toEqual([
    { id: `library/nginx:stable-trixie-perl:${published}`, title: 'stable-trixie-perl', url: 'https://hub.docker.com/_/nginx/tags?name=stable-trixie-perl', publishedAt: published },
  ])
  expect(await readFixed('Docker Hub', 'https://hub.docker.com/v2/repositories/bitnami/nginx/tags', vi.fn<typeof globalThis.fetch>(async () => Response.json({ results: [{ name: '1.27', last_updated: offsetTime }] })))).toEqual([
    { id: `bitnami/nginx:1.27:${offsetTime}`, title: '1.27', url: 'https://hub.docker.com/r/bitnami/nginx/tags?name=1.27', publishedAt: offsetTime },
  ])
  const refused = vi.fn<typeof globalThis.fetch>()
  await expect(readFixed('Docker Hub', 'https://hub.docker.com/v2/repositories/BAD/nginx/tags', refused)).rejects.toThrow('Invalid Docker Hub repository')
  await expect(readFixed('Docker Hub', 'https://hub.docker.com/v2/nope', refused)).rejects.toThrow('Invalid Docker Hub repository')
  expect(refused).not.toHaveBeenCalled()
  await expect(readFixed('Docker Hub', 'https://hub.docker.com/v2/repositories/library/nginx/tags', vi.fn<typeof globalThis.fetch>(async () => Response.json({})))).rejects.toThrow('Invalid Docker Hub tags')
})

it('parses Flathub collections and app releases', async () => {
  const parse = parser('Flathub', 'F4')
  expect(parse).toBe(parser('Flathub', 'F5'))
  const longId = `org.${'a'.repeat(210)}`
  expect(parse(JSON.stringify({ hits: [
    { app_id: longId, name: 'Long', updated_at: 1_792_285_689 },
    { app_id: 'firefox', name: 'Firefox', updated_at: 1_792_285_689 },
    { app_id: 'org.mozilla.firefox', name: '   ', updated_at: 1_792_285_689 },
    { app_id: 'org.mozilla.firefox', name: 'Firefox', updated_at: 1 },
    { app_id: 'org.mozilla.firefox', name: 'Firefox', updated_at: 1.5 },
    { app_id: 'org.mozilla.firefox', name: 'Firefox', updated_at: 10_000_000_001 },
    { app_id: 'org.mozilla.firefox', name: 'Firefox', updated_at: true },
    { name: 'Missing', updated_at: 1_792_285_689 },
    { app_id: 'org.darktable.Darktable', name: ' darktable ', updated_at: 1_792_285_689, summary: ' Organize images ' },
    { app_id: 'com.google.Chrome', name: 'Google Chrome', updated_at: 1_793_864_660, summary: '   ' },
  ] }))).toEqual([
    { id: 'org.darktable.Darktable:2026-10-18T01:08:09.000Z', title: 'darktable', url: 'https://flathub.org/apps/org.darktable.Darktable', publishedAt: '2026-10-18T01:08:09.000Z', summary: 'Organize images' },
    { id: 'com.google.Chrome:2026-11-05T07:44:20.000Z', title: 'Google Chrome', url: 'https://flathub.org/apps/com.google.Chrome', publishedAt: '2026-11-05T07:44:20.000Z' },
  ])
  expect(() => parse('{}')).toThrow('Invalid Flathub collection')
  const source = adapter('Flathub')
  expect(source.resolve('org.mozilla.firefox', 'F2')?.href).toBe('https://flathub.org/api/v2/appstream/org.mozilla.firefox')
  expect(source.resolve('firefox', 'F2')).toBeUndefined()
  expect(source.resolve(longId, 'F2')).toBeUndefined()
  expect(source.resolve('org.mozilla.firefox', 'F5')).toBeUndefined()
  expect(await readFixed('Flathub', 'https://flathub.org/api/v2/appstream/org.mozilla.firefox', vi.fn<typeof globalThis.fetch>(async () => Response.json({
    name: ' Firefox ',
    releases: [null, { version: '../bad', timestamp: '1793577600' }, { version: '159.0.1', timestamp: 'nope' }, { version: '159.0.1', timestamp: '1793577600' }],
  })))).toEqual([
    { id: 'org.mozilla.firefox:159.0.1:2026-11-02T00:00:00.000Z', title: 'Firefox 159.0.1', url: 'https://flathub.org/apps/org.mozilla.firefox', publishedAt: '2026-11-02T00:00:00.000Z' },
  ])
  expect(await readFixed('Flathub', 'https://flathub.org/api/v2/appstream/org.mozilla.firefox', vi.fn<typeof globalThis.fetch>(async () => Response.json({
    releases: [{ version: '1', timestamp: '1793577600' }],
  })))).toEqual([
    { id: 'org.mozilla.firefox:1:2026-11-02T00:00:00.000Z', title: 'org.mozilla.firefox 1', url: 'https://flathub.org/apps/org.mozilla.firefox', publishedAt: '2026-11-02T00:00:00.000Z' },
  ])
  await expect(readFixed('Flathub', 'https://flathub.org/api/v2/appstream/', vi.fn<typeof globalThis.fetch>())).rejects.toThrow('Invalid Flathub app')
  await expect(readFixed('Flathub', 'https://flathub.org/api/v2/appstream/org.mozilla.firefox/extra', vi.fn<typeof globalThis.fetch>())).rejects.toThrow('Invalid Flathub app')
  await expect(readFixed('Flathub', 'https://flathub.org/api/v2/appstream/org.mozilla.firefox', vi.fn<typeof globalThis.fetch>(async () => Response.json({ name: 'Firefox' })))).rejects.toThrow('Invalid Flathub appstream')
  await expect(readFixed('Flathub', 'https://flathub.org/api/v2/appstream/org.mozilla.firefox', vi.fn<typeof globalThis.fetch>(async () => new Response('[]', { status: 200 })))).rejects.toThrow('Invalid Flathub appstream')
})

it('parses Civitai model lists for discovery, rank, tags, and creators', async () => {
  const parse = parser('Civitai', 'F1')
  expect(parse).toBe(parser('Civitai', 'F4'))
  expect(parse(JSON.stringify({ items: [
    null,
    { id: '1', name: 'Nope' },
    { id: 0, name: 'Nope' },
    { id: 5, name: '   ' },
    { id: 5, name: ' No versions ', modelVersions: null },
    { id: 6, name: 'Bad date', modelVersions: [{ publishedAt: 'nope' }] },
    { id: 1862761, name: ' NiceGirls ', modelVersions: [{ publishedAt: published }] },
  ] }))).toEqual([
    { id: '5', title: 'No versions', url: 'https://civitai.com/models/5' },
    { id: '6', title: 'Bad date', url: 'https://civitai.com/models/6' },
    { id: '1862761', title: 'NiceGirls', url: 'https://civitai.com/models/1862761', publishedAt: published },
  ])
  expect(() => parse('{}')).toThrow('Invalid Civitai models')
  const source = adapter('Civitai')
  expect(source.resolve('character', 'F3')?.href).toBe('https://civitai.com/api/v1/models?limit=10&nsfw=false&sort=Newest&tag=character')
  expect(source.resolve('Danrisi', 'F5')?.href).toBe('https://civitai.com/api/v1/models?limit=10&nsfw=false&sort=Newest&username=Danrisi')
  expect(source.resolve('Bad Tag', 'F3')).toBeUndefined()
  expect(source.resolve('character', 'F1')).toBeUndefined()
  expect(source.resolve('a'.repeat(41), 'F3')).toBeUndefined()
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ items: [{ id: 7, name: 'Tagged', modelVersions: [] }] }))
  expect(await readFixed('Civitai', 'https://civitai.com/api/v1/models?limit=10&nsfw=false&sort=Newest&tag=character', fetch)).toEqual([
    { id: '7', title: 'Tagged', url: 'https://civitai.com/models/7' },
  ])
})

it('resolves Hashnode publication RSS on hashnode.com and hashnode.dev', () => {
  const source = adapter('Hashnode')
  expect(source.resolve('https://townhall.hashnode.dev/', 'F2')?.href).toBe('https://townhall.hashnode.dev/rss.xml')
  expect(source.resolve('https://townhall.example/rss.xml', 'F2')).toBeUndefined()
  expect(source.resolve('townhall', 'F5')?.href).toBe('https://townhall.hashnode.com/rss.xml')
  expect(source.resolve('https://townhall.hashnode.com/rss.xml', 'F5')?.href).toBe('https://townhall.hashnode.com/rss.xml')
  expect(source.resolve('https://townhall.hashnode.dev/', 'F5')?.href).toBe('https://townhall.hashnode.dev/rss.xml')
  for (const input of ['www', 'https://www.hashnode.com/', 'https://townhall.example/rss.xml', 'https://a.b.hashnode.com/', 'https://-bad.hashnode.com/', 'http://townhall.hashnode.com/', 'https://user:pass@townhall.hashnode.com/', 'https://townhall.hashnode.com:444/', 'https://townhall.hashnode.com/?x=1', 'https://townhall.hashnode.com/blog', 'townhall']) {
    if (input === 'townhall') continue
    expect(source.resolve(input, 'F5'), input).toBeUndefined()
  }
  expect(source.resolve('townhall', 'F4')).toBeUndefined()
})

it('reads a Patreon creator from the public posts API', async () => {
  const source = adapter('Patreon')
  expect(source.resolve('lexfridman', 'F5')?.href).toBe('https://www.patreon.com/api/campaigns?filter%5Bvanity%5D=lexfridman&json-api-version=1.0')
  expect(source.resolve('bad vanity', 'F5')).toBeUndefined()
  expect(source.resolve('lexfridman', 'F2')).toBeUndefined()
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const url = (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.includes('/api/campaigns')) return Response.json({ data: [{ id: '1724396', type: 'campaign' }] })
    return Response.json({ data: [
      { id: 'bad', attributes: { title: 'Nope', url: 'https://www.patreon.com/lexfridman/posts/nope', published_at: published } },
      { id: '1', attributes: { title: 'Nope', url: 'https://evil.example/post', published_at: published } },
      { id: '1', attributes: { title: '   ', url: 'https://www.patreon.com/lexfridman/posts/blank', published_at: published } },
      { id: '1', attributes: { title: 'Nope', url: 'https://www.patreon.com/lexfridman/posts/bad-time', published_at: 'yesterday' } },
      { id: '88443260', attributes: { title: ' AMA ', url: 'https://www.patreon.com/lexfridman/posts/ama-starfield-88443260', published_at: '2023-08-29T18:54:59.000+00:00' } },
    ] })
  })
  expect(await readFixed('Patreon', 'https://www.patreon.com/api/campaigns?filter%5Bvanity%5D=lexfridman&json-api-version=1.0', fetch)).toEqual([
    { id: '88443260', title: 'AMA', url: 'https://www.patreon.com/lexfridman/posts/ama-starfield-88443260', publishedAt: '2023-08-29T18:54:59.000+00:00' },
  ])
  const target = fetch.mock.calls[1]?.[0]
  if (target === undefined) throw new Error('Missing Patreon posts request')
  expect(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url).toContain('filter%5Bcampaign_id%5D=1724396')
  const idle = vi.fn<typeof globalThis.fetch>()
  await expect(readFixed('Patreon', 'https://www.patreon.com/api/campaigns', idle)).rejects.toThrow('Invalid Patreon creator')
  expect(idle).not.toHaveBeenCalled()
  await expect(readFixed('Patreon', 'https://www.patreon.com/api/campaigns?filter%5Bvanity%5D=lexfridman', vi.fn<typeof globalThis.fetch>(async () => new Response('no', { status: 401 })))).rejects.toThrow('Patreon returned HTTP 401')
  await expect(readFixed('Patreon', 'https://www.patreon.com/api/campaigns?filter%5Bvanity%5D=lexfridman', vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: [] })))).rejects.toThrow('Invalid Patreon campaign')
  await expect(readFixed('Patreon', 'https://www.patreon.com/api/campaigns?filter%5Bvanity%5D=lexfridman', vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: [{ id: 'abc' }] })))).rejects.toThrow('Invalid Patreon campaign')
  await expect(readFixed('Patreon', 'https://www.patreon.com/api/campaigns?filter%5Bvanity%5D=lexfridman', vi.fn<typeof globalThis.fetch>(async input => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).includes('/api/posts') ? Response.json({}) : Response.json({ data: [{ id: '9' }] })))).rejects.toThrow('Invalid Patreon posts')
})

it('reads Bitbucket workspaces, pull requests, and commits', async () => {
  const source = adapter('Bitbucket')
  expect(source.resolve('atlassian', 'F3')?.href).toBe('https://api.bitbucket.org/2.0/repositories/atlassian?pagelen=10&sort=-updated_on')
  expect(source.resolve('atlassian/aui', 'F2')?.href).toBe('https://api.bitbucket.org/2.0/repositories/atlassian/aui/pullrequests?pagelen=10&state=OPEN')
  expect(source.resolve('atlassian/aui', 'F5')?.href).toBe('https://api.bitbucket.org/2.0/repositories/atlassian/aui/commits?pagelen=10')
  expect(source.resolve('Atlassian', 'F3')).toBeUndefined()
  expect(source.resolve('atlassian', 'F2')).toBeUndefined()
  expect(source.resolve('atlassian/aui', 'F3')).toBeUndefined()
  expect(source.resolve('atlassian/aui/extra', 'F5')).toBeUndefined()
  expect(source.resolve('atlassian/../aui', 'F5')).toBeUndefined()
  const link = (href: string) => ({ links: { html: { href } } })
  expect(await readFixed('Bitbucket', 'https://api.bitbucket.org/2.0/repositories/atlassian/aui/commits?pagelen=10', vi.fn<typeof globalThis.fetch>(async () => Response.json({ values: [
    { hash: 'short', date: offsetTime, message: 'Nope', ...link(`https://bitbucket.org/atlassian/aui/commits/${hash}`) },
    { hash, date: 'yesterday', message: 'Nope', ...link(`https://bitbucket.org/atlassian/aui/commits/${hash}`) },
    { hash, date: offsetTime, message: '   ', ...link(`https://bitbucket.org/atlassian/aui/commits/${hash}`) },
    { hash, date: offsetTime, message: 'Nope', ...link('http://bitbucket.org/atlassian/aui') },
    { hash, date: offsetTime, message: 'Nope', ...link('https://example.com/atlassian/aui') },
    { hash, date: offsetTime, message: 'Nope', ...link('https://user@bitbucket.org/atlassian/aui') },
    { hash, date: offsetTime, message: 'Nope', ...link('https://:secret@bitbucket.org/atlassian/aui') },
    { hash, date: offsetTime, message: 'Nope', ...link('https://bitbucket.org:444/atlassian/aui') },
    { hash, date: offsetTime, message: 'Nope', links: {} },
    { hash, date: offsetTime, message: 'AUTO upmerge\nsecond line', ...link(`https://bitbucket.org/atlassian/aui/commits/${hash}`) },
  ] })))).toEqual([
    { id: hash, title: 'AUTO upmerge second line', url: `https://bitbucket.org/atlassian/aui/commits/${hash}`, publishedAt: offsetTime },
  ])
  expect(await readFixed('Bitbucket', 'https://api.bitbucket.org/2.0/repositories/atlassian/aui/pullrequests?pagelen=10&state=OPEN', vi.fn<typeof globalThis.fetch>(async () => Response.json({ values: [
    { id: '5486', title: 'Nope', updated_on: offsetTime, ...link('https://bitbucket.org/atlassian/aui/pull-requests/5486') },
    { id: 5486, title: ' Upmerge ', updated_on: offsetTime, ...link('https://bitbucket.org/atlassian/aui/pull-requests/5486') },
  ] })))).toEqual([
    { id: '5486', title: 'Upmerge', url: 'https://bitbucket.org/atlassian/aui/pull-requests/5486', publishedAt: offsetTime },
  ])
  expect(await readFixed('Bitbucket', 'https://api.bitbucket.org/2.0/repositories/atlassian?pagelen=10&sort=-updated_on', vi.fn<typeof globalThis.fetch>(async () => Response.json({ values: [
    { full_name: '../bad', name: 'bad', updated_on: offsetTime, ...link('https://bitbucket.org/atlassian/bad') },
    { full_name: 'atlassian/bamboo-specs', name: ' bamboo-specs ', updated_on: offsetTime, description: ' Specs ', ...link('https://bitbucket.org/atlassian/bamboo-specs') },
  ] })))).toEqual([
    { id: `atlassian/bamboo-specs:${offsetTime}`, title: 'bamboo-specs', url: 'https://bitbucket.org/atlassian/bamboo-specs', publishedAt: offsetTime, summary: 'Specs' },
  ])
  await expect(readFixed('Bitbucket', 'https://api.bitbucket.org/2.0/user', vi.fn<typeof globalThis.fetch>(async () => Response.json({ values: [] })))).rejects.toThrow('Invalid Bitbucket resource')
  await expect(readFixed('Bitbucket', 'https://api.bitbucket.org/2.0/repositories/atlassian/aui/commits', vi.fn<typeof globalThis.fetch>(async () => Response.json({})))).rejects.toThrow('Invalid Bitbucket commits')
  await expect(readFixed('Bitbucket', 'https://api.bitbucket.org/2.0/repositories/atlassian/aui/pullrequests', vi.fn<typeof globalThis.fetch>(async () => Response.json({})))).rejects.toThrow('Invalid Bitbucket pull requests')
  await expect(readFixed('Bitbucket', 'https://api.bitbucket.org/2.0/repositories/atlassian', vi.fn<typeof globalThis.fetch>(async () => Response.json({})))).rejects.toThrow('Invalid Bitbucket repositories')
})

it('keeps native Bitbucket discussion order and rejects a foreign or unsorted pull request', async () => {
  const source = adapter('Bitbucket')
  const scope = 'atlassian/aui'
  const url = source.resolve(scope, 'F4')
  expect(url?.href).toBe('https://api.bitbucket.org/2.0/repositories/atlassian/aui/pullrequests?pagelen=20&state=MERGED&sort=-comment_count')
  if (!url) throw new Error('Bitbucket F4 selector unavailable')
  const pull = (id: number, count: number, repo = scope) => ({
    id, title: `Pull request ${id}`, state: 'MERGED', comment_count: count,
    destination: { repository: { full_name: repo } },
    links: { html: { href: `https://bitbucket.org/${repo}/pull-requests/${id}` } },
  })
  const collect = (...values: ReturnType<typeof pull>[]) => readFixed('Bitbucket', url.href,
    vi.fn<typeof globalThis.fetch>(async () => Response.json({ values })))
  expect(await collect(pull(9, 12), pull(8, 12), pull(7, 0))).toEqual([9, 8].map(id => ({
    id: String(id), title: `Pull request ${id}`, url: `https://bitbucket.org/${scope}/pull-requests/${id}`,
    summary: 'Bitbucket · atlassian/aui · 12 comments · merged pull request',
  })))
  await expect(collect(pull(7, 1), pull(8, 2))).rejects.toThrow('Invalid Bitbucket most discussed pull requests')
  await expect(collect(pull(9, 12, 'atlassian/another'))).rejects.toThrow('Invalid Bitbucket most discussed pull requests')
})
