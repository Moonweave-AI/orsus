/** Read-only Discuz navigation for the named forum instances in group d02. */
import type { IPage } from '@jackwener/opencli/types'
import type { FeedFlow, FeedInputKind } from '@moonweaveai/cantilune-feed-collector/types'
import {
  defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor,
} from '../../feed-descriptor.ts'

const NUMERIC = '[1-9][0-9]{0,13}'
const NUMERIC_ID = new RegExp(`^${NUMERIC}$`)
const PAGE_LIMIT = 4
const BOARD_LIMIT = 8

type ListKind = 'board' | 'hot' | 'author' | 'saved' | 'favoriteBoards' | 'search'
type DocumentKind = ListKind | 'detail'

interface Target {
  base: string
  authorId?: string
  boardId?: string
}

interface ForumItem {
  id: string
  title: string
  url: string
  content?: string
  summary?: string
}

interface ForumDocument {
  url: string
  login: boolean
  guest?: boolean
  owner?: string | undefined
  recognized: boolean
  empty: boolean
  links: { href: string; title: string }[]
  next?: string | undefined
  title?: string | undefined
  content?: string | undefined
}

function pageFor(context: Parameters<LocalFeedReader>[0]): IPage {
  if (!context.page) throw new Error('Discuz browser session is unavailable')
  return context.page
}

function forumUrl(base: string, file: string, values: Record<string, string>): URL {
  const url = new URL(file, base)
  url.search = new URLSearchParams(values).toString()
  return url
}

function knownUrl(raw: string, base: string): URL | undefined {
  const url = URL.parse(raw, base)
  const origin = new URL(base)
  if (!url || url.username || url.password || url.port || url.hostname !== origin.hostname
    || (url.protocol !== 'http:' && url.protocol !== 'https:')) return undefined
  url.protocol = 'https:'
  if (!url.pathname.toLowerCase().startsWith(origin.pathname.toLowerCase())) return undefined
  return url
}

function routeId(url: URL, base: string, kind: 'thread' | 'board'): string | undefined {
  const directory = new URL(base).pathname
  const path = url.pathname.slice(directory.length)
  const route = new RegExp(kind === 'thread' ? `^thread-(${NUMERIC})-[1-9]\\d*-[1-9]\\d*\\.html$` : `^forum-(${NUMERIC})-[1-9]\\d*\\.html$`)
  const prettyId = route.exec(path)?.[1]
  if (prettyId) return prettyId
  const mod = kind === 'thread' ? 'viewthread' : 'forumdisplay'
  const key = url.searchParams.get(kind === 'thread' ? 'tid' : 'fid')
  return path === 'forum.php' && url.searchParams.get('mod') === mod && key && NUMERIC_ID.test(key) ? key : undefined
}

async function inspect(page: IPage, url: URL, kind: DocumentKind): Promise<ForumDocument> {
  await page.goto(url.href)
  return inspectCurrent(page, kind)
}

