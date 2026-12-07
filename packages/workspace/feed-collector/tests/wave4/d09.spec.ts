import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { describe, expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { wave4D09DetailRoutes, wave4D09Inputs, wave4D09RankingInputs, wave4D09Routes, wave4D09SearchRoutes } from '../../src/platform-batches/wave4/d09.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../src/public-api.ts'

const wp = wave4D09Inputs.get('WordPress自托管站点')!
const lemmy = wave4D09Inputs.get('Lemmy')!
const fixedSearch = (name: string) => wave4D09SearchRoutes.find((route): route is NativeFeedSearchRoute => !route.instance
  && route.sourceName === name)!
const fixedDetail = (name: string) => wave4D09DetailRoutes.find((route): route is NativeFeedDetailRoute => !route.instance
  && route.sourceName === name)!

it('reads recent Stack Overflow questions only for the explicitly selected tag', async () => {
  const adapter = wave4D09Inputs.get('Stack Overflow')!
  const target = adapter.resolve('C++', 'F3')!
  expect(target.href).toBe('https://api.stackexchange.com/2.3/questions?site=stackoverflow&filter=withbody&tagged=c%2B%2B&sort=creation&order=desc&pagesize=15')
  expect(adapter.resolve('c++;python', 'F3')).toBeUndefined()
  expect(adapter.resolve('c++', 'F5')).toBeUndefined()
  const question = { question_id: 42, title: 'Tagged question', creation_date: 1791893787, body: '<p>Question body.</p>' }
  const get = (...items: unknown[]) => async () => Response.json({ items })
  await expect(adapter.readFixed!(target, get({ ...question, tags: ['c++', 'templates'] }))).resolves.toMatchObject([
    { id: '42', url: 'https://stackoverflow.com/questions/42', content: { text: question.body, format: 'html' } },
  ])
  await expect(adapter.readFixed!(target, get())).resolves.toEqual([])
  await expect(adapter.readFixed!(target, get({ ...question, tags: ['c', 'templates'] })))
    .rejects.toThrow('outside the selected tag')
})

it('reads the selected Stack Exchange site and rejects a mismatched native question', async () => {
  const adapter = wave4D09Inputs.get('Stack Exchange Network')!
  const target = adapter.resolve('https://unix.stackexchange.com/', 'F3')!
  const post = { question_id: 42, title: 'Bash &amp; zsh', link: 'https://unix.stackexchange.com/questions/42/bash',
    creation_date: 1791893787, body: '<p>Question text</p>' }
  expect(target.href).toContain('/2.3/questions?site=unix&filter=withbody&pagesize=15&sort=creation&order=desc')
  expect(adapter.resolve('https://unix.stackexchange.com.example.org/', 'F3')).toBeUndefined()
  expect(adapter.resolve('superuser.com', 'F3')?.searchParams.get('site')).toBe('superuser')
  expect(adapter.resolve('https://meta.mathoverflow.net/', 'F3')?.searchParams.get('site')).toBe('meta.mathoverflow.net')
  await expect(adapter.readFixed!(target, async () => Response.json({ items: [post] }))).resolves.toEqual([{
    id: 'unix.stackexchange.com:42', title: 'Bash & zsh', url: post.link, publishedAt: '2026-10-13T12:16:27.000Z',
    content: { text: post.body, format: 'html' },
  }])
  await expect(adapter.readFixed!(target, async () => Response.json({ items: [{ ...post, link: 'https://superuser.com/questions/42/bash' }] })))
    .rejects.toThrow('outside the selected site')
})

it('reads Medium’s Most Read order for the chosen tag and keeps only public article metadata', async () => {
  const adapter = wave4D09RankingInputs.find(([name]) => name === 'Medium')?.[1]
  if (!adapter?.readFixed) throw new Error('Missing Medium tag reader')
  const tag = 'programming'
  const target = adapter.resolve(tag, 'F4')!
  const tagRef = `Tag:${tag}`
  const ranking = 'posts:{"sortOrder":"MOST_READ","timeRange":{"kind":"ALL_TIME"}}'
  const primary = 'a1b2c3d4e5f6'
  const secondary = 'e5f6a1b2c3d4'
  const edge = (id: string) => ({ __typename: 'TagPostEdge', node: { __ref: `Post:${id}` } })
  const entry = (id: string, visibility: string) => ({
    id, title: `Title ${id}`, mediumUrl: `https://writer.example/story-${id}`,
    visibility, isPublished: true, tags: [{ __ref: tagRef }], body: 'article data',
  })
  const data = {
    ROOT_QUERY: { [`tagFromSlug({"tagSlug":"${tag}"})`]: { __ref: tagRef } },
    [tagRef]: { normalizedTagSlug: tag,
      'posts:{"sortOrder":"NEWEST","timeRange":{"kind":"ALL_TIME"}}': { __typename: 'TagPostConnection', edges: [edge(primary)] },
      [ranking]: { __typename: 'TagPostConnection', edges: [edge(secondary), edge(primary)] },
    },
    [`Post:${primary}`]: entry(primary, 'PUBLIC'),
    [`Post:${secondary}`]: entry(secondary, 'LOCKED'),
  }
  const html = (page: string) => `<link rel="canonical" href="https://api.medium.com/tag/${page}">
    <script>window.__APOLLO_STATE__ = ${JSON.stringify(data)};</script>`
  expect(target.href).toBe('https://api.medium.com/tag/programming/archive')
  await expect(adapter.readFixed(target, async () => new Response(html(tag)))).resolves.toEqual([
    { id: secondary, title: `Title ${secondary}`, url: `https://writer.example/story-${secondary}` },
    { id: primary, title: `Title ${primary}`, url: `https://writer.example/story-${primary}` },
  ])
  await expect(adapter.readFixed(target, async () => new Response(html('technology')))).rejects.toThrow('different tag archive')
  data[tagRef][ranking].edges = [edge('deadbeefdead')]
  await expect(adapter.readFixed(target, async () => new Response(html(tag)))).rejects.toThrow('Invalid Medium Most Read post')
})

it('reads WordPress.com Discover popularity cards and binds detail to the public Reader post', () => {
  const route = wave4D09Routes.find(row => row.sourceName === 'WordPress.com' && row.flow === 'F4')
  const adapter = wave4D09RankingInputs.find(([name]) => name === 'WordPress.com')?.[1]
  if (!route?.parse || !adapter) throw new Error('Missing WordPress Discover routes')
  const defaultTarget = new URL(route.url)
  expect(defaultTarget.searchParams.get('orderBy')).toBe('popular')
  expect(defaultTarget.searchParams.get('tags[0]')).toBe('dailyprompt')
  expect(defaultTarget.searchParams.get('tags[1]')).toBe('wordpress')
  expect(adapter.resolve('photography', 'F4')?.searchParams.get('tags[0]')).toBe('photography')
  const data = {
    ID: 2, site_ID: 10, title: 'Dogs &amp; cats', URL: 'https://blog.example/post/', status: 'publish', type: 'post',
    has_password: false, site_is_private: false, excerpt: '<p>A preview.</p>', content: '<p>Full article.</p>',
  }
  const items = route.parse(JSON.stringify({ cards: [
    { type: 'recommended_blogs', data: [{ name: 'Blog' }] },
    { type: 'post', data: { ...data, site_is_private: true } }, { type: 'post', data },
  ] }))
  expect(items).toEqual([{ id: '10:2', title: 'Dogs & cats', url: data.URL, summary: 'A preview.' }])
  const item = items[0]!
  const detail = fixedDetail('WordPress.com')
  expect(detail.resolve(item, 'F4')?.pathname).toBe('/rest/v1.1/read/sites/10/posts/2')
  expect(detail.parse(JSON.stringify({ ...data, URL: 'http://blog.example/post/' }), item)).toEqual({ text: data.content, format: 'html' })
  expect(detail.parse(JSON.stringify({ ...data, ID: 3 }), item)).toBeUndefined()
  expect(detail.parse(JSON.stringify({ ...data, URL: 'https://other.example/post/' }), item)).toBeUndefined()
  expect(detail.parse(JSON.stringify({ ...data, has_password: true }), item)).toBeUndefined()
})

it('keeps 9GAG native post search separate from tags and category lists', () => {
  const search = fixedSearch('9GAG')
  const url = search.resolve('Linux & shell')
  expect(url.href).toBe('https://9gag.com/v1/search-posts?query=Linux+%26+shell&c=0')
  const post = { id: 'a5VpZ2q', url: 'http://9gag.com/gag/a5VpZ2q', title: 'Which one do you use?', creationTs: 1791893787, nsfw: 0 }
  const result = (posts: unknown[]) => JSON.stringify({
    meta: { status: 'Success' }, data: { posts, tags: [{ key: 'linux', url: '/tag/linux' }] },
  })
  expect(search.parse(result([post, post, { ...post, promoted: 1 }, { ...post, nsfw: 1 }]))).toEqual([{
    id: post.id, url: 'https://9gag.com/gag/a5VpZ2q', title: post.title, publishedAt: '2026-10-13T12:16:27.000Z',
  }])
  expect(search.parse(result([{ ...post, title: '' }]))[0]?.title).toBe('9GAG post')
  expect(search.parse(result([]))).toEqual([])
  expect(() => search.parse(result([{ ...post, url: 'https://example.com/gag/a5VpZ2q' }]))).toThrow('Invalid 9GAG search post')
  expect(() => search.parse(JSON.stringify({ meta: { status: 'Success' }, data: { tags: [] } }))).toThrow('Invalid 9GAG search posts list')
})

it('reads the exact public 9GAG post caption as summary coverage', () => {
  const detail = fixedDetail('9GAG')
  const url = 'https://9gag.com/gag/a5VpZ2q'
  const item = { id: 'a5VpZ2q', title: 'A post', url }
  const post = { ...item, description: '', altText: 'An explanation of the image.', nsfw: 0 }
  const html = (selected = post, canonical = url) => `<link rel="canonical" href="${canonical}"><script>window._config = JSON.parse(${JSON.stringify(JSON.stringify({
    config: { page_key: 'Post' }, data: { post: selected },
  }))});</script>`
  expect(detail.resolve(item, 'F3')?.href).toBe(url)
  expect(detail.resolve({ ...item, id: 'a5VpZ2r' }, 'F3')).toBeUndefined()
  expect(detail.coverage).toBe('summary')
  expect(detail.parse(html(), item)).toEqual({ text: post.altText, format: 'text' })
  expect(detail.parse(html({ ...post, description: 'A caption from the author.' }), item))
    .toEqual({ text: 'A caption from the author.', format: 'text' })
  expect(detail.parse(html({ ...post, altText: '' }), item)).toBeUndefined()
  expect(detail.parse(html({ ...post, nsfw: 1 }), item)).toBeUndefined()
  expect(detail.parse(html({ ...post, id: 'a5VpZ2r' }), item)).toBeUndefined()
  expect(detail.parse(html(post, 'https://other.example/gag/a5VpZ2q'), item)).toBeUndefined()
})

it('reads only the exact Medium article content published in its current public RSS', () => {
  const detail = fixedDetail('Medium')
  const id = 'fd5ec697a181'
  const url = `https://medium.com/blog/november-writing-${id}`
  const item = { id, title: 'A November story', url }
  const feed = (link: string, body: string) => `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
    <channel><item><title>Story</title><guid>https://medium.com/p/${id}</guid><link>${link}</link>${body}</item></channel></rss>`
  expect(detail.resolve(item, 'F5')?.href).toBe('https://medium.com/feed/blog')
  expect(detail.resolve({ ...item, url: `https://writer.medium.com/november-writing-${id}` }, 'F5')?.href).toBe('https://writer.medium.com/feed')
  expect(detail.resolve({ ...item, url: `https://medium.com/p/${id}` }, 'F5')).toBeUndefined()
  expect(detail.resolve({ ...item, url: `https://writer.medium.com.example/november-writing-${id}` }, 'F5')).toBeUndefined()
  const full = '<content:encoded><![CDATA[<p>Published text.</p>]]></content:encoded>'
  expect(detail.parse(feed(`${url}?source=rss`, full), item)).toEqual({ text: '<p>Published text.</p>', format: 'html' })
  expect(detail.parse(feed(url, '<description>Paid preview</description>'), item)).toBeUndefined()
  expect(detail.parse(feed(url.replace('medium.com', 'other.example'), full), item)).toBeUndefined()
})

it('maps local subscriptions to actual publication and forum topic feeds', () => {
  const endpoints = [
    ['WordPress.com', 'https://example.wordpress.com/', 'https://example.wordpress.com/feed/'],
    ['WordPress自托管站点', 'https://example.test/news/', 'https://example.test/news/feed/'],
    ['Ghost出版平台', 'https://example.test/news/', 'https://example.test/news/rss/'],
    ['Discourse站点集群', 'https://example.test/forum/', 'https://example.test/forum/latest.rss'],
    ['Discourse站点集群', 'https://example.test/forum/c/help/support/6/', 'https://example.test/forum/c/help/support/6.rss'],
    ['Bear Blog', 'example', 'https://example.bearblog.dev/feed/'],
    ['Buttondown', 'example', 'https://buttondown.com/example/rss'],
    ['Beehiiv', 'https://rss.beehiiv.com/feeds/AbCdEf1234.xml', 'https://rss.beehiiv.com/feeds/AbCdEf1234.xml'],
    ['Medium', '@example', 'https://medium.com/feed/@example'],
    ['Medium', 'medium-blog', 'https://medium.com/feed/medium-blog'],
    ['Blogger Blogspot', 'https://example.blogspot.com/', 'https://example.blogspot.com/feeds/posts/default?alt=json&max-results=15'],
  ]
  for (const [source, input, expected] of endpoints) {
    expect(wave4D09Inputs.get(source!)?.resolve(input!, 'F2')?.href).toBe(expected)
  }
  expect(wave4D09Inputs.get('WordPress.com')?.resolve('https://example.wordpress.com.example/', 'F2')).toBeUndefined()
  expect(wave4D09Inputs.get('Beehiiv')?.resolve('https://other.example/feeds/AbCdEf1234.xml', 'F2')).toBeUndefined()
  expect(wave4D09Inputs.get('Discourse站点集群')?.resolve('https://example.test/?target=other.example', 'F2')).toBeUndefined()
})

it('uses the WordPress Popular Posts site ranking and keeps its response order', async () => {
  const site = 'https://writer.example/blog'
  const target = wp.resolve(site, 'F4')!
  expect(target.pathname).toBe('/blog/wp-json/wordpress-popular-posts/v1/popular-posts')
  expect(target.searchParams.get('range')).toBe('last7days')
  expect(target.searchParams.get('order_by')).toBe('views')
  const post = { type: 'post', status: 'publish', date_gmt: '2026-11-05T10:00:00', content: { rendered: '<p>Article.</p>' } }
  const entry = (id: number, origin = site) => ({ ...post, id, link: `${origin}/post-${id}/`, title: { rendered: `Post ${id}` } })
  const items = await wp.read!(target, async () => JSON.stringify([entry(92), entry(17)]))
  expect(items.map(item => item.title)).toEqual(['Post 92', 'Post 17'])
  expect(items[0]?.content).toEqual({ text: '<p>Article.</p>', format: 'html' })
  await expect(wp.read!(target, async () => JSON.stringify([entry(92, 'https://other.example')]))).rejects.toThrow('Invalid WordPress popular post')
  await expect(wp.read!(target, async () => '[]')).resolves.toEqual([])
})

it('reads the ordered Blogger Popular Posts gadget for the selected blog', async () => {
  const blogger = wave4D09Inputs.get('Blogger Blogspot')!
  const site = 'https://writer.blogspot.com/'
  const target = blogger.resolve(site, 'F4')!
  const first = `${site}2026/10/first.html`
  const second = `${site}2025/10/second.html`
  const page = (gadget: string) => `<meta name="generator" content="blogger">
    <link rel="canonical" href="http://writer.blogspot.com/">
    <article><h3 class="post-title"><a href="${first}">Main feed</a></h3></article>${gadget}`
  const gadget = (content: string) => `<div class="widget PopularPosts" id="PopularPosts1">
    <div class="widget-content">${content}</div></div>`
  const ranked = gadget(`<ul><li><div class="item-title"><a href="${second}">Earlier post</a></div></li>
    <li><article class="post"><h3 class="post-title"><a href="${first}">Later post</a></h3></article></li></ul>`)
  expect(target.href).toBe(site)
  expect(blogger.resolve('https://writer.blogspot.com.example/', 'F4')).toBeUndefined()
  expect(blogger.resolve(`${site}?tag=popular`, 'F4')).toBeUndefined()
  await expect(blogger.read!(target, async () => page(ranked))).resolves.toEqual([
    { id: second, title: 'Earlier post', url: second },
    { id: first, title: 'Later post', url: first },
  ])
  await expect(blogger.read!(target, async () => page(gadget('')))).resolves.toEqual([])
  await expect(blogger.read!(target, async () => page(''))).rejects.toThrow('Expected one Blogger Popular Posts gadget')
  await expect(blogger.read!(target, async () => page(ranked.replace('https://writer.blogspot.com', 'https://other.blogspot.com'))))
    .rejects.toThrow('Invalid Blogger Popular Posts entry')
})

it('reads Dribbble Popular, a verified category, and one designer’s profile shots', async () => {
  const adapter = wave4D09Inputs.get('Dribbble')!
  const rank = wave4D09Routes.find(route => route.sourceName === 'Dribbble' && route.flow === 'F4')!
  const origin = 'https://dribbble.com'
  const page = (path: string, filter: string, user = '') => `<link rel="canonical" href="${origin}${path}">
    ${filter}<div id="main" ${user}><ol class="shots-grid"><li class="shot-thumbnail" data-thumbnail-id="42">
    <a class="shot-thumbnail-link" href="/shots/42-A-shot">View</a><div class="shot-title">A shot</div>
    </li><li class="shot-thumbnail" data-boost-id="ad"></li></ol></div>`
  const popular = '<span data-test="filter-active-shot-view">Popular</span>'
  const selected = '<li class="category active"><a data-param="category" data-value="web-design">Web Design</a></li>'
  const item = { id: '42', title: 'A shot', url: `${origin}/shots/42-A-shot` }
  expect(rank.parse!(page('/shots', popular))).toEqual([item])
  expect(() => rank.parse!(page('/shots', ''))).toThrow('Invalid Dribbble Popular view')
  const category = adapter.resolve('web-design', 'F3')!
  expect(category.href).toBe(`${origin}/shots?category=web-design`)
  expect(adapter.resolve('following', 'F3')).toBeUndefined()
  await expect(adapter.readFixed!(category, async () => new Response(page('/shots', popular + selected)))).resolves.toEqual([item])
  await expect(adapter.readFixed!(category, async () => new Response(page('/shots', popular)))).rejects.toThrow('Invalid Dribbble category')
  const designer = adapter.resolve('CreativeMints', 'F5')!
  expect(designer.href).toBe(`${origin}/creativemints`)
  expect(adapter.resolve('shots', 'F5')).toBeUndefined()
  const profile = page('/creativemints', '<header class="profile-user-sticky-header"></header>', 'data-user-id="13307"')
  await expect(adapter.readFixed!(designer, async () => new Response(profile))).resolves.toEqual([item])
})

it('reads the selected Substack public category without exposing its publisher leaderboard', async () => {
  const adapter = wave4D09Inputs.get('Substack')!
  const fixed = wave4D09Routes.find(route => route.sourceName === 'Substack' && route.flow === 'F3')!
  const note = { entity_key: 'c-51', type: 'comment', context: { type: 'note' }, comment: { id: 51, handle: 'author', body: 'A note' } }
  const category = (id: string, items: readonly object[] = [note, { type: 'categoryLeaderboard' }]) => ({
    items, trackingParameters: { tab_id: id },
  })
  expect(fixed.parse!(JSON.stringify(category('4')))).toMatchObject([{ id: 'c-51', url: 'https://substack.com/@author/note/c-51' }])
  expect(() => fixed.parse!(JSON.stringify(category('61')))).toThrow('Invalid Substack category')
  const input = adapter.resolve('Design', 'F3')!
  const selected = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ tabs: [{ id: '61', name: 'Design', type: 'category' }] }))
    .mockResolvedValueOnce(Response.json(category('61', [])))
  await expect(adapter.readFixed!(input, selected)).resolves.toEqual([])
  expect(requestUrl(selected.mock.calls[1]?.[0])).toBe('https://substack.com/api/v1/reader/feed?tab=61&type=category&limit=15')
  await expect(adapter.readFixed!(input, async () => Response.json({ tabs: [] }))).rejects.toThrow('Unknown Substack category')
})

