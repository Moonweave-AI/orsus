import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { loadOpenCliCommand, runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageActorKey, FeedAuthRequiredError, FeedPublicVerificationRequiredError, type FeedCommand, type LocalFeedReader } from '../../src/feed-descriptor.ts'
import { wave4D09Feeds } from '../../src/feed-sources/wave4/d09.ts'

const source = wave4D09Feeds.find(source => source.sourceName === 'LessWrong')!
const command = source.commands.F2!
if (command.driver !== 'local') throw new Error('Expected the LessWrong browser reader')
const read = command.read
const currentUser = { _id: 'Account1' }
const account = { data: { currentUser } }

function following(results: readonly object[], cutoff: string | null = null, endOffset = 0, user = currentUser) {
  return { data: { currentUser: user, UltraFeedSubscriptions: { cutoff, endOffset, results } } }
}

function responseSequence(command: Extract<FeedCommand, { driver: 'local' }>) {
  return (...responses: Response[]) => {
    const sessionFetch = vi.fn<typeof fetch>()
    for (const response of responses) sessionFetch.mockResolvedValueOnce(response)
    return command.read({ page: null, fetch, sessionFetch, args: {} })
  }
}

describe('Stack Overflow Saves', () => {
  const origin = 'https://stackoverflow.com'
  const command = wave4D09Feeds.find(source => source.sourceName === 'Stack Overflow')?.commands.F6
  if (command?.driver !== 'local') throw new Error('Expected the Stack Overflow Saves reader')
  const bootstrap = (user: object) => `<script type="application/json" data-role="module-args" data-module-name="args/options.mod">${JSON.stringify({
    options: { site: { name: 'Stack Overflow' }, user },
  })}</script>`
  const current = bootstrap({ userId: 42, isAnonymous: false })
  const savedQuestion = `<div class="js-saves-post-summary" data-post-id="81">
    <h3 class="s-post-summary--content-title"><a class="s-link" href="/questions/81/a-question">A question</a></h3></div>`
  const savedAnswer = `<div class="js-saves-post-summary" data-post-id="81">
    <h3 class="s-post-summary--content-title"><a class="s-link" href="/questions/81/a-question">A question</a></h3>
    <div class="s-post-summary--answer" data-post-id="82"><a class="js-post-summary-answer-link"
      href="/questions/81/a-question/82?r=Saves_AllUserSaves#82">Saved answer</a></div>
    <div class="d-none"><p class="js-saved-post-note">Hidden template</p></div>
    <div><p class="js-saved-post-note">Remember the exact answer.</p></div></div>`
  const saves = (rows: string, next = '', actor = current) => `${actor}<main class="js-saves-page">
    <h1 class="js-saves-list-header">All saves</h1><div class="js-saves-count" data-saves-count="${rows ? '2' : '0'}"></div>
    <div class="js-saves-post-list">${rows}</div>${next}</main>`

  it('reads saved questions and answers in platform order with bounded pagination', async () => {
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const page = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`) } as IPage
    const requested: string[] = []
    const sessionFetch: typeof fetch = async (target) => {
      const url = new URL(requestUrl(target))
      requested.push(url.href)
      if (url.pathname === '/help/saves') return new Response(current)
      if (url.searchParams.get('page') === '1') return new Response(saves(savedQuestion,
        '<a class="s-pagination--item" rel="next" href="/users/saves/42/all?sort=Added&amp;page=2">Next</a>'))
      return new Response(saves(savedQuestion + savedAnswer))
    }
    try {
      expect(command.authCookies?.names).toEqual(['acct'])
      await expect(command.authCookies?.verifyActor?.(sessionFetch, origin)).resolves.toBe('42')
      requested.length = 0
      await expect(command.read({ page, sessionFetch, fetch, args: {} })).resolves.toEqual([
        { id: '81', title: 'A question', url: `${origin}/questions/81` },
        { id: 'answer:82', title: 'A question', url: `${origin}/a/82`, summary: 'Private note\nRemember the exact answer.' },
      ])
      expect(requested).toEqual([
        `${origin}/help/saves`, `${origin}/users/saves/42/all?sort=Added&page=1`,
        `${origin}/users/saves/42/all?sort=Added&page=2`, `${origin}/help/saves`,
      ])
    } finally { dom.window.close() }
  })

  it('separates empty saves from sign-out, changed account, and a malformed list', async () => {
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const page = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`) } as IPage
    const collect = (...responses: string[]) => {
      const sessionFetch: typeof fetch = async () => new Response(responses.shift())
      return command.read({ page, sessionFetch, fetch, args: {} })
    }
    try {
      await expect(collect(bootstrap({ isAnonymous: true }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
      await expect(collect(current, saves(''), current)).resolves.toEqual([])
      await expect(collect(current, saves(savedQuestion, '', bootstrap({ userId: 43 })))).rejects.toBeInstanceOf(FeedAuthRequiredError)
      await expect(collect(current, current)).rejects.toThrow('Invalid Stack Overflow Saves page')
      await expect(collect(current, saves(savedQuestion,
        '<a class="s-pagination--item" rel="next" href="/users/saves/43/all?page=2">Next</a>')))
        .rejects.toThrow('Invalid Stack Overflow Saves page cursor')
    } finally { dom.window.close() }
  })

  it('reads only native Recently Viewed Posts under the same signed-in account', async () => {
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const page = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]): unknown =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`) } as IPage
    const history = (items: string, actor = current) => `${actor}<aside id="sidebar"><section>
      <h3>Recently Viewed Posts</h3>${items}</section><section><h3>Hot Questions</h3>
      <a href="/questions/111/not-history">Hot question</a></section></aside>`
    const collect = (body: string, final = current) => {
      const responses = [current, body, final]
      const sessionFetch: typeof fetch = async () => new Response(responses.shift())
      return command.read({ page, sessionFetch, fetch, args: { view: 'history' } })
    }
    const rows = '<a href="/questions/81/a-question">One</a><a href="https://example.org/questions/82/foreign">Foreign</a>'
    try {
      expect(command.inputChoices?.values).toEqual(['favorites', 'history'])
      await expect(loadOpenCliCommand(command)).resolves.toMatchObject({ args: [{ name: 'view' }], access: 'read' })
      await expect(collect(history(rows))).resolves.toEqual([{ id: '81', title: 'One', url: `${origin}/questions/81` }])
      await expect(collect(history('<p>No recently viewed posts.</p>'))).resolves.toEqual([])
      await expect(collect(history(rows, bootstrap({ userId: 43 })))).rejects.toBeInstanceOf(FeedAuthRequiredError)
      await expect(collect(history(rows), bootstrap({ isAnonymous: true }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
      await expect(collect(current)).rejects.toThrow('Recently Viewed Posts is unavailable')
    } finally { dom.window.close() }
  })
})

describe('Ghost staff analytics', () => {
  const command = wave4D09Feeds.find(source => source.sourceName === 'Ghost出版平台')?.commands.F4
  if (command?.driver !== 'local') throw new Error('Expected the Ghost stats reader')
  const instance = 'https://writer.example'
  const account = (digit: string) => Response.json({ users: [{ id: digit.repeat(24) }] })
  const post = (digit: string, visits: number) => ({ post_id: digit.repeat(24), post_type: 'post', url_exists: true,
    title: `Article ${digit}`, pathname: `/article-${digit}/`, visits })

  it('preserves the selected publication’s staff-only visitor ranking', async () => {
    const requested: URL[] = []
    const sessionFetch: typeof fetch = async (target, init) => {
      const url = new URL(requestUrl(target))
      requested.push(url)
      expect(new Headers(init?.headers).get('origin')).toBe(instance)
      if (url.pathname.endsWith('/users/me/')) return account('3')
      return Response.json({ stats: [post('9', 28), { ...post('5', 27), url_exists: false }, post('7', 24)] })
    }
    expect(command.instance?.authCookies).toEqual(['ghost-admin-api-session'])
    expect(command.instance?.authCookiesAtLoginPath).toBe(true)
    await expect(command.instance?.verifyActor?.(sessionFetch, instance)).resolves.toBe('3'.repeat(24))
    requested.length = 0
    await expect(command.read({ page: null, fetch, sessionFetch, instance, args: {} })).resolves.toEqual([
      { id: '9'.repeat(24), title: 'Article 9', url: `${instance}/article-9/` },
      { id: '7'.repeat(24), title: 'Article 7', url: `${instance}/article-7/` },
    ])
    expect(requested.map(url => url.pathname)).toEqual([
      '/ghost/api/admin/users/me/', '/ghost/api/admin/stats/top-content/', '/ghost/api/admin/users/me/',
    ])
    expect(requested.every(url => url.origin === instance)).toBe(true)
    const params = requested[1]!.searchParams
    expect(params.get('post_type')).toBe('post')
    expect(params.get('timezone')).toBe('UTC')
    expect(Date.parse(params.get('date_to')!) - Date.parse(params.get('date_from')!)).toBe(6 * 86_400_000)
  })

  it('separates sign-out, denied access, empty data and a changed staff actor', async () => {
    const collect = (...responses: Response[]) => {
      const sessionFetch = vi.fn<typeof fetch>()
      for (const response of responses) sessionFetch.mockResolvedValueOnce(response)
      return command.read({ page: null, fetch, sessionFetch, instance, args: {} })
    }
    const unauthorized = Response.json({ errors: [{ type: 'NoPermissionError', message: 'Authorization failed' }] }, { status: 403 })
    await expect(collect(unauthorized)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(collect(account('3'), Response.json({ errors: [{ message: 'Insufficient role' }] }, { status: 403 })))
      .rejects.toThrow('Ghost Admin returned HTTP 403')
    await expect(collect(account('3'), Response.json({ stats: [] }), account('3'))).resolves.toEqual([])
    await expect(collect(account('3'), Response.json({ stats: [post('9', 1)] }), account('4')))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(collect(account('3'), Response.json({ stats: [{ ...post('9', 1), pathname: '//other.example/' }] })))
      .rejects.toThrow('Invalid Ghost popular post')
  })
})

describe('Medium account feeds', () => {
  const descriptor = wave4D09Feeds.find(source => source.sourceName === 'Medium')!
  const recommended = descriptor.commands.F1
  const following = descriptor.commands.F2
  const library = descriptor.commands.F6
  if (recommended?.driver !== 'local' || following?.driver !== 'local' || library?.driver !== 'local') {
    throw new Error('Expected the Medium account readers')
  }
  const actor = '123456789abc'
  const article = (id: string) => ({ id, title: `Article ${id}`, mediumUrl: `https://medium.com/p/${id}?source=following` })
  const first = article('112233445566')
  const second = article('aabbccddeeff')
  const respond = (data: object) => Response.json([{ data }])
  const viewer = (id = actor) => respond({ viewer: { id } })
  const item = (post: typeof first) => ({ id: post.id, title: post.title, url: `https://medium.com/p/${post.id}` })
  const run = (read: LocalFeedReader, sessionFetch: typeof fetch, view?: string) =>
    read({ page: null, args: { view }, fetch, sessionFetch })

  it('requests the signed-in Recommended view separately from Following', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(viewer())
      .mockResolvedValueOnce(respond({ webRecommendedFeed: { items: [{ post: first }] } })).mockResolvedValueOnce(viewer())
    await expect(run(recommended.read, sessionFetch)).resolves.toEqual([item(first)])
    expect(firstRequest(sessionFetch.mock.calls[1]?.[1]?.body).query).toContain('webRecommendedFeed')
  })

  it('reads only the signed-in Following feed and follows its own cursor', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(viewer())
      .mockResolvedValueOnce(respond({ followingFeed: { items: [{ post: first }], pagingInfo: { next: { from: 'cursor' } } } }))
      .mockResolvedValueOnce(respond({ followingFeed: { items: [{ post: first }, { post: second }] } }))
      .mockResolvedValueOnce(viewer())
    await expect(run(following.read, sessionFetch)).resolves.toEqual([item(first), item(second)])
    const request = (call: number) => firstRequest(sessionFetch.mock.calls[call]?.[1]?.body)
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual(Array(4).fill('https://medium.com/_/graphql'))
    expect(request(0).operationName).toBe('Viewer')
    expect(request(1).query).toContain('followingFeed')
    expect(request(2).variables).toEqual({ paging: { limit: 15, from: 'cursor' } })
    expect(request(3).operationName).toBe('Viewer')
  })

  it('reads Reading List and reading history from their separate native operations', async () => {
    const saved = (post: typeof first, id = actor, next: string | null = null) => respond({
      getPredefinedCatalog: {
        id: `predefined:${id}:READING_LIST`,
        itemsConnection: {
          items: [{ entity: { __typename: 'Post', ...post } }],
          paging: { nextPageCursor: next ? { id: next } : null },
        },
      },
    })
    const history = (id = actor, values: readonly object[] = [{ postId: second.id, post: second }]) => respond({
      viewer: { id, readingHistory: { postPreviewConnection: { postPreviews: values } } },
    })
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(viewer()).mockResolvedValueOnce(saved(first, actor, 'next-save'))
      .mockResolvedValueOnce(saved(second)).mockResolvedValueOnce(viewer())
    await expect(run(library.read, sessionFetch, 'saved')).resolves.toEqual([item(first), item(second)])
    const continuation = firstRequest(sessionFetch.mock.calls[2]?.[1]?.body)
    expect(continuation.operationName).toBe('ReadingListItems')
    expect(continuation.variables).toEqual({ id: actor, paging: { limit: 15, cursor: { id: 'next-save' } } })
    const reading = vi.fn<typeof fetch>().mockResolvedValueOnce(viewer())
      .mockResolvedValueOnce(history()).mockResolvedValueOnce(viewer())
    await expect(run(library.read, reading, 'history')).resolves.toEqual([item(second)])
    expect(firstRequest(reading.mock.calls[1]?.[1]?.body).operationName).toBe('ReadingHistory')
    const empty = vi.fn<typeof fetch>().mockResolvedValueOnce(viewer())
      .mockResolvedValueOnce(history(actor, [])).mockResolvedValueOnce(viewer())
    await expect(run(library.read, empty, 'history')).resolves.toEqual([])
    const wrongList = vi.fn<typeof fetch>().mockResolvedValueOnce(viewer()).mockResolvedValueOnce(saved(first, '000000000001'))
    await expect(run(library.read, wrongList, 'saved')).rejects.toThrow('Invalid Medium Reading List')
  })

  it('distinguishes the fixed actor probe, signed-out session, and site challenge', async () => {
    const actorProbe = vi.fn<typeof fetch>().mockResolvedValueOnce(viewer())
    await expect(following.authCookies?.verifyActor?.(actorProbe, 'https://medium.com')).resolves.toBe(actor)
    expect(actorProbe).toHaveBeenCalledWith('https://medium.com/_/graphql', { method: 'POST' })
    const guest = vi.fn<typeof fetch>().mockResolvedValueOnce(respond({ viewer: null }))
    await expect(run(following.read, guest)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const challenge = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<html>Verify</html>', { status: 403 }))
    await expect(run(following.read, challenge)).rejects.toThrow('Medium returned HTTP 403')
    const changed = vi.fn<typeof fetch>().mockResolvedValueOnce(viewer())
      .mockResolvedValueOnce(respond({ followingFeed: { items: [{ post: first }] } })).mockResolvedValueOnce(viewer('000000000001'))
    await expect(run(following.read, changed)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('LessWrong Following', () => {
  it('uses the signed-in provider view and retains posts and comments with their own identities', async () => {
    const cutoff = '2026-09-11T06:05:00.000Z'
    const post = { _id: 'Post1', title: 'A followed article', postedAt: '2026-09-12T07:01:00.000Z', contents: { html: '<p>Article.</p>' } }
    const comment = { _id: 'Reply1', postId: 'Post1', postedAt: cutoff, contents: { html: '<p>Reply.</p>' } }
    const article = { type: 'feedPost', feedPost: { post } }
    const reply = { type: 'feedCommentThread', feedCommentThread: { post, comments: [comment] } }
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(account))
      .mockResolvedValueOnce(Response.json(following([article, { type: 'feedMarker' }, { type: 'feedSubscriptionSuggestions' }], cutoff, 1)))
      .mockResolvedValueOnce(Response.json(following([article, reply])))
    await expect(read({ page: null, args: {}, fetch, sessionFetch })).resolves.toEqual([
      { id: 'Post1', title: post.title, url: 'https://www.lesswrong.com/posts/Post1', publishedAt: post.postedAt, content: { format: 'html', text: '<p>Article.</p>' } },
      { id: 'Reply1', title: post.title, url: 'https://www.lesswrong.com/posts/Post1#Reply1', publishedAt: cutoff, content: { format: 'html', text: '<p>Reply.</p>' } },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual(Array(3).fill('https://www.lesswrong.com/graphql'))
    const continuation = sessionFetch.mock.calls[2]?.[1]?.body
    expect(typeof continuation === 'string' ? jsonObject(continuation).variables : undefined).toEqual({ limit: 12, offset: 1, cutoff })
    expect(command.authCookies?.names).toEqual(['loginToken'])
  })

  it('distinguishes a signed-out session from an empty feed or a GraphQL rejection', async () => {
    const signedOut = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: { currentUser: null } }))
    await expect(read({ page: null, args: {}, fetch, sessionFetch: signedOut })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(signedOut).toHaveBeenCalledTimes(1)
    const empty = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(Response.json(following([])))
    await expect(read({ page: null, args: {}, fetch, sessionFetch: empty })).resolves.toEqual([])
    const invalid = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(Response.json({ errors: [{ message: 'Malformed query' }] }))
    await expect(read({ page: null, args: {}, fetch, sessionFetch: invalid })).rejects.toThrow('LessWrong rejected the query')
  })

  it('discards a read if the account changes between requests', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(account))
      .mockResolvedValueOnce(Response.json(following([], null, 0, { _id: 'Account2' })))
    await expect(read({ page: null, args: {}, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Patreon Following', () => {
  const origin = 'https://www.patreon.com'
  const command = wave4D09Feeds.find(source => source.sourceName === 'Patreon')?.commands.F2
  if (command?.driver !== 'local') throw new Error('Expected the Patreon Following reader')
  const actor = (id = '42') => Response.json({ data: { type: 'user', id } })
  const post = (id: string, canView: boolean) => ({
    id, type: 'post',
    attributes: {
      title: `Post ${id}`, current_user_can_view: canView,
      content: `<p>Body ${id}</p><img src="https://storage.example/attachment?token=private">`,
      patreon_url: `${origin}/posts/post-${id}`, teaser_text: `Teaser ${id}`, published_at: '2026-10-05T10:00:00Z',
    },
  })
  const stream = (data: unknown[], next?: string) => Response.json({ data, links: { next } })

  it('reads only the account Following stream and omits locked body text', async () => {
    const requests: URL[] = []
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const page = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      Promise.resolve().then(() => dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`)) } as IPage
    const sessionFetch: typeof fetch = async (target) => {
      const url = new URL(requestUrl(target))
      requests.push(url)
      expect(url.origin).toBe(origin)
      if (url.pathname === '/api/current_user') return actor()
      expect(url.pathname).toBe('/api/stream')
      expect(url.searchParams.get('filter[is_following]')).toBe('true')
      const cursor = url.searchParams.get('page[cursor]')
      if (cursor === 'null') return stream([post('91', true)], '/api/stream?page%5Bcursor%5D=second&filter%5Bis_following%5D=false')
      expect(cursor).toBe('second')
      return stream([post('91', true), post('92', false)])
    }
    try {
      expect(command.authCookies?.names).toEqual(['session_id'])
      await expect(command.authCookies?.verifyActor?.(sessionFetch, origin)).resolves.toBe('42')
      requests.length = 0
      await expect(command.read({ page, fetch, sessionFetch, args: {} })).resolves.toEqual([
        { id: '91', title: 'Post 91', url: `${origin}/posts/post-91`, summary: 'Teaser 91',
          publishedAt: '2026-10-05T10:00:00.000Z', content: { format: 'text', text: 'Body 91' } },
        { id: '92', title: 'Post 92', url: `${origin}/posts/post-92`, summary: 'Teaser 92', publishedAt: '2026-10-05T10:00:00.000Z' },
      ])
      expect(requests.map(url => url.pathname)).toEqual(['/api/current_user', '/api/stream', '/api/stream', '/api/current_user'])
    } finally { dom.window.close() }
  })

  it('separates signed-out, empty, switched and cross-origin requests', async () => {
    const run = responseSequence(command)
    await expect(run(new Response(null, { status: 401 }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(run(actor(), stream([]), actor())).resolves.toEqual([])
    await expect(run(actor(), stream([post('91', true)]), actor('43'))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(run(actor(), stream([], 'https://other.example/api/stream?page%5Bcursor%5D=second')))
      .rejects.toThrow('Invalid Patreon Following cursor')
  })
})

describe('Patreon member-visible creator updates', () => {
  const origin = 'https://www.patreon.com'
  const creator = `${origin}/cw/artist/posts`
  const command = wave4D09Feeds.find(source => source.sourceName === 'Patreon')?.commands.F5
  if (command?.driver !== 'local') throw new Error('Expected the Patreon creator reader')
  const actor = (id = '42') => Response.json({ data: { type: 'user', id } })
  const campaign = (handle = 'artist', member = true) => Response.json({
    data: [{ type: 'campaign', id: '51', attributes: {
      url: `${origin}/c/${handle}`, current_user_is_free_member: false, current_user_has_paid_entitlement: member,
    } }],
  })
  const post = (id: string, canView: boolean, campaign = '51', linkId = id) => ({
    id, type: 'post', relationships: { campaign: { data: { id: campaign, type: 'campaign' } } },
    attributes: {
      title: `Post ${id}`, current_user_can_view: canView, url: `${origin}/posts/update-${linkId}`,
      content_json_string: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph',
        content: [{ type: 'text', text: `Visible article ${id}` },
          { type: 'image', attrs: { src: 'https://storage.example/signed-media?token=private' } }],
      }] }),
    },
  })
  const list = (data: unknown[], next?: string) => Response.json({ data, links: { next } })
  const collect = (...responses: Response[]) => {
    const sessionFetch = vi.fn<typeof fetch>()
    for (const response of responses) sessionFetch.mockResolvedValueOnce(response)
    return { result: command.read({ page: null, sessionFetch, fetch, args: { creator } }), sessionFetch }
  }

  it('keeps readable creator articles in native order across the page cursor', async () => {
    const next = '/api/posts?filter%5Bcampaign_id%5D=51&page%5Bcursor%5D=second'
    const { result, sessionFetch } = collect(actor(), campaign(), list([post('91', true), post('92', false)], next),
      list([post('90', true)]), actor())
    await expect(loadOpenCliCommand(command)).resolves.toMatchObject({ args: [{ name: 'creator', required: true }], access: 'read' })
    await expect(result).resolves.toEqual(['91', '90'].map(id => ({
      id, title: `Post ${id}`, url: `${origin}/posts/update-${id}`,
      content: { text: `Visible article ${id}`, format: 'text' },
    })))
    const requests = sessionFetch.mock.calls.map(([target]) => new URL(requestUrl(target)))
    expect(requests.map(url => url.pathname)).toEqual(['/api/current_user', '/api/campaigns', '/api/posts', '/api/posts', '/api/current_user'])
    expect(requests[1]?.searchParams.get('filter[vanity]')).toBe('artist')
    expect(requests[3]?.searchParams.get('filter[campaign_id]')).toBe('51')
    expect(requests[3]?.searchParams.get('page[cursor]')).toBe('second')
  })

  it('refuses a different creator, post, cursor or current account', async () => {
    await expect(collect(new Response(null, { status: 401 })).result).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(collect(actor(), campaign('other')).result).rejects.toThrow('Invalid Patreon creator campaign')
    await expect(collect(actor(), campaign(), list([post('91', true, '52')])).result).rejects.toThrow('Invalid Patreon creator post')
    await expect(collect(actor(), campaign(), list([post('91', true, '51', '92')])).result).rejects.toThrow('Invalid Patreon creator post')
    await expect(collect(actor(), campaign(), list([], '/api/posts?filter%5Bcampaign_id%5D=52&page%5Bcursor%5D=second')).result)
      .rejects.toThrow('Invalid Patreon creator posts cursor')
    await expect(collect(actor(), campaign(), list([post('91', true)]), actor('43')).result)
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    const unsignedCreator = collect(actor(), campaign('artist', false), actor())
    await expect(unsignedCreator.result).resolves.toEqual([])
    expect(unsignedCreator.sessionFetch.mock.calls.map(([url]) => new URL(requestUrl(url)).pathname))
      .toEqual(['/api/current_user', '/api/campaigns', '/api/current_user'])
  })
})

describe('Patreon Saved posts', () => {
  const origin = 'https://www.patreon.com'
  const command = wave4D09Feeds.find(source => source.sourceName === 'Patreon')?.commands.F6
  if (command?.driver !== 'local') throw new Error('Expected the Patreon Saved posts reader')
  const read = command.read
  const actor = (id = '42') => Response.json({ data: { type: 'user', id } })
  const post = (id: string) => ({ type: 'post', id, attributes: {
    title: `Saved ${id}`, url: `/posts/saved-${id}`, published_at: '2026-11-01T15:10:00Z',
    current_user_can_view: false, teaser_text: 'Public preview', content: 'Never returned',
  } })
  const bookmark = (id: string) => ({ type: 'bookmark', id: `bookmark-${id}`, relationships: { post: { data: { type: 'post', id } } } })
  const list = (data: readonly unknown[], included: readonly unknown[] = [], next?: string) => Response.json({ data, included,
    links: { next } })
  const collect = (...responses: Response[]) => {
    const sessionFetch = vi.fn<typeof fetch>()
    for (const response of responses) sessionFetch.mockResolvedValueOnce(response)
    return { result: read({ page: null, sessionFetch, fetch, args: {} }), sessionFetch }
  }

  it('reads only bookmarked post relationships across two native pages', async () => {
    const first = list([bookmark('92'), bookmark('91')], [post('91'), post('92'), post('999')],
      '/api/bookmarks?page%5Bcursor%5D=second&include=unrelated')
    const second = list([bookmark('91'), bookmark('90')], [post('90'), post('91')])
    const { result, sessionFetch } = collect(actor(), first, second, actor())
    await expect(result).resolves.toEqual(['92', '91', '90'].map(id => ({
      id, title: `Saved ${id}`, url: `${origin}/posts/saved-${id}`, publishedAt: '2026-11-01T15:10:00.000Z', summary: 'Public preview',
    })))
    const urls = sessionFetch.mock.calls.map(([target]) => new URL(requestUrl(target)))
    expect(urls.map(url => url.pathname)).toEqual(['/api/current_user', '/api/bookmarks', '/api/bookmarks', '/api/current_user'])
    expect(urls[2]?.searchParams.get('page[cursor]')).toBe('second')
    expect(urls[2]?.searchParams.get('include')).toBe('post')
  })

  it('requires a stable account and distinguishes empty bookmarks from missing post data', async () => {
    await expect(collect(new Response(null, { status: 401 })).result).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(collect(actor(), list([]), actor()).result).resolves.toEqual([])
    await expect(collect(actor(), list([]), actor('43')).result).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(collect(actor(), list([bookmark('91')], [post('92')])).result).rejects.toThrow('Missing Patreon saved post')
    await expect(collect(actor(), list([], [], 'https://other.example/api/bookmarks?page%5Bcursor%5D=second')).result)
      .rejects.toThrow('Invalid Patreon Saved posts cursor')
  })
})

describe('Gumroad subscription updates', () => {
  const origin = 'https://gumroad.com'
  const command = wave4D09Feeds.find(source => source.sourceName === 'Gumroad')?.commands.F2
  if (command?.driver !== 'local') throw new Error('Expected the Gumroad subscription updates reader')
  const libraryPath = '/library?subscriptions_only=true'
  const downloadPath = `/d/${'a'.repeat(32)}`
  const actor = { id: 'Buyer_01234==', confirmed: true }
  const inertia = (component: string, url: string, props: object) => Response.json({
    component, url, props: { logged_in_user: actor, ...props },
  })
  const identity = (user: object | null = actor) => inertia('Discover/Index', '/discover', { logged_in_user: user })
  const card = (id: string, downloadUrl: string | null) => ({
    purchase: { id, download_url: downloadUrl, subscription: { status: 'active' } },
    product: { name: 'Subscribed publication' },
  })
  const libraryPage = (page: number, pages: number, from: number, count: number, results: readonly ReturnType<typeof card>[]) =>
    inertia('Library/Index', page === 1 ? libraryPath : `${libraryPath}&page=${page}`, {
      search: { subscriptions_only: true }, pagination: { page, pages, from, to: results.length ? from + results.length - 1 : 0,
        count }, results,
    })
  const library = (downloadUrl: string | null = origin + downloadPath) => libraryPage(1, 1, 1, 2, [
    card('subscription:Billing_01==', null), card('Purchase_001==', downloadUrl),
  ])
  const purchase = (id = 'Purchase_001==', path = downloadPath) => inertia('UrlRedirects/DownloadPage', path, {
    purchase: { id, email: 'account@example.test' },
    content: { posts: [
      { id: 'Post_000001==', name: 'Older update', action_at: '2026-10-05T10:00:00Z', view_url: `${origin}/p/private?purchase_id=${id}` },
      { id: 'Post_000002==', name: 'Newer update', action_at: '2026-10-06T10:00:00Z' },
    ] },
  })

  it('reads subscription post metadata while keeping delivery grants inside the account session', async () => {
    const requests: URL[] = []
    const sessionFetch: typeof fetch = async (target, init) => {
      const url = new URL(requestUrl(target))
      requests.push(url)
      expect(url.origin).toBe(origin)
      expect(new Headers(init?.headers).get('x-inertia')).toBe('true')
      if (url.pathname === '/discover') return identity()
      if (url.pathname === '/library') return library()
      if (url.pathname === downloadPath) return purchase()
      throw new Error('Unexpected Gumroad request')
    }
    expect(command.authCookies?.names).toEqual(['_gumroad_app_session'])
    await expect(command.authCookies?.verifyActor?.(sessionFetch, origin)).resolves.toBe(actor.id)
    requests.length = 0
    await expect(command.read({ page: null, fetch, sessionFetch, args: {} })).resolves.toEqual([
      { id: 'Post_000002==', title: 'Newer update', publishedAt: '2026-10-06T10:00:00.000Z',
        summary: 'Gumroad · Subscribed publication · Newer update' },
      { id: 'Post_000001==', title: 'Older update', publishedAt: '2026-10-05T10:00:00.000Z',
        summary: 'Gumroad · Subscribed publication · Older update' },
    ])
    expect(requests.map(url => url.pathname + url.search)).toEqual(['/discover', libraryPath, downloadPath, '/discover'])
  })

  it('rejects signed-out, switched and mismatched purchases before disclosing posts', async () => {
    const run = responseSequence(command)
    await expect(run(identity(null))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(run(identity(), library(null), identity())).resolves.toEqual([])
    await expect(run(identity(), library('https://other.example' + downloadPath)))
      .rejects.toThrow('Invalid Gumroad subscription purchase')
    await expect(run(identity(), library(), purchase('Other_Purchase=='))).rejects.toThrow('Invalid Gumroad purchase posts')
    await expect(run(identity(), library(), purchase(), identity({ ...actor, id: 'Another_Actor==' })))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('loads every entitled subscription from later pages before opening updates', async () => {
    const paths = ['a', 'b', 'c', 'd'].map(hex => `/d/${hex.repeat(32)}`)
    const ids = paths.map((_, i) => `Purchase_00${i + 1}==`)
    const cards = paths.map((path, i) => card(ids[i]!, origin + path))
    const requests: string[] = []
    const sessionFetch: typeof fetch = async (target) => {
      const url = new URL(requestUrl(target))
      requests.push(url.pathname + url.search)
      if (url.pathname === '/discover') return identity()
      if (url.pathname === '/library') {
        return url.searchParams.has('page') ? libraryPage(2, 2, 3, 4, cards.slice(2)) : libraryPage(1, 2, 1, 4, cards.slice(0, 2))
      }
      const index = paths.indexOf(url.pathname)
      if (index < 0) throw new Error('Unexpected Gumroad request')
      return inertia('UrlRedirects/DownloadPage', url.pathname, {
        purchase: { id: ids[index] },
        content: { posts: [{ id: `Native_Post_0${index + 1}==`, name: `Update ${index + 1}`, action_at: `2026-11-0${index + 1}T10:00:00Z` }] },
      })
    }
    const result = await command.read({ page: null, fetch, sessionFetch, args: {} })
    expect(result).toMatchObject([
      { id: 'Native_Post_04==', title: 'Update 4' }, { id: 'Native_Post_03==', title: 'Update 3' },
      { id: 'Native_Post_02==', title: 'Update 2' }, { id: 'Native_Post_01==', title: 'Update 1' },
    ])
    expect(requests).toEqual(['/discover', libraryPath, `${libraryPath}&page=2`, ...paths, '/discover'])
  })

  it('rejects non-progressing or over-budget subscriptions without reading a partial set', async () => {
    const selected = card('Purchase_001==', origin + downloadPath)
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(identity())
      .mockResolvedValueOnce(libraryPage(1, 2, 1, 2, [selected]))
      .mockResolvedValueOnce(libraryPage(2, 2, 2, 2, [selected]))
    await expect(command.read({ page: null, fetch, sessionFetch, args: {} })).rejects.toThrow('Invalid Gumroad subscription purchase')
    expect(sessionFetch).toHaveBeenCalledTimes(3)
    sessionFetch.mockReset()
      .mockResolvedValueOnce(identity())
      .mockResolvedValueOnce(libraryPage(1, 300, 1, 300, [selected]))
    await expect(command.read({ page: null, fetch, sessionFetch, args: {} })).rejects.toThrow('Gumroad subscriptions exceed the read budget')
    expect(sessionFetch).toHaveBeenCalledTimes(2)
  })
})

describe('NeoGAF public RSS', () => {
  const reader = wave4D09Feeds.find(source => source.sourceName === 'NeoGAF')?.commands.F3
  if (reader?.driver !== 'local') throw new Error('Expected the NeoGAF browser reader')

  it('reads official RSS in an anonymous browser and limits stable thread results', async () => {
    const dom = new JSDOM('', { url: 'https://www.neogaf.com/forums/', runScripts: 'outside-only' })
    const methods = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`) }
    const page = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(methods, key) })
    try {
      expect(reader.authentication).toBe('anonymous')
      const response = `<rss version="2.0"><channel><title>NeoGAF</title>
        <item><title>A thread &amp; discussion</title><link>https://www.neogaf.com/threads/topic.98/</link>
        <pubDate>Thu, 05 Nov 2026 12:30:00 GMT</pubDate><description><![CDATA[<p>Excerpt.</p>]]></description></item>
        <item><title>Another</title><link>https://www.neogaf.com/threads/another.99/</link></item></channel></rss>`
      const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(response))
      await expect(reader.read({ page, sessionFetch, fetch, args: { limit: 1 } })).resolves.toEqual([
        { id: '98', title: 'A thread & discussion', url: 'https://www.neogaf.com/threads/topic.98/',
          publishedAt: '2026-11-05T12:30:00.000Z', summary: 'Excerpt.' },
      ])
      expect(sessionFetch).toHaveBeenCalledWith('https://www.neogaf.com/forums/-/index.rss', {
        headers: { accept: 'application/rss+xml, application/xml, text/xml' },
      })
      const denied = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<html>Verify</html>', { status: 403 }))
      await expect(reader.read({ page, sessionFetch: denied, fetch, args: { limit: 1 } })).rejects.toThrow('NeoGAF RSS returned HTTP 403')
      const challenge = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<html>Verify</html>'))
      await expect(reader.read({ page, sessionFetch: challenge, fetch, args: { limit: 1 } })).rejects.toThrow('Invalid NeoGAF RSS')
    } finally { dom.window.close() }
  })
})

it('reads preview posts belonging to the selected Fishbowl Bowl without logging in', async () => {
  const origin = 'https://www.fishbowlapp.com'
  const command = wave4D09Feeds.find(source => source.sourceName === 'Fishbowl')?.commands.F3
  if (command?.driver !== 'local') throw new Error('Expected the Fishbowl Bowl reader')
  const card = (bowl: string, slug: string, excerpt: string) => `<article>
    <a href="/bowl/${bowl}">Bowl</a><div><a href="/post/${slug}">${excerpt}</a></div>
    <footer><a href="/post/${slug}">2 Comments</a><a href="/post/${slug}">19min</a></footer></article>`
  const first = card('consulting', 'a-post', 'A public preview')
  const second = card('consulting', 'another-post', 'Another preview')
  const outOfScope = card('marketing', 'other-bowl', 'A different Bowl')
  const unrelated = '<aside><a href="/post/recommended">Recommended</a></aside>'
  const pages = new Map([
    [`${origin}/bowl/consulting`, `<h1>Consulting</h1>${first}${outOfScope}${unrelated}<a href="/bowl/consulting/2">2</a>`],
    [`${origin}/bowl/consulting/2`, `<h1>Consulting</h1>${first}${second}`],
    [`${origin}/bowl/private`, '<h1>Private</h1><p>Join this Bowl to see posts</p>'],
  ])
  const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
  const page = {
    goto: vi.fn(async (url: string) => {
      dom.reconfigure({ url })
      dom.window.document.body.innerHTML = pages.get(url) ?? ''
    }),
    evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      Promise.resolve().then(() => dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`)),
  }
  try {
    const browserPage = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(page, key) })
    const read = (bowl: string) => command.read({ page: browserPage, fetch, args: { bowl } })
    expect(command.authentication).toBe('anonymous')
    await expect(read(`${origin}/bowl/consulting`)).resolves.toEqual([
      { id: 'a-post', title: 'A public preview', url: `${origin}/post/a-post`, summary: 'A public preview' },
      { id: 'another-post', title: 'Another preview', url: `${origin}/post/another-post`, summary: 'Another preview' },
    ])
    expect(page.goto.mock.calls.flat()).toEqual([`${origin}/bowl/consulting`, `${origin}/bowl/consulting/2`])
    await expect(read('https://other.example/bowl/consulting')).rejects.toThrow('Invalid Fishbowl Bowl selector')
    await expect(read('private')).rejects.toThrow('Fishbowl Bowl has no readable public preview')
  } finally { dom.window.close() }
})

it('preserves only the Fishbowl Most commented section order', async () => {
  const origin = 'https://www.fishbowlapp.com'
  const source = wave4D09Feeds.find(source => source.sourceName === 'Fishbowl')
  const command = source?.commands.F4
  if (command?.driver !== 'local') throw new Error('Expected the Fishbowl rank reader')
  const dom = new JSDOM(`<h2>Other links</h2><a href="/post/other">Other</a>
    <h2>Most commented</h2><a href="/post/first">First</a>
    <a href="https://other.example/post/foreign">Foreign</a><a href="/post/second">Second</a>
    <h2>Newest</h2><a href="/post/recent">Recent</a>`, { url: `${origin}/directory/posts`, runScripts: 'outside-only' })
  const page = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
    Promise.resolve().then(() => dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`)) } as IPage
  try {
    expect(command.authentication).toBe('anonymous')
    expect(source?.publicVerificationUrl).toBe(`${origin}/directory/posts`)
    await expect(command.read({ page, fetch, args: {} })).resolves.toEqual([
      { id: 'first', title: 'First', url: `${origin}/post/first` },
      { id: 'second', title: 'Second', url: `${origin}/post/second` },
    ])
    dom.window.document.body.innerHTML = '<h2>Newest</h2><a href="/post/recent">Recent</a>'
    await expect(command.read({ page, fetch, args: {} })).rejects.toThrow('Missing Fishbowl Most commented posts')
    dom.window.document.title = 'Just a moment...'
    await expect(command.read({ page, fetch, args: {} })).rejects.toThrow('Missing Fishbowl Most commented posts')
    const script = dom.window.document.createElement('script')
    script.textContent = "window._cf_chl_opt = {}; var source = '/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1';"
    dom.window.document.head.append(script)
    await expect(command.read({ page, fetch, args: {} })).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
    dom.reconfigure({ url: 'https://other.example/directory/posts' })
    await expect(command.read({ page, fetch, args: {} })).rejects.toThrow('Invalid Fishbowl posts directory')
  } finally { dom.window.close() }
})

it('reads the exact Fishbowl public post preview and rejects a different or challenged page', async () => {
  const origin = 'https://www.fishbowlapp.com'
  const target = `${origin}/post/how-do-you-search-this-thread-i-dont-see-a-search-button`
  const source = wave4D09Feeds.find(source => source.sourceName === 'Fishbowl')
  const command = source?.detail?.command
  if (!source || command?.driver !== 'local') throw new Error('Expected the Fishbowl post reader')
  const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    get(this: HTMLElement) { return this.textContent },
  })
  const page = {
    goto: async (url: string) => { dom.reconfigure({ url }) },
    evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]): Promise<unknown> =>
      Promise.resolve().then(() => dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`)),
  }
  const browserPage = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(page, key) })
  const body = 'How do you search this thread ? I don’t see a search button'
  try {
    dom.window.document.head.innerHTML = `<title>How do you search this thread ? I don’t see a sear... | Fishbowl</title><link rel="canonical" href="${target}">`
    dom.window.document.body.innerHTML = `<a href="${target}">${body}</a>
      <a href="${target}">1 Comment</a><a href="${target}">2Y</a>
      <h2>Related Posts</h2><a href="/post/another-post">Unrelated post</a>`
    const read = () => runFeedCommand(source, command, browserPage, 1, 65_536, target)
    await expect(read()).resolves.toEqual([{
      id: 'how-do-you-search-this-thread-i-dont-see-a-search-button', title: body, url: target, summary: body,
    }])
    dom.window.document.querySelector('link')?.setAttribute('href', '/post/another-post')
    await expect(read()).rejects.toThrow('Fishbowl returned a different post page')
    dom.window.document.head.innerHTML = '<title>Just a moment...</title><script>window._cf_chl_opt = {}; var src = "/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1";</script>'
    await expect(read()).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  } finally { dom.window.close() }
})

it('reads Ko-fi articles exposed to the same connected member and selected creator', async () => {
  const origin = 'https://ko-fi.com'
  const command = wave4D09Feeds.find(source => source.sourceName === 'Ko-fi')?.commands.F5
  if (command?.driver !== 'local' || !command.authPage) throw new Error('Expected the Ko-fi member creator reader')
  const actorUrl = command.authPage.url
  const target = `${origin}/supportkofi/posts`
  const post = `${origin}/post/New-update-O4V31WICJK`
  const dom = new JSDOM('', { url: actorUrl, runScripts: 'outside-only' })
  const profile = `<meta property="og:type" content="profile"><meta property="og:url" content="${target}">
    <a class="js-trigger-report-modal" data-reported-content-type="PAGE" data-reported-page-id="A644275F">Report</a>`
  const card = (owner: string, type: string) => `<div class="feeditem-unit">
    <a class="js-trigger-report-modal" data-reported-content-type="FEED_ITEM"
      data-reported-page-id="${owner}" data-reported-feed-item-type="${type}">Report</a>
    <a class="view-post-link" href="${post}">Read more</a></div>`
  const account = (id = 'current-actor') => `<script>var isLoggedIn = 'yes'; var distinctId = '${id}';</script>`
  let postOwner = 'A644275F'
  let articleViewer = 'current-actor'
  let locked = false
  const page = {
    goto: vi.fn(async (url: string) => {
      dom.reconfigure({ url })
      dom.window.document.head.innerHTML = url === target ? account() + profile : account(articleViewer)
        + `<meta property="og:url" content="${url}">`
      dom.window.document.body.innerHTML = url === post ? `<div id="post-container">
        <div class="article-title"><h1>An actual update</h1></div><div class="article-host"></div>
        <a class="js-trigger-report-modal" data-reported-content-type="POST" data-reported-page-id="${postOwner}">Report</a></div>` : ''
      const host = dom.window.document.querySelector('.article-host')
      if (host) host.attachShadow({ mode: 'open' }).innerHTML = locked
        ? '<div class="fr-view article-body">Support this creator. <a onclick="checkoutApp.initializeDonationFlow();">Unlock</a></div>'
        : '<div class="fr-view article-body"><p>Member article.</p><img src="https://storage.example/media?token=private"></div>'
    }),
    evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      Promise.resolve().then(() => dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`)),
  }
  try {
    const browserPage = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(page, key) })
    const read = async (owner = 'A644275F', creator = `member:${target}`) => {
      dom.reconfigure({ url: actorUrl })
      dom.window.document.head.innerHTML = account()
      const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(
        card(owner, 'User_Added_Post') + card(owner, 'User_Added_Image'),
      ))
      const items = await command.read({ page: browserPage, fetch, sessionFetch, args: { creator } })
      expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([`${origin}/Feed/PostTabFeed?pageIndex=0&pageId=A644275F`])
      return items
    }
    expect(command.authentication).toBe('required')
    await expect(read()).resolves.toEqual([
      { id: 'O4V31WICJK', title: 'An actual update', url: post, content: { text: 'Member article.', format: 'text' } },
    ])
    expect(page.goto).toHaveBeenCalledWith(target)
    locked = true
    await expect(read()).resolves.toEqual([
      { id: 'O4V31WICJK', title: 'An actual update', url: post, summary: 'Support this creator. Unlock' },
    ])
    await expect(read('B12345678')).rejects.toThrow('another creator’s update')
    postOwner = 'B12345678'
    await expect(read()).rejects.toThrow('another creator’s post')
    articleViewer = 'different-actor'
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read('A644275F', 'member:https://other.example/supportkofi/posts')).rejects.toThrow('Invalid Ko-fi creator')
  } finally { dom.window.close() }
})