function inspectCurrent(page: Pick<IPage, 'evaluate'>, kind: DocumentKind, identityOnly = false): Promise<ForumDocument> {
  return page.evaluate(({ mode, identityOnly }) => {
    const uid: unknown = Reflect.get(globalThis, 'discuz_uid')
    const profile = document.querySelector<HTMLAnchorElement>('#um a[title="访问我的空间"], #um .vwmy a')
    const accountLink = profile && URL.canParse(profile.href, location.href) ? new URL(profile.href, location.href) : undefined
    const profileUid = accountLink?.origin === location.origin
      ? /\/space-uid-(\d+)\.html$/.exec(accountLink.pathname)?.[1]
        ?? (accountLink.pathname.endsWith('/home.php') && accountLink.searchParams.get('mod') === 'space'
          ? accountLink.searchParams.get('uid') : undefined)
      : undefined
    const scriptUid = typeof uid === 'string' || typeof uid === 'number' ? String(uid) : ''
    const scriptOwner = /^[1-9]\d{0,13}$/.test(scriptUid) ? scriptUid : undefined
    const profileOwner = profileUid && /^[1-9]\d{0,13}$/.test(profileUid) ? profileUid : undefined
    const owner = scriptUid === '0' || (scriptOwner && profileOwner && scriptOwner !== profileOwner) ? undefined : scriptOwner ?? profileOwner
    const signIn = document.querySelector('#um a[href*="action=logout"], #um a[title="访问我的空间"]')
    const signedIn = Boolean(owner || signIn)
    const alert = document.querySelector('#messagetext, .alert_error, .alert_info')
    const text = (node: Element | null | undefined) => node?.textContent.trim() ?? ''
    const login = location.pathname === '/login' || location.search.includes('action=login')
      || (!signedIn && /请先登录|请登录后|登录后才能|please (?:log|sign) in/i.test(text(alert)))
    let list: Element | null
    let selector: string
    let recognized = false
    let empty = false
    switch (mode) {
      case 'board':
        list = document.querySelector('#threadlist')
        selector = '#threadlisttableid a.xst, a.xst'
        recognized = Boolean(list?.querySelector('#threadlisttableid') || list?.querySelector('a.xst'))
        empty = /暂时还没有帖子|暂无相关帖子|没有找到相关内容/.test(text(list?.querySelector('.emp')))
        break
      case 'hot': {
        list = document.querySelector('#threadlist')
        selector = 'a.xst'
        const tab = document.querySelector('#thread_types li.a > a[href*="view=hot"]')
        recognized = Boolean(tab && /最新热门|热门导读|Latest Hot/i.test(text(tab)) && list)
        empty = /暂时还没有帖子|暂无相关帖子/.test(text(list?.querySelector('.emp')))
        break
      }
      case 'author':
        list = document.querySelector('#delform[action*="do=thread"], #threadlist')
        selector = 'tr th > a:not(.recy), a.xst'
        recognized = Boolean(list && document.querySelector('a[href*="do=thread"][href*="view=me"]'))
        empty = /暂无相关帖子|没有相关帖子|暂时还没有帖子|no related posts/i.test(text(list?.querySelector('.emp')))
        break
      case 'saved':
      case 'favoriteBoards': {
        list = document.querySelector('#favorite_ul')
        selector = 'li[id^="fav_"] > a[target="_blank"]'
        const category = mode === 'saved' ? 'thread' : 'forum'
        const selected = document.querySelector(`.tbn li.a a[href*="do=favorite"][href*="type=${category}"]`)
        const heading = text(document.querySelector('h1.mt'))
        const correctHeading = mode === 'saved' ? /收藏的帖子|收藏主题|Favorite Threads/i : /收藏的版块|收藏版块|Favorite Forums/i
        recognized = Boolean(selected || correctHeading.test(heading))
        empty = /还没有添加任何收藏|暂无收藏|没有收藏|尚未收藏|no favorites/i.test(text(document.querySelector('#ct .mn .emp')))
        break
      }
      case 'search':
        list = document.querySelector('#threadlist.slst')
        selector = 'li.pbw h3 > a'
        recognized = Boolean(document.querySelector('.sttl h2'))
        empty = /没有找到匹配结果|没有找到匹配|没有找到相关|no matching results/i.test(text(document.querySelector('.tl > .emp')))
        break
      case 'detail': {
        const post = document.querySelector('#postlist [id^="post_"]')
        const body = post?.querySelector<HTMLElement>('.t_f[id^="postmessage_"]')
        const title = text(document.querySelector('#thread_subject'))
        return {
          url: location.href, login, owner, recognized: Boolean(title && body), empty: false, links: [], title,
          content: typeof body?.innerText === 'string' ? body.innerText.trim() : text(body),
        }
      }
      default:
        throw new Error('Unknown Discuz document mode')
    }
    const links = identityOnly ? [] : Array.from(list?.querySelectorAll<HTMLAnchorElement>(selector) ?? []).flatMap((anchor) => {
      const href = anchor.getAttribute('href')
      const title = text(anchor)
      return href && title ? [{ href, title }] : []
    })
    return {
      url: location.href, login, owner, guest: scriptUid === '0' && !signIn && !owner, recognized, empty, links,
      next: document.querySelector('.pg a.nxt')?.getAttribute('href') ?? undefined,
    }
  }, { mode: kind, identityOnly })
}

