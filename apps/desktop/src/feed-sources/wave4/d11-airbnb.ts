/** Airbnb’s native home recommendations, connections and stay listing operations. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.airbnb.com'
const home = `${origin}/`
const profile = `${origin}/users/profile`
const travelMap = `${profile}/connections-map`
const limit = 20

const account: FeedPageActor = {
  url: home,
  async verifyActor(page) {
    return page.evaluate((expected) => {
      if (location.origin !== expected) throw new Error('Airbnb opened another account site')
      if (location.pathname === '/login' || location.pathname === '/signup_login') return null
      const bootstrap = document.querySelector('script#data-injector-instances[type="application/json"]')?.textContent
      if (!bootstrap || bootstrap.length > 1_000_000) throw new Error('Airbnb account state unavailable')
      const state: unknown = JSON.parse(bootstrap)
      const root: unknown = state && typeof state === 'object' ? Reflect.get(state, 'root') : undefined
      const entries: unknown[] = Array.isArray(root) ? root : []
      const matches = entries.filter((entry): entry is unknown[] => Array.isArray(entry) && entry[0] === 'UserDataToken')
      const user: unknown = matches.length === 1 ? matches[0]?.[1] : undefined
      if (!user || typeof user !== 'object' || Array.isArray(user)) throw new Error('Airbnb account state unavailable')
      const raw: unknown = Reflect.get(user, 'idStr') ?? Reflect.get(user, 'id')
      const id = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : raw
      if (typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id)) return id
      if (!Object.keys(user).length && document.querySelector('button[aria-label="Log in or sign up"]')) return null
      throw new Error('Airbnb did not expose a stable member identity')
    }, origin)
  },
}

const recommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const rows = await page.evaluate(({ origin: expected, limit: max }) => {
    if (location.origin !== expected || location.pathname !== '/' || location.search || location.hash) {
      throw new Error('Airbnb opened another homepage')
    }
    const main = document.querySelector('main')
    const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const section of main?.querySelectorAll('[data-testid="content-scroller"]') ?? []) {
      const summary = section.querySelector('h2')?.textContent.trim()
      if (!summary || summary.length > 250 || section.closest('[hidden],[aria-hidden="true"]')) continue
      for (const card of section.querySelectorAll('[data-testid="card-container"]')) {
        const title = card.querySelector('[data-testid="listing-card-title"]')?.textContent.trim()
        const link = card.querySelector<HTMLAnchorElement>('a[href^="/rooms/"]')
        const url = link && URL.parse(link.href)
        const id = url && /^\/rooms\/([1-9]\d{0,19})\/?$/.exec(url.pathname)?.[1]
        if (!id || url.origin !== expected || url.username || url.password || !title || rows.has(id)) continue
        rows.set(id, { id, title, url: `${expected}/rooms/${id}`, summary })
        if (rows.size === max) return [...rows.values()]
      }
    }
    if (!rows.size) throw new Error('Airbnb home did not show recommendation stays')
    return [...rows.values()]
  }, { origin, limit })
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const connections: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  await page.goto(profile)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  const view = await page.evaluate((expected) => {
    if (location.origin !== expected || !/^\/users\/(?:profile|show)(?:\/|$)/.test(location.pathname)) {
      throw new Error('Airbnb opened another account page')
    }
    const main = document.querySelector('main, [role="main"]')
    const control = [...main?.querySelectorAll<HTMLElement>('a[href], [role="tab"][aria-controls]') ?? []]
      .find(node => (node.getAttribute('aria-label') || node.textContent || '').trim() === 'Connections')
    if (!control) throw new Error('Airbnb Connections is unavailable for this account')
    const raw = control.getAttribute('href')
    if (raw) {
      const url = URL.parse(raw, expected)
      if (url?.origin === expected && !url.username && !url.password
        && /^\/(?:users\/profile\/)?connections(?:\/|$)/.test(url.pathname)) return url.href
    }
    if (control.getAttribute('role') !== 'tab' || !control.getAttribute('aria-controls')) {
      throw new Error('Airbnb did not expose a Connections view')
    }
    if (control.getAttribute('aria-selected') !== 'true') control.click()
    return null
  }, origin)
  if (view) await page.goto(view)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  const rows = await page.evaluate(({ origin: expected, actor: owner, limit: max }) => {
    if (location.origin !== expected) throw new Error('Airbnb opened another connection site')
    const main = document.querySelector('main,[role="main"]')
    const heading = [...main?.querySelectorAll('h1,h2,[role="heading"]') ?? []]
      .find(node => /^(?:Your connections|Connections)$/i.test(node.textContent.trim()))
    const section = heading?.closest('section,[role="region"],[role="tabpanel"]')
    if (!section) throw new Error('Airbnb Connections list unavailable')
    const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const link of section.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (link.closest('[hidden],[aria-hidden="true"]')) continue
      const url = URL.parse(link.href)
      const id = url && /^\/users\/show\/([1-9]\d{0,19})\/?$/.exec(url.pathname)?.[1]
      const title = (link.getAttribute('aria-label') || link.textContent || '').replace(/\s+/g, ' ').trim()
      if (!id || id === owner || url.origin !== expected || url.username || url.password || !title || rows.has(id)) continue
      rows.set(id, { id: `connection:${id}`, title, url: `${expected}/users/show/${id}`, summary: 'Connections' })
      if (rows.size === max) break
    }
    const empty = [...section.querySelectorAll('p,[role="status"]')]
      .some(node => /^(?:No connections yet|You don’t have any connections yet)[.!]?$/.test(node.textContent.trim()))
    if (!rows.size && !empty) throw new Error('Airbnb did not return the current member’s Connections')
    return [...rows.values()]
  }, { origin, actor, limit })
  await page.goto(home)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const sharedTrips: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  await page.goto(travelMap)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  const rows = await page.evaluate(({ target, actor: owner, limit: max }) => {
    if (location.href !== target) throw new Error('Airbnb opened another Travel Map')
    const object = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
    const cardText = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 512) : ''
    const prefix = 'ConnectionsMapQuery:'
    const queries: [string, unknown][] = []
    function collect(requests: unknown) {
      if (!Array.isArray(requests)) return
      for (const entry of requests) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].startsWith(prefix)) queries.push([entry[0], entry[1]])
      }
    }
    const scripts = 'script:is(#data-injector-instances,[id^="data-deferred-state-"])[type="application/json"]'
    for (const script of document.querySelectorAll(scripts)) {
      const raw = script.textContent
      if (!raw || raw.length > 2_000_000) continue
      const state = object(JSON.parse(raw))
      if (script.id === 'data-injector-instances') {
        const root = state?.root
        if (!Array.isArray(root)) continue
        for (const token of root) if (Array.isArray(token) && token[0] === 'NiobeClientToken') collect(token[1])
      } else {
        collect(state?.niobeClientData)
      }
    }
    const query = queries.length === 1 ? queries[0] : undefined
    if (!query || object(JSON.parse(query[0].slice(prefix.length)))?.userId !== btoa(`User:${owner}`)) {
      throw new Error('Airbnb did not return the current account’s Travel Map')
    }
    const viewer = object(object(object(query[1])?.data)?.viewer)
    const feed = object(viewer?.connectedUserTrips)
    if (!Array.isArray(feed?.edges)) throw new Error('Airbnb shared trips were unavailable')
    const items = new Map<string, { id: string; title: string; url: string; summary?: string }>()
    for (const value of feed.edges) {
      const node = object(object(value)?.node)
      const people = node?.contextualUsers
      if (!Array.isArray(people) || !people.length || people.some(value => object(value)?.isViewerProfileOwner !== false)) continue
      const trip = object(node?.trip)
      const encoded = trip?.id
      const id = typeof encoded === 'string' && /^[A-Za-z0-9+/]{6,172}={0,2}$/.test(encoded) && encoded.length % 4 === 0
        ? /^Trip:([A-Za-z0-9_-]{1,100})$/.exec(atob(encoded))?.[1] : undefined
      const title = cardText(node?.title)
      const summary = cardText(node?.subtitle)
      if (!id || !title || items.has(id)) continue
      items.set(id, { id: `trip:${id}`, title, url: `${target}/trips/${id}`, ...(summary && { summary }) })
      if (items.size === max) break
    }
    return [...items.values()]
  }, { target: travelMap, actor, limit })
  await page.goto(home)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const search: LocalFeedReader = async ({ page, args }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!page || !query || query.length > 100 || !/^[\p{L}\p{N}\p{M} ,.'-]+$/u.test(query)) {
    throw new Error('Enter an Airbnb destination')
  }
  const slug = query.replace(/,\s*/g, '--').replace(/\s+/g, '-')
  const path = `/s/${encodeURIComponent(slug)}/homes`
  await page.goto(`${origin}${path}`)
  return page.evaluate(({ origin: expected, path: wanted, limit: max }) => {
    if (location.origin !== expected || location.pathname !== wanted) throw new Error('Airbnb opened another destination')
    const raw = document.querySelector('#data-deferred-state-0[type="application/json"]')?.textContent
    if (!raw || raw.length > 2_000_000) throw new Error('Airbnb search data unavailable')
    const object = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
    const bootstrap = object(JSON.parse(raw))
    const requests = bootstrap?.niobeClientData
    if (!Array.isArray(requests)) throw new Error('Airbnb search request unavailable')
    const entries: unknown[] = requests
    const search = entries.find((entry): entry is unknown[] => Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].startsWith('StaysSearch:'))
    const data = object(object(object(search?.[1])?.data)?.presentation)
    const results = object(object(data?.staysSearch)?.results)
    const canonical = object(object(results?.seo)?.pageMetadata)?.canonicalUrl
    if (typeof canonical !== 'string' || URL.parse(canonical, expected)?.href !== `${expected}${wanted}`) {
      throw new Error('Airbnb returned another search')
    }
    const items = results?.searchResults
    if (!Array.isArray(items)) throw new Error('Airbnb search results unavailable')
    const rows = new Map<string, { id: string; title: string; url: string }>()
    for (const row of items) {
      const item = object(row)
      const listing = object(item?.demandStayListing)
      const encoded = listing?.id
      if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]{5,120}={0,2}$/.test(encoded) || encoded.length % 4 !== 0) continue
      const id = /^DemandStayListing:([1-9]\d{0,19})$/.exec(atob(encoded))?.[1]
      const title = object(object(listing?.description)?.name)?.localizedStringWithTranslationPreference ?? item?.title
      if (!id || typeof title !== 'string' || !title.trim() || title.length > 512 || rows.has(id)) continue
      rows.set(id, { id, title: title.trim(), url: `${expected}/rooms/${id}` })
      if (rows.size === max) break
    }
    if (items.length && !rows.size) throw new Error('Airbnb search results had no matching stay identities')
    return [...rows.values()]
  }, { origin, path, limit })
}

