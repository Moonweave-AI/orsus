/** Read authors and updates from bookmarked forums in a retained Keylol session. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://keylol.com'
const ACCOUNT = '[1-9][0-9]{0,11}'
const THREAD = `https://keylol\\.com/t(${ACCOUNT})-1-1`
const fields = { summary: 'summary' } as const

interface Thread {
  id: string
  title: string
  url: string
  summary?: string
}

async function readPage(page: IPage, url: URL, kind: 'bookmarks' | 'forum' | 'author', selected?: string) {
  await page.goto(url.href)
  const result = await page.evaluate(({ expected, kind, selected }) => {
    const origin = new URL(expected).origin
    const current = new URL(location.href)
    if (current.origin !== origin) return { state: 'changed' } as const
    const rawUser: unknown = Reflect.get(globalThis, 'discuz_uid')
    const user = typeof rawUser === 'string' || typeof rawUser === 'number' ? String(rawUser) : undefined
    if (user === '0') return { state: 'guest' } as const
    if (!user || !/^[1-9]\d{0,11}$/.test(user) || current.href !== expected) return { state: 'changed' } as const
    const rows: { id: string; title: string }[] = []
    let links: NodeListOf<HTMLAnchorElement> | undefined
    if (kind === 'bookmarks') {
      const list = document.querySelector('#favorite_ul')
      if (!list && !document.querySelector('#ct .bm .emp')) return { state: 'changed' } as const
      links = list?.querySelectorAll<HTMLAnchorElement>('li[id^="fav_"] a[href]')
    } else if (kind === 'forum') {
      const table = document.querySelector('#threadlisttableid')
      if (!table || table.getAttribute('summary') !== `forum_${selected}`) return { state: 'changed' } as const
      links = table.querySelectorAll<HTMLAnchorElement>('tbody[id^="normalthread_"] a.s.xst[href]')
    } else {
      const list = document.querySelector('#ct .tl #delform')
      const userLinks = [...document.querySelectorAll<HTMLAnchorElement>('#ct a[href], #pt a[href]')]
      if (!list || !userLinks.some((link) => {
        const target = URL.parse(link.href)
        return target?.origin === origin && target.pathname === '/home.php' && target.searchParams.get('uid') === selected
          && target.searchParams.get('mod') === 'space' && target.searchParams.get('do') === 'thread'
      })) return { state: 'changed' } as const
      links = list.querySelectorAll<HTMLAnchorElement>('tr th a[href]')
    }
    const isForum = kind === 'bookmarks'
    const compact = isForum ? /^\/f([1-9]\d{0,5})-1\/?$/ : /^\/t([1-9]\d{0,11})-1-1\/?$/
    for (const link of links ?? []) {
      const target = URL.parse(link.href)
      if (target?.origin !== origin || target.username || target.password) continue
      const id = compact.exec(target.pathname)?.[1]
        ?? (target.pathname === '/forum.php' && target.searchParams.get('mod') === (isForum ? 'forumdisplay' : 'viewthread')
          ? target.searchParams.get(isForum ? 'fid' : 'tid') : undefined)
      const title = link.textContent.trim()
      if (id && /^[1-9]\d{0,11}$/.test(id) && title) rows.push({ id, title })
    }
    return { state: 'ok', user, rows } as const
  }, { expected: url.href, kind, selected })
  if (result.state === 'guest') throw new FeedAuthRequiredError()
  if (result.state !== 'ok') throw new Error('Keylol returned an unexpected page')
  return result
}

function endpoint(path: string, params: Record<string, string>): URL {
  const url = new URL(path, ORIGIN)
  url.search = new URLSearchParams(params).toString()
  return url
}

const readBookmarks: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const favorite = await readPage(page, endpoint('/home.php', { mod: 'space', do: 'favorite', type: 'forum' }), 'bookmarks')
  const boards = new Map(favorite.rows.map(row => [row.id, row.title]))
  const threads = new Map<string, Thread>()
  for (const [board, title] of [...boards].slice(0, 3)) {
    const url = endpoint('/forum.php', { mod: 'forumdisplay', fid: board, filter: 'author', orderby: 'dateline' })
    const result = await readPage(page, url, 'forum', board)
    if (result.user !== favorite.user) throw new FeedAuthRequiredError()
    for (const row of result.rows.slice(0, 10)) {
      if (!threads.has(row.id)) threads.set(row.id, {
        ...row, url: `${ORIGIN}/t${row.id}-1-1`, summary: `收藏版块：${title}`,
      })
    }
  }
  return [...threads.values()]
}

const readAuthor: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new FeedAuthRequiredError()
  const id = typeof args.input === 'string' && new RegExp(`^${ACCOUNT}$`).test(args.input) ? args.input : undefined
  if (!id) throw new Error('Invalid Keylol author')
  const url = endpoint('/home.php', { mod: 'space', uid: id, do: 'thread', view: 'me', type: 'thread', from: 'space' })
  const result = await readPage(page, url, 'author', id)
  return [...new Map(result.rows.map(row => [row.id, { ...row, url: `${ORIGIN}/t${row.id}-1-1` }])).values()]
}

const readThread: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new FeedAuthRequiredError()
  const url = typeof args.input === 'string' ? args.input : ''
  const id = new RegExp(`^${THREAD}$`).exec(url)?.[1]
  if (!id) throw new Error('Invalid Keylol thread')
  await page.goto(url)
  const result = await page.evaluate((expected) => {
    if (location.href !== expected) return { state: 'changed' } as const
    const user: unknown = Reflect.get(globalThis, 'discuz_uid')
    if (user === '0' || user === 0) return { state: 'guest' } as const
    if ((typeof user !== 'string' && typeof user !== 'number') || !/^[1-9]\d{0,11}$/.test(String(user))) return { state: 'changed' } as const
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href
    const title = document.querySelector('#thread_subject')?.textContent.trim()
    const post = document.querySelector('#postlist [id^="post_"]')
    const postId = /^post_([1-9]\d*)$/.exec(post?.id ?? '')?.[1]
    const message = postId && post?.querySelector(`.t_f[id="postmessage_${postId}"]`)?.cloneNode(true)
    if (canonical !== expected || !title || !(message instanceof HTMLElement)) return { state: 'changed' } as const
    for (const ad of message.querySelectorAll('.rnd_ai_pr, script')) ad.remove()
    return { state: 'ok', title, content: message.innerHTML.trim() } as const
  }, url)
  if (result.state === 'guest') throw new FeedAuthRequiredError()
  if (result.state !== 'ok' || !result.content) throw new Error('Keylol returned an unexpected thread')
  return [{ id, title: result.title, url, content: result.content }]
}

const session = {
  driver: 'local', browser: true, authentication: 'required', origin: ORIGIN,
  authCookies: { url: ORIGIN, names: ['dz_2132_auth'] }, args: {}, fields,
} as const satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

/** Keylol's bookmarked-board updates and selected author threads behind its official sign-in. */
export const keylolAccountFeed = defineFeedSource('SteamCN社区', ORIGIN, {
  F2: { ...session, read: readBookmarks },
  F5: { ...session, read: readAuthor, parameters: [{ name: 'input', required: true }],
    input: { kind: 'account', argument: 'input', pattern: ACCOUNT } },
}, {
  loginUrl: `${ORIGIN}/member.php?mod=logging&action=login`,
  detail: { input: 'url', command: { ...session, read: readThread, parameters: [{ name: 'input', required: true }],
    input: { kind: 'url', argument: 'input', pattern: THREAD }, fields: { content: 'content', contentFormat: 'html' } } },
})