function matchesList(url: URL, target: Target, kind: ListKind): boolean {
  const file = url.pathname.slice(new URL(target.base).pathname.length)
  const mod = url.searchParams.get('mod')
  const action = url.searchParams.get('do')
  switch (kind) {
    case 'board': return Boolean(target.boardId && routeId(url, target.base, 'board') === target.boardId)
    case 'hot': return file === 'forum.php' && mod === 'guide' && url.searchParams.get('view') === 'hot'
    case 'author': return file === 'home.php' && mod === 'space' && action === 'thread'
      && url.searchParams.get('view') === 'me' && url.searchParams.get('uid') === target.authorId
      && !url.searchParams.has('type')
    case 'saved':
    case 'favoriteBoards': return file === 'home.php' && mod === 'space' && action === 'favorite'
      && url.searchParams.get('type') === (kind === 'saved' ? 'thread' : 'forum')
    case 'search': return file === 'search.php' && mod === 'forum' && NUMERIC_ID.test(url.searchParams.get('searchid') ?? '')
  }
}

function canonicalItem(raw: { href: string; title: string }, base: string, board: boolean): ForumItem | undefined {
  const url = knownUrl(raw.href, base)
  const key = url && routeId(url, base, board ? 'board' : 'thread')
  if (!key) return undefined
  const canonical = forumUrl(base, 'forum.php', board ? { mod: 'forumdisplay', fid: key } : { mod: 'viewthread', tid: key })
  return { id: key, title: raw.title, url: canonical.href }
}

async function readList(
  page: IPage,
  first: URL,
  target: Target,
  kind: ListKind,
  pageLimit = PAGE_LIMIT,
  expectedOwner?: string,
): Promise<{ rows: ForumItem[]; owner?: string | undefined }> {
  const rows = new Map<string, ForumItem>()
  let url = first
  const privateList = kind === 'saved' || kind === 'favoriteBoards' || expectedOwner !== undefined
  let owner = expectedOwner
  let searchId: string | null = null
  for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber++) {
    const result = await inspect(page, url, kind)
    if (result.login) throw new FeedAuthRequiredError()
    const landed = knownUrl(result.url, target.base)
    if (!landed || !matchesList(landed, target, kind) || !result.recognized) {
      throw new Error('Discuz list unavailable or verification required')
    }
    if (privateList) {
      if (!result.owner) throw new FeedAuthRequiredError()
      if (owner && result.owner !== owner) throw new Error('Discuz account changed while reading')
      owner = result.owner
    }
    if (kind === 'search') {
      const current = landed.searchParams.get('searchid')
      if (searchId && current !== searchId) throw new Error('Discuz search result changed')
      searchId = current
    }
    const accepted = result.links.flatMap(link => canonicalItem(link, target.base, kind === 'favoriteBoards') ?? [])
    if (accepted.length === 0 && !result.empty) throw new Error('Discuz list content unavailable')
    for (const row of accepted) if (!rows.has(row.id)) rows.set(row.id, row)
    if (!result.next || pageNumber >= pageLimit) break
    const next = knownUrl(result.next, target.base)
    if (!next || !matchesList(next, target, kind)) throw new Error('Invalid Discuz pagination')
    const nextPage = next.searchParams.get('page') ?? /^forum-\d+-(\d+)\.html$/.exec(next.pathname.split('/').at(-1) ?? '')?.[1]
    if (nextPage !== String(pageNumber + 1) || (searchId && next.searchParams.get('searchid') !== searchId)) {
      throw new Error('Invalid Discuz page sequence')
    }
    // Rebuild the request with only the selected list and checked page.
    url = kind === 'search' ? forumUrl(target.base, 'search.php', { mod: 'forum', searchid: searchId ?? '', searchsubmit: 'yes' }) : new URL(first)
    url.searchParams.set('page', nextPage)
  }
  return { rows: [...rows.values()], owner }
}

async function list(page: IPage, first: URL, target: Target, kind: ListKind, pageLimit = PAGE_LIMIT): Promise<ForumItem[]> {
  return (await readList(page, first, target, kind, pageLimit)).rows
}

function local(
  base: string,
  read: LocalFeedReader,
  input?: { kind: FeedInputKind; pattern: string },
): Extract<FeedCommand, { driver: 'local' }> {
  return {
    driver: 'local', browser: true, args: {}, networkOrigins: [new URL(base).origin], maxRequests: 1,
    ...(input && { input: { ...input, argument: 'resource' }, parameters: [{ name: 'resource', required: true }] }),
    read,
  }
}