const detail: LocalFeedReader = async ({ page, args }) => {
  const raw = typeof args.url === 'string' ? args.url : ''
  const url = URL.parse(raw)
  const match = url && /^\/(rooms|experiences)\/([1-9]\d{0,19})\/?$/.exec(url.pathname)
  if (!page || !match?.[1] || !match[2] || !url || url.origin !== origin || url.username || url.password || url.search || url.hash) {
    throw new Error('Select an Airbnb listing')
  }
  const [, kind, id] = match
  const canonical = `${origin}/${kind}/${id}`
  await page.goto(canonical)
  return page.evaluate(({ target, id: selected, kind }) => {
    if (location.href !== target || document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== target) {
      throw new Error('Airbnb opened a different listing')
    }
    if (kind === 'experiences') {
      const clean = (node: Element | null) => node?.textContent.replace(/\s+/g, ' ').trim()
      const panel = document.querySelector('[data-section-id="Title"]')
      const title = clean(panel?.querySelector('h1') ?? null)
      const description = clean(panel?.querySelector('p') ?? null)
      if (!title || !description) throw new Error('Airbnb experience description unavailable')
      const agenda = [...document.querySelectorAll('[data-section-id="Agenda"] h3, [data-section-id="Agenda"] h4')]
        .flatMap((heading) => {
          const name = clean(heading)
          const text = clean(heading.nextElementSibling)
          return name && text && name !== 'What you’ll do' ? [`${name}: ${text}`] : []
        })
      return [{ id: `experience:${selected}`, title, url: target, content: [description, ...new Set(agenda)].join('\n') }]
    }
    for (const node of document.querySelectorAll('script[type="application/ld+json"]')) {
      const raw = node.textContent
      if (!raw || raw.length > 200_000) continue
      const data: unknown = JSON.parse(raw)
      if (!data || typeof data !== 'object' || Reflect.get(data, '@type') !== 'VacationRental') continue
      if (Reflect.get(data, 'identifier') !== btoa(`DemandStayListing:${selected}`)) continue
      const title: unknown = Reflect.get(data, 'name')
      const content: unknown = Reflect.get(data, 'description')
      if (typeof title === 'string' && title.trim() && typeof content === 'string' && content.trim()) {
        return [{ id: selected, title: title.trim(), url: target, content: content.trim() }]
      }
    }
    throw new Error('Airbnb stay description unavailable')
  }, { target: canonical, id, kind })
}

