// @vitest-environment jsdom
/** Write.as publishes a separate ranking for each blog owned by the connected account. */
import { afterEach, expect, it, vi } from 'vitest'
import { runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { writeAsStatsFeed } from '../../src/feed-sources/wave4/culture-writeas.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://write.as'
const account = origin + '/api/me'
const statsPath = '/me/c/my-blog/stats'
const command = writeAsStatsFeed.commands.F4!
if (command.driver !== 'local' || !command.authPage) throw new Error('Missing Write.as Top Posts reader')

function post(slug: string, title: string, views: number, blog = 'my-blog') {
  return `<tr><td><a href="/${blog}/${slug}">${title}</a></td><td class="num">${views}</td></tr>`
}

function stats(rows: string[], path = statsPath) {
  return `<div class="content-container snug"><h1 id="posts-header">Stats</h1>
    <header class="admin"><nav class="pager"><a class="selected" href="${path}">Stats</a></nav></header>
    <h3>Subscribers</h3><table><tr><td>Unrelated count</td></tr></table>
    <h3>Top ${rows.length} posts</h3><table class="classy export">
    <tr><th>Post</th><th>Total Views</th><th>Likes</th></tr>${rows.join('')}</table></div>`
}

async function collect(markup: string, finalActor = 'member',
  detail?: { id: string; post: { slug: string; paid: boolean; body: string } },
) {
  const fixture = (actor: string) => {
    vi.stubGlobal('location', new URL(account))
    document.body.replaceChildren()
    const body = document.createElement('pre')
    body.textContent = JSON.stringify({ code: 200, data: actor ? { username: actor } : {} })
    document.body.append(body)
  }
  fixture('member')
  let loaded = false
  const page = feedPageFixture({
    goto: async (url: string) => {
      expect(url).toBe(account)
      fixture(loaded ? finalActor : 'member')
      loaded = true
    },
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
  })
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = new Request(input, init)
    expect(request.credentials).toBe('include')
    if (request.url === origin + statsPath) return new Response(markup, { headers: { 'content-type': 'text/html' } })
    expect(request.url).toBe(origin + '/api/collections/my-blog/posts/first')
    if (!detail) throw new Error('Unexpected Write.as article read')
    return Response.json({ code: 200, data: { id: '9oredv99ksaldn6f', ...detail.post } })
  }))
  if (!command.authPage) throw new Error('Missing Write.as actor check')
  const accountKey = await feedPageActorKey(writeAsStatsFeed.id, command.authPage, page)
  const operation = detail ? writeAsStatsFeed.detail?.command : command
  if (!operation) throw new Error('Missing Write.as native read operation')
  return runFeedCommand(writeAsStatsFeed, operation, page, 30, 50_000, detail?.id ?? origin + '/my-blog/', {
    ...(accountKey && { accountKey }), timeoutMs: 2_000, signal: AbortSignal.timeout(2_000),
  })
}

afterEach(() => vi.unstubAllGlobals())

it('retains the selected native Top Posts order and view counts', async () => {
  await expect(collect(stats([post('first', 'First', 51), post('second', 'Second', 14)]))).resolves.toEqual([
    { id: 'my-blog:first', title: 'First', url: origin + '/my-blog/first', summary: '#1 · 51 all-time views' },
    { id: 'my-blog:second', title: 'Second', url: origin + '/my-blog/second', summary: '#2 · 14 all-time views' },
  ])
  await expect(collect(stats([]))).resolves.toEqual([])
})

it('rejects another blog, a nonranked table, and a switched browser account', async () => {
  await expect(collect(stats([], '/me/c/another/stats'))).rejects.toThrow('selected blog')
  await expect(collect(stats([post('wrong', 'Different blog', 51, 'another')]))).rejects.toThrow('Invalid Write.as ranked post')
  await expect(collect(stats([post('first', 'First', 1), post('second', 'Second', 5)]))).rejects.toThrow('Invalid Write.as ranked post')
  await expect(collect(stats([post('first', 'First', 1)]), 'different-member')).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('opens the exact retained ranking item only when its body is visible', async () => {
  const markup = stats([post('first', 'First', 51)])
  const selected = { id: 'my-blog:first', post: { slug: 'first', paid: false, body: 'Native article text.' } }
  await expect(collect(markup, 'member', selected)).resolves.toMatchObject([{
    id: 'my-blog:first', content: { format: 'text', text: 'Native article text.' },
  }])
  await expect(collect(markup, 'member', { ...selected, post: { ...selected.post, paid: true } })).resolves.toEqual([
    { id: 'my-blog:first', title: 'First', url: origin + '/my-blog/first', summary: '#1 · 51 all-time views' },
  ])
  await expect(collect(markup, 'member', { ...selected, post: { ...selected.post, slug: 'wrong' } }))
    .rejects.toThrow('returned a different ranked post')
  await expect(collect(markup, 'member', { ...selected, id: 'my-blog:not-ranked' })).resolves.toEqual([])
  await expect(collect(markup, 'another-member', selected)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})