function numeric(value: unknown): string {
  if (typeof value !== 'string' || !NUMERIC_ID.test(value)) throw new Error('Invalid Discuz resource ID')
  return value
}

function board(base: string): Extract<FeedCommand, { driver: 'local' }> {
  return local(base, async (context) => {
    const fid = numeric(context.args.resource)
    return list(pageFor(context), forumUrl(base, 'forum.php', { mod: 'forumdisplay', fid }), { base, boardId: fid }, 'board')
  }, { kind: 'community', pattern: NUMERIC })
}

function guide(base: string): Extract<FeedCommand, { driver: 'local' }> {
  return local(base, context => list(pageFor(context), forumUrl(base, 'forum.php', { mod: 'guide', view: 'hot' }), { base }, 'hot'))
}

function author(base: string): Extract<FeedCommand, { driver: 'local' }> {
  return local(base, async (context) => {
    const uid = numeric(context.args.resource)
    const url = forumUrl(base, 'home.php', { mod: 'space', uid, do: 'thread', view: 'me' })
    return list(pageFor(context), url, { base, authorId: uid }, 'author')
  }, { kind: 'actor', pattern: NUMERIC })
}

function favoritesUrl(base: string, kind: 'saved' | 'favoriteBoards'): URL {
  return forumUrl(base, 'home.php', { mod: 'space', do: 'favorite', type: kind === 'saved' ? 'thread' : 'forum' })
}

function favorites(base: string, kind: 'saved' | 'favoriteBoards'): Extract<FeedCommand, { driver: 'local' }> {
  return {
    ...local(base, async (context) => {
      const page = pageFor(context)
      const url = favoritesUrl(base, kind)
      const selected = await readList(page, url, { base }, kind, kind === 'saved' ? PAGE_LIMIT : 1)
      if (kind === 'saved' || selected.rows.length === 0) return selected.rows
      if (!selected.owner) throw new FeedAuthRequiredError()
      const rows = new Map<string, ForumItem>()
      for (const forum of selected.rows.slice(0, BOARD_LIMIT)) {
        const { rows: threads } = await readList(page, new URL(forum.url), { base, boardId: forum.id }, 'board', 1, selected.owner)
        for (const thread of threads) if (!rows.has(thread.id)) rows.set(thread.id, { ...thread, summary: `收藏版块 · ${forum.title}` })
      }
      const current = await inspect(page, url, 'favoriteBoards')
      const landed = knownUrl(current.url, base)
      if (current.login || !current.owner) throw new FeedAuthRequiredError()
      if (!landed || !matchesList(landed, { base }, 'favoriteBoards') || !current.recognized || current.owner !== selected.owner) {
        throw new Error('Discuz favorite board account changed while reading')
      }
      return [...rows.values()]
    }),
    authentication: 'required',
  }
}

function search(base: string): Extract<FeedCommand, { driver: 'local' }> {
  return local(base, async (context) => {
    const query = typeof context.args.resource === 'string' ? context.args.resource.trim() : ''
    if (!query || query.length > 120) throw new Error('Invalid Discuz search query')
    const url = forumUrl(base, 'search.php', { mod: 'forum', srchtxt: query, searchsubmit: 'yes' })
    return list(pageFor(context), url, { base }, 'search', 2)
  }, { kind: 'query', pattern: '[^\\r\\n]{1,120}' })
}

function detail(base: string): Extract<FeedCommand, { driver: 'local' }> {
  return local(base, async (context) => {
    const raw = typeof context.args.resource === 'string' ? knownUrl(context.args.resource, base) : undefined
    const tid = raw && routeId(raw, base, 'thread')
    if (!tid) throw new Error('Invalid Discuz thread URL')
    const url = forumUrl(base, 'forum.php', { mod: 'viewthread', tid })
    const result = await inspect(pageFor(context), url, 'detail')
    if (result.login) throw new FeedAuthRequiredError()
    const landed = knownUrl(result.url, base)
    if (!landed || routeId(landed, base, 'thread') !== tid || !result.recognized || !result.title || !result.content) {
      throw new Error('Discuz opening post unavailable')
    }
    return [{ id: tid, title: result.title, url: url.href, content: result.content }]
  }, { kind: 'url', pattern: 'https?://[^\\s]{1,2000}' })
}