it('keeps Ko-fi Following posts within the same verified account', async () => {
  const source = wave4D09Feeds.find(entry => entry.sourceName === 'Ko-fi')
  const command = source?.commands.F2
  if (!source || command?.driver !== 'local' || !command.authPage) throw new Error('Expected the Ko-fi Following reader')
  const actorPage = command.authPage
  const dom = new JSDOM('', { url: actorPage.url, runScripts: 'outside-only' })
  const account = (id: string, signIn = true) => {
    dom.window.document.head.innerHTML = `<script>var isLoggedIn = '${signIn ? 'yes' : 'no'}'; var distinctId = '${id}';</script>`
  }
  const body = `<a class="people-you-follow" href="/feed?src=sidemenu" title="Updates from the creators you follow">Feed</a>
    <div class="feeditem-unit"><div class="content-link-text"><div>Followed post</div>
      <a href="/post/Followed-post-A1B2C3D4E">Read more</a></div></div>
    <div class="feeditem-unit"><div class="content-link-text"><div>Shop listing</div><a href="/s/another">Open</a></div></div>`
  let changeActor = false
  const methods = {
    goto: vi.fn(async (url: string) => { dom.reconfigure({ url }) }),
    evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => {
      const value = dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`)
      if (changeActor && Array.isArray(value)) account('different-actor')
      return value
    },
  }
  const page = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(methods, key) })
  try {
    account('', false)
    await expect(feedPageActorKey(source.id, actorPage, page)).resolves.toBeNull()
    account('current-actor')
    dom.window.document.body.innerHTML = body
    const accountKey = await feedPageActorKey(source.id, actorPage, page)
    if (!accountKey) throw new Error('Expected a bound Ko-fi actor')
    const read = () => runFeedCommand(source, command, page, 10, 65_536, undefined, {
      signal: new AbortController().signal, timeoutMs: 1000, accountKey,
    })
    await expect(read()).resolves.toEqual([{ id: 'A1B2C3D4E', title: 'Followed post', url: 'https://ko-fi.com/post/Followed-post-A1B2C3D4E' }])
    expect(methods.goto).toHaveBeenCalledWith(actorPage.url)
    changeActor = true
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { dom.window.close() }
})

it('reads a Ko-fi post’s visible public shadow DOM without unlocking a members-only article', async () => {
  const command = wave4D09Feeds.find(entry => entry.sourceName === 'Ko-fi')?.detail?.command
  if (command?.driver !== 'local') throw new Error('Expected the Ko-fi public detail reader')
  const target = 'https://ko-fi.com/post/New-updates-just-in-O4V31WICJK'
  const dom = new JSDOM('', { url: target, runScripts: 'outside-only' })
  let visible = true
  let locked = false
  let canonical = target
  const methods = {
    goto: vi.fn(async (url: string) => {
      dom.reconfigure({ url })
      dom.window.document.head.innerHTML = `<meta property="og:url" content="${canonical}">`
      dom.window.document.body.innerHTML = `<div id="post-container"><div class="article-title"><h1>New updates just in!</h1></div>
        <div class="article-host" ${visible ? '' : 'hidden'}></div><p>Unrelated sidebar.</p></div>`
      const host = dom.window.document.querySelector('.article-host')!
      host.attachShadow({ mode: 'open' }).innerHTML = locked
        ? '<div class="fr-view article-body">Supporters can access this post. <a onclick="checkoutApp.initializeDonationFlow();">Unlock</a></div>'
        : '<div class="fr-view article-body"><p>Public post text.</p></div>'
    }),
    evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`),
  }
  const page = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(methods, key) })
  const read = (post = target) => command.read({ page, fetch, args: { post } })
  try {
    await expect(read()).resolves.toEqual([{ id: 'O4V31WICJK', title: 'New updates just in!', url: target,
      content: { text: '<p>Public post text.</p>', format: 'html' } }])
    locked = true
    await expect(read()).resolves.toEqual([{ id: 'O4V31WICJK', title: 'New updates just in!', url: target,
      summary: 'Supporters can access this post. Unlock' }])
    visible = false
    await expect(read()).resolves.toEqual([])
    canonical = 'https://ko-fi.com/post/A1B2C3D4E'
    await expect(read()).rejects.toThrow('Invalid Ko-fi post page')
    await expect(read('https://other.example/post/O4V31WICJK')).rejects.toThrow('Invalid Ko-fi post URL')
  } finally { dom.window.close() }
})

