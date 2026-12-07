/** Authorized browser reads of Quora's Home, Following, topics, Spaces and author publications. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { decimal, list, record, text } from './d01-transport.ts'

const ORIGIN = 'https://www.quora.com'
const HOME = `${ORIGIN}/`
const GRAPHQL = '/graphql/gql_para_POST'
const PROFILE = /^\/profile\/([a-z\d][a-z\d_-]{0,95})\/?$/i
const TOPIC = /^\/topic\/([a-z\d][a-z\d_-]{0,175})\/?$/i
const SPACE = /^(?!www\.|help\.|business\.|productupdates\.|ads\.|static\.)[a-z\d](?:[a-z\d-]{0,60}[a-z\d])?\.quora\.com$/i
const PAGE_SIZE = 20
const PAGES = 2
const questionOperations = {
  SearchResultsListQuery: '488f9d5679489416e25a114c378259beb70d3851857ababb387bd10f2a283e0c',
  QuestionPageLoadablePreviewQuery: '14d65249d697d45a0c1771b651e3d70d236bca624dcd73770b4789e0bfc49069',
  QuestionPagedListPaginationQuery: '4edd7d89166659f2cb492462a0c771d45f6585e249d8f0a090d9284790e84892',
} as const

const authorViews = {
  answers: {
    query: 'UserProfileAnswersMostRecent_RecentAnswers_Query',
    connection: 'recentPublicAndPinnedAnswersConnection',
  },
  questions: {
    query: 'UserProfileQuestionsList_Questions_Query',
    connection: 'recentPublicQuestionsConnection',
  },
} as const
type AuthorView = keyof typeof authorViews

function sourceUrl(value: unknown): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : undefined
  return url?.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search && !url.hash ? url : undefined
}

function samePage(left: string, right: URL): boolean {
  const url = URL.parse(left)
  return Boolean(url && url.origin === right.origin
    && url.pathname.replace(/\/$/, '').toLowerCase() === right.pathname.replace(/\/$/, '').toLowerCase() && !url.search)
}

async function currentActor(page: Pick<IPage, 'evaluate'>, target: URL): Promise<string | null> {
  return page.evaluate(({ origin, path }) => {
    if (location.origin !== origin || location.pathname.replace(/\/$/, '').toLowerCase() !== path || location.search) {
      throw new Error('Quora account page is unavailable')
    }
    const actors = new Set<string>()
    for (const script of document.scripts) {
      if (script.src || !script.textContent.includes('ansFrontendGlobals')) continue
      for (const match of script.textContent.matchAll(/"viewerMemberUid"\s*:\s*(0|[1-9]\d{0,19})(?=\s*[,}])/g)) {
        if (match[1]) actors.add(match[1])
      }
    }
    const actor = actors.values().next().value
    if (actors.size !== 1 || actor === undefined) throw new Error('Quora current account identity is unavailable')
    return actor === '0' ? null : actor
  }, { origin: target.origin, path: target.pathname.replace(/\/$/, '').toLowerCase() })
}

function verifyActor(page: Pick<IPage, 'evaluate'>): Promise<string | null> {
  return currentActor(page, new URL(HOME))
}

const authPage = { url: HOME, verifyActor }

async function followingView(page: IPage): Promise<URL> {
  const hrefs = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
    .filter(node => (node.getAttribute('aria-label') ?? node.textContent).trim() === 'Following').map(node => node.href))
  const targets = new Set(hrefs.flatMap((href) => {
    const url = sourceUrl(href)
    return url?.origin === ORIGIN && /^\/following\/?$/.test(url.pathname) ? [url.href] : []
  }))
  const selected = targets.values().next().value
  if (targets.size !== 1 || !selected) throw new Error('Quora Following view is unavailable')
  return new URL(selected)
}

async function spaceRanking(page: IPage, selected: URL, viewer: string): Promise<URL> {
  if (!SPACE.test(selected.hostname)) throw new Error('Select a Quora Space for its Top Posts')
  await page.goto(selected.href)
  if (await currentActor(page, selected) !== viewer) throw new FeedAuthRequiredError()
  const links = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
    .filter(link => /^(Top|Top Posts)$/i.test((link.getAttribute('aria-label') ?? link.textContent).trim()))
    .map(link => link.href))
  const top = new Set(links.flatMap((href) => {
    const url = sourceUrl(href)
    return url?.origin === selected.origin && /^\/top_posts\/?$/.test(url.pathname) ? [url.href] : []
  }))
  const target = top.values().next().value
  if (top.size !== 1 || !target) throw new Error('Quora Space Top Posts is unavailable')
  return new URL(target)
}

function community(value: unknown): URL {
  const url = sourceUrl(value)
  if (!url || !(url.origin === ORIGIN && TOPIC.test(url.pathname) || SPACE.test(url.hostname) && url.pathname === '/')) {
    throw new Error('Select a Quora topic or Space URL')
  }
  return url
}

async function visibleCards(page: IPage, target: URL, scroll: boolean) {
  return page.evaluate(async ({ origin, path, scroll, isSpace }) => {
    if (location.origin !== origin || location.pathname.replace(/\/$/, '') !== path || location.search) {
      throw new Error('Quora opened a different list')
    }
    function visiblePreview(answer: Element): string | undefined {
      if (!(answer instanceof HTMLElement) || answer.closest('[hidden], [aria-hidden="true"]')
        || answer.querySelector('[style*="blur("]')) return undefined
      for (let ancestor: Element | null = answer; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor)
        if (style.display === 'none' || /^(?:hidden|collapse)$/.test(style.visibility)
          || style.opacity === '0' || style.filter.includes('blur(')) return undefined
      }
      return answer.innerText.trim().replace(/\s+/gu, ' ').slice(0, 2_000)
    }
    const cards = () => {
      const rows: Array<{ href: string; title: string; preview?: string }> = []
      const region = document.querySelector('main, [role="main"]')
      if (!region) return rows
      for (const answer of region.querySelectorAll('[class*="spacing_log_answer_content"]')) {
        let card: Element | null = answer
        for (let depth = 0; card && card !== region && depth < 8 && !card.querySelector('button[aria-label*="Upvote"]'); depth++) {
          card = card.parentElement
        }
        if (!card || card === region || !card.querySelector('button[aria-label*="Upvote"]')) continue
        const links = Array.from(card.querySelectorAll<HTMLAnchorElement>('a[href]'))
        const native = links.find(link => /^\/[^/]+\/answer\/[^/]+\/?$/.test(link.pathname))
          ?? (isSpace ? links.find(link => link.origin === origin && /^\/[a-z0-9][a-z0-9_-]{3,250}\/?$/i.test(link.pathname)
            && link.textContent.trim()) : undefined)
        const question = native && links.find(link => link.pathname === native.pathname.split('/answer/')[0] && link.textContent.trim())
        const title = question?.textContent.trim() || native?.textContent.trim()
        const preview = isSpace && native?.origin === origin ? visiblePreview(answer) : undefined
        if (native && title) rows.push({ href: native.href, title, ...(preview && { preview }) })
      }
      return rows
    }
    let rows = cards()
    if (scroll) {
      const last = Array.from(document.querySelectorAll('[class*="spacing_log_answer_content"]')).at(-1)
      if (last) last.scrollIntoView({ block: 'end' })
      const count = rows.length
      for (let attempt = 0; attempt < 12 && rows.length <= count; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 125))
        rows = cards()
      }
    }
    if (location.origin !== origin || location.pathname.replace(/\/$/, '') !== path || location.search) {
      throw new Error('Quora list changed while reading')
    }
    return rows.slice(0, 40)
  }, { origin: target.origin, path: target.pathname.replace(/\/$/, ''), scroll, isSpace: SPACE.test(target.hostname) })
}

function answerLink(value: string): URL | undefined {
  const url = URL.parse(value, ORIGIN)
  if (url?.origin !== ORIGIN || url.username || url.password || !/^\/[^/%]+\/answer\/[a-z\d_-]+(?:\/log)?\/?$/i.test(url.pathname)) {
    return undefined
  }
  url.search = ''
  url.hash = ''
  url.pathname = url.pathname.replace(/\/$/, '').replace(/\/log$/, '')
  return url
}

async function listCards(page: IPage, target: URL, viewer: string, ranking: boolean): Promise<ParsedFeedItem[]> {
  await page.goto(target.href)
  if (!samePage(await page.evaluate(() => location.href), target)) throw new Error('Quora opened a different list')
  if (await currentActor(page, target) !== viewer) throw new FeedAuthRequiredError()
  const items = new Map<string, ParsedFeedItem>()
  for (const scroll of [false, true]) {
    for (const row of await visibleCards(page, target, scroll)) {
      const spacePost = sourceUrl(row.href)
      const url = answerLink(row.href) ?? (spacePost?.origin === target.origin && SPACE.test(spacePost.hostname)
        && /^\/[a-z0-9][a-z0-9_-]{3,250}\/?$/i.test(spacePost.pathname) ? spacePost : undefined)
      if (url && !items.has(url.href)) items.set(url.href, {
        id: url.origin === ORIGIN ? url.pathname : url.href, title: row.title, url: url.href,
        ...(ranking ? { summary: 'Space Top Posts' } : row.preview && { summary: row.preview }),
      })
    }
  }
  if (!items.size) throw new Error('Quora native feed cards are unavailable')
  return [...items.values()]
}

function json(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value)
  return record(parsed)
}

function responseParts(preview: string, contentType: string): Record<string, unknown>[] {
  const body = preview.startsWith('base64:') ? Buffer.from(preview.slice(7), 'base64').toString('utf8') : preview
  if (/^application\/(?:json|graphql-response\+json)(?:;|$)/i.test(contentType)) return [json(body)]
  const boundary = /^multipart\/mixed\s*;[^\r\n]*?boundary\s*=\s*"?([a-z\d_-]{1,70})"?/i.exec(contentType)?.[1]
  if (!boundary || !body.includes(`--${boundary}--`)) throw new Error('Invalid Quora GraphQL response')
  return body.split(`--${boundary}`).slice(1, -1).map((part) => {
    const block = /^\r?\n[^]*?\r?\n\r?\n([^]*)$/.exec(part)?.[1]
    if (!block) throw new Error('Invalid Quora GraphQL part')
    return json(block)
  })
}

interface AuthorPage {
  readonly actor: string
  readonly cursor: string | null
  readonly items: readonly ParsedFeedItem[]
}

function richText(value: unknown, separator: string): string {
  if (value == null) return ''
  const payload = typeof value === 'string' ? json(value) : record(value)
  return list(payload.sections, 'Quora title sections').map(section => list(record(section).spans, 'Quora title spans')
    .map(span => typeof record(span).text === 'string' ? record(span).text : '').join('')).join(separator).trim()
}

const title = (value: unknown) => richText(value, ' ')

async function questionHeaders(page: IPage): Promise<HeadersInit> {
  return page.evaluate(() => {
    const sources = Array.from(document.scripts, script => !script.src && script.textContent.includes('ansFrontendGlobals')
      ? script.textContent : '').filter(Boolean).join('\n')
    const formkey = /"formkey"\s*:\s*"([0-9a-f]{8,128})"/.exec(sources)?.[1]
    const revision = /"revision"\s*:\s*"([0-9a-f]{8,128})"/.exec(sources)?.[1]
    const broadcast = /"broadcastId"\s*:\s*"([\w:./+=-]{1,128})"/.exec(sources)?.[1]
    const windowId = /"windowId"\s*:\s*"([\w:./+=-]{1,128})"/.exec(sources)?.[1]
    const created = /"pageCreationTime"\s*:\s*(\d{1,20})/.exec(sources)?.[1]
    const canary = /"isCanaryRevision"\s*:\s*true\b/.test(sources)
    if (!formkey || !revision || !broadcast || !windowId || !created) throw new Error('Quora request context is unavailable')
    return { 'content-type': 'application/json', 'quora-formkey': formkey, 'quora-revision': revision,
      'quora-broadcast-id': broadcast, 'quora-window-id': windowId, 'quora-page-creation-time': created,
      'quora-canary-revision': String(canary) }
  })
}

async function questionRequest(fetch: typeof globalThis.fetch, headers: HeadersInit,
  name: keyof typeof questionOperations, variables: Record<string, unknown>,
): Promise<readonly Record<string, unknown>[]> {
  const url = new URL(GRAPHQL, ORIGIN)
  url.searchParams.set('q', name)
  const response = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify({ queryName: name, variables, extensions: { hash: questionOperations[name] } }),
  })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Quora returned HTTP ${response.status}`)
  const parts = responseParts(await response.text(), response.headers.get('content-type') ?? '')
  if (parts.some(part => Array.isArray(part.errors) && part.errors.length > 0)) throw new Error('Quora reported GraphQL errors')
  return parts
}

function questionLink(value: unknown): { url: URL; slug: string } | undefined {
  const url = URL.parse(text(value), ORIGIN)
  const slug = url && /^\/(?:unanswered\/)?([\w-]{5,300})\/?$/.exec(url.pathname)?.[1]
  if (!url || !slug || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash
    || /^(?:following|search|spaces|profile|topic|home|about|contact|settings|notifications)$/i.test(slug)) return undefined
  return { url: new URL(`/${slug}`, ORIGIN), slug }
}

function questionItem(value: unknown): ParsedFeedItem | undefined {
  const question = record(value)
  if (question.isDeleted === true) return undefined
  const id = decimal(question.qid)
  const link = questionLink(question.url)
  const heading = title(question.title)
  if (!id || !link || !heading) throw new Error('Invalid Quora question')
  return { id: `question:${id}`, title: heading, url: link.url.href }
}

function questionEdges(parts: readonly Record<string, unknown>[], path: readonly string[], limit: number): readonly unknown[] {
  const result = parts.map(part => path.reduce((value, field) => record(value[field]), record(part.data)))
    .find(connection => 'edges' in connection)
  const edges = [...list(result?.edges, 'Quora result edges').slice(0, limit)]
  for (const part of parts) {
    if (!Array.isArray(part.path) || part.path.length !== path.length + 2
      || !path.every((field, index) => Array.isArray(part.path) && part.path[index] === field)
      || part.path[path.length] !== 'edges') continue
    const partPath: readonly unknown[] = part.path
    const index = partPath.at(-1)
    if (typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < limit && edges[index] == null) {
      edges[index] = part.data
    }
  }
  return edges
}

const questionSearch: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  const query = text(args.query)
  if (!page || !sessionFetch || !query || query.length > 512) throw new Error('Invalid Quora search request')
  const viewer = await verifyActor(page)
  if (!viewer) throw new FeedAuthRequiredError()
  const parts = await questionRequest(sessionFetch, await questionHeaders(page), 'SearchResultsListQuery', {
    query, resultType: 'question', disableSpellCheck: null, author: null, time: 'all_times',
    first: PAGE_SIZE, after: '-1', tribeId: null, sortOrder: 'relevance', tid: null,
  })
  const items = new Map<string, ParsedFeedItem>()
  for (const edge of questionEdges(parts, ['searchConnection'], PAGE_SIZE)) {
    const value = record(record(edge).node).question
    if (value == null) continue
    const item = questionItem(value)
    if (item && !items.has(item.id)) items.set(item.id, item)
  }
  await page.goto(HOME)
  if (await verifyActor(page) !== viewer) throw new FeedAuthRequiredError()
  return [...items.values()]
}

const questionDetail: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  const raw = sourceUrl(args.resource)
  const answer = raw?.origin === ORIGIN ? answerLink(raw.href) : undefined
  const target = raw?.origin === ORIGIN ? questionLink(answer?.pathname.split('/answer/')[0] ?? raw.href) : undefined
  if (!page || !sessionFetch || !target) throw new Error('Invalid Quora question or answer URL')
  const viewer = await verifyActor(page)
  if (!viewer) throw new FeedAuthRequiredError()
  const headers = await questionHeaders(page)
  const parts = await questionRequest(sessionFetch, headers, 'QuestionPageLoadablePreviewQuery', {
    questionSlugEncoded: target.slug, redirectedQid: null,
  })
  const question = parts.map(part => record(record(part.data).question)).find(value => 'qid' in value)
  const item = question && questionItem(question)
  if (!item || item.url !== target.url.href) throw new Error('Quora returned a different question')
  const parent = text(question.id)
  if (!parent || parent.length > 120) throw new Error('Invalid Quora question identity')
  const answerParts = await questionRequest(sessionFetch, headers, 'QuestionPagedListPaginationQuery', {
    id: parent, count: 5, cursor: '-1', forceScoreVersion: null, initial_count: 2, topAid: null,
  })
  const answers = questionEdges(answerParts, ['node', 'answers'], 5).flatMap((edge) => {
    const value = record(record(record(edge).node).answer)
    if (value.isDeleted === true) return []
    const id = decimal(value.aid)
    const url = answerLink(text(value.permaUrl) || text(value.url))
    const body = richText(value.content, '\n\n')
    return id && url && url.pathname.split('/answer/')[0] === target.url.pathname && body ? [{ id, url, body }] : []
  })
  await page.goto(HOME)
  if (await verifyActor(page) !== viewer) throw new FeedAuthRequiredError()
  if (answer) {
    const selected = answers.find(result => result.url.href === answer.href)
    return selected ? [{ id: `answer:${selected.id}`, title: item.title, url: selected.url.href,
      content: { text: selected.body, format: 'text' } }] : []
  }
  const summary = [item.title, ...answers.map(result => result.body)].join('\n\n')
  return [{ ...item, summary }]
}

function authorPage(parts: readonly Record<string, unknown>[], view: AuthorView, slug: string, actor: string): AuthorPage {
  if (parts.some(part => Array.isArray(part.errors) && part.errors.length > 0)) throw new Error('Quora reported GraphQL errors')
  const candidates = parts.map(part => record(record(part.data).user)).filter(user => authorViews[view].connection in user)
  if (candidates.length !== 1) throw new Error('Quora author connection is unavailable')
  const user = candidates[0]
  const suppliedActor = decimal(user?.uid)
  if (suppliedActor && suppliedActor !== actor) throw new Error('Quora returned a different author')
  const connection = record(user?.[authorViews[view].connection])
  const paging = record(connection.pageInfo)
  if (typeof paging.hasNextPage !== 'boolean' || paging.hasNextPage && !/^\d{1,9}$/.test(text(paging.endCursor))) {
    throw new Error('Invalid Quora author pagination')
  }
  const edges = list(connection.edges, 'Quora author edges')
  if (edges.length > PAGE_SIZE || !edges.length && paging.hasNextPage) throw new Error('Invalid Quora author page')
  const items = edges.flatMap((edge) => {
    const node = record(record(edge).node)
    if (node.isDeleted === true) return []
    if (view === 'answers') {
      const id = decimal(node.aid)
      const url = answerLink(text(node.logUrl))
      const heading = title(record(node.question).title)
      if (!id || !url || url.pathname.split('/').at(-1)?.toLowerCase() !== slug.toLowerCase() || !heading) {
        throw new Error('Invalid Quora authored answer')
      }
      return [{ id: `answer:${id}`, title: heading, url: url.href }]
    }
    const id = decimal(node.qid)
    const url = URL.parse(text(node.url), ORIGIN)
    const heading = title(node.title)
    if (!id || url?.origin !== ORIGIN || url.username || url.password || url.search || url.hash
      || !/^\/(?:unanswered\/)?[^/%]+\/?$/.test(url.pathname) || !heading) throw new Error('Invalid Quora authored question')
    return [{ id: `question:${id}`, title: heading, url: url.href }]
  })
  return { actor, cursor: paging.hasNextPage ? text(paging.endCursor) : null, items }
}

async function inlineAuthorPage(page: IPage, tab: AuthorView, slug: string): Promise<AuthorPage | undefined> {
  const responses = await page.evaluate((connection) => {
    const field = (value: unknown, key: string): unknown => value && typeof value === 'object' ? Reflect.get(value, key) : undefined
    const bootstrap = field(globalThis, 'ansFrontendGlobals')
    const inline = field(field(bootstrap, 'data'), 'inlineQueryResults')
    const stored = field(inline, 'results')
    const values = new Set<string>()
    const accept = (value: unknown) => {
      if (typeof value === 'string' && value.length <= 300_000
        && (value.includes(connection) || value.includes('"profileUrl"') && value.includes('"uid"'))) values.add(value)
    }
    if (stored && typeof stored === 'object') Object.values(stored).forEach(accept)
    if (Array.isArray(inline)) inline.forEach(accept)
    for (const script of document.scripts) {
      if (script.src || !script.textContent.includes('inlineQueryResults')) continue
      for (const match of script.textContent.matchAll(/\.push\(("(?:[^"\\]|\\.)*")\)/g)) {
        if (match[1]) accept(JSON.parse(match[1]))
      }
    }
    return [...values].slice(0, 12)
  }, authorViews[tab].connection)
  const parts = responses.map(json)
  const users = parts.map(part => record(record(part.data).user))
  const candidate = users.filter(user => authorViews[tab].connection in user)
  const profile = users.find((user) => {
    const url = URL.parse(text(user.profileUrl), ORIGIN)
    return url?.origin === ORIGIN && PROFILE.exec(url.pathname)?.[1]?.toLowerCase() === slug.toLowerCase()
  })
  const actor = candidate.length === 1 ? decimal(candidate[0]?.uid) || decimal(profile?.uid) : ''
  return actor ? authorPage(parts, tab, slug, actor) : undefined
}

async function authoredTab(page: IPage, slug: string, tab: AuthorView, viewer: string): Promise<readonly ParsedFeedItem[]> {
  const target = new URL(`/profile/${slug}/${tab}`, ORIGIN)
  if (!page.startNetworkCapture || !page.readNetworkCapture || !await page.startNetworkCapture(GRAPHQL)) {
    throw new Error('Quora page capture is unavailable')
  }
  await page.goto(target.href)
  const currentUrl = () => page.evaluate(() => location.href)
  if (!samePage(await currentUrl(), target)) throw new Error('Quora opened a different author')
  if (await currentActor(page, target) !== viewer) throw new FeedAuthRequiredError()
  const query = authorViews[tab].query
  const pages = new Map<string | null, AuthorPage>()
  const initial = await inlineAuthorPage(page, tab, slug)
  if (initial) pages.set(null, initial)
  let requestedCursor: string | null = null
  let author: string | undefined
  const items = new Map<string, ParsedFeedItem>()
  for (let number = 0; number < PAGES; number++) {
    if (!pages.has(requestedCursor)) {
      await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight) })
    }
    for (let attempt = 0; attempt < 24 && !pages.has(requestedCursor); attempt++) {
      for (const observed of await page.readNetworkCapture({ retainIncomplete: true })) {
        const response = record(observed)
        const endpoint = typeof response.url === 'string' && URL.parse(response.url)
        if (!endpoint || endpoint.origin !== ORIGIN || endpoint.pathname !== GRAPHQL || endpoint.searchParams.get('q') !== query
          || response.method !== 'POST' || response.captureComplete !== true || response.requestBodyTruncated !== false) continue
        const input = json(text(response.requestBodyPreview))
        const variables = record(input.variables)
        const actor = decimal(variables.uid)
        const after = variables.after === null ? null : text(variables.after)
        if (input.queryName !== query || !actor || after !== null && !/^\d{1,9}$/.test(after)
          || tab === 'answers' && variables.answerFilterTid != null || pages.has(after)) continue
        if (response.responseStatus === 401) throw new FeedAuthRequiredError()
        if (response.responseStatus !== 200 || response.responseBodyTruncated !== false) throw new Error('Quora authored feed request failed')
        const parts = responseParts(text(response.responsePreview), text(response.responseContentType))
        pages.set(after, authorPage(parts, tab, slug, actor))
      }
      if (!pages.has(requestedCursor)) await page.sleep(0.125)
    }
    const current = pages.get(requestedCursor)
    if (!current || !samePage(await currentUrl(), target) || author && current.actor !== author) {
      throw new Error('Quora did not return the selected author page')
    }
    author = current.actor
    for (const item of current.items) if (!items.has(item.id)) items.set(item.id, item)
    if (!current.cursor) break
    if (requestedCursor !== null && Number(current.cursor) <= Number(requestedCursor)) throw new Error('Quora author cursor did not advance')
    requestedCursor = current.cursor
  }
  return [...items.values()]
}

function collection(flow: 'F1' | 'F2' | 'F3' | 'F4' | 'F5'): FeedCommand {
  const read: LocalFeedReader = async ({ page, args }) => {
    if (!page) throw new Error('Quora requires its authorized browser session')
    const viewer = await verifyActor(page)
    if (!viewer) throw new FeedAuthRequiredError()
    let items: readonly ParsedFeedItem[]
    if (flow === 'F5') {
      const selected = sourceUrl(args.resource)
      const slug = selected?.origin === ORIGIN ? PROFILE.exec(selected.pathname)?.[1] : undefined
      if (!slug) throw new Error('Select a Quora profile URL')
      items = [...await authoredTab(page, slug, 'answers', viewer), ...await authoredTab(page, slug, 'questions', viewer)]
    } else {
      const target = flow === 'F1' ? new URL(HOME) : flow === 'F2' ? await followingView(page) : community(args.resource)
      const selected = flow === 'F4' ? await spaceRanking(page, target, viewer) : target
      items = await listCards(page, selected, viewer, flow === 'F4')
    }
    await page.goto(HOME)
    if (await verifyActor(page) !== viewer) throw new FeedAuthRequiredError()
    return items
  }
  const resource = flow === 'F3' || flow === 'F4' || flow === 'F5'
  return {
    driver: 'local', browser: true, origin: HOME, authentication: 'required', authPage, args: {}, networkOrigins: [ORIGIN], maxRequests: 1,
    ...(resource && { input: { kind: flow === 'F5' ? 'actor' : 'community', argument: 'resource', pattern: 'https://[^\\s]{1,300}' },
      parameters: [{ name: 'resource', required: true }] }),
    read,
  }
}

/** Quora's selected native lists, scoped to the active provider account. */
export const quoraFeedDescriptors: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Quora', ORIGIN, {
    F1: collection('F1'), F2: collection('F2'), F3: collection('F3'), F4: collection('F4'), F5: collection('F5'),
  }, {
    loginUrl: HOME,
    search: { flow: 'F3', command: {
      driver: 'local', browser: true, origin: HOME, authentication: 'required', authPage, args: {}, networkOrigins: [ORIGIN], maxRequests: 1,
      input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,512}' },
      parameters: [{ name: 'query', required: true }], read: questionSearch,
    } },
    detail: { input: 'url', command: {
      driver: 'local', browser: true, origin: HOME, authentication: 'required', authPage, args: {}, networkOrigins: [ORIGIN], maxRequests: 2,
      input: { kind: 'url', argument: 'resource', pattern: 'https://www\\.quora\\.com/[^\\s]{5,500}' },
      parameters: [{ name: 'resource', required: true }], read: questionDetail,
    } },
  }),
]
