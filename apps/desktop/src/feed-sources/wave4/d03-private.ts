/** Account history and bookshelf readers with same-origin CSRF handling. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { readQidianChapters } from '../wave2/b02.ts'

const DEDAO = 'https://www.dedao.cn'
const QIDIAN = 'https://m.qidian.com'
const QIDIAN_SHELF = `${QIDIAN}/bookshelf/my/`
const PAGE_SIZE = 20
const PAGE_LIMIT = 4
const QIDIAN_UPDATE_LIMIT = 12
const DEDAO_UPDATE_LIMIT = 12
const DEDAO_UPDATE_PAGE_LIMIT = 2
const DEDAO_ITEM_ID = /^[A-Za-z0-9_-]{1,128}$/
const DEDAO_ARTICLE_TEXT_LIMIT = 32_000
const DEDAO_AUTH = { url: DEDAO, names: ['GAT'] }
const DEDAO_CSRF = { cookie: 'csrfToken', header: 'Xi-Csrf-Token' }
const DEDAO_WEB_HEADERS = { 'xi-dt': 'web' }
const QIDIAN_AUTH = { url: QIDIAN, names: ['ywguid', 'ywkey'] }

type SessionRead = {
  url: string
  csrf: { cookie: string; header: string } | { cookie: string; query: string }
  body?: string
  headers?: Record<string, string>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

async function readJson(page: IPage, request: SessionRead): Promise<Record<string, unknown>> {
  // Providers echo their CSRF cookie on fixed same-origin reads. Keep its value in the page.
  const result = await page.evaluate(async ({ url, csrf, body, headers: platformHeaders }) => {
    const target = new URL(url)
    if (location.origin !== target.origin) {
      if (location.origin === 'https://passport.qidian.com' && target.origin === 'https://m.qidian.com') {
        return { status: 401 }
      }
      throw new Error('Unexpected browser origin')
    }
    const cookie = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(`${csrf.cookie}=`))
    if (!cookie) throw new Error('Browser session did not provide a CSRF cookie')
    const token = cookie.slice(csrf.cookie.length + 1)
    if (!token) throw new Error('Browser session provided an empty CSRF cookie')
    const headers = new Headers({ accept: 'application/json', ...platformHeaders })
    if (body !== undefined) headers.set('content-type', 'application/json')
    if ('header' in csrf) headers.set(csrf.header, token)
    else target.searchParams.set(csrf.query, token)
    const response = await fetch(target, {
      method: body === undefined ? 'GET' : 'POST', ...(body !== undefined && { body }), headers,
      credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(6000),
    })
    if (!response.ok || !response.body) return { status: response.status }
    const stream = response.body.getReader()
    const decoder = new TextDecoder()
    let bytes = 0
    let text = ''
    try {
      for (;;) {
        const part = await stream.read()
        if (part.done) break
        bytes += part.value.byteLength
        if (bytes > 512 * 1024) throw new Error('Feed response too large')
        text += decoder.decode(part.value, { stream: true })
      }
    } finally {
      await stream.cancel()
      stream.releaseLock()
    }
    const value: unknown = JSON.parse(text + decoder.decode())
    return { status: response.status, value }
  }, request)
  if (result.status === 401) throw new FeedAuthRequiredError()
  const value = 'value' in result ? record(result.value) : undefined
  if (!value) throw new Error(`Account feed failed with HTTP ${result.status}`)
  return value
}

function dedaoData(payload: Record<string, unknown>): Record<string, unknown> {
  const code = record(payload.h)?.c
  if (code === 401) throw new FeedAuthRequiredError()
  const data = record(payload.c)
  if (code !== 0 || !data) throw new Error('Invalid Dedao account response')
  return data
}

const DEDAO_PRODUCT_PATHS: ReadonlyMap<number, string> = new Map([
  [66, '/course/detail'],
  [22, '/course/detail'],
  [2, '/ebook/detail'],
  [230, '/ebook/reader'],
  [13, '/audioBook/detail'],
  [1013, '/audioBook/packageDetail'],
  [310, '/trainingCamp/detail'],
  [316, '/trainingCamp/detail'],
])

function dedaoHistoryUrl(productType: number, id: string): string | undefined {
  const path = DEDAO_PRODUCT_PATHS.get(productType)
  if (!path) return undefined
  const url = new URL(path, DEDAO)
  url.searchParams.set('id', id)
  if (productType === 230) url.searchParams.set('ptype', '230')
  if (productType === 310) url.searchParams.set('type', 'trainingcamp')
  if (productType === 316) url.searchParams.set('type', 'minerva')
  return url.href
}

const readDedaoFeaturedCourses: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Dedao featured courses require a browser page')
  const csrf = DEDAO_CSRF
  const headers = DEDAO_WEB_HEADERS
  const categories = dedaoData(await readJson(page, {
    url: `${DEDAO}/pc/sunflower/v1/label/list`, csrf, headers,
    body: JSON.stringify({ label_count: -1, nav_type: 4 }),
  }))
  if (!Array.isArray(categories.list)) throw new Error('Invalid Dedao featured course categories')
  const category = record(categories.list[0])
  const enid = category?.enid
  if (category?.nav_type !== 4 || typeof enid !== 'string' || !/^(?:[A-Za-z][A-Za-z0-9_-]{0,31}:)?[A-Za-z0-9_-]{1,128}$/.test(enid)) {
    throw new Error('Missing Dedao featured course category')
  }
  const selection = dedaoData(await readJson(page, {
    url: `${DEDAO}/pc/sunflower/v1/label/content`, csrf, headers,
    body: JSON.stringify({ enid, nav_type: 4, page: 0, page_size: 4, result_type: '66' }),
  }))
  if (selection.current_enid !== enid || !Array.isArray(selection.product_list) || selection.product_list.length > 4) {
    throw new Error('Invalid Dedao featured course results')
  }
  const items = new Map<string, { id: string; title: string; url: string; summary?: string }>()
  for (const value of selection.product_list) {
    const course = record(value)
    const id = course?.product_enid
    const title = typeof course?.title === 'string' ? course.title.trim() : ''
    if (course?.product_type !== 66 || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || !title) {
      throw new Error('Invalid Dedao featured course')
    }
    const url = dedaoHistoryUrl(66, id)
    if (!url) throw new Error('Missing Dedao featured course link')
    const summary = typeof course.intro === 'string' ? course.intro.trim() : ''
    if (!items.has(id)) items.set(id, { id: `66:${id}`, title, url, ...(summary && { summary }) })
  }
  return [...items.values()]
}

const searchDedaoCourses: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Dedao search requires a browser page')
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query || query.length > 200) throw new Error('Invalid Dedao search query')
  const data = dedaoData(await readJson(page, {
    url: `${DEDAO}/api/search/v2/pc/searchclass`,
    csrf: DEDAO_CSRF,
    headers: DEDAO_WEB_HEADERS,
    body: JSON.stringify({ content: query, hl_num: 1, page: 1, request_id: '', size: PAGE_SIZE, type: 0 }),
  }))
  if (!Array.isArray(data.list) || data.list.length > PAGE_SIZE) throw new Error('Invalid Dedao course search results')
  const entries = new Map<string, { id: string; title: string; url: string; summary?: string }>()
  for (const row of data.list) {
    const detail = record(record(row)?.detail)
    const title = typeof detail?.Name === 'string' ? detail.Name.trim() : ''
    const share = typeof detail?.share_url === 'string' ? URL.parse(detail.share_url) : undefined
    const productId = share?.searchParams.get('id')
    if (detail?.ProductType !== 66 || !share || share.origin !== 'https://m.igetget.com' || share.username || share.password
      || share.pathname !== '/share/course/pay/detail' || !productId || !/^[A-Za-z0-9_-]{1,128}$/.test(productId) || !title) {
      throw new Error('Invalid Dedao course search item')
    }
    const id = `66:${productId}`
    const url = dedaoHistoryUrl(66, productId)
    if (!url) throw new Error('Missing Dedao course route')
    const summary = typeof detail.ShareSummary === 'string' ? detail.ShareSummary.trim() : ''
    if (!entries.has(id)) entries.set(id, { id, title, url, ...(summary && { summary }) })
  }
  return [...entries.values()]
}

const readDedaoDetail: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Dedao detail requires a guest browser')
  const url = typeof args.url === 'string' ? URL.parse(args.url) : undefined
  const isCourse = url?.pathname === '/course/detail'
  const parameter = isCourse ? 'id' : 'packetId'
  const id = url?.searchParams.get(parameter)
  if (url?.origin !== DEDAO || url.username || url.password || url.hash
    || (!isCourse && url.pathname !== '/share/packet') || !id || !DEDAO_ITEM_ID.test(id)
    || url.search !== `?${parameter}=${id}`) {
    throw new Error('Invalid Dedao detail URL')
  }
  if (isCourse) {
    await page.goto(DEDAO)
    const data = dedaoData(await readJson(page, {
      url: `${DEDAO}/pc/bauhinia/pc/class/info`, csrf: DEDAO_CSRF, headers: DEDAO_WEB_HEADERS,
      body: JSON.stringify({ detail_id: id, is_login: 0 }),
    }))
    const course = record(data.class_info)
    const title = typeof course?.name === 'string' ? course.name.trim() : ''
    const productType = course?.product_type
    if (course?.enid !== id || (productType !== 66 && productType !== 22) || !title) throw new Error('Invalid Dedao course detail')
    const summary = typeof course.highlight === 'string' ? course.highlight.trim() : ''
    return [{ id: `${productType}:${id}`, title, url: url.href, ...(summary && { summary }) }]
  }

  await page.goto(url.href)
  const selector = '#article-box .article-body .editor-show'
  await page.wait({ selector })
  const article = await page.evaluate(({ href, selector, limit }) => {
    if (location.href !== href) throw new Error('Dedao opened a different lecture')
    const heading = document.querySelector('#article-box .article-header-wrapper .article-title')
    const body = document.querySelector(selector)
    const title = heading instanceof HTMLElement ? heading.innerText.trim() : ''
    const text = body instanceof HTMLElement && body.getClientRects().length > 0 ? body.innerText.trim() : ''
    if (!title || !text) throw new Error('Dedao lecture text is unavailable to guests')
    const accessGate = document.querySelector('#article-box .open-lock')
    const truncated = text.length > limit || Boolean(accessGate?.getClientRects().length)
    return { title, content: { format: 'text', text: text.slice(0, limit), ...(truncated && { truncated: true }) } }
  }, { href: url.href, selector, limit: DEDAO_ARTICLE_TEXT_LIMIT })
  return [{ id: `packet:${id}`, url: url.href, ...article }]
}

const readDedaoHistory: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Dedao history requires a browser session')
  const uid = await page.evaluate(() => {
    if (location.origin !== 'https://www.dedao.cn') throw new Error('Unexpected Dedao browser origin')
    const state: unknown = Reflect.get(window, '__INITIAL_STATE__')
    if (!state || typeof state !== 'object' || !('isLogin' in state)) throw new Error('Dedao account state unavailable')
    if (state.isLogin !== true) return null
    const uid = 'uid' in state && (typeof state.uid === 'number' || typeof state.uid === 'string') ? Number(state.uid) : 0
    return Number.isSafeInteger(uid) && uid >= 0 ? uid : 0
  })
  if (uid === null) throw new FeedAuthRequiredError()
  const csrf = DEDAO_CSRF
  const headers = DEDAO_WEB_HEADERS
  const user = dedaoData(await readJson(page, { url: `${DEDAO}/api/pc/user/info`, csrf, headers }))
  if (typeof user.uid_hazy !== 'string' || !user.uid_hazy || user.uid_hazy.length > 256) throw new Error('Dedao account identity unavailable')

  const entries = new Map<string, { id: string; title: string; url?: string }>()
  let cursor = 0
  for (let index = 0; index < PAGE_LIMIT; index++) {
    const history = dedaoData(await readJson(page, {
      url: `${DEDAO}/api/pc/blade/v2/recent`, csrf, headers,
      body: JSON.stringify({ filter_product_type: true, max_id: cursor, page_size: PAGE_SIZE, product_type: '', uid, uid_hazy: user.uid_hazy }),
    }))
    if (!Array.isArray(history.list) || history.list.length > PAGE_SIZE || typeof history.has_more !== 'boolean') {
      throw new Error('Invalid Dedao learning history')
    }
    for (const value of history.list) {
      const item = record(value)
      const title = item?.title
      const productId = item?.product_id_hazy
      const productType = item?.product_type
      if (typeof title !== 'string' || !title.trim() || typeof productId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(productId)
        || typeof productType !== 'number' || !Number.isSafeInteger(productType) || productType < 1) {
        throw new Error('Invalid Dedao learning history item')
      }
      const id = `${productType}:${productId}`
      if (entries.has(id)) continue
      const url = dedaoHistoryUrl(productType, productId)
      entries.set(id, { id, title: title.trim(), ...(url && { url }) })
    }
    if (!history.has_more) break
    const next = history.timestamp
    if (typeof next !== 'number' || !Number.isSafeInteger(next) || next < 1 || next === cursor || !history.list.length) {
      throw new Error('Invalid Dedao learning history cursor')
    }
    cursor = next
  }
  return [...entries.values()]
}

const readDedaoSubscribedCourses: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Dedao course subscriptions require a browser session')
  const csrf = DEDAO_CSRF
  const headers = DEDAO_WEB_HEADERS
  const courses = new Set<string>()
  for (let index = 1; index <= DEDAO_UPDATE_PAGE_LIMIT && courses.size < DEDAO_UPDATE_LIMIT; index++) {
    const library = dedaoData(await readJson(page, {
      url: `${DEDAO}/api/hades/v2/product/list`, csrf, headers,
      body: JSON.stringify({
        category: 'bauhinia', display_group: false, filter: 'all', filter_complete: 0,
        group_id: 0, order: 'study', page: index, page_size: PAGE_SIZE, sort_type: 'desc',
      }),
    }))
    if (!Array.isArray(library.list) || library.list.length > PAGE_SIZE || typeof library.is_more !== 'boolean') {
      throw new Error('Invalid Dedao course library')
    }
    for (const row of library.list) {
      const entry = record(row)
      if (entry?.is_group === true) continue
      if (typeof entry?.enid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(entry.enid)) {
        throw new Error('Invalid Dedao course identity')
      }
      courses.add(entry.enid)
      if (courses.size >= DEDAO_UPDATE_LIMIT) break
    }
    if (!library.is_more) break
    if (!library.list.length) throw new Error('Missing Dedao course library page')
  }
  const updates: { id: string; title: string; url: string; publishedAt: string; summary?: string }[] = []
  for (const id of courses) {
    const data = dedaoData(await readJson(page, {
      url: `${DEDAO}/pc/bauhinia/pc/class/info`, csrf, headers,
      body: JSON.stringify({ detail_id: id, is_login: 1 }),
    }))
    const course = record(data.class_info)
    if (course?.enid !== id || (course.is_subscribe !== 0 && course.is_subscribe !== 1)) {
      throw new Error('Invalid Dedao course subscription')
    }
    if (course.is_subscribe === 0) continue
    const time = course.article_time
    if (time === 0) continue
    const title = typeof course.name === 'string' ? course.name.trim() : ''
    const url = dedaoHistoryUrl(66, id)
    if (typeof time !== 'number' || !Number.isSafeInteger(time) || time < 1e9 || time >= 1e10 || !title || !url) {
      throw new Error('Invalid Dedao course update')
    }
    const latestLesson = typeof course.article_title === 'string' ? course.article_title.trim() : ''
    updates.push({
      id: `66:${id}`, title, url, publishedAt: new Date(time * 1000).toISOString(), ...(latestLesson && { summary: latestLesson }),
    })
  }
  return updates.sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))
}

async function qidianBookshelf(page: IPage, limit: number): Promise<{ id: string; title: string; url: string }[]> {
  const entries = new Map<string, { id: string; title: string; url: string }>()
  const remaining: { group: number; page: number }[] = [{ group: -100, page: 1 }]
  for (let index = 0; index < PAGE_LIMIT && entries.size < limit; index++) {
    const next = remaining.shift()
    if (!next) break
    const url = new URL('/webcommon/bookshelf/mlist', QIDIAN)
    url.search = new URLSearchParams({
      gid: String(next.group), sort: '0', pageNum: String(next.page), pageSize: String(PAGE_SIZE), sortChange: '0',
    }).toString()
    const payload = await readJson(page, { url: url.href, csrf: { cookie: '_csrfToken', query: '_csrfToken' } })
    if (payload.code === 401) throw new FeedAuthRequiredError()
    const data = record(payload.data)
    if (payload.code !== 0 || !data || !Array.isArray(data.list) || data.list.length > PAGE_SIZE) throw new Error('Invalid Qidian bookshelf')
    for (const value of data.list) {
      const book = record(value)
      const id = typeof book?.bid === 'number' || typeof book?.bid === 'string' ? String(book.bid) : ''
      const title = book?.bName
      if (!/^[1-9]\d{5,12}$/.test(id) || typeof title !== 'string' || !title.trim()) throw new Error('Invalid Qidian bookshelf entry')
      if (!entries.has(id)) entries.set(id, { id, title: title.trim(), url: `https://book.qidian.com/info/${id}/` })
    }
    const totalPages = record(data.page)?.totalPage
    if (typeof totalPages === 'number' && Number.isSafeInteger(totalPages) && totalPages > next.page) {
      remaining.unshift({ group: next.group, page: next.page + 1 })
    }
    if (index === 0 && Array.isArray(data.groups)) {
      const groups = new Set<number>()
      for (const value of data.groups) {
        const group = record(value)?.groupId
        if (typeof group === 'number' && Number.isSafeInteger(group) && group !== -100) groups.add(group)
      }
      for (const group of groups) remaining.push({ group, page: 1 })
    }
  }
  return [...entries.values()].slice(0, limit)
}

const readQidianBookshelf: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Qidian bookshelf requires a browser session')
  return qidianBookshelf(page, PAGE_SIZE * PAGE_LIMIT)
}

const readQidianUpdates: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Qidian updates require a browser session')
  const books = await qidianBookshelf(page, QIDIAN_UPDATE_LIMIT)
  const updates: Awaited<ReturnType<typeof readQidianChapters>> = []
  for (const book of books) {
    const [chapter] = await readQidianChapters(sessionFetch, book.id)
    if (chapter) updates.push({ ...chapter, id: `${book.id}:${chapter.id}` })
  }
  return updates
}

/** Private learning history and native bookshelf flows for this group. */
export const wave4D03PrivateFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('得到', DEDAO, {
    F1: {
      driver: 'local', browser: true, authentication: 'anonymous', origin: DEDAO,
      args: {}, maxRequests: 2, read: readDedaoFeaturedCourses,
    },
    F2: {
      driver: 'local', browser: true, authentication: 'required', authCookies: DEDAO_AUTH,
      origin: DEDAO, args: {}, maxRequests: DEDAO_UPDATE_PAGE_LIMIT + DEDAO_UPDATE_LIMIT, read: readDedaoSubscribedCourses,
    },
    F6: {
      driver: 'local', browser: true, authentication: 'required', authCookies: DEDAO_AUTH,
      origin: DEDAO, args: {}, maxRequests: PAGE_LIMIT + 1, read: readDedaoHistory,
    },
  }, {
    loginUrl: DEDAO,
    search: {
      flow: 'F5',
      command: {
        driver: 'local', browser: true, authentication: 'anonymous', origin: DEDAO,
        args: {}, parameters: [{ name: 'query', required: true }],
        input: { kind: 'query', argument: 'query', pattern: '.{1,200}' }, read: searchDedaoCourses,
      },
    },
    detail: {
      input: 'url',
      command: {
        driver: 'local', browser: true, authentication: 'anonymous',
        args: {}, parameters: [{ name: 'url', required: true }],
        input: {
          kind: 'url', argument: 'url',
          pattern: 'https://www\\.dedao\\.cn/(?:course/detail\\?id=|share/packet\\?packetId=)[A-Za-z0-9_-]{1,128}',
        },
        read: readDedaoDetail,
      },
    },
  }),
  defineFeedSource('起点中文网', 'https://www.qidian.com', {
    F2: {
      driver: 'local', browser: true, authentication: 'required', authCookies: QIDIAN_AUTH,
      origin: QIDIAN_SHELF, args: {}, networkOrigins: [QIDIAN], maxRequests: PAGE_LIMIT + QIDIAN_UPDATE_LIMIT,
      read: readQidianUpdates,
    },
    F6: {
      driver: 'local', browser: true, authentication: 'required', authCookies: QIDIAN_AUTH,
      origin: QIDIAN_SHELF, args: {}, networkOrigins: [QIDIAN], maxRequests: PAGE_LIMIT, read: readQidianBookshelf,
    },
  }, { loginUrl: QIDIAN_SHELF }),
]