it('keeps only the NeoGAF homepage Trending panel in displayed order', async () => {
  const command = wave4D09Feeds.find(source => source.sourceName === 'NeoGAF')?.commands.F4
  if (command?.driver !== 'local') throw new Error('Expected the NeoGAF Trending reader')
  const origin = 'https://www.neogaf.com'
  const dom = new JSDOM(`<div class="block"><h2>Latest threads</h2>
    <a href="/threads/unranked.1/">Unranked</a></div>
    <div class="block-container"><h2>Trending</h2>
    <a href="/threads/ranked-first.99/" aria-label="Thread 'First-ranked thread'"></a>
    <a href="/threads/ranked-first.99/">First-ranked thread</a>
    <a href="/threads/ranked-second.42/">Second-ranked thread</a>
    <a href="https://other.example/threads/elsewhere.17/">Foreign thread</a></div>`,
  { url: origin, runScripts: 'outside-only' })
  const page = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
    Promise.resolve().then(() => dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`)) } as IPage
  try {
    expect(command.authentication).toBe('anonymous')
    await expect(command.read({ page, fetch, args: {} })).resolves.toEqual([
      { id: '99', title: 'First-ranked thread', url: `${origin}/threads/ranked-first.99/` },
      { id: '42', title: 'Second-ranked thread', url: `${origin}/threads/ranked-second.42/` },
    ])
    dom.window.document.body.innerHTML = '<h1>Verify</h1>'
    await expect(command.read({ page, fetch, args: {} })).rejects.toThrow('Missing NeoGAF Trending panel')
  } finally { dom.window.close() }
})

describe.each([
  { name: 'ResetEra', origin: 'https://www.resetera.com', path: '/watched/threads/all', setup: 'jQuery.extend' },
  { name: 'NeoGAF', origin: 'https://www.neogaf.com', path: '/watched/threads', setup: 'XF.extendObject' },
])('$name Watched Threads', ({ name, origin, path, setup }) => {
  const command = wave4D09Feeds.find(source => source.sourceName === name)?.commands.F2
  if (command?.driver !== 'local') throw new Error(`Expected the ${name} watch reader`)
  const xf = (actor: number, content: string, template = 'watched_threads') => `<html id="XF" data-template="${template}" data-logged-in="${actor !== 0}">
    <head><script>${setup}(true, XF.config, { userId: ${actor}, enablePush: true })</script></head>
    <body>${content}</body></html>`
  const list = (rows: string, next = '', actor = 42) => xf(actor, `<h1 class="p-title-value">Watched threads</h1>
    <div class="p-body-content">${rows}${next}</div>`)
  const row = (id: number) => `<div class="structItem--thread js-threadListItem-${id}">
    <div class="structItem-title"><a href="/threads/example.${id}/unread">Thread ${id}</a></div></div>`

  it('reads only the current actor’s watched threads and follows the local page cursor', async () => {
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const page = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`) } as IPage
    const target = `${origin}${path}`
    const next = `<a class="pageNav-jump--next" href="${path}?page=2">Next</a>`
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(list(row(81), next)))
      .mockResolvedValueOnce(new Response(list(row(81) + row(82))))
    try {
      await expect(command.read({ page, sessionFetch, fetch, args: {} })).resolves.toEqual([
        { id: '81', title: 'Thread 81', url: `${origin}/threads/example.81/` },
        { id: '82', title: 'Thread 82', url: `${origin}/threads/example.82/` },
      ])
      expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([target, `${target}?page=2`])
    } finally { dom.window.close() }
  })

  it('separates signed-out provider login, a site challenge, empty watches and a changed actor', async () => {
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const page = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`) } as IPage
    const verify = command.authCookies?.verifyActor
    const collect = (...responses: Response[]) => {
      const sessionFetch = vi.fn<typeof fetch>()
      for (const response of responses) sessionFetch.mockResolvedValueOnce(response)
      return command.read({ page, sessionFetch, fetch, args: {} })
    }
    try {
      await expect(verify?.(async () => new Response(list(row(81))), origin)).resolves.toBe('42')
      await expect(collect(new Response(xf(0, '<h1>Log in</h1>', 'login'), { status: 403 })))
        .rejects.toBeInstanceOf(FeedAuthRequiredError)
      await expect(collect(new Response('<h1>Verify</h1>', { status: 403 }))).rejects.toThrow(`${name} returned HTTP 403`)
      await expect(collect(new Response(list('<p class="blockMessage">You are not watching any threads.</p>')))).resolves.toEqual([])
      const next = `<a class="pageNav-jump--next" href="${path}?page=2">Next</a>`
      await expect(collect(new Response(list(row(81), next)), new Response(list(row(82), '', 43))))
        .rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally { dom.window.close() }
  })
})

describe.each([
  { name: 'ResetEra', origin: 'https://www.resetera.com', setup: 'jQuery.extend' },
  { name: 'NeoGAF', origin: 'https://www.neogaf.com', setup: 'XF.extendObject' },
])('$name selected member Postings', ({ name, origin, setup }) => {
  const command = wave4D09Feeds.find(source => source.sourceName === name)?.commands.F5
  if (command?.driver !== 'local') throw new Error(`Expected the ${name} member reader`)
  const readMember = command.read
  const member = '/members/selected.123/'
  const xf = (template: string, content: string, actor = 42) => new Response(`<html id="XF" data-template="${template}" data-logged-in="true">
    <head><script>${setup}(true, XF.config, { userId: ${actor}, enablePush: true })</script></head><body>${content}</body></html>`)
  const profile = (href = `${member}recent-content`) => xf('member_view', `<a class="tabs-tab" id="recent-content" role="tab" href="${href}">Postings</a>`)
  const postings = (rows: string, actor = 42) => xf('member_recent_content', `<h1 class="p-title-value">Recent content by Selected</h1>
    <div class="p-body-content"><ol class="block-body">${rows}</ol>
    <a href="/search/member?content=post&amp;user_id=123">See more</a></div>`, actor)
  const row = (href: string, author = '123') => `<li class="block-row" data-author="Selected"><div class="contentRow-main">
    <h3 class="contentRow-title"><a href="${href}">Discussion</a></h3><div class="contentRow-snippet">Original excerpt</div>
    <div class="contentRow-minor"><a class="username" href="/members/selected.${author}/" data-user-id="${author}">Selected</a>
    <time datetime="2026-11-05T18:24:48-0500">Yesterday</time></div></div></li>`
  async function read(responses: Response[], input = `${origin}${member}`) {
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const page = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`) } as IPage
    const sessionFetch = vi.fn<typeof fetch>()
    for (const response of responses) sessionFetch.mockResolvedValueOnce(response)
    try {
      const items = await readMember({ page, sessionFetch, fetch, args: { member: input } })
      return { items, calls: sessionFetch.mock.calls.map(([url]) => requestUrl(url)) }
    } finally { dom.window.close() }
  }

  it('reads only the verified member’s native thread and reply links', async () => {
    const links = ['/threads/discussion.29/', '/threads/discussion.29/post-56', '/threads/discussion.29/page-3#post-57']
    const { items, calls } = await read([profile(), postings(links.map(link => row(link)).join(''))])
    expect(calls).toEqual([`${origin}${member}`, `${origin}${member}recent-content`])
    expect(items).toEqual(links.map((link, index) => ({
      id: ['thread:29', 'post:56', 'post:57'][index], title: 'Discussion', url: `${origin}${link}`,
      publishedAt: '2026-11-05T23:24:48.000Z', summary: 'Original excerpt',
    })))
  })

  it('distinguishes an empty native list from a changed actor or author and rejects a foreign URL', async () => {
    await expect(read([profile(), postings('<li class="block-row">No results found.</li>')])).resolves.toMatchObject({ items: [] })
    await expect(read([profile(), postings(row('/threads/discussion.29/'), 43)])).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read([profile(), postings(row('/threads/discussion.29/', '999'))])).rejects.toThrow('Postings author')
    await expect(read([profile('https://unrelated.example/members/selected.123/recent-content')])).rejects.toThrow('Postings tab')
    await expect(read([], 'https://unrelated.example/members/selected.123/')).rejects.toThrow('member profile URL')
  })
})

