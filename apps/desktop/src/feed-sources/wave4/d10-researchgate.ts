/** The public publications and answers displayed on selected ResearchGate pages. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { readRecentJournalArticles, researchGateJournalRank } from './d10-researchgate-rank.ts'

const ORIGIN = 'https://www.researchgate.net'
const HOME = ORIGIN + '/'
const PROFILE_ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,119}'
const PROFILE = new RegExp(`^/profile/(${PROFILE_ID})/?$`)
const PROFILE_INPUT = `(?:${PROFILE_ID}|https://www\\.researchgate\\.net/profile/${PROFILE_ID}/?)`
const POST_ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,220}'
const POST = new RegExp(`^/post/(${POST_ID})/?$`)
const POST_INPUT = `(?:${POST_ID}|https://www\\.researchgate\\.net/post/${POST_ID}/?)`
const MAX_ROWS = 40
const FOLLOWED_INPUT = `https://www\\.researchgate\\.net/(?:profile/${PROFILE_ID}|post/${POST_ID}|journal/[A-Za-z0-9][A-Za-z0-9-]{0,160}-[0-9]{4}-[0-9]{3}[0-9X])/?`

function selectedUrl(value: string, kind: 'profile' | 'post', pattern: RegExp): URL | undefined {
  const url = URL.parse(value, `${ORIGIN}/${kind}/`)
  const slug = url && pattern.exec(url.pathname)?.[1]
  if (!url || !slug || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash) return undefined
  return new URL(`/${kind}/${slug}`, ORIGIN)
}

const readPublications = async ({ page, args }: Parameters<LocalFeedReader>[0]) => {
  const selected = typeof args.profile === 'string' && selectedUrl(args.profile, 'profile', PROFILE)
  if (!page || !selected) throw new Error('Select a ResearchGate researcher profile')
  await page.goto(selected.href)
  return page.evaluate(({ origin, target, maxRows }) => {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (location.href !== target || canonical !== target) throw new Error('ResearchGate opened another profile')
    const heading = document.querySelector('#research-items #publications')
    const name = document.querySelector('h1[itemprop="name"], h1 [itemprop="name"], h1')?.textContent.replace(/\s+/g, ' ').trim()
    if (heading?.textContent.trim() !== 'Publications' || !name) throw new Error('ResearchGate researcher publications unavailable')
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const link of document.querySelectorAll('#research-items .gtm-research-item [itemprop="headline"] a[href]')) {
      const href = link.getAttribute('href')
      const url = href && URL.parse(href, origin)
      const id = url && /^\/publication\/([1-9]\d{3,15})(?:_[^/]+)?\/?$/.exec(url.pathname)?.[1]
      const title = link.textContent.replace(/\s+/g, ' ').trim()
      if (!url || url.origin !== origin || url.username || url.password || !id || !title || title.length > 512 || items.has(id)) continue
      items.set(id, { id, title, url: origin + url.pathname, summary: 'ResearchGate · selected researcher publications' })
      if (items.size >= maxRows) break
    }
    if (!items.size) throw new Error('ResearchGate researcher publications unavailable')
    return [...items.values()]
  }, { origin: ORIGIN, target: selected.href, maxRows: MAX_ROWS })
}

const readAnswers = async ({ page, args }: Parameters<LocalFeedReader>[0]) => {
  const selected = typeof args.post === 'string' && selectedUrl(args.post, 'post', POST)
  if (!page || !selected) throw new Error('Select a ResearchGate question')
  await page.goto(selected.href)
  return page.evaluate(({ origin, target, maxRows }) => {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (location.href !== target || canonical !== target) throw new Error('ResearchGate opened another question')
    const list = document.querySelector('.post-details__answers-list:has(#answers)')
    const heading = list?.querySelector('h2')?.textContent.trim() ?? ''
    const question = document.querySelector('h1')?.textContent.replace(/\s+/g, ' ').trim()
    if (!list || !question || !/^All Answers \([\d,]+\)$/.test(heading)) throw new Error('ResearchGate answers unavailable')
    const items = new Map<string, { id: string; title: string; url: string; summary: string; content: string }>()
    const prefix = new URL(target).pathname + '/'
    for (const card of list.querySelectorAll('.nova-legacy-v-activity-item')) {
      const cite = card.querySelector('a[href$="/citation/download"]')?.getAttribute('href')
      const citation = cite ? URL.parse(cite, `${origin}/`) : null
      const remainder = citation?.pathname.startsWith(prefix) ? citation.pathname.slice(prefix.length) : ''
      const id = /^([a-f0-9]{24})\/citation\/download$/i.exec(remainder)?.[1]
      const text = [...card.querySelectorAll('.nova-legacy-v-activity-item__entity-list .redraft-text')]
        .map(node => node.textContent.trim()).filter(Boolean).join('\n\n')
      const author = [...card.querySelectorAll('a[href^="profile/"], a[href^="/profile/"]')]
        .map(node => node.textContent.replace(/\s+/g, ' ').trim()).find(Boolean)
      if (!citation || citation.origin !== origin || citation.username || citation.password || !id || !text || items.has(id)) continue
      items.set(id, {
        id, title: (author ? `Answer by ${author} · ${question}` : question).slice(0, 512), url: target + '#answers',
        summary: 'ResearchGate · answer to selected question', content: text,
      })
      if (items.size >= maxRows) break
    }
    if (!items.size && heading !== 'All Answers (0)') throw new Error('ResearchGate answers unavailable')
    return [...items.values()]
  }, { origin: ORIGIN, target: selected.href, maxRows: MAX_ROWS })
}

type Page = NonNullable<Parameters<LocalFeedReader>[0]['page']>
type View = 'actor' | 'navigation' | 'following' | 'saved'
type PrivateItem = { id: string; title: string; url: string; summary: string }

const captureAccountPage = ({ origin, view, maxRows, openMenu, expectedUrl }: {
  origin: string
  view: View
  maxRows: number
  openMenu: boolean
  expectedUrl?: string
}): { actor: string | null; profile?: string; target?: string; next?: string; rows: readonly PrivateItem[] } => {
  if (location.origin !== origin || (expectedUrl && location.href !== expectedUrl)) {
    throw new Error('ResearchGate opened another account view')
  }
  const config: unknown = Reflect.get(window, 'requestConfig')
  const loggedIn: unknown = config && typeof config === 'object' ? Reflect.get(config, 'isLoggedIn') : undefined
  const id: unknown = config && typeof config === 'object' ? Reflect.get(config, 'accountId') : undefined
  if (loggedIn === false && id === 0) return { actor: null, rows: [] }
  if (loggedIn !== true || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    throw new Error('ResearchGate account verification is unavailable')
  }
  const actor = String(id)
  if (view === 'actor') return { actor, rows: [] }

  const page = {
    text(node: Element | null | undefined) {
      return node?.textContent.replace(/\s+/g, ' ').trim() ?? ''
    },
    url(node: Element) {
      const href = node.getAttribute('href')
      const url = href ? URL.parse(href, origin + '/') : null
      if (!url || url.origin !== origin || url.username || url.password) return undefined
      url.searchParams.delete('_sg')
      return !url.search && !url.hash ? url : undefined
    },
    link(scope: string, label: string) {
      const candidates = new Set<string>()
      for (const anchor of document.querySelectorAll(scope)) {
        if (this.text(anchor).toLowerCase() !== label && anchor.getAttribute('aria-label')?.toLowerCase() !== label) continue
        const url = this.url(anchor)
        if (url && /^\/profile\/[A-Za-z0-9][A-Za-z0-9_-]{0,119}(?:\/[A-Za-z0-9_-]+)?\/?$/.test(url.pathname)) candidates.add(url.href)
      }
      return candidates.size === 1 ? [...candidates][0] : undefined
    },
  }
  if (view === 'navigation') {
    const menu = 'header a[href], [role="menu"] a[href]'
    if (openMenu && !page.link(menu, 'your profile') && !page.link(menu, 'your saved list')) {
      const trigger = document.querySelector<HTMLButtonElement>(
        'header button[aria-haspopup="menu"][aria-label="Your profile"], header button[aria-haspopup="menu"][title="Your profile"]',
      )
      trigger?.click()
    }
    const profile = page.link(menu, 'your profile')
    const target = page.link(menu, 'your saved list')
    return { actor, ...(profile && { profile }), ...(target && { target }), rows: [] }
  }

  const main = document.querySelector('main')
  const title = view === 'saved' ? /^your saved list$/i : /^following(?:\s*\([\d,]+\))?$/i
  const active = [...document.querySelectorAll('nav [aria-current="page"], [role="tab"][aria-selected="true"], main h1, main h2, main h3')]
    .some(node => title.test(page.text(node)))
  const banner = view === 'saved' && page.text(main).includes('This is your private Saved List')
  if (!main || (!active && !banner)) throw new Error('ResearchGate did not open the selected account list')

  const rows = new Map<string, PrivateItem>()
  const action = view === 'saved' ? /^(?:Move to Archive|Remove from Saved List)$/i : /^(?:Following|Unfollow)$/i
  for (const card of main.querySelectorAll('article, [role="listitem"], .nova-v-entity-item, .nova-legacy-v-entity-item')) {
    const actions = [...card.querySelectorAll('button, [role="button"]')]
    if (!actions.some(node => action.test(page.text(node) || node.getAttribute('aria-label') || ''))) continue
    const links = new Map<string, { key: string; title: string; url: string }>()
    for (const anchor of card.querySelectorAll('a[href]')) {
      const url = page.url(anchor)
      const match = url && /^\/(publication|profile|post|journal)\/([A-Za-z0-9][A-Za-z0-9_-]{0,220})$/.exec(url.pathname)
      const label = page.text(anchor)
      if (!url || !match || !label || label.length > 512) continue
      const [, type, raw] = match
      if (!raw || (view === 'saved' && type !== 'publication')) continue
      const key = type === 'publication' ? /^([1-9]\d{3,15})(?:_.+)?$/.exec(raw)?.[1] : `${type}-${raw}`
      if (key && !links.has(key)) links.set(key, { key, title: label, url: url.href })
    }
    const publications = [...links.values()].filter(link => /^\d+$/.test(link.key))
    const unique = publications.length === 1 ? publications[0] : links.size === 1 ? [...links.values()][0] : undefined
    if (unique && !rows.has(unique.key)) rows.set(unique.key, {
      id: unique.key, title: unique.title, url: unique.url,
      summary: view === 'saved' ? 'ResearchGate · saved publication' : 'ResearchGate · followed item',
    })
    if (view === 'saved' && rows.size >= maxRows) break
  }
  const empty = view === 'saved' ? /\b(?:All items|Saved) \(0\)/i : /\b(?:Following|Research items) \(0\)/i
  if (!rows.size && !empty.test(page.text(main))) throw new Error('ResearchGate account list has no readable rows')
  const nextPages = new Set<string>()
  if (view === 'following') {
    for (const anchor of document.querySelectorAll('a[rel="next"][href]')) {
      const href = anchor.getAttribute('href')
      const next = href && URL.parse(href, location.href)
      if (!next || next.origin !== origin || next.username || next.password || next.hash
        || next.pathname !== location.pathname) throw new Error('Invalid ResearchGate following page')
      nextPages.add(next.href)
    }
    if (nextPages.size > 1) throw new Error('Ambiguous ResearchGate following page')
  }
  const next = [...nextPages][0]
  return { actor, rows: [...rows.values()], ...(next && { next }) }
}

function capture(page: Pick<Page, 'evaluate'>, view: View, openMenu = false, expectedUrl?: string) {
  return page.evaluate(captureAccountPage, { origin: ORIGIN, view, maxRows: MAX_ROWS, openMenu, ...(expectedUrl && { expectedUrl }) })
}

const authPage: FeedPageActor = {
  url: HOME,
  verifyActor: async page => (await capture(page, 'actor')).actor,
}

function accountList(view: 'following' | 'saved'): LocalFeedReader {
  return async ({ page, fetch, args }) => {
    const selection = view === 'following' && typeof args.subscription === 'string' ? URL.parse(args.subscription) : undefined
    if (view === 'following' && (!selection || selection.origin !== ORIGIN || selection.username || selection.password
      || selection.search || selection.hash || !new RegExp(`^(?:${FOLLOWED_INPUT})$`).test(selection.href))) {
      throw new Error('Select one followed ResearchGate researcher, question, or journal URL')
    }
    if (selection) selection.pathname = selection.pathname.replace(/\/$/, '')
    if (!page) throw new FeedAuthRequiredError()
    const actor = await authPage.verifyActor(page)
    if (!actor) throw new FeedAuthRequiredError()
    let navigation = await capture(page, 'navigation', true)
    if (!navigation.profile && !(view === 'saved' && navigation.target)) navigation = await capture(page, 'navigation')
    if (navigation.actor !== actor) throw new FeedAuthRequiredError()
    let target = view === 'saved' ? navigation.target : undefined
    if (!target) {
      if (!navigation.profile) throw new Error('ResearchGate account profile is unavailable')
      const profile = new URL(navigation.profile)
      const selected = PROFILE.exec(profile.pathname)?.[0]?.replace(/\/$/, '')
      if (!selected) throw new Error('ResearchGate account profile is unavailable')
      await page.goto(profile.href)
      if (await authPage.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
      target = await page.evaluate(({ origin, path, label }) => {
        if (location.origin !== origin || location.pathname.replace(/\/$/, '') !== path) return undefined
        const links = new Set<string>()
        for (const anchor of document.querySelectorAll('nav a[href], [role="tablist"] a[href]')) {
          if (anchor.textContent.replace(/\s+/g, ' ').trim().toLowerCase() !== label) continue
          const href = anchor.getAttribute('href')
          const url = href ? URL.parse(href, origin + '/') : null
          if (!url || url.origin !== origin || url.username || url.password) continue
          url.searchParams.delete('_sg')
          if (!url.search && !url.hash && url.pathname.startsWith(path + '/') && /^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname.slice(path.length))) {
            links.add(url.href)
          }
        }
        return links.size === 1 ? [...links][0] : undefined
      }, { origin: ORIGIN, path: selected, label: view === 'saved' ? 'saved list' : 'following' })
    }
    if (!target) throw new Error('ResearchGate account list is unavailable')
    await page.goto(target)
    let result = await capture(page, view, false, target)
    if (result.actor !== actor) throw new FeedAuthRequiredError()
    const updates = new Map<string, PrivateItem>()
    if (view === 'following') {
      const visited = new Set([target])
      while (!result.rows.some(row => row.url === selection?.href) && result.next) {
        if (visited.has(result.next)) throw new Error('ResearchGate following pagination did not advance')
        visited.add(result.next)
        await page.goto(result.next)
        result = await capture(page, view, false, result.next)
        if (result.actor !== actor) throw new FeedAuthRequiredError()
      }
      const followed = result.rows.find(row => row.url === selection?.href)
      if (!followed) throw new Error('The selected ResearchGate resource is not in the account following list')
      {
        const journal = followed.id.startsWith('journal-')
        const researcher = followed.id.startsWith('profile-')
        const items = journal
          ? await readRecentJournalArticles({ page, fetch, args: { journal: followed.url } })
          : researcher
            ? await readPublications({ page, fetch, args: { profile: followed.url } })
            : await readAnswers({ page, fetch, args: { post: followed.url } })
        if (await authPage.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
        for (const item of items) {
          updates.set(item.id, {
            ...item,
            summary: journal ? item.summary : researcher ? 'ResearchGate · publication by followed researcher' : 'ResearchGate · answer to followed question',
          })
        }
      }
    }
    await page.goto(HOME)
    if (await authPage.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
    return view === 'following' ? [...updates.values()] : result.rows
  }
}

/** Publications, rankings and answers from public selections or verified follows, and the account’s saved publications. */
export const researchGateFeeds = defineFeedSource('ResearchGate', ORIGIN, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME, authPage,
    input: { kind: 'channel', argument: 'subscription', pattern: FOLLOWED_INPUT },
    parameters: [{ name: 'subscription', required: true }],
    fields: { content: 'content', contentFormat: 'text' }, read: accountList('following'),
  },
  F3: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'channel', argument: 'post', pattern: POST_INPUT },
    parameters: [{ name: 'post', required: true }], fields: { content: 'content', contentFormat: 'text' }, read: readAnswers,
  },
  F4: researchGateJournalRank,
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'account', argument: 'profile', pattern: PROFILE_INPUT },
    parameters: [{ name: 'profile', required: true }], read: readPublications,
  },
  F6: { driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME, authPage, read: accountList('saved') },
}, { loginUrl: ORIGIN + '/login' })