const hostListings: LocalFeedReader = async ({ page, args }) => {
  const host = typeof args.host === 'string' ? args.host : ''
  if (!page || !/^[1-9]\d{0,19}$/.test(host)) throw new Error('Enter an Airbnb host ID')
  const target = `${origin}/users/show/${host}`
  await page.goto(target)
  return page.evaluate(({ target: expected, origin: source, host: selected }) => {
    if (location.href !== expected || document.querySelector('meta[property="og:url"]')?.getAttribute('content') !== expected) {
      throw new Error('Airbnb opened a different host profile')
    }
    const main = document.querySelector('main')
    const newStays = new Set<string>()
    const raw = document.querySelector('script#data-injector-instances[type="application/json"]')?.textContent
    if (raw && raw.length <= 2_000_000) {
      const object = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
      const root = object(JSON.parse(raw))?.root
      const tokens: unknown[] = Array.isArray(root) ? root : []
      const cache = tokens.find((token): token is unknown[] => Array.isArray(token) && token[0] === 'NiobeClientToken')?.[1]
      const entries: unknown[] = Array.isArray(cache) ? cache : []
      const request = entries.find((entry): entry is unknown[] => Array.isArray(entry)
        && typeof entry[0] === 'string' && entry[0].startsWith('UserProfileLegacyQuery:'))?.[1]
      const data = object(object(request)?.data)
      const profile = object(object(object(data?.presentation)?.userProfileContainer)?.userProfile)
      if (profile?.userId === selected && object(data?.node)?.id === btoa(`User:${selected}`) && Array.isArray(profile.managedListings)) {
        for (const value of profile.managedListings) {
          const listing = object(value)
          if (listing?.isNewListing === true && typeof listing.id === 'string') newStays.add(listing.id)
        }
      }
    }
    const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const shelf of [
      { label: 'listings', path: 'rooms', title: 'subtitle', idPrefix: '', summary: 'public listing' },
      { label: 'experiences', path: 'experiences', title: 'title', idPrefix: 'experience:', summary: 'public experience' },
    ]) {
      const heading = `${shelf.label}-scroller-heading`
      const region = main?.querySelector(`[aria-labelledby="${heading}"]`)
      if (!main?.querySelector(`#${heading}`) || !region) continue
      for (const link of region.querySelectorAll<HTMLAnchorElement>('a[href]')) {
        const url = URL.parse(link.href)
        const id = url && new RegExp(`^/${shelf.path}/([1-9]\\d{0,19})/?$`).exec(url.pathname)?.[1]
        const card = link.parentElement?.parentElement
        const title = card?.querySelector(`[data-testid="listing-card-${shelf.title}"]`)?.textContent.trim()
        if (!id || url.origin !== source || url.username || url.password || !title || title.length > 512) {
          throw new Error('Invalid Airbnb host listing')
        }
        const key = shelf.idPrefix + id
        if (rows.has(key)) continue
        const label = shelf.path === 'rooms' && newStays.has(id) ? 'New listing' : shelf.summary
        rows.set(key, { id: key, title, url: `${source}/${shelf.path}/${id}`, summary: `Host ${selected} · ${label}` })
      }
    }
    if (!rows.size) throw new Error('Airbnb host listings unavailable')
    return [...rows.values()]
  }, { target, origin, host })
}

const privateCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: home, authPage: account, args: {},
} satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

/** Collect signed-in homepage stays, accepted connections and their shared Travel Map trips. */
export const airbnbConsumerFeeds = defineFeedSource('Airbnb', origin, {
  F1: { ...privateCommand, read: recommendations },
  F2: { ...privateCommand, inputChoices: { argument: 'view', values: ['sharedTrips', 'connections'] }, parameters: [{ name: 'view' }],
    read: (context: Parameters<LocalFeedReader>[0]) => context.args.view === 'connections' ? connections(context) : sharedTrips(context) },
  F5: { driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'actor', argument: 'host', pattern: '[1-9][0-9]{0,19}' },
    parameters: [{ name: 'host', required: true }], read: hostListings },
}, {
  loginUrl: `${origin}/login`,
  search: { flow: 'F1', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'query', argument: 'query', pattern: '[^\\s][^\\r\\n]{0,99}' },
    parameters: [{ name: 'query', required: true }], read: search,
  } },
  detail: { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'url', argument: 'url', pattern: 'https://www\\.airbnb\\.com/(?:rooms|experiences)/[1-9][0-9]{0,19}/?' },
    parameters: [{ name: 'url', required: true }], read: detail,
    fields: { content: 'content', contentFormat: 'text' },
  } },
})