it('subscribes to published Instructables projects from exactly the selected author', async () => {
  const adapter = wave4D09Inputs.get('Instructables')!
  const target = adapter.resolve('audreyobscura', 'F2')!
  const project = { id: 'EYF3AEKKH0JZB4E', title: 'A resin project', urlString: 'Resin-Project',
    author: { screenName: 'audreyobscura' }, status: 'PUBLISHED' }
  expect(target.href).toBe('https://www.instructables.com/json-api/getIblesByAuthor?screenName=audreyobscura&offset=0&limit=15&sort=RECENT')
  expect(adapter.resolve('writer&other=author', 'F2')).toBeUndefined()
  await expect(adapter.readFixed!(target, async () => Response.json({ instructables: [{ ...project, status: 'LIMBO' }, project] }))).resolves.toEqual([
    { id: project.id, title: project.title, url: 'https://www.instructables.com/Resin-Project/' },
  ])
  await expect(adapter.readFixed!(target, async () => Response.json({ instructables: [] }))).resolves.toEqual([])
  await expect(adapter.readFixed!(target, async () => Response.json({ instructables: [{ ...project, status: 'DRAFT' }] })))
    .rejects.toThrow('Invalid Instructables author project')
})

it('opens the steps of the retained Instructables project and rejects another project’s step', () => {
  const route = fixedDetail('Instructables')
  const url = 'https://www.instructables.com/Resin-Project/'
  const item = { id: 'E4A3QI0MQK1ZZKO', title: 'Resin project', url }
  const article = { '@type': 'Article', name: item.title, mainEntityOfPage: { '@type': 'WebPage', '@id': url } }
  const guide = (secondStepUrl: string) => ({
    '@type': 'HowTo', name: item.title, description: 'The instructions.', step: [
      { '@type': 'HowToStep', name: 'Mix the resin', text: 'Prepare both parts.', url: url + '#step1' },
      { '@type': 'HowToStep', name: 'Cure the resin', text: 'Allow the mold to cool.', url: secondStepUrl },
    ],
  })
  const html = (secondStepUrl: string) => `<link rel="canonical" href="${url}">${[article, guide(secondStepUrl)].map(value =>
    `<script type="application/ld+json">${JSON.stringify(value)}</script>`).join('')}`
  expect(route.resolve(item, 'F2')?.href).toBe(url)
  expect(route.resolve({ ...item, url: 'https://www.instructables.com.attacker.example/Resin-Project/' }, 'F2')).toBeUndefined()
  expect(route.parse(html(url + '#step2'), item)).toEqual({ format: 'text',
    text: 'The instructions.\n\nMix the resin\nPrepare both parts.\n\nCure the resin\nAllow the mold to cool.' })
  expect(route.parse(html('https://www.instructables.com/Another-project/#step2'), item)).toBeUndefined()
})

