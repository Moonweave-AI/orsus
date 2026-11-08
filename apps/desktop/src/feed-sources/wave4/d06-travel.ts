/** Ctrip community notes from selected or followed authors. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage } from './d06-capture.ts'
import { ctripNoteId, ctripNoteUrl } from './d06-ctrip-detail.ts'

const mobile = 'https://m.ctrip.com'
const profilePath = '/webapp/you/community/user'
const ownProfile = mobile + profilePath
const rosterPath = '/webapp/you/tripshoot/paipai/user/followAndFans'
const authorPattern = '(?:[A-Fa-f0-9]{32}|[A-Fa-f0-9]{64})'
const authorId = new RegExp(`^${authorPattern}$`)
const selectedAuthor = `(?:${authorPattern}|https://m\\.ctrip\\.com${profilePath}\\?[^#\\r\\n]{1,1500})`

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readAuthor(value: unknown): string {
  const input = text(value)
  if (input && authorId.test(input)) return input.toUpperCase()
  const url = input && URL.parse(input)
  const id = url && url.searchParams.get('clientAuth')
  if (!url || url.origin !== mobile || url.pathname !== profilePath || url.username || url.password || url.hash
    || !id || !authorId.test(id) || url.searchParams.getAll('clientAuth').length !== 1) throw new Error('Invalid Ctrip community author')
  return id.toUpperCase()
}

function articleId(value: unknown): string | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id) ? id : undefined
}

function note(value: unknown, author: string) {
  const item = object(value)
  const article = object(item?.article)
  const writer = object(article?.author)
  const id = articleId(article?.articleId)
  if (item?.type !== '1' || !article || writer?.clientAuth !== author || !id || article.publishStatus !== 2 || article.articleStatus !== 2
    || !Array.isArray(article.urls) || !article.urls.some((value) => {
    const href = text(object(value)?.h5Url)
    const url = href && URL.parse(href)
    return url && ctripNoteId(url) === id
  })) return undefined
  const title = text(article.articleTitle) ?? text(article.title) ?? text(article.content)?.split(/\r?\n/, 1)[0]
  const name = text(writer.nickName)
  const time = text(article.publishTime)
  if (!title || !name) return undefined
  return {
    id: `note-${id}`, title: title.slice(0, 512), url: ctripNoteUrl(id), summary: name,
    ...(time && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time) && { time: time.replace(' ', 'T') + '+08:00' }),
  }
}

async function readNotes(page: IPage, author: string, limit: number, strictPagination = false) {
  const profile = new URL(profilePath, mobile)
  profile.search = new URLSearchParams({ clientAuth: author, seo: '0', isHideHeader: 'true', isHideNavBar: 'YES' }).toString()
  let requestedTab = -1
  let cursor = ''
  const cursors = new Set([cursor])
  return capturePage(page, {
    pageUrl: profile.href, apiOrigin: mobile, apiPath: '/restapi/soa2/20725/json/searchMyMixList',
    label: 'Ctrip community author notes', strictPagination,
    advance: `(() => {
      const pane = document.querySelector('.user-home-wrap.taro-scroll-view__scroll-y');
      if (pane) pane.scrollTo(0, pane.scrollHeight);
    })()`,
    async initialize(browser) {
      const select = `(() => {
        if (location.origin !== ${JSON.stringify(mobile)} || location.pathname !== ${JSON.stringify(profilePath)}
          || new URL(location.href).searchParams.get('clientAuth') !== ${JSON.stringify(author)}) return null;
        const tab = document.querySelector('#item16');
        if (tab?.querySelector('.subtab-active-name')?.textContent?.trim() === '笔记') return 'active';
        if (tab?.querySelector('.subtab-name')?.textContent?.trim() !== '笔记') return null;
        tab.click();
        return 'selected';
      })()`
      for (let attempt = 0; attempt < 8; attempt++) {
        const tab = await browser.evaluate<unknown>(select)
        if (tab === 'selected') { requestedTab = 16; return }
        if (tab === 'active') return
        await browser.wait(0.25)
      }
    },
    matches(_url, body) {
      const request = body && object(JSON.parse(body))
      return !!request && request.clientAuth === author && request.source === 'mylist' && request.pageKey === cursor
        && request.type === requestedTab && object(request.pagePara)?.pageSize === (requestedTab === -1 ? 10 : 20)
    },
    parse(payload) {
      const response = object(payload)
      if (object(response?.ResponseStatus)?.Ack !== 'Success' || object(response?.result)?.result !== true
        || !response || !Array.isArray(response.resultList) || typeof response.hasMore !== 'boolean') {
        throw new Error('Ctrip rejected the author’s notes request')
      }
      if (response.totalCount === 0 && response.resultList.length === 0 && !response.hasMore) return { rows: [], more: false }
      if (object(response.currentTab)?.type !== 16) {
        const tabs = response.tabList
        if (requestedTab === -1 && Array.isArray(tabs) && tabs.length
          && tabs.every(value => typeof object(value)?.type === 'number' && object(value)?.type !== 16)) {
          return { rows: [], more: false }
        }
        throw new Error('Ctrip did not return the author’s notes tab')
      }
      const rows = response.resultList.flatMap((value) => {
        const row = note(value, author)
        return row ? [row] : []
      })
      if (!rows.length && (response.resultList.length || response.totalCount !== 0)) {
        throw new Error('Ctrip did not return recognizable notes for the selected author')
      }
      if (response.hasMore) {
        const next = text(response.pageKey)
        if (!next || cursors.has(next) || !rows.length) throw new Error('Ctrip did not advance the author’s note cursor')
        cursors.add(next)
        cursor = next
        requestedTab = 16
      }
      return { rows, more: response.hasMore }
    },
  }, limit)
}

const readCreator: LocalFeedReader = async ({ page, args }) => {
  const author = readAuthor(args.author)
  if (!page) throw new Error('Ctrip community notes require the platform browser')
  return readNotes(page, author, typeof args.limit === 'number' ? args.limit : 20)
}

const ctripCreator: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: { limit: 20 },
  parameters: [{ name: 'limit' }, { name: 'author', required: true }],
  input: { kind: 'account', argument: 'author', pattern: selectedAuthor },
  fields: { publishedAt: 'time' }, read: readCreator,
}

const ctripActor: FeedPageActor = {
  url: ownProfile,
  async verifyActor(page) {
    const actor: unknown = await page.evaluate(`(async () => {
      if (location.href !== ${JSON.stringify(ownProfile)}) return null;
      const profile = () => {
        const node = document.querySelector('.header_wrap');
        if (!node) return null;
        const key = Object.getOwnPropertyNames(node).find(name => name.startsWith('__reactFiber$'));
        for (let fiber = key && node[key], depth = 0; fiber && depth < 10; fiber = fiber.return, depth++) {
          const view = fiber.memoizedProps?.userBaseInfo;
          if (view?.isCurrentUser === true && view.userBase?.clientAuth) return view.userBase.clientAuth;
        }
        return null;
      };
      const deadline = performance.now() + 2200;
      while (location.href === ${JSON.stringify(ownProfile)}) {
        const id = profile();
        if (id || performance.now() >= deadline) return id;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return null;
    })()`)
    return typeof actor === 'string' && authorId.test(actor) ? actor.toUpperCase() : null
  },
}

async function followedAuthors(page: IPage, actor: string) {
  const roster = new URL(rosterPath, mobile)
  roster.search = new URLSearchParams({
    type: '0', seo: '0', popup: 'close', isHideHeader: 'true', isHideNavBar: 'YES', clientAuth: actor,
  }).toString()
  let startNum = 1
  let startId = 0
  let expectedCount: number | undefined
  const cursors = new Set([startId])
  const seen = new Set<string>()
  return capturePage(page, {
    pageUrl: roster.href, apiOrigin: mobile, apiPath: '/restapi/soa2/10356/getUserFriendList',
    label: 'Ctrip followed authors', auth: true, authOrigin: 'https://accounts.ctrip.com', strictPagination: true,
    advance: `(async () => {
      const view = document.querySelector('.content-view');
      if (!view) return;
      const deadline = performance.now() + 1200;
      while (view.querySelector('.lvpai-loading') && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      view.scrollTop = view.scrollHeight;
      view.dispatchEvent(new Event('touchmove', { bubbles: true }));
    })()`,
    matches(_url, body) {
      const request = body && object(JSON.parse(body))
      return !!request && request.clientAuth === actor && request.startNum === startNum && request.startId === startId
        && request.count === 20 && request.sourceType === 1
    },
    parse(payload) {
      const response = object(payload)
      const count = response?.friendCount
      if (object(response?.ResponseStatus)?.Ack !== 'Success' || object(response?.result)?.result !== true
        || !response || !Array.isArray(response.userList) || typeof count !== 'number' || !Number.isSafeInteger(count)
        || count < 0 || typeof response.isFinish !== 'boolean') {
        throw new Error('Ctrip did not return a following roster')
      }
      if (response.isCurrentUser !== true) throw new FeedAuthRequiredError()
      if (expectedCount !== undefined && count !== expectedCount) throw new Error('Ctrip following roster changed during collection')
      expectedCount = count
      const rows = response.userList.map((value) => {
        const author = object(object(value)?.userBase)
        const id = readAuthor(author?.userHomePageUrl)
        const title = text(author?.nickName)
        if (id !== author?.clientAuth || id === actor || !title || seen.has(id)) {
          throw new Error('Ctrip following roster did not identify a distinct followed author')
        }
        seen.add(id)
        return { id, title, url: `${ownProfile}?clientAuth=${id}` }
      })
      if (response.isFinish ? seen.size !== count : seen.size >= count || !rows.length) {
        throw new Error('Ctrip did not confirm the followed authors shown in the roster')
      }
      if (!response.isFinish) {
        const cursor = response.nextStartId
        if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor <= 0 || cursors.has(cursor)) {
          throw new Error('Ctrip did not advance the following roster cursor')
        }
        cursors.add(cursor)
        startNum += rows.length
        startId = cursor
      }
      return { rows, more: !response.isFinish }
    },
  }, Number.MAX_SAFE_INTEGER)
}

const readFollowing: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Ctrip following requires the signed-in browser')
  await page.goto(ownProfile)
  const actor = await ctripActor.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const roster = await followedAuthors(page, actor)
  const limit = typeof args.limit === 'number' ? args.limit : 20
  const posts = new Map<string, Awaited<ReturnType<typeof readNotes>>[number]>()
  for (const author of roster) {
    for (const post of await readNotes(page, author.id, limit, true)) posts.set(post.id, post)
  }
  if (roster.length) {
    const current = await followedAuthors(page, actor)
    if (roster.some((author, index) => current[index]?.id !== author.id) || current.length !== roster.length) {
      throw new Error('Ctrip following roster changed during collection')
    }
  }
  await page.goto(ownProfile)
  if (await ctripActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return [...posts.values()].sort((left, right) => (right.time ?? '').localeCompare(left.time ?? '')).slice(0, limit)
}

const ctripFollowing: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: ownProfile,
  networkOrigins: [mobile], authPage: ctripActor, args: { limit: 20 }, parameters: [{ name: 'limit' }],
  fields: { publishedAt: 'time' }, read: readFollowing,
}

/** Native travel profiles with selected creator collections. */
export const wave4D06TravelFeeds = [
  defineFeedSource('携程', 'https://www.ctrip.com', { F2: ctripFollowing, F5: ctripCreator }, { loginUrl: ownProfile }),
]