it('reads Bear Blog Discover results and distinguishes an empty list from a blocked page', async () => {
  const command = wave4D09Feeds.find(source => source.sourceName === 'Bear Blog')?.search?.command
  if (command?.driver !== 'local') throw new Error('Expected the Bear Blog Discover search')
  const origin = 'https://bearblog.dev'
  const query = 'writing blog'
  const post = 'https://writer.bearblog.dev/a-post/'
  const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
  const layout = (rows: string) => `<main><h1>Search</h1><input name="query" value="${query}"><ul class="discover-posts">${rows}</ul></main>`
  const row = (url: string) => `<li><div><a href="${url}">A result</a>
    <small><span><a href="https://writer.bearblog.dev">writer.bearblog.dev</a></span></small></div></li>`
  const documents = [layout(row(post)), layout('<li>┬┴┬┴┤•ᴥ•ʔ├┬┴┬┴</li>'), '<h1>Just a moment...</h1>', layout(row('https://wrong.example/post/'))]
  const methods = {
    goto: vi.fn(async (url: string) => {
      dom.reconfigure({ url })
      dom.window.document.body.innerHTML = documents.shift() ?? ''
    }),
    evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`),
  }
  const page = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(methods, key) })
  const read = () => command.read({ page, fetch, args: { query } })
  try {
    await expect(read()).resolves.toEqual([{ id: post, title: 'A result', url: post }])
    expect(methods.goto).toHaveBeenCalledWith(`${origin}/discover/search/?query=writing+blog`)
    await expect(read()).resolves.toEqual([])
    await expect(read()).rejects.toThrow('Invalid Bear Blog Discover search')
    await expect(read()).rejects.toThrow('Invalid Bear Blog search post')
  } finally { dom.window.close() }
})

describe('Fantia account Favorites', () => {
  const command = wave4D09Feeds.find(source => source.sourceName === 'Fantia')?.commands.F6
  if (command?.driver !== 'local') throw new Error('Expected the Fantia Favorites reader')
  const origin = 'https://fantia.jp'
  const actor = (id = 5) => Response.json({ current_user: { id } })
  const home = (href = '/saved') => new Response(`<header id="header"><nav id="header-nav">
    <a class="nav-btn-renderer" title="お気に入り" href="${href}"><i class="fa fa-star"></i>お気に入り</a>
  </nav></header>`)
  const favorites = (tab: 'posts' | 'commissions', rows: string, next = '') => new Response(`<div id="main">
    <div class="panel"><h3 class="panel-heading">お気に入り</h3><ul>
      <li class="${tab === 'posts' ? 'active' : ''}"><a href="/saved">投稿</a></li>
      <li><a href="/saved?type=products">商品</a></li>
      <li class="${tab === 'commissions' ? 'active' : ''}"><a href="/saved?type=commissions">コミッション</a></li>
    </ul>${rows}${next}</div></div><aside><a href="/posts/987">Unrelated</a></aside>`)
  const read = async (view: string, ...responses: Response[]) => {
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const methods = { evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`) }
    const page = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(methods, key) })
    const sessionFetch = vi.fn<typeof fetch>()
    for (const response of responses) sessionFetch.mockResolvedValueOnce(response)
    try {
      const items = await command.read({ page, sessionFetch, fetch, args: { view } })
      return { items, calls: sessionFetch.mock.calls.map(([url]) => requestUrl(url)) }
    } finally { dom.window.close() }
  }

  it('follows the account’s native Favorites link and selected commission tab', async () => {
    const current = '<a href="/commissions/41.html" title="Saved commission"><img></a><a href="/commissions/41">Saved commission</a>'
    const next = '<a rel="next" href="/saved?type=commissions&amp;page=2">Next</a>'
    const { items, calls } = await read('commissions', actor(), home(), favorites('posts', '<a href="/posts/11">Another tab</a>'),
      favorites('commissions', current, next),
      favorites('commissions', current + '<a href="/commissions/42">Another saved commission</a><a href="/posts/11">Wrong kind</a>'), actor())
    expect(items).toEqual([
      { id: 'commissions:41', title: 'Saved commission', url: `${origin}/commissions/41` },
      { id: 'commissions:42', title: 'Another saved commission', url: `${origin}/commissions/42` },
    ])
    expect(calls).toEqual([
      `${origin}/api/v1/me`, `${origin}/`, `${origin}/saved`, `${origin}/saved?type=commissions`,
      `${origin}/saved?type=commissions&page=2`, `${origin}/api/v1/me`,
    ])
  })

  it('separates empty favorites, signed-out accounts, navigation drift and a changed account', async () => {
    const empty = () => favorites('posts', '<p>お気に入りに登録された投稿はありません。</p>')
    await expect(read('posts', actor(), home(), empty(), actor())).resolves.toMatchObject({ items: [] })
    await expect(read('posts', new Response(null, { status: 401 }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read('posts', actor(), home('https://outside.example/saved'))).rejects.toThrow('Favorites navigation')
    await expect(read('posts', actor(), home(), favorites('posts', '<p>Server challenge</p>'))).rejects.toThrow('Invalid Fantia Favorites page')
    await expect(read('posts', actor(), home(), empty(), actor(6))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Discourse watched topics', () => {
  const command = wave4D09Feeds.find(source => source.sourceName === 'Discourse论坛通用')?.commands.F2
  if (command?.driver !== 'local') throw new Error('Expected the Discourse watcher')
  const instance = 'https://forum.example'
  const account = (id: number) => Response.json({ current_user: { id } })

  it('requires one account across both native watching pages', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(account(5))
      .mockResolvedValueOnce(Response.json({ topic_list: { topics: [{ id: 1, title: 'Watched thread' }], more_topics_url: '/latest?state=watching&page=1' } }))
      .mockResolvedValueOnce(Response.json({ topic_list: { topics: [{ id: 1, title: 'Watched thread' }, { id: 2, title: 'Next watched thread' }] } }))
      .mockResolvedValueOnce(account(5))
    await expect(command.read({ page: null, instance, sessionFetch, args: {}, fetch })).resolves.toEqual([
      { id: `${instance}/t/1`, title: 'Watched thread', url: `${instance}/t/1` },
      { id: `${instance}/t/2`, title: 'Next watched thread', url: `${instance}/t/2` },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([
      `${instance}/session/current.json`, `${instance}/latest.json?state=watching`,
      `${instance}/latest.json?state=watching&page=1`, `${instance}/session/current.json`,
    ])
  })

  it('stops before the anonymous topic list and rejects a changed account', async () => {
    const absent = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(command.read({ page: null, instance, sessionFetch: absent, args: {}, fetch })).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
    expect(absent).toHaveBeenCalledTimes(1)
    const changed = vi.fn<typeof fetch>().mockResolvedValueOnce(account(5))
      .mockResolvedValueOnce(Response.json({ topic_list: { topics: [] } })).mockResolvedValueOnce(account(6))
    await expect(command.read({ page: null, instance, sessionFetch: changed, args: {}, fetch })).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('NodeBB watched topics', () => {
  const command = wave4D09Feeds.find(source => source.sourceName === 'NodeBB论坛通用')?.commands.F2
  if (command?.driver !== 'local') throw new Error('Expected the NodeBB watcher')
  const instance = 'https://forum.example'
  const user = { uid: 5, userslug: 'forum-user' }
  const topic = { tid: 27, title: 'A watched thread' }

  it('requires a positive actor from the instance even when a cookie is present', async () => {
    const verifyActor = command.instance?.verifyActor
    if (!verifyActor) throw new Error('Expected a NodeBB actor probe')
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json(user))
    await expect(verifyActor(sessionFetch, instance)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(verifyActor(sessionFetch, instance)).resolves.toBe('5')
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([`${instance}/api/self`, `${instance}/api/self`])
  })

  it('reads the current user’s watched topics in bounded pages', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(user))
      .mockResolvedValueOnce(Response.json({
        ...user, topics: [topic], pagination: { next: { active: true, page: 2 } },
      }))
      .mockResolvedValueOnce(Response.json({ ...user, topics: [topic, { tid: 28, title: 'Second watched thread' }] }))
      .mockResolvedValueOnce(Response.json(user))
    await expect(command.read({ page: null, instance, sessionFetch, args: {}, fetch })).resolves.toEqual([
      { id: `${instance}/topic/27`, title: topic.title, url: `${instance}/topic/27` },
      { id: `${instance}/topic/28`, title: 'Second watched thread', url: `${instance}/topic/28` },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([
      `${instance}/api/self`, `${instance}/api/user/forum-user/watched`,
      `${instance}/api/user/forum-user/watched?page=2`, `${instance}/api/self`,
    ])
  })

  it('distinguishes signed-out, empty, and changed identities', async () => {
    const read = (sessionFetch: typeof fetch) => command.read({ page: null, instance, sessionFetch, args: {}, fetch })
    const absent = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(read(absent)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(absent).toHaveBeenCalledTimes(1)
    const empty = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(user))
      .mockResolvedValueOnce(Response.json({ ...user, topics: [] })).mockResolvedValueOnce(Response.json(user))
    await expect(read(empty)).resolves.toEqual([])
    const changed = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(user))
      .mockResolvedValueOnce(Response.json({ ...user, topics: [topic] })).mockResolvedValueOnce(Response.json({ ...user, uid: 6 }))
    await expect(read(changed)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Flarum followed discussions', () => {
  const command = wave4D09Feeds.find(source => source.sourceName === 'Flarum论坛通用')?.commands.F2
  if (command?.driver !== 'local') throw new Error('Expected the Flarum following reader')
  const instance = 'https://flarum.example'
  const account = (userId: number) => new Response(`<script id="flarum-json-payload" type="application/json">${JSON.stringify({ session: { userId } })}</script>`)
  const discussion = (id: string, subscription = 'follow') => ({
    type: 'discussions', id, attributes: { title: `Discussion ${id}`, subscription },
    relationships: { firstPost: { data: { type: 'posts', id: '71' } } },
  })

  it('distinguishes the guest bootstrap from an authenticated actor', async () => {
    const verifyActor = command.instance?.verifyActor
    if (!verifyActor) throw new Error('Expected a Flarum actor probe')
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account(0)).mockResolvedValueOnce(account(4))
    await expect(verifyActor(sessionFetch, instance)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(verifyActor(sessionFetch, instance)).resolves.toBe('4')
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([`${instance}/following`, `${instance}/following`])
  })

  it('requests the signed-in Following filter, deduplicates pages, and reads the linked first post', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account(4)).mockResolvedValueOnce(Response.json({
      data: [discussion('8')], links: { next: `${instance}/api/discussions?page%5Boffset%5D=12` },
      included: [{ type: 'posts', id: '71', attributes: { contentHtml: '<p>Discussion text.</p>' } }],
    })).mockResolvedValueOnce(Response.json({ data: [discussion('8'), discussion('9')] })).mockResolvedValueOnce(account(4))
    await expect(command.read({ page: null, instance, sessionFetch, args: {}, fetch })).resolves.toEqual([
      { id: `${instance}/d/8`, title: 'Discussion 8', url: `${instance}/d/8`, content: { text: '<p>Discussion text.</p>', format: 'html' } },
      { id: `${instance}/d/9`, title: 'Discussion 9', url: `${instance}/d/9` },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([
      `${instance}/following`, `${instance}/api/discussions?filter%5Bsubscription%5D=following&include=firstPost&page%5Blimit%5D=12`,
      `${instance}/api/discussions?filter%5Bsubscription%5D=following&include=firstPost&page%5Blimit%5D=12&page%5Boffset%5D=12`, `${instance}/following`,
    ])
  })

  it('rejects signed-out sessions, an ignored subscription filter, and a changed account', async () => {
    const read = (sessionFetch: typeof fetch) => command.read({ page: null, instance, sessionFetch, args: {}, fetch })
    const absent = vi.fn<typeof fetch>().mockResolvedValueOnce(account(0))
    await expect(read(absent)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(absent).toHaveBeenCalledTimes(1)
    const unfiltered = vi.fn<typeof fetch>().mockResolvedValueOnce(account(4))
      .mockResolvedValueOnce(Response.json({ data: [discussion('8', 'ignore')] }))
    await expect(read(unfiltered)).rejects.toThrow('Invalid Flarum followed discussion')
    const changed = vi.fn<typeof fetch>().mockResolvedValueOnce(account(4))
      .mockResolvedValueOnce(Response.json({ data: [] })).mockResolvedValueOnce(account(5))
    await expect(read(changed)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const empty = vi.fn<typeof fetch>().mockResolvedValueOnce(account(4))
      .mockResolvedValueOnce(Response.json({ data: [] })).mockResolvedValueOnce(account(4))
    await expect(read(empty)).resolves.toEqual([])
  })
})

describe('Substack reader account', () => {
  const commands = wave4D09Feeds.find(source => source.sourceName === 'Substack')?.commands
  const recommended = commands?.F1
  const following = commands?.F2
  const library = commands?.F6
  if (recommended?.driver !== 'local' || following?.driver !== 'local' || library?.driver !== 'local') {
    throw new Error('Expected Substack reader commands')
  }
  const origin = 'https://substack.com'
  const account = (id?: number) => new Response(`<script type="application/json" id="preloads-json">${JSON.stringify({
    ...(id && { user: { id } }),
  })}</script>`)
  const post = { id: 42, title: 'Edition', canonical_url: 'https://example.substack.com/p/edition' }
  const note = { type: 'comment', context: { type: 'note' }, comment: { id: 55, handle: 'writer', body: 'Saved note' } }

  it('keeps For You posts and Notes in native order for the verified account', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account(5))
      .mockResolvedValueOnce(Response.json({ items: [note, { type: 'post', post }], nextCursor: null }))
      .mockResolvedValueOnce(account(5))
    await expect(recommended.read({ page: null, sessionFetch, args: {}, fetch })).resolves.toMatchObject([
      { id: 'c-55', content: { text: 'Saved note', format: 'text' } }, { id: '42' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([
      `${origin}/saved`, `${origin}/api/v1/reader/feed?tab=for-you&type=base&limit=20`, `${origin}/saved`,
    ])
  })

  it('reads the chronological subscription inbox and pages only within that view', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account(5)).mockResolvedValueOnce(Response.json({
      inboxItems: [{ type: 'post', post_id: 42 }, { type: 'post', post_id: 43, archived_at: '2026-11-05T08:00:00.000Z' }],
      posts: [post], more: true, cursor: 'signed-cursor',
    })).mockResolvedValueOnce(Response.json({
      inboxItems: [{ type: 'post', post_id: 42 }], posts: [post], more: false,
    })).mockResolvedValueOnce(account(5))
    await expect(following.read({ page: null, sessionFetch, args: {}, fetch })).resolves.toEqual([
      { id: '42', title: 'Edition', url: post.canonical_url },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([
      `${origin}/saved`, `${origin}/api/v1/reader/posts?inboxType=inbox&limit=20`,
      `${origin}/api/v1/reader/posts?inboxType=inbox&limit=20&cursor=signed-cursor`, `${origin}/saved`,
    ])
  })

  it('keeps Saved posts and notes separate from the selected reading history', async () => {
    const saved = vi.fn<typeof fetch>().mockResolvedValueOnce(account(5)).mockResolvedValueOnce(Response.json({
      items: [{ type: 'post', post }, note], nextCursor: null,
    })).mockResolvedValueOnce(account(5))
    await expect(library.read({ page: null, sessionFetch: saved, args: { view: 'saved' }, fetch })).resolves.toEqual([
      { id: '42', title: 'Edition', url: post.canonical_url },
      { id: 'c-55', title: 'Saved note', url: `${origin}/@writer/note/c-55`, content: { text: 'Saved note', format: 'text' } },
    ])
    expect(saved.mock.calls[1]?.[0]).toBe(`${origin}/api/v1/reader/saved?filter=all`)
    const history = vi.fn<typeof fetch>().mockResolvedValueOnce(account(5))
      .mockResolvedValueOnce(Response.json({ inboxItems: [], posts: [], more: false })).mockResolvedValueOnce(account(5))
    await expect(library.read({ page: null, sessionFetch: history, args: { view: 'history' }, fetch })).resolves.toEqual([])
    expect(history.mock.calls[1]?.[0]).toBe(`${origin}/api/v1/reader/posts?inboxType=history&limit=20`)
  })

  it('rejects anonymous and changed accounts before exposing private entries', async () => {
    const verifyActor = following.authCookies?.verifyActor
    if (!verifyActor) throw new Error('Expected a Substack actor probe')
    const probe = vi.fn<typeof fetch>().mockResolvedValueOnce(account()).mockResolvedValueOnce(account(5))
    await expect(verifyActor(probe, origin)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(verifyActor(probe, origin)).resolves.toBe('5')
    const signedOut = vi.fn<typeof fetch>().mockResolvedValueOnce(account())
    await expect(following.read({ page: null, sessionFetch: signedOut, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(signedOut).toHaveBeenCalledTimes(1)
    const changed = vi.fn<typeof fetch>().mockResolvedValueOnce(account(5))
      .mockResolvedValueOnce(Response.json({ items: [{ type: 'post', post }], nextCursor: null })).mockResolvedValueOnce(account(6))
    await expect(library.read({ page: null, sessionFetch: changed, args: { view: 'saved' }, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function jsonValue(body: RequestInit['body']): unknown {
  return JSON.parse(requestBody(body))
}

function jsonObject(body: RequestInit['body']): Record<string, unknown> {
  const value = jsonValue(body)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON request object')
  return value as Record<string, unknown>
}

function firstRequest(body: RequestInit['body']): Record<string, unknown> {
  const value = jsonValue(body)
  if (!Array.isArray(value)) throw new Error('Expected a JSON request batch')
  const first: unknown = value[0]
  if (!first || typeof first !== 'object' || Array.isArray(first)) throw new Error('Expected a JSON request object')
  return first as Record<string, unknown>
}

function requestBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a captured text request body')
  return body
}