it('routes NeoGAF owner reads through the public Desktop provider when paired', async () => {
  const context = new Context()
  const owner = context.extend({ invocation: {
    peer: new Peer(context, { principal: { kind: 'owner' } }),
    request: { namespace: 'feeds', method: 'read', args: {} },
    service: 'feedController',
    signal: new AbortController().signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  } })
  try {
    const controller = new FeedController(owner, FeedController.Config({}))
    const source = controller.catalog().find(source => source.name === 'NeoGAF')!
    expect(await controller.read(source.id, 'F3')).toEqual({ status: 'unavailable' })
    const read = vi.fn(async () => ({ status: 'ok' as const, fetchedAt: 'now',
      items: [{ id: '98', title: 'A thread', url: 'https://www.neogaf.com/threads/topic.98/' }] }))
    context.provide('desktopFeedProvider', {
      catalog: () => [{ id: source.id, flows: ['F3'], publicFlows: ['F3'], autoFlows: ['F3'] }],
      accountKey: async () => null, read,
      search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
    })
    expect(await controller.read(source.id, 'F3')).toMatchObject({ status: 'ok', items: [{ id: '98' }] })
    expect(read).toHaveBeenCalledWith(source.id, 'F3', undefined, expect.any(AbortSignal))
  } finally { await context.fiber.dispose() }
})

it('keeps public creator inputs anonymous and uses Desktop only for explicit member selections', async () => {
  const context = new Context()
  const peer = new Peer(context, { principal: { kind: 'owner' } })
  const owner = context.extend({ invocation: {
    peer, request: { namespace: 'feeds', method: 'readInput', args: {} },
    service: 'feedController', signal: new AbortController().signal, uplink: async function* () {},
  } })
  const koFi = 'https://ko-fi.com'
  const profile = `${koFi}/artist/posts`
  const post = `${koFi}/post/Latest-A1B2C3D4E`
  const pageId = 'A644275F'
  const profileBody = `<meta property="og:url" content="${profile}"><meta property="og:type" content="profile">
    <a class="js-trigger-report-modal" data-reported-content-type="PAGE" data-reported-page-id="${pageId}">Report</a>`
  const card = (id: string, url: string, title: string) => `<div class="feeditem-unit">
    <a class="js-trigger-report-modal" data-reported-content-type="FEED_ITEM" data-reported-page-id="${id}"
      data-reported-feed-item-type="User_Added_Post">Report</a>
    <span class="content-text-post-header">${title}</span><a class="view-post-link" href="${url}">Read more</a></div>`
  const first = `${koFi}/Feed/PostTabFeed?pageIndex=0&pageId=${pageId}`
  const second = `${koFi}/Feed/PostTabFeed?pageIndex=1&pageId=${pageId}`
  let reportedPage = pageId
  const publicFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const href = input instanceof Request ? input.url : requestUrl(input)
    if (href === profile) return new Response(profileBody)
    if (href === first) return new Response(card(pageId, post, 'Public post') + '<div class="feed-show-more">Show more</div>')
    if (href === second) return new Response(card(reportedPage, '/post/Older-A1B2C3D4F', 'Older post'))
    throw new Error('Unexpected public creator request')
  })
  try {
    const controller = new FeedController(owner, FeedController.Config({}))
    const koFiId = controller.catalog().find(row => row.name === 'Ko-fi')!.id
    const patreonId = controller.catalog().find(row => row.name === 'Patreon')!.id
    let actor: string | null = 'a'.repeat(64)
    const read = vi.fn(async () => ({ status: 'ok' as const, fetchedAt: '2026-11-06T00:00:00Z', items: [
      { id: 'private', title: 'Member article', content: { text: 'Member body', format: 'text' as const } },
    ] }))
    context.provide('desktopFeedProvider', {
      catalog: () => [koFiId, patreonId].map(id => ({ id, flows: ['F5'], loginFlows: ['F5'], inputFlows: { F5: 'account' } })),
      accountKey: async () => actor, read,
      search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
    })
    await expect(controller.readInput(koFiId, 'F5', 'artist')).resolves.toMatchObject({
      status: 'ok', items: [{ id: 'A1B2C3D4E', url: post }, { id: 'A1B2C3D4F' }],
    })
    expect(read).not.toHaveBeenCalled()
    reportedPage = 'B12345678'
    await expect(controller.readInput(koFiId, 'F5', profile)).resolves.toEqual({ status: 'failed' })
    const selections = [[koFiId, `member:${profile}`], [patreonId, 'https://www.patreon.com/cw/artist/posts']] as const
    for (const [id, resource] of selections) {
      const memberFeed = await controller.readInput(id, 'F5', resource)
      if (memberFeed.status !== 'ok' || !memberFeed.items[0]?.ref) throw new Error('Expected retained member item')
      const ref = memberFeed.items[0].ref
      expect(read).toHaveBeenLastCalledWith(id, 'F5', resource, expect.any(AbortSignal), actor)
      await expect(controller.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'full', text: 'Member body' } })
      actor = 'b'.repeat(64)
      await expect(controller.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
      actor = 'a'.repeat(64)
    }
    actor = null
    for (const [id, resource] of selections) {
      await expect(controller.readInput(id, 'F5', resource)).resolves.toEqual({ status: 'unavailable' })
    }
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    publicFetch.mockRestore()
    await peer.dispose()
    await context.fiber.dispose()
  }
})