function platform(name: string, base: string, commands: OpenCliFeedDescriptor['commands'], searchFlow: FeedFlow, options: {
  loginUrl?: string
} = {}): OpenCliFeedDescriptor {
  return defineFeedSource(name, new URL(base).origin, commands, {
    ...(options.loginUrl && { loginUrl: options.loginUrl }),
    search: {
      flow: searchFlow,
      command: withForumActor(base, search(base)),
    },
    detail: { input: 'url', command: withForumActor(base, detail(base)) },
  })
}

const PCBETA = 'https://bbs.pcbeta.com/'
const ENSHAN = 'https://www.right.com.cn/forum/'
const CHIPHELL = 'https://www.chiphell.com/'
const ONEPOINT = 'https://www.1point3acres.com/bbs/'

async function verifyFavoritesActor(base: string, page: Pick<IPage, 'evaluate'>): Promise<string | null> {
  const result = await inspectCurrent(page, 'favoriteBoards', true)
  const landed = URL.parse(result.url)
  if (!landed || landed.origin !== new URL(base).origin) throw new Error('Discuz account origin changed')
  const selectedUid = landed.searchParams.get('uid')
  const exactList = matchesList(landed, { base }, 'favoriteBoards') && (!selectedUid || selectedUid === result.owner)
  const loginPage = landed.pathname === new URL('member.php', base).pathname && landed.searchParams.get('mod') === 'logging'
    && landed.searchParams.get('action') === 'login'
  if (loginPage || (exactList && (result.login || result.guest))) return null
  if (!exactList || !result.recognized || !result.owner) throw new Error('Discuz account verification unavailable')
  return result.owner
}

function forumActorProbe(base: string): NonNullable<FeedCommand['authPage']> {
  return { url: favoritesUrl(base, 'favoriteBoards').href, verifyActor: page => verifyFavoritesActor(base, page) }
}

function withForumActor(
  base: string, command: Extract<FeedCommand, { driver: 'local' }>, contentBase = base,
): Extract<FeedCommand, { driver: 'local' }> {
  const authPage = forumActorProbe(base)
  return {
    ...command, origin: authPage.url, authentication: 'required', authPage,
    read: async (context) => {
      const page = pageFor(context)
      const actor = await authPage.verifyActor(page)
      if (!actor) throw new FeedAuthRequiredError()
      const result = await command.read(context)
      const current = await inspectCurrent(page, 'favoriteBoards', true)
      if (current.login || current.guest) throw new FeedAuthRequiredError()
      if (URL.parse(current.url)?.origin !== new URL(contentBase).origin || current.owner !== actor) {
        throw new Error('Discuz account changed while reading')
      }
      await page.goto(authPage.url)
      return result
    },
  }
}

/** Fixed Discuz instances with native forum lists, search and opening-post reads. */
export const d02DiscuzFeeds: readonly OpenCliFeedDescriptor[] = [
  platform('远景论坛', PCBETA, {
    F3: withForumActor(PCBETA, board(PCBETA)),
    F4: withForumActor(PCBETA, guide(PCBETA)),
    F5: withForumActor(PCBETA, author('https://i.pcbeta.com/'), 'https://i.pcbeta.com/'),
  }, 'F3'),
  platform('恩山无线论坛', ENSHAN, { F5: withForumActor(ENSHAN, author(ENSHAN)) }, 'F3'),
  platform('Chiphell', CHIPHELL, {
    F2: {
      ...favorites(CHIPHELL, 'favoriteBoards'),
      origin: CHIPHELL,
      authPage: forumActorProbe(CHIPHELL),
    },
  }, 'F3'),
  platform('一亩三分地', ONEPOINT, {
    F5: withForumActor(ONEPOINT, author(ONEPOINT)),
    F6: withForumActor(ONEPOINT, favorites(ONEPOINT, 'saved')),
  }, 'F3', {
    loginUrl: 'https://auth.1point3acres.com/login',
  }),
]
