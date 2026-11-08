/** Signed-in Dongchedi recommendations, followed creators, selected topics, and creator works. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedActorVerifier, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage, type PageRows, type Row } from './d06-capture.ts'

const origin = 'https://www.dongchedi.com'
const home = `${origin}/`
const login = `${origin}/login-required`
const recommendation = `${origin}/news/dynamic_motor_car`
const desktop = 'https://www\\.dongchedi\\.com'
const decimal = '[1-9][0-9]{0,19}'
const topicInput = `(?:${decimal}|${desktop}/topic/${decimal})`
const creatorInput = `(?:${decimal}|${desktop}/user/(?:wenzhang/|shipin/|xiaoshipin/)?${decimal})`
const detailInput = `${desktop}/(?:article|video|ugc/article)/${decimal}`
const bodyLimit = 24000

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function id(value: unknown): string | undefined {
  const candidate = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value)
  return new RegExp(`^${decimal}$`).test(candidate) ? candidate : undefined
}

function time(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value >= 1e10) return undefined
  return new Date(value * 1000).toISOString()
}

function limitOf(args: Readonly<Record<string, unknown>>): number {
  return typeof args.limit === 'number' ? args.limit : 20
}

const verifyActor: FeedActorVerifier = async (sessionFetch) => {
  const response = await sessionFetch(`${origin}/passport/account/info/v2/`)
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Dongchedi account check returned HTTP ${response.status}`)
  const envelope = record(await response.json())
  const data = record(envelope?.data)
  if (envelope?.message === 'error' && data?.error_code === 13) throw new FeedAuthRequiredError()
  const actor = id(data?.user_id_str) ?? id(data?.user_id)
  if (envelope?.message !== 'success' || !actor) throw new Error('Dongchedi did not identify the current account')
  return actor
}

async function readSignedIn(page: IPage, target: string, expression: string, item?: string) {
  await page.goto(target)
  return readRendered(page, target, expression, item)
}

async function readRendered(page: IPage, target: string, expression: string, item?: string) {
  const value = record(await page.evaluate<unknown>(`(() => {
    if (location.origin === ${JSON.stringify(origin)} && location.pathname === '/login-required') return { signedOut: true };
    const item = ${JSON.stringify(item ?? null)};
    const canonical = location.origin === ${JSON.stringify(origin)} && item &&
      ['article', 'video', 'ugc/article'].some(kind => location.pathname === '/' + kind + '/' + item);
    if (location.href !== ${JSON.stringify(target)} && !canonical) return null;
    const data = JSON.parse(document.querySelector('#__NEXT_DATA__')?.textContent || 'null');
    const props = data?.props?.pageProps;
    ${expression}
  })()`))
  if (value?.signedOut === true) throw new FeedAuthRequiredError()
  if (!value) throw new Error('Dongchedi did not render the requested content')
  return value
}

function videoOrArticle(kind: unknown): string | undefined {
  switch (kind) {
    case 1: case 3: case 4: return 'article'
    case 2: return 'video'
    case 5: case 6: case 7: case 8: case 9: return 'ugc/article'
    case 12: case 13: case 14: return 'koubei'
    default: return undefined
  }
}

function contentRows(value: unknown, limit: number, parse: (row: Record<string, unknown>) => Row | undefined): Row[] {
  if (!Array.isArray(value)) throw new Error('Dongchedi did not return a recognizable list')
  const rows = new Map<string, Row>()
  for (const valueRow of value) {
    const row = record(valueRow)
    const parsed = row && parse(row)
    if (parsed && !rows.has(parsed.id)) rows.set(parsed.id, parsed)
    if (rows.size >= limit) break
  }
  if (value.length && !rows.size) throw new Error('Dongchedi did not show recognizable content in the requested list')
  return [...rows.values()]
}

const readRecommendation: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Dongchedi recommendations require the signed-in browser')
  const limit = limitOf(args)
  const rows = await capturePage(page, {
    pageUrl: recommendation, apiOrigin: origin, apiPath: '/motor/stream_entrance/get_feed_pc/v47/',
    auth: true, authPath: '/login-required', label: 'Dongchedi recommendations',
    matches(url) {
      const params = url.searchParams
      const extra = params.get('motor_feed_extra_params')
      return params.get('category') === 'motor_car' && params.get('tt_from') === 'enter_auto'
        && params.get('source') === 'pc' && !params.get('max_behot_time')
        && extra !== null && record(JSON.parse(extra))?.feed_type === 0
    },
    parse(payload) {
      const response = record(payload)
      const rows = contentRows(response?.data, limit, (item) => {
        if (item.duplicate) return undefined
        const key = id(item.unique_id_str)
        const info = record(item.info)
        const title = text(info?.title)
        const summary = text(record(info?.user_info)?.name)
        if (!key || !title) return undefined
        const kind = info?.video_duration ? 'video' : 'article'
        const published = time(info?.publish_time)
        return { id: key, title, url: `${origin}/${kind}/${key}`, ...(published && { time: published }), ...(summary && { summary }) }
      })
      return { rows, more: false }
    },
  }, limit)
  return rows
}

const readSearch: LocalFeedReader = async ({ page, args }) => {
  const keyword = text(args.query)
  if (!page || !/^[^\x00-\x1f\x7f]{1,160}$/.test(keyword)) throw new Error('Dongchedi content search requires a keyword and the signed-in browser')
  const target = new URL('/search', origin)
  target.search = new URLSearchParams({ keyword, currTab: '1' }).toString()
  const limit = limitOf(args)
  let offset = 0
  return capturePage(page, {
    pageUrl: target.href, apiOrigin: origin, apiPath: '/motor/searchapi/search_content_pc/',
    label: 'Dongchedi content search', auth: true, authPath: '/login-required',
    matches(url) {
      const query = url.searchParams
      return query.getAll('keyword').length === 1 && query.get('keyword') === keyword && query.get('cur_tab') === '1'
        && query.get('offset') === String(offset) && query.get('count') === '10'
        && query.get('motor_source') === 'pc' && query.get('format') === 'json'
    },
    parse(payload) {
      const response = record(payload)
      if (!Array.isArray(response?.data) || (response.has_more !== 0 && response.has_more !== 1)) {
        throw new Error('Dongchedi did not confirm the requested content search')
      }
      const candidates = response.data.filter((item) => {
        const row = record(item)
        return row?.cell_type === 200 || row?.cell_type === 202
      })
      const rows = contentRows(candidates, limit, (item) => {
        const key = id(item.group_id_str) ?? id(item.group_id)
        const cell = record(item.group_cell)
        const title = text(cell?.title)
        if (!key || !title) return undefined
        const published = time(cell?.display_time)
        const summary = text(cell?.source)
        return { id: key, title, url: `${origin}/article/${key}`, ...(published && { time: published }), ...(summary && { summary }) }
      })
      if (response.has_more === 1) {
        if (typeof response.offset !== 'number' || !Number.isSafeInteger(response.offset) || response.offset <= offset) {
          throw new Error('Dongchedi returned an invalid content search offset')
        }
        offset = response.offset
      }
      return { rows, more: response.has_more === 1 }
    },
  }, limit)
}

const readTopic: LocalFeedReader = async ({ page, args }) => {
  const input = text(args.topic)
  const topic = new RegExp(`^(?:${desktop}/topic/)?(${decimal})$`).exec(input)?.[1]
  if (!page || !topic) throw new Error('Dongchedi topics require a valid topic and the signed-in browser')
  const result = await readSignedIn(page, `${origin}/topic/${topic}`, `
    if (data?.page !== '/new_community/topic' || String(props?.id) !== ${JSON.stringify(topic)}
      || props.page !== 1 || !props.topicHead || !Array.isArray(props.topicList?.topic_list)) return null;
    return { list: props.topicList.topic_list.slice(0, ${limitOf(args)}).map(item => ({
      gid: item.gid_str, title: item.title, content: item.content, type: item.article_sub_type,
      author: item.profile_info?.name, published: item.create_time,
    })) };
  `)
  return contentRows(result.list, limitOf(args), (row) => {
    const key = id(row.gid)
    const title = text(row.title) || text(row.content).slice(0, 180)
    const kind = videoOrArticle(row.type)
    if (!key || !title || !kind) return undefined
    const summary = text(row.author)
    const published = time(row.published)
    return { id: key, title, url: `${origin}/${kind}/${key}`, ...(published && { time: published }), ...(summary && { summary }) }
  })
}

async function readCreatorRows(page: IPage, author: string, limit: number, requestedTab?: string) {
  const target = `${origin}/user/${requestedTab ? requestedTab + '/' : ''}${author}`
  const result = await readSignedIn(page, target, `
    if (data?.page !== '/new_profile' || String(props?.profileUserId) !== ${JSON.stringify(author)}
      || String(props.headData?.info?.user_id_str) !== ${JSON.stringify(author)} || props.headData.is_ban
      || !['all', 'wenzhang', 'shipin', 'xiaoshipin'].includes(props.currentTab)
      || (${JSON.stringify(requestedTab ?? null)} !== null && props.currentTab !== ${JSON.stringify(requestedTab ?? null)})
      || !Array.isArray(props.contentData?.data)) return null;
    return { list: props.contentData.data.map(item => ({
      gid: item.gid_str, title: item.thread_title || item.title, content: item.content,
      type: item.article_type, author: item.user_info?.name,
      user: item.user_info?.user_id_str ?? item.user_info?.user_id, published: item.create_time,
    })) };
  `)
  return contentRows(result.list, limit, (row) => {
    const key = id(row.gid)
    const title = text(row.title) || text(row.content).slice(0, 180)
    const kind = videoOrArticle(row.type)
    if (!key || !title || !kind || id(row.user) !== author) return undefined
    const summary = text(row.author)
    const published = time(row.published)
    return { id: key, title, url: `${origin}/${kind}/${key}`, ...(published && { time: published }), ...(summary && { summary }) }
  })
}

const readCreator: LocalFeedReader = async ({ page, args }) => {
  const input = text(args.author)
  const author = new RegExp(`^(?:${desktop}/user/(?:wenzhang/|shipin/|xiaoshipin/)?)?(${decimal})$`).exec(input)?.[1]
  if (!page || !author) throw new Error('Dongchedi creators require a valid account and the signed-in browser')
  const tab = /\/user\/(wenzhang|shipin|xiaoshipin)\//.exec(input)?.[1]
  return readCreatorRows(page, author, limitOf(args), tab)
}

async function readFollowingRoster(page: IPage, actor: string): Promise<string[]> {
  const target = `${origin}/user/gzyh/${actor}`
  const seen = new Set<string>()
  const cursors = new Set<string>()
  let cursor = ''
  function parseRoster(authors: unknown, more: unknown, next: unknown): PageRows {
    if (!Array.isArray(authors) || (more !== true && more !== false && more !== 0 && more !== 1)) {
      throw new Error('Dongchedi did not show the current account’s followed authors')
    }
    const rows = authors.map((item) => {
      const author = record(item)
      const key = id(author?.user_id_str ?? author?.user_id)
      if (!key || key === actor || seen.has(key) || (author?.is_following !== undefined
        && author.is_following !== true && author.is_following !== 1)) {
        throw new Error('Dongchedi did not identify a distinct followed author')
      }
      seen.add(key)
      return { id: key, title: text(author?.name) || key, url: `${origin}/user/${key}` }
    })
    if (more) {
      const key = id(next)
      if (!rows.length || !key || cursors.has(key)) throw new Error('Dongchedi did not advance the following roster cursor')
      cursors.add(key)
      cursor = key
    }
    return { rows, more: Boolean(more) }
  }
  const rows = await capturePage(page, {
    pageUrl: target, apiOrigin: origin, apiPath: '/motor/pc/user/focus/user/list',
    auth: true, authPath: '/login-required', label: 'Dongchedi followed authors', strictPagination: true,
    advance: `(async () => {
      const deadline = performance.now() + 1200;
      while (document.querySelector('.content-page-wrap .loading-wrap') && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      window.scrollTo(0, document.documentElement.scrollHeight);
    })()`,
    async initialPage(browser) {
      const value = await readRendered(browser, target, `
        const actor = ${JSON.stringify(actor)};
        if (data?.page !== '/new_profile' || props?.currentTab !== 'gzyh' || String(props.profileUserId) !== actor
          || String(props.userId) !== actor || String(props.headData?.info?.user_id_str) !== actor || props.headData.is_ban) return null;
        return { authors: props.contentData?.user_list, more: props.hasMore, cursor: props.maxCursor };
      `)
      return parseRoster(value.authors, value.more, value.cursor)
    },
    matches({ searchParams }) {
      return searchParams.get('user_id') === actor && searchParams.get('profile_user_id') === actor
        && searchParams.get('count') === '40' && searchParams.get('cursor') === cursor
    },
    parse(payload) {
      const result = record(payload)
      const data = record(result?.data)
      if (result?.status !== 0 || !data || !Array.isArray(data.user_list) || data.return_count !== data.user_list.length) {
        throw new Error('Dongchedi rejected the following roster page')
      }
      return parseRoster(data.user_list, data.has_more, data.max_cursor)
    },
  }, Number.MAX_SAFE_INTEGER)
  return rows.map(row => row.id)
}

const readFollowing: LocalFeedReader = async ({ page, args, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Dongchedi following requires the verified platform browser')
  const actor = await verifyActor(sessionFetch, origin)
  const roster = await readFollowingRoster(page, actor)
  const items = new Map<string, Row>()
  for (const author of roster) {
    for (const row of await readCreatorRows(page, author, limitOf(args))) items.set(row.id, row)
  }
  const current = await readFollowingRoster(page, actor)
  if (roster.length !== current.length || roster.some((author, index) => author !== current[index])) {
    throw new Error('Dongchedi followed authors changed during collection')
  }
  if (await verifyActor(sessionFetch, origin) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()].sort((left, right) => (right.time ?? '').localeCompare(left.time ?? '')).slice(0, limitOf(args))
}

const readDetail: LocalFeedReader = async ({ page, args }) => {
  const input = text(args.url)
  const requested = new RegExp(`^${desktop}/(article|video|ugc/article)/(${decimal})$`).exec(input)
  if (!page || !requested?.[2]) throw new Error('Dongchedi content requires a valid item URL and the signed-in browser')
  const key = requested[2]
  const row = await readSignedIn(page, input, `
    const gid = data?.query?.gid ?? props?.gid;
    if (String(gid) !== ${JSON.stringify(key)} || props?.is404 === true) return null;
    const metadata = [...document.querySelectorAll('script[type="application/ld+json"]')]
      .map(script => { try { return JSON.parse(script.textContent); } catch { return null; } })
      .find(value => ['NewsArticle', 'VideoObject'].includes(value?.['@type']));
    const title = metadata?.headline || metadata?.name || document.querySelector('main h1, h1')?.innerText?.trim();
    const body = [...document.querySelectorAll('article')].map(node => node.innerText.trim()).filter(Boolean).join('\\n\\n');
    const description = metadata?.description;
    const source = body || (typeof description === 'string' && description.trim() !== title ? description.trim() : '');
    return { title, url: location.origin + location.pathname, content: source.slice(0, ${bodyLimit}), timestamp: metadata?.datePublished || metadata?.uploadDate,
      truncated: !body || source.length > ${bodyLimit} };
  `, key)
  const title = text(row.title)
  const content = text(row.content)
  if (!title || !content) throw new Error('Dongchedi did not show text for the requested item')
  const timestamp = text(row.timestamp)
  const publishedAt = Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp).toISOString() : undefined
  return [{ id: key, url: text(row.url), title, publishedAt, content: { text: content, format: 'text', ...(row.truncated === true && { truncated: true }) } }]
}

const account = {
  driver: 'local', browser: true, authentication: 'required', origin: home,
  authCookies: { url: home, names: [['sessionid', 'token']], verifyActor },
} as const
const recommended: FeedCommand = {
  ...account, args: { limit: 20 }, parameters: [{ name: 'limit' }], read: readRecommendation,
}
const following: FeedCommand = {
  ...account, maxRequests: 2, args: { limit: 20 }, parameters: [{ name: 'limit' }], read: readFollowing,
}
const topic: FeedCommand = {
  ...account, args: { limit: 20 }, parameters: [{ name: 'topic', required: true }, { name: 'limit' }],
  input: { kind: 'community', argument: 'topic', pattern: topicInput }, read: readTopic,
}
const creator: FeedCommand = {
  ...account, args: { limit: 20 }, parameters: [{ name: 'author', required: true }, { name: 'limit' }],
  input: { kind: 'account', argument: 'author', pattern: creatorInput }, read: readCreator,
}
const detail: FeedCommand = {
  ...account, args: {}, parameters: [{ name: 'url', required: true }],
  input: { kind: 'url', argument: 'url', pattern: detailInput }, read: readDetail,
}
const search: FeedCommand = {
  ...account, args: { limit: 20 }, parameters: [{ name: 'query', required: true }, { name: 'limit' }],
  input: { kind: 'query', argument: 'query', pattern: '(?=[^\\r\\n]*\\S)[^\\x00-\\x1f\\x7f]{1,160}' }, read: readSearch,
}

/** Native Dongchedi feeds and the verified account's followed creators after provider sign-in. */
export const dongchediContentFeeds = defineFeedSource('懂车帝', origin, { F1: recommended, F2: following, F3: topic, F5: creator }, {
  loginUrl: login, search: { flow: 'F5', command: search }, detail: { input: 'url', command: detail },
})