function wpPost(id: number) {
  return {
    id, title: { rendered: `Post ${id}` }, link: `https://example.com/articles/${id}`,
    date_gmt: '2026-09-12T07:01:00', content: { rendered: '<p>Published article.</p>', protected: false },
  }
}

function lemmyEntity(id: number, kind: 'post' | 'comment', version: 3 | 4, creatorId = 5) {
  return {
    id, creator_id: creatorId, ap_id: `https://forum.example/${kind}/${id}`,
    [version === 3 ? 'published' : 'published_at']: '2026-09-12T07:01:00.123456Z',
    ...(kind === 'post' ? { name: 'An update', body: 'Markdown body.' } : { content: 'A published comment.' }),
  }
}

describe('WordPress site feeds', () => {
  it('keeps the old site feed and accepts a category or site comments', () => {
    expect(wp.resolve('https://example.com/articles/', 'F5')?.href).toBe('https://example.com/articles/feed/')
    const category = wp.resolve('https://example.com/articles/?categories=8', 'F3')!
    expect(category.pathname).toBe('/articles/wp-json/wp/v2/posts')
    expect(category.searchParams.get('categories')).toBe('8')
    expect(category.searchParams.get('ignore_sticky')).toBe('true')
    const comments = wp.resolve('https://example.com/articles/?comments=1', 'F3')!
    expect(comments.pathname).toBe('/articles/wp-json/wp/v2/comments')
    expect(comments.searchParams.has('comments')).toBe(false)
    for (const input of ['https://example.com/', 'https://example.com/?comments=2',
      'https://example.com/?comments=1&categories=8', 'https://example.com/?categories=8&categories=9',
      'https://user:secret@example.com/?categories=8', 'http://example.com/?categories=8']) {
      expect(wp.resolve(input, 'F3')).toBeUndefined()
    }
  })

  it('uses a bounded offset and retains article bodies by stable post ID', async () => {
    const category = wp.resolve('https://example.com/articles/?categories=8', 'F3')!
    const offsets: (string | null)[] = []
    const items = await wp.read!(category, async (url) => {
      const offset = url.searchParams.get('offset')
      offsets.push(offset)
      return JSON.stringify(offset ? [wpPost(15), wpPost(16)] : Array.from({ length: 15 }, (_, index) => wpPost(index + 1)))
    })
    expect(offsets).toEqual([null, '15'])
    expect(items).toHaveLength(16)
    expect(items[0]).toEqual({
      id: 'https://example.com/articles/post/1', title: 'Post 1', url: 'https://example.com/articles/1',
      publishedAt: '2026-09-12T07:01:00.000Z', content: { format: 'html', text: '<p>Published article.</p>' },
    })
  })

  it('keeps comment content and rejects a WordPress error object', async () => {
    const comments = wp.resolve('https://example.com/?comments=1', 'F3')!
    const payload = [{ id: 4, author_name: 'Editor', date_gmt: '2026-09-12T07:01:00',
      content: { rendered: '<p>A comment.</p>' }, link: 'https://example.com/post/#comment-4' }]
    const items = await wp.read!(comments, async () => JSON.stringify(payload))
    expect(items[0]?.content).toEqual({ format: 'html', text: '<p>A comment.</p>' })
    await expect(wp.read!(comments, async () => '{"code":"rest_forbidden"}')).rejects.toThrow('Invalid WordPress items list')
  })
})

describe('Lemmy author feeds', () => {
  it('uses the v3 profile API and retains posts and comments', async () => {
    const url = lemmy.resolve('https://forum.example/u/writer@remote.example', 'F5')!
    expect(url.pathname).toBe('/api/v3/user')
    expect(url.searchParams.get('username')).toBe('writer@remote.example')
    const items = await lemmy.read!(url, async (target) => {
      expect(target.searchParams.get('page')).toBe('1')
      return JSON.stringify({ person_view: { person: { id: 5 } },
        posts: [{ post: lemmyEntity(3, 'post', 3) }],
        comments: [{ comment: lemmyEntity(4, 'comment', 3) }, { comment: { ...lemmyEntity(8, 'comment', 3), removed: true } }],
      })
    })
    expect(items.map(item => item.id)).toEqual(['https://forum.example/post/3', 'https://forum.example/comment/4'])
    expect(items[1]?.content).toEqual({ format: 'text', text: 'A published comment.' })
  })

  it('selects v4 by resource and passes the server cursor without rewriting it', async () => {
    const url = lemmy.resolve('https://forum.example/person/5?api=4', 'F5')!
    expect(url.pathname).toBe('/api/v4/person/content')
    const cursors: (string | null)[] = []
    const post = { type_: 'post', post: lemmyEntity(3, 'post', 4) }
    const items = await lemmy.read!(url, async (target) => {
      const cursor = target.searchParams.get('page_cursor')
      cursors.push(cursor)
      return JSON.stringify(cursor
        ? { items: [post, { type_: 'comment', comment: lemmyEntity(4, 'comment', 4) }] }
        : { items: [post], next_page: 'Comment:4/+&' })
    })
    expect(cursors).toEqual([null, 'Comment:4/+&'])
    expect(items.map(item => item.title)).toEqual(['An update', 'A published comment.'])
  })

  it('accepts empty profiles and fails on identity mismatch or a malformed response', async () => {
    const url = lemmy.resolve('https://forum.example/person/5?api=4', 'F5')!
    await expect(lemmy.read!(url, async () => '{"items":[]}')).resolves.toEqual([])
    const wrongAuthor = [{ type_: 'post', post: lemmyEntity(3, 'post', 4, 7) }]
    await expect(lemmy.read!(url, async () => JSON.stringify({ items: wrongAuthor }))).rejects.toThrow('Invalid Lemmy author item')
    await expect(lemmy.read!(url, async () => '{"posts":[]}')).rejects.toThrow('Invalid Lemmy items list')
    expect(lemmy.resolve('https://forum.example/u/writer?api=5', 'F5')).toBeUndefined()
  })
})

describe('native platform rankings and searches', () => {
  it('keeps the order of Hashnode popular articles and rejects a different view', () => {
    const route = wave4D09Routes.find(route => route.sourceName === 'Hashnode')!
    const article = { '@type': 'ListItem', position: 2, item: { '@type': 'BlogPosting',
      headline: 'A new article', url: 'https://writer.example/new-article', datePublished: '2026-09-12T07:01:00Z', description: 'Article teaser' } }
    const earlier = { ...article, position: 1, item: { ...article.item, headline: 'Top article', url: 'https://writer.example/top-article' } }
    const doc = `<link rel="canonical" href="https://hashnode.com/feed"><span>Popular posts</span>
      <script type="application/ld+json">${JSON.stringify({ '@type': 'ItemList', itemListElement: [article, earlier] })}</script>`
    expect(route.parse!(doc).map(item => item.title)).toEqual(['Top article', 'A new article'])
    expect(() => route.parse!(doc.replace('Popular posts', 'Following'))).toThrow('Missing Hashnode popular feed')
  })

  it('confirms the selected Hashnode tag against its canonical collection', async () => {
    const route = wave4D09Inputs.get('Hashnode')!
    const url = route.resolve('#systems', 'F3')!
    expect(route.resolve('https://hashnode.com/tag/systems', 'F3')?.href).toBe(url.href)
    const doc = `<link rel="canonical" href="${url.href}"><script type="application/ld+json">
      {"@type":"CollectionPage","url":"${url.href}","mainEntity":{"@type":"ItemList","itemListElement":[]}}</script>`
    await expect(route.readFixed!(url, async () => new Response(doc))).resolves.toEqual([])
    await expect(route.readFixed!(url, async () => new Response(doc.replaceAll('/tag/systems', '/tag/another'))))
      .rejects.toThrow('Invalid Hashnode page')
  })

  it('keeps the Tumblr Trending posts rather than the adjacent ranked tags', () => {
    const route = wave4D09Routes.find(route => route.sourceName === 'Tumblr博客')!
    const post = { objectType: 'post', idString: '832323877409636352', summary: 'A post',
      postUrl: 'https://example.tumblr.com/post/832323877409636352', timestamp: 1793765904,
      content: [{ type: 'text', text: 'Full article.' }], trail: [] }
    const page = { routeName: 'explore-page', Explore: { trendingTagsTimeline: { elements: [{ objectType: 'trending_topic' }] } },
      queries: { queries: [{ queryKey: ['explore-trending'], state: { data: { pages: [{ items: [post, { ...post, isBlazed: true }] }] } } }] } }
    const html = (state: object) => `<script type="application/json" id="___INITIAL_STATE___">${JSON.stringify(state)}</script>`
    expect(route.parse!(html(page))).toEqual([{
      id: post.idString, title: 'A post', summary: 'A post', url: post.postUrl,
      publishedAt: '2026-11-04T04:18:24.000Z', content: { format: 'text', text: 'Full article.' },
    }])
    expect(() => route.parse!(html({ ...page, queries: { queries: [] } }))).toThrow('Invalid Tumblr trending pages list')
  })

  it('selects the Hackaday Trending Projects panel in site order', () => {
    const route = wave4D09Routes.find(route => route.sourceName === 'Hackaday')!
    const row = (id: number, title: string) => `<div class="trending-project"><a class="trending-image" href="https://hackaday.io/project/${id}"><h2>${title}</h2></a></div>`
    const doc = `<aside><h1>Featured Projects</h1>${row(99, 'Featured')}</aside>
      <aside><h1>Trending Projects</h1>${row(14, 'First &amp; hot')}${row(23, 'Second')}</aside>`
    expect(route.parse!(doc).map(item => [item.id, item.title])).toEqual([['14', 'First & hot'], ['23', 'Second']])
  })

  it('searches Stack Overflow questions with bodies and verifies detail identity', () => {
    const search = fixedSearch('Stack Overflow')
    const detail = fixedDetail('Stack Overflow')
    const query = 'foo && bar?'
    const url = search.resolve(query)
    expect(url.pathname).toBe('/2.3/search/advanced')
    expect(url.searchParams.get('q')).toBe(query)
    expect(url.searchParams.get('filter')).toBe('withbody')
    const response = JSON.stringify({ items: [{ question_id: 34, title: 'A question', body: '<p>Question text.</p>', creation_date: 1_789_196_000 }] })
    const item = search.parse(response)[0]!
    expect(detail.resolve(item, 'F3')?.pathname).toBe('/2.3/questions/34')
    expect(detail.parse(response, item)).toEqual({ text: '<p>Question text.</p>', format: 'html' })
    const answer = { ...item, url: 'https://stackoverflow.com/questions/34/title#57' }
    expect(detail.resolve(answer, 'F3')?.pathname).toBe('/2.3/answers/57')
    expect(detail.parse(response, answer)).toBeUndefined()
  })

  it('uses Hackaday article search and reads only the retained article permalink', () => {
    const search = fixedSearch('Hackaday')
    const detail = fixedDetail('Hackaday')
    const endpoint = search.resolve('ESP32')
    expect(endpoint.origin).toBe('https://hackaday.com')
    expect(endpoint.searchParams.get('search')).toBe('ESP32')
    expect(endpoint.searchParams.get('orderby')).toBe('relevance')
    const response = JSON.stringify([{ ...wpPost(77), link: 'https://hackaday.com/2026/09/12/new-esp32/' }])
    const article = search.parse(response)[0]!
    expect(detail.resolve(article, 'F3')?.searchParams.get('slug')).toBe('new-esp32')
    expect(detail.parse(response, article)).toEqual({ format: 'html', text: '<p>Published article.</p>' })
    expect(detail.parse(response.replace('2026/09/12', '2026/09/13'), article)).toBeUndefined()
    expect(detail.resolve({ ...article, url: 'https://hackaday.io/project/202302' }, 'F4')).toBeUndefined()
  })

  it('searches Blind posts and verifies the retained post before reading its text', () => {
    const search = fixedSearch('Blind')
    const detail = fixedDetail('Blind')
    expect(search.resolve('Seattle & Paris').href).toBe('https://www.teamblind.com/search/Seattle%20%26%20Paris')
    const post = 'https://www.teamblind.com/post/why-we-moved-0tx3l26x'
    const [item] = search.parse(`<link rel="canonical" href="https://www.teamblind.com/search/Seattle">
      <a data-testid="article-preview-click-box" href="${post}"><span>Why we moved</span></a>`)
    expect(item?.url).toBe(post)
    const html = `<link rel="canonical" href="${post}"><script type="application/ld+json">
      {"@type":"DiscussionForumPosting","url":"${post}","text":"The complete post."}</script>`
    expect(detail.parse(html, item!)).toEqual({ text: 'The complete post.', format: 'text' })
    expect(detail.parse(html.replace(post, 'https://example.net/'), item!)).toBeUndefined()
  })

  it('uses LessWrong native post hits and requires a matching GraphQL detail identity', () => {
    const search = fixedSearch('LessWrong')
    const detail = fixedDetail('LessWrong')
    expect(search.resolve('Bayes').pathname).toBe('/api/search')
    expect(JSON.parse(search.postJson!('Bayes'))).toEqual([{ indexName: 'posts', params: { query: 'Bayes', hitsPerPage: 15 } }])
    const id = 'QHjLgK59aHbJEbakG'
    const [item] = search.parse(JSON.stringify([{ hits: [{ objectID: id, title: 'A LessWrong post', url: 'https://example.net' }] }]))
    expect(item?.url).toBe(`https://www.lesswrong.com/posts/${id}`)
    const response = (id: string) => JSON.stringify({ data: { post: { result: { _id: id, contents: { html: '<p>Full post.</p>' } } } } })
    expect(detail.parse(response(id), item!)).toEqual({ format: 'html', text: '<p>Full post.</p>' })
    expect(detail.parse(response('UnrelatedID1234'), item!)).toBeUndefined()
  })

  it('uses Gumroad Discover search and reads only the public listing description', () => {
    const search = fixedSearch('Gumroad')
    const detail = fixedDetail('Gumroad')
    const document = (component: string, props: object) => `<div id="app" data-page="${JSON.stringify({ component, props }).replaceAll('"', '&quot;')}"></div>`
    const url = 'https://studio.gumroad.com/l/templates'
    const [item] = search.parse(document('Discover/Index', { search_results: { products: [{ id: 'product-id', name: 'Templates', url }] } }))
    expect(search.resolve('templates').searchParams.get('query')).toBe('templates')
    const response = document('Products/Show', { product: { long_url: url, description_html: '<p>Listing description.</p>', is_published: true } })
    expect(detail.parse(response, item!)).toEqual({ text: '<p>Listing description.</p>', format: 'html' })
    expect(detail.resolve({ ...item!, url: 'https://studio.gumroad.com.example/l/templates' }, 'F5')).toBeUndefined()
  })

  it('keeps Gumroad Best Sellers in the platform order and rejects unranked Discover responses', () => {
    const route = wave4D09Routes.find(candidate => candidate.sourceName === 'Gumroad' && candidate.flow === 'F4')!
    const rankedPath = '/discover?sort=best_sellers'
    const document = (url: string, products: readonly object[]) => {
      const page = JSON.stringify({ component: 'Discover/Index', url, props: { search_results: { products } } })
      return `<div id="app" data-page="${page.replaceAll('"', '&quot;')}"></div>`
    }
    const products = [
      { id: '2', name: 'Second ID', url: 'https://studio.gumroad.com/l/second' },
      { id: '1', name: 'First ID', url: 'https://studio.gumroad.com/l/first' },
    ]
    expect(route.url).toBe(`https://gumroad.com${rankedPath}`)
    expect(route.parse!(document(rankedPath, products)).map(item => item.id)).toEqual(['2', '1'])
    expect(route.parse!(document(rankedPath, []))).toEqual([])
    expect(() => route.parse!(document('/discover', products))).toThrow('Invalid Gumroad page')
  })

  it('reads the exact public Gumroad creator post and rejects a purchase-linked response', () => {
    const detail = fixedDetail('Gumroad')
    const url = 'https://studio.gumroad.com/p/studio-update'
    const item = { id: 'post:post-id==', title: 'Studio update', url }
    const props = { slug: 'studio-update', external_id: 'post-id==', purchase_id: null, logged_in_user: null,
      published_at: '2026-11-04T10:00:00Z', creator_profile: { subdomain: 'studio.gumroad.com' }, message: '<p>Public update.</p>' }
    const document = (data: object) => `<div id="app" data-page="${JSON.stringify({ component: 'Posts/Show', props: data }).replaceAll('"', '&quot;')}"></div>`
    expect(detail.resolve(item, 'F5')?.href).toBe(url)
    expect(detail.resolve({ ...item, url: `${url}?purchase_id=private` }, 'F5')).toBeUndefined()
    expect(detail.parse(document(props), item)).toEqual({ text: '<p>Public update.</p>', format: 'html' })
    expect(detail.parse(document({ ...props, purchase_id: 'private' }), item)).toBeUndefined()
    expect(detail.parse(document(props), { ...item, id: 'post:another' })).toBeUndefined()
  })

  it('finds native Hashnode search hits and reads only the retained hosted article', () => {
    const search = fixedSearch('Hashnode')
    const detail = fixedDetail('Hashnode')
    const post = { type: 'story', isActive: true, title: 'Public article', blogDomain: 'blog.hashnode.dev', slug: 'public-article' }
    const [item] = search.parse(JSON.stringify({ success: true, posts: [post, { ...post, isDelisted: true }] }))
    expect(search.resolve('Public article').href).toBe('https://hashnode.com/api/search/unified?q=Public+article&type=posts')
    const url = 'https://blog.hashnode.dev/public-article'
    expect(item).toEqual({ id: url, title: 'Public article', url })
    expect(detail.resolve(item!, 'F3')?.href).toBe(url)
    const body = `<link rel="canonical" href="${url}"><script type="application/ld+json">${JSON.stringify({ '@type': 'BlogPosting', url })}</script>
      <article><div class="prose prose-reading"><p>Article body.</p></div></article>`
    expect(detail.parse(body, item!)).toEqual({ text: '<p>Article body.</p>', format: 'html' })
    expect(detail.parse(body, { ...item!, url: 'https://blog.hashnode.dev/other' })).toBeUndefined()
    expect(detail.resolve({ ...item!, url: 'https://unknown.example/public-article' }, 'F3')).toBeUndefined()
    expect(search.parse(JSON.stringify({ success: true, posts: [] }))).toEqual([])
  })

  it('reads Tumblr search posts and resolves mixed posts to their exact visible text', () => {
    const search = fixedSearch('Tumblr博客')
    const detail = fixedDetail('Tumblr博客')
    const page = (state: object) => `<script id="___INITIAL_STATE___" type="application/json">${JSON.stringify(state)}</script>`
    const id = '768203583692931072'
    const post = { objectType: 'post', state: 'published', idString: id, blogName: 'writer', summary: 'A caption', timestamp: 1731567364,
      postUrl: `https://writer.tumblr.com/post/${id}/a-post`, content: [{ type: 'text', text: 'A longer caption' }, { type: 'image' }], trail: [] }
    const searchPage = (items: readonly unknown[]) => page({ routeName: 'search', queries: { queries: [{
      queryKey: ['searchTimeline-post-open source-top-0-undefined-undefined-undefined'], state: { data: { pages: [{ items }] } },
    }] } })
    expect(search.resolve('open source').href).toBe('https://www.tumblr.com/search/open%20source')
    const [item] = search.parse(searchPage([post, { ...post, idString: '97', isBlazed: true }]), 'open source')
    expect(item?.id).toBe(id)
    expect(item?.content).toBeUndefined()
    expect(search.parse(searchPage([]), 'open source')).toEqual([])
    expect(() => search.parse(searchPage([]), 'other')).toThrow('Invalid Tumblr search pages')
    expect(detail.resolve(item!, 'F3')?.href).toBe(`https://www.tumblr.com/writer/${id}/a-post`)
    expect(detail.resolve({ ...item!, url: `https://writer.tumblr.com/post/${id}/%E7%99%BD%E9%AF%A8` }, 'F3')?.href)
      .toBe(`https://www.tumblr.com/writer/${id}/%E7%99%BD%E9%AF%A8`)
    expect(detail.resolve({ ...item!, url: `https://writer.tumblr.com/post/${id}` }, 'F3')?.href)
      .toBe(`https://www.tumblr.com/writer/${id}`)
    expect(detail.parse(page({ routeName: 'peepr-blog-permalink', PeeprRoute: { initialTimeline: { objects: [post] } } }), item!))
      .toEqual({ text: 'A longer caption', format: 'text' })
    expect(detail.coverage).toBe('summary')
  })

  it('searches a selected Buttondown archive and retains the published email preview', async () => {
    const search = wave4D09SearchRoutes.find(route => route.sourceName === 'Buttondown')
    if (!search?.instance || !search.read) throw new Error('Expected Buttondown archive search')
    const detail = fixedDetail('Buttondown')
    const site = new URL('https://buttondown.com/writer/')
    const target = search.resolve('Testing', site)!
    const url = 'https://buttondown.com/writer/archive/a-test/'
    const page = (rows: string) => `<div id="archive-search-modal-container" data-archive-url="/writer/archive/" data-search-param="q"></div>
      <div class="email-list">${rows}</div>`
    expect(target.href).toBe('https://buttondown.com/writer/archive/?q=Testing')
    const [item] = await search.read(target, async () => page(`<a class="email-link" href="${url}">
      <div class="email-title">Testing release</div><div class="email-description">From the archive.</div></a>`), 'Testing')
    expect(item).toEqual({ id: url, title: 'Testing release', url, summary: 'From the archive.' })
    await expect(search.read(target, async () => page('<div class="empty-state-message">No results found for &quot;Testing&quot;</div>'), 'Testing'))
      .resolves.toEqual([])
    expect(detail.resolve(item!, 'F5')?.href).toBe(url)
    const email = (publiclyAccessible: boolean) => `<link rel="canonical" href="${url}"><script type="application/ld+json">${JSON.stringify({
      '@type': 'NewsArticle', url, isAccessibleForFree: publiclyAccessible,
    })}</script><article class="email-body"><div class="email-body-content"><p>Email archive text.</p></div></article>`
    expect(detail.parse(email(true), item!)).toEqual({ text: '<p>Email archive text.</p>', format: 'html' })
    expect(detail.parse(email(false), item!)).toBeUndefined()
    expect(detail.coverage).toBe('summary')
  })

  it('reads the public Fantia announcement summary by exact canonical post', () => {
    const detail = fixedDetail('Fantia')
    const url = 'https://fantia.jp/posts/4315973'
    const item = { id: '4315973', title: 'おしらせ', url }
    const html = `<link rel="canonical" href="${url}"><script type="application/ld+json">${JSON.stringify({
      '@type': 'Article', mainEntityOfPage: url, description: '公開の投稿説明',
    })}</script>`
    expect(detail.resolve(item, 'F4')?.href).toBe(url)
    expect(detail.parse(html, item)).toEqual({ text: '公開の投稿説明', format: 'text' })
    expect(detail.parse(html, { ...item, url: 'https://fantia.jp/posts/9' })).toBeUndefined()
    expect(detail.coverage).toBe('summary')
  })

  it('searches a selected Patreon creator and reads the exact accessible post', async () => {
    const search = wave4D09SearchRoutes.find(route => route.sourceName === 'Patreon')
    if (!search?.instance || !search.read) throw new Error('Expected Patreon creator search')
    const detail = fixedDetail('Patreon')
    const origin = 'https://www.patreon.com'
    const query = 'Rebuilding Search'
    const target = search.resolve(query, new URL(`${origin}/cw/engineering/posts`))
    expect(target?.pathname).toBe('/api/campaigns')
    expect(target?.searchParams.get('filter[vanity]')).toBe('engineering')
    expect(search.resolve(query, new URL('https://outside.example/cw/engineering/posts'))).toBeUndefined()
    const campaign = { type: 'campaign', id: '85', attributes: { url: `${origin}/engineering` } }
    const url = `${origin}/engineering/posts/rebuilding-101124939`
    const attributes = { url, title: 'Rebuilding Search', content_teaser_text: 'Public introduction.',
      current_user_can_view: true, published_at: '2026-11-06T09:05:00.000Z' }
    const row = { type: 'post', id: '101124939', attributes, relationships: { campaign: { data: { id: '85', type: 'campaign' } } } }
    const get = vi.fn<(url: URL) => Promise<string>>()
      .mockResolvedValueOnce(JSON.stringify({ data: [campaign] }))
      .mockResolvedValueOnce(JSON.stringify({ data: [row, row] }))
    const [item] = await search.read(target!, get, query)
    expect(item).toEqual({ id: '101124939', title: 'Rebuilding Search', url, summary: 'Public introduction.',
      publishedAt: '2026-11-06T09:05:00.000Z' })
    expect(get.mock.calls[1]?.[0].pathname).toBe('/api/posts')
    expect(get.mock.calls[1]?.[0].searchParams.get('filter[search_query]')).toBe(query)
    expect(get.mock.calls[1]?.[0].searchParams.get('filter[campaign_id]')).toBe('85')
    expect(detail.resolve(item!, 'F5')?.pathname).toBe('/api/posts/101124939')
    const structured = JSON.stringify({ type: 'doc', content: [
      { type: 'heading', content: [{ type: 'text', text: 'Title' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Public text' }, { type: 'hardBreak' }, { type: 'text', text: 'Next line' }] },
      { type: 'image', attrs: { src: 'https://media.example/hidden-token' } },
    ] })
    const body = (canView: boolean, id = row.id) => JSON.stringify({ data: {
      ...row, id, attributes: { ...attributes, current_user_can_view: canView, content_json_string: structured },
    } })
    expect(detail.parse(body(true), item!)).toEqual({ text: 'Title\n\nPublic text\nNext line', format: 'text' })
    expect(detail.parse(body(false), item!)).toBeUndefined()
    expect(detail.parse(body(true, '7'), item!)).toBeUndefined()
    const mixed = vi.fn<(url: URL) => Promise<string>>()
      .mockResolvedValueOnce(JSON.stringify({ data: [campaign] }))
      .mockResolvedValueOnce(JSON.stringify({ data: [{ ...row, relationships: { campaign: { data: { id: '99', type: 'campaign' } } } }] }))
    await expect(search.read(target!, mixed, query)).rejects.toThrow('Invalid Patreon search post')
  })

  it('searches a selected Beehiiv archive and excludes paid articles from full detail', async () => {
    const search = wave4D09SearchRoutes.find(route => route.sourceName === 'Beehiiv')
    if (!search?.instance || !search.read) throw new Error('Expected Beehiiv archive search')
    const detail = fixedDetail('Beehiiv')
    const origin = 'https://writer.beehiiv.com'
    const query = 'Testing'
    const target = search.resolve(query, new URL(origin))!
    const url = `${origin}/p/a-public-post`
    const archive = (results: string, value = query) => `<link rel="canonical" href="${origin}/archive">
      <main><input placeholder="Search posts..." name="q" value="${value}">${results}</main>`
    const card = (href: string) => `<a data-discover="true" href="${href}"><h2>Testing release</h2><p>Actual preview.</p></a>`
    expect(target.href).toBe(`${origin}/archive?q=Testing`)
    expect(search.resolve(query, new URL('https://writer.beehiiv.com.external.example'))).toBeUndefined()
    const [item] = await search.read(target, async () => archive(card('/p/a-public-post') + card('https://other.beehiiv.com/p/scope')), query)
    expect(item).toEqual({ id: url, url, title: 'Testing release', summary: 'Actual preview.' })
    await expect(search.read(target, async () => archive('<p>No posts found</p>'), query)).resolves.toEqual([])
    await expect(search.read(target, async () => archive(card('/p/a-public-post'), 'Different'), query)).rejects.toThrow('archive search')
    const post = (isAccessibleForFree: boolean) => `<link rel="canonical" href="${url}"><script type="application/ld+json">${JSON.stringify({
      '@type': 'Article', url, isAccessibleForFree,
    })}</script><main><div id="content-blocks"><p>Published body.</p></div></main>`
    expect(detail.resolve(item!, 'F5')?.href).toBe(url)
    expect(detail.parse(post(true), item!)).toEqual({ text: '<p>Published body.</p>', format: 'html' })
    expect(detail.parse(post(false), item!)).toBeUndefined()
    expect(detail.parse(post(true), { ...item!, url: `${origin}/p/other` })).toBeUndefined()
  })

  it('reads the hosted Bear Blog article body without its controls or site navigation', () => {
    const detail = fixedDetail('Bear Blog')
    const url = 'https://writer.bearblog.dev/notes/a-post/'
    const item = { id: url, title: 'Article', url }
    const page = (permalink: string) => `<meta property="og:type" content="article"><meta property="og:url" content="${permalink}">
      <link rel="alternate" type="application/atom+xml" href="/feed/">
      <body class="post"><header>Site nav</header><main><h1>Article</h1><p><i><time datetime="2026-11-06">Nov 6</time></i></p>
      <p>Native article text.</p><p class="tags">Writing</p><form id="upvote-form">Upvote</form><script>ignored()</script></main></body>`
    expect(detail.resolve(item, 'F5')?.href).toBe(url)
    expect(detail.resolve({ ...item, url: 'https://writer.bearblog.dev.foreign.example/a-post/' }, 'F5')).toBeUndefined()
    expect(detail.parse(page(url), item)).toEqual({ text: '<p>Native article text.</p>', format: 'html' })
    expect(detail.parse(page('https://writer.bearblog.dev/other/'), item)).toBeUndefined()
  })

  it('keeps only Indie Hackers profile articles with the selected member’s native byline', async () => {
    const adapter = wave4D09Inputs.get('Indie Hackers')!
    const detail = fixedDetail('Indie Hackers')
    const origin = 'https://www.indiehackers.com'
    const profile = `${origin}/Selected`
    const url = `${origin}/post/one-authored-article-141e3bd463`
    const otherUrl = `${origin}/post/a-recommended-article-151e3bd463`
    const endpoint = adapter.resolve('@Selected', 'F5')
    expect(endpoint?.href).toBe(profile)
    expect(adapter.resolve('my-product', 'F5')?.href).toBe(`${origin}/product/my-product`)
    expect(adapter.resolve(`${origin}/product/my-product/`, 'F5')?.href).toBe(`${origin}/product/my-product`)
    expect(adapter.resolve('https://other.example/Selected', 'F5')).toBeUndefined()
    const html = (permalink: string, author: string) => `<link rel="canonical" href="${permalink}">
      <script type="application/ld+json">${JSON.stringify({
        '@type': 'BlogPosting', headline: 'An article', mainEntityOfPage: { '@id': permalink },
        author: [{ '@type': 'Person', sameAs: [author] }], datePublished: '2026-11-06T10:05:00.000Z',
      })}</script><main><div class="post-page post-page--post" postid="141e3bd463">
        <div class="post-page__body"><p>Published text.</p></div><div class="post-page__comments">Comments excluded</div>
      </div></main>`
    const listing = `<link rel="canonical" href="${profile}"><main><h1 class="bio-block__name">Selected</h1>
      <section class="articles-block"><a class="articles-block__article-link" href="${url}">Authored</a>
        <a class="articles-block__article-link" href="${otherUrl}">Other author</a>
        <a class="articles-block__article-link" href="https://outside.example/post/article">External</a>
      </section></main>`
    const get = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(listing))
      .mockResolvedValueOnce(new Response(html(url, profile))).mockResolvedValueOnce(new Response(html(otherUrl, `${origin}/Other`)))
    const [item] = await adapter.readFixed!(endpoint!, get)
    expect(item).toEqual({ id: '141e3bd463', title: 'An article', url, publishedAt: '2026-11-06T10:05:00.000Z',
      content: { text: '<p>Published text.</p>', format: 'html' } })
    expect(get.mock.calls.map(([input]) => requestUrl(input))).toEqual([profile, url, otherUrl])
    expect(detail.resolve(item!, 'F5')?.href).toBe(url)
    expect(detail.parse(html(url, profile), item!)).toEqual(item?.content)
    expect(detail.parse(html(otherUrl, profile), item!)).toBeUndefined()
  })

  it('searches a selected WordPress.com blog and resolves its exact public post body', async () => {
    const search = wave4D09SearchRoutes.find(route => route.sourceName === 'WordPress.com')
    if (!search?.instance || !search.read) throw new Error('Expected hosted WordPress search')
    const detail = fixedDetail('WordPress.com')
    const site = new URL('https://writer.wordpress.com/')
    const searchUrl = search.resolve('read this', site)!
    const url = `${site.href}2026/11/05/post-slug/`
    expect(searchUrl.href).toBe(`${site.href}?s=read+this&feed=rss2`)
    const [item] = await search.read(searchUrl, async () => `<rss version="2.0"><channel>
      <item><guid>92</guid><title>A post</title><link>${url}</link><description>Excerpt.</description></item>
      <item><guid>93</guid><title>Different publication</title><link>https://other.wordpress.com/2026/11/05/other/</link></item>
    </channel></rss>`, 'read this')
    expect(item?.url).toBe(url)
    expect(item?.content).toBeUndefined()
    expect(detail.resolve(item!, 'F3')?.pathname).toBe('/rest/v1.1/sites/writer.wordpress.com/posts/slug:post-slug')
    const post = { URL: url, slug: 'post-slug', status: 'publish', type: 'post', has_password: false, content: '<p>Full body.</p>' }
    expect(detail.parse(JSON.stringify(post), item!)).toEqual({ text: post.content, format: 'html' })
    expect(detail.parse(JSON.stringify({ ...post, has_password: true }), item!)).toBeUndefined()
  })

  it('discovers Ghost public posts using the selected publication for both reads', async () => {
    const route = wave4D09SearchRoutes.find(route => route.sourceName === 'Ghost出版平台')
    if (!route?.instance || !route.read) throw new Error('Expected Ghost instance search')
    const site = new URL('https://ghost.example/news/')
    const query = "editor's note"
    const endpoint = route.resolve(query, site)!
    const urls: string[] = []
    const items = await route.read(endpoint, async (url) => {
      urls.push(url.origin + url.pathname)
      if (url.pathname === '/news/') return `<script data-ghost="${site.href}"
        data-api="https://publication.ghost.io/news/ghost/api/content/" data-key="${'a'.repeat(26)}"></script>`
      expect(url.searchParams.get('filter')).toBe("visibility:public+title:~'editor\\'s note'")
      return JSON.stringify({ posts: [{
        id: 'post', title: 'Publication note', url: `${site.href}post/`, visibility: 'public', access: true, html: '<p>Full note.</p>',
      }] })
    }, query)
    expect(urls).toEqual([site.href, `${site.href}ghost/api/content/posts/`])
    expect(items[0]?.content).toEqual({ format: 'html', text: '<p>Full note.</p>' })
  })

  it('searches a NodeBB installation and reads the matched reply at its native topic index', async () => {
    const search = wave4D09SearchRoutes.find(route => route.sourceName === 'NodeBB论坛通用')
    const detail = wave4D09DetailRoutes.find(route => route.sourceName === 'NodeBB论坛通用')
    if (!search?.instance || !search.read || !detail?.instance || !detail.read) throw new Error('Expected NodeBB instance routes')
    const instance = new URL('https://forum.example/community/')
    const searchUrl = search.resolve('Linux', instance)!
    expect(searchUrl.href).toBe(`${instance.href}api/search?term=Linux&in=titlesposts&showAs=posts`)
    const [item] = await search.read(searchUrl, async () => JSON.stringify({
      posts: [{ pid: 92, tid: 15, topic: { tid: 15, title: 'Linux &amp; friends' } }],
    }), 'Linux')
    expect(item).toMatchObject({ url: `${instance.href}post/92`, title: 'Linux & friends' })
    const target = detail.resolve(item!, 'F3', instance)!
    expect(target.href).toBe(`${instance.href}api/post/92`)
    const urls: string[] = []
    await expect(detail.read(target, async (url) => {
      urls.push(url.href)
      if (urls.length === 1) return JSON.stringify('/community/topic/15/linux-and-friends/4')
      return JSON.stringify({ tid: 15, mainPid: 42, posts: [
        { pid: 42, tid: 15, content: '<p>First post.</p>' }, { pid: 92, tid: 15, content: '<p>Exact reply.</p>' },
      ] })
    }, item!)).resolves.toEqual({ text: '<p>Exact reply.</p>', format: 'html' })
    expect(urls).toEqual([target.href, `${instance.href}api/topic/15/linux-and-friends/4`])
    const remote = vi.fn().mockResolvedValue(JSON.stringify('https://other.example/community/topic/15/linux-and-friends/4'))
    await expect(detail.read(target, remote, item!)).resolves.toBeUndefined()
    expect(remote).toHaveBeenCalledTimes(1)
  })

  it('searches a Substack publication and withholds paid, partial, and unrelated post bodies', async () => {
    const search = wave4D09SearchRoutes.find(route => route.sourceName === 'Substack' && route.instance)
    const detail = wave4D09DetailRoutes.find(route => route.sourceName === 'Substack' && route.instance)
    if (!search?.instance || !search.read || !detail?.instance || !detail.parse) throw new Error('Expected Substack instance routes')
    const instance = new URL('https://example.substack.com/')
    const searchUrl = search.resolve('Fifth edition', instance)!
    const post = { id: 92, publication_id: 15, title: 'Fifth edition', slug: 'fifth-edition', canonical_url: `${instance.href}p/fifth-edition` }
    expect(searchUrl.href).toBe(`${instance.href}api/v1/archive?search=Fifth+edition&limit=15`)
    const [item] = await search.read(searchUrl, async () => JSON.stringify({ posts: [post] }), 'Fifth edition')
    expect(detail.resolve(item!, 'F5', instance)?.href).toBe(`${instance.href}api/v1/posts/fifth-edition`)
    const body = { ...post, audience: 'everyone', is_published: true, free_unlock_required: false, is_geoblocked: false, body_html: '<p>Edition text.</p>' }
    expect(detail.parse(JSON.stringify(body), item!)).toEqual({ text: body.body_html, format: 'html' })
    expect(detail.parse(JSON.stringify({ ...body, audience: 'only_paid' }), item!)).toBeUndefined()
    expect(detail.parse(JSON.stringify({ ...body, post_preview_limit: 100 }), item!)).toBeUndefined()
    expect(detail.parse(JSON.stringify({ ...body, id: 93 }), item!)).toBeUndefined()
    expect(fixedSearch('Substack').parse(JSON.stringify({ results: [post] }))).toEqual([item])
    expect(fixedDetail('Substack').resolve(item!, 'F5')?.href).toBe(`${instance.href}api/v1/posts/fifth-edition`)
    expect(fixedDetail('Substack').resolve({ ...item!, url: 'https://unknown.example/p/fifth-edition' }, 'F5')).toBeUndefined()
  })

  it('searches the public Blogspot feed and reads the exact canonical article body', async () => {
    const search = wave4D09SearchRoutes.find(route => route.sourceName === 'Blogger Blogspot')
    const detail = wave4D09DetailRoutes.find(route => route.sourceName === 'Blogger Blogspot')
    if (!search?.instance || !search.read || !detail?.instance || !detail.parse) throw new Error('Expected Blogger instance routes')
    const instance = new URL('https://example.blogspot.com/')
    const searchUrl = search.resolve('Android', instance)!
    const url = `${instance.href}2026/11/android.html`
    const blog = 'tag:blogger.com,1999:blog-7'
    const id = `${blog}.post-9007199254740999`
    const feed = { id: { $t: blog }, generator: { $t: 'Blogger' } }
    expect(searchUrl.href).toBe(`${instance.href}feeds/posts/default?q=Android&alt=json&max-results=15`)
    const [item] = await search.read(searchUrl, async () => JSON.stringify({ feed: { ...feed, entry: [
      { id: { $t: id }, title: { $t: 'Android' }, link: [{ rel: 'alternate', href: url }] },
    ] } }), 'Android')
    expect(item).toEqual({ id, title: 'Android', url })
    expect(detail.resolve(item!, 'F5', instance)?.href).toBe(url)
    expect(detail.parse(`<link rel="canonical" href="${url}"><div itemprop="articleBody"><p>Public text.</p></div>`, item!))
      .toEqual({ text: '<p>Public text.</p>', format: 'html' })
    expect(detail.parse(`<link rel="canonical" href="${url}"><div itemprop="description articleBody"><p>Legacy theme.</p></div>`, item!))
      .toEqual({ text: '<p>Legacy theme.</p>', format: 'html' })
    expect(detail.parse(`<link rel="canonical" href="${url.replace('https:', 'http:')}">
      <div class="post-body entry-content float-container" id="post-body-7"><p>Standard theme.</p></div>`, item!))
      .toEqual({ text: '<p>Standard theme.</p>', format: 'html' })
    expect(detail.parse(`<link rel="canonical" href="${instance.href}"><div itemprop="articleBody"><p>Other text.</p></div>`, item!)).toBeUndefined()
    await expect(search.read(searchUrl, async () => JSON.stringify({ feed: { ...feed, 'openSearch$totalResults': { $t: '0' } } }), 'Android')).resolves.toEqual([])
  })

  it('reads the Kit creator’s published archive and preserves subscriber access checks on details', async () => {
    const feed = wave4D09Inputs.get('ConvertKit Kit')
    const detail = wave4D09DetailRoutes.find(route => route.sourceName === 'ConvertKit Kit')
    if (!feed?.read || !detail?.instance || !detail.parse) throw new Error('Expected Kit publication routes')
    const site = new URL('https://writer.kit.com/')
    const endpoint = feed.resolve(site.href, 'F2')!
    const page = (kind: string, payload: object) => `<script>window.__PAGE__ = "creator-profile-v2/${kind}"; window.__PROPS__ = ${JSON.stringify({
      creatorProfileId: 9, poweredByUrl: 'https://kit.com/features/forms', canonicalUrl: site.href, ...payload,
    })};</script>`
    const post = { id: 22, title: 'Published broadcast', url: `${site.href}posts/broadcast`, status: 'published', isPaid: false }
    expect(endpoint.href).toBe(`${site.href}profile/posts`)
    expect(feed.resolve(site.href, 'F5')?.href).toBe(endpoint.href)
    const [item] = await feed.read(endpoint, async () => page('profile', { currentPageType: 'posts', recentPosts: [post] }))
    expect(item).toEqual({ id: '22', title: post.title, url: post.url })
    expect(detail.resolve(item!, 'F2', site)?.href).toBe(post.url)
    const content = '<p>Public broadcast.</p>'
    expect(detail.parse(page('post', { post, content, newsletter: { subscribersOnly: false } }), item!)).toEqual({ text: content, format: 'html' })
    expect(detail.parse(page('post', { post, content, newsletter: { subscribersOnly: true } }), item!)).toBeUndefined()
    expect(detail.parse(page('post', { post: { ...post, isPaid: true }, content, newsletter: { subscribersOnly: false } }), item!)).toBeUndefined()
  })
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
