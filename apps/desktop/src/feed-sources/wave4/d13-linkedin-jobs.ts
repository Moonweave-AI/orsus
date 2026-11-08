/** LinkedIn’s recommended jobs, followed employers, and saved-job tracker in the owner’s isolated session. */
import { FeedAuthRequiredError, type FeedCommand, type FeedPageActor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.linkedin.com'
const RECOMMENDED = `${ORIGIN}/jobs/collections/recommended/`
const TRACKER = `${ORIGIN}/jobs-tracker/?stage=saved`
const PAGE_SIZE = 10
const COMPANY = /([1-9][0-9]{0,19})\/([a-z0-9][a-z0-9-]{0,99})/

type RecommendedJob = { id: string; title: string; url: string; summary?: string; publishedAt?: string }
type LinkedInRead = { status: 'actor'; id: string } | { status: 'jobs'; rows: RecommendedJob[] } | { status: 'auth' }

// JSESSIONID and full responses stay inside the provider page.
async function readLinkedInPage(
  origin: string, mode: 'actor' | 'recommended' | 'followed', selection?: { id: string; slug: string; limit: number },
): Promise<LinkedInRead> {
  if (location.origin !== origin || /^\/(?:login|checkpoint|authwall)(?:\/|$)/.test(location.pathname)) return { status: 'auth' }
  const cookie = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('JSESSIONID='))
  const token = cookie?.slice('JSESSIONID='.length).replace(/^"|"$/g, '')
  if (!token || !/^[A-Za-z0-9:_-]{1,160}$/.test(token)) return { status: 'auth' }
  const csrf = token
  const personalized = mode === 'recommended'
  if (personalized && location.pathname.replace(/\/$/, '') !== '/jobs/collections/recommended') {
    throw new Error('LinkedIn recommendation page unavailable')
  }
  async function read(url: URL, byteLimit: number, accept = 'application/json', timeout = 5_000): Promise<string | null> {
    const voyager = url.pathname.startsWith('/voyager/api/')
    const response = await fetch(url.href, { credentials: voyager ? 'include' : 'omit', redirect: 'error', cache: 'no-store',
      headers: { accept, ...(voyager && { 'csrf-token': csrf }), ...(personalized && { 'x-restli-protocol-version': '2.0.0' }) },
      signal: AbortSignal.timeout(timeout) })
    if (voyager && (response.status === 401 || response.status === 403)) {
      await response.body?.cancel()
      return null
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error('LinkedIn read failed')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > byteLimit) throw new Error('LinkedIn response too large')
        text += decoder.decode(value, { stream: true })
      }
    } finally {
      await reader.cancel()
      reader.releaseLock()
    }
    if (location.origin !== origin) throw new Error('LinkedIn read changed origin')
    return text + decoder.decode()
  }
  const url = new URL(personalized ? '/voyager/api/graphql' : '/voyager/api/me', origin)
  if (personalized) url.search = 'includeWebMetadata=true'
    + '&variables=(count:25,jobCollectionSlug:recommended,query:(origin:GENERIC_JOB_COLLECTIONS_LANDING),start:0)'
    + '&queryId=voyagerJobsDashJobCards.e5b6b761ede078dabe8ad857aa42c220'
  const body = await read(url, personalized ? 1024 * 1024 : 64 * 1024)
  if (body === null) return { status: 'auth' }
  const payload: unknown = JSON.parse(body)
  const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  const root = object(payload)
  if (!personalized) {
    const name = object(root?.miniProfile)?.publicIdentifier
    const memberId = root?.plainId
    if (typeof name !== 'string' || !name.trim()) throw new Error('LinkedIn actor response has no active profile')
    if (mode === 'followed') {
      if (!selection || !/^[\p{L}\p{N}_-]{1,256}$/u.test(name)
        || typeof memberId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(memberId)) {
        throw new Error('LinkedIn employer selection unavailable')
      }
      const { id, slug, limit } = selection
      const endpoint = new URL(`/voyager/api/identity/profiles/${encodeURIComponent(name)}/following`, origin)
      const count = 17
      const deadline = Date.now() + 10_000
      let followed = false
      for (let start = 0; ; start += count) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new Error('LinkedIn following lookup timed out')
        endpoint.search = new URLSearchParams({ q: 'followedEntities', count: String(count), start: String(start) }).toString()
        const following = await read(endpoint, 512 * 1024, 'application/json', Math.min(remaining, 5_000))
        if (following === null) return { status: 'auth' }
        const roster = object(JSON.parse(following))
        const paging = object(roster?.paging)
        const total = paging?.total
        if (!Array.isArray(roster?.elements) || roster.elements.length > count || paging?.start !== start
          || typeof total !== 'number' || !Number.isSafeInteger(total) || total < start + roster.elements.length) {
          throw new Error('LinkedIn following page unavailable')
        }
        for (const entry of roster.elements) {
          const item = object(entry)
          const company = object(object(item?.entity)?.['com.linkedin.voyager.entities.shared.MiniCompany'])
          if (company?.objectUrn === `urn:li:company:${id}` && company.universalName === slug
            && object(item?.followingInfo)?.following === true) followed = true
        }
        if (followed || start + count >= total) break
        if (roster.elements.length < count) throw new Error('LinkedIn following page unavailable')
      }
      if (!followed) throw new Error('LinkedIn follow could not be verified for the selected employer')

      const jobs = new URL('/jobs-guest/jobs/api/seeMoreJobPostings/search', origin)
      const results = new Map<string, RecommendedJob>()
      const path = (value: string | null | undefined) => {
        const url = value ? URL.parse(value, origin) : null
        return url?.protocol === 'https:' && /^(?:www|[a-z]{2})\.linkedin\.com$/.test(url.hostname)
          && !url.username && !url.password && !url.port ? url.pathname.replace(/\/$/, '') : undefined
      }
      const text = (node: Element | null) => node?.textContent.replace(/\s+/g, ' ').trim().slice(0, 512) ?? ''
      for (const start of ['0', '10']) {
        jobs.search = new URLSearchParams({ f_C: id, f_TPR: 'r604800', start }).toString()
        const body = await read(jobs, 512 * 1024, 'text/html')
        if (body === null) throw new Error('LinkedIn employer jobs unavailable')
        const fragment = document.createElement('template')
        fragment.innerHTML = body
        const cards = [...fragment.content.querySelectorAll('.job-search-card')]
        if (!cards.length && body.trim() && !/^<!DOCTYPE html>\s*(?:<!---->)?$/i.test(body.trim())) {
          throw new Error('LinkedIn employer jobs unavailable')
        }
        let matched = false
        for (const card of cards.slice(0, 25)) {
          const job = /^urn:li:jobPosting:([1-9][0-9]{0,19})$/.exec(card.getAttribute('data-entity-urn') ?? '')?.[1]
          const link = path(card.querySelector('a.base-card__full-link')?.getAttribute('href'))
          const subtitle = card.querySelector('.base-search-card__subtitle')
          const employer = path(subtitle?.querySelector('a')?.getAttribute('href'))
          const title = text(card.querySelector('.base-search-card__title'))
          const date = card.querySelector('time.job-search-card__listdate')?.getAttribute('datetime') ?? ''
          if (!job || /^\/jobs\/view\/(?:[^/]+-)?([1-9][0-9]{0,19})$/.exec(link ?? '')?.[1] !== job
            || employer !== `/company/${slug}` || !title || !/^\d{4}-\d{2}-\d{2}$/.test(date)
            || !Number.isFinite(Date.parse(date))) continue
          const publishedAt = new Date(date).toISOString()
          if (publishedAt.slice(0, 10) !== date) continue
          matched = true
          if (!results.has(job)) {
            const summary = [text(subtitle), text(card.querySelector('.job-search-card__location'))].filter(Boolean).join(' · ')
            results.set(job, { id: job, title, url: `${origin}/jobs/view/${job}/`, publishedAt, ...(summary && { summary }) })
          }
        }
        if (!matched && cards.length) throw new Error('LinkedIn jobs did not identify the selected employer')
        if (cards.length < 10) break
      }
      return { status: 'jobs', rows: [...results.values()].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')).slice(0, limit) }
    }
    const value = typeof memberId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(memberId) ? memberId : name
    if (value.length > 256) throw new Error('LinkedIn actor unavailable')
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    if (location.origin !== origin) throw new Error('LinkedIn actor unavailable')
    return { status: 'actor', id: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') }
  }
  const data = object(root?.data)
  const collection = object((object(data?.data) ?? data)?.jobsDashJobCardsByJobCollections)
  if (root?.errors || data?.errors || !Array.isArray(collection?.elements) || collection.elements.length > 30) {
    throw new Error('LinkedIn recommendations unavailable')
  }
  const type = 'com.linkedin.voyager.dash.jobs.JobPostingCard'
  const included = new Map<string, Record<string, unknown>>()
  if (Array.isArray(root?.included)) {
    for (const entry of root.included.slice(0, 2_000)) {
      const item = object(entry)
      if (item?.$type === type && typeof item.entityUrn === 'string') included.set(item.entityUrn, item)
    }
  }
  const textValue = (value: unknown) => {
    const text = typeof value === 'string' ? value : object(value)?.text
    return typeof text === 'string' ? text.trim().slice(0, 512) : ''
  }
  const rows = new Map<string, RecommendedJob>()
  let empty = collection.elements.length === 0
  for (const entry of collection.elements) {
    const card = object(object(entry)?.jobCard)
    if (card?.errorStateCard) throw new Error('LinkedIn recommendations unavailable')
    if (card?.noResultsCard) empty = true
    const reference = card?.['*jobPostingCard']
    const item = object(card?.jobPostingCard) ?? (typeof reference === 'string' ? included.get(reference) : undefined)
    const id = typeof item?.entityUrn === 'string'
      ? /^urn:li:fsd_jobPostingCard:\(([1-9]\d{0,19}),JOB_COLLECTIONS_RECOMMENDED\)$/.exec(item.entityUrn)?.[1] : undefined
    if (!item || !id || rows.has(id)) continue
    const title = textValue(item.jobPostingTitle) || textValue(item.title)
    if (!title) continue
    const summary = [textValue(item.primaryDescription), textValue(item.secondaryDescription)].filter(Boolean).join(' · ')
    const listed = Array.isArray(item.footerItems)
      ? item.footerItems.map(object).find(footer => footer?.type === 'LISTED_DATE')?.timeAt : undefined
    const publishedAt = typeof listed === 'number' && Number.isSafeInteger(listed) && listed > 0 && listed < 1e13
      ? new Date(listed).toISOString() : undefined
    rows.set(id, { id, title, url: `${origin}/jobs/view/${id}/`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
  }
  if (!rows.size && !empty) throw new Error('LinkedIn recommendations unavailable')
  return { status: 'jobs', rows: [...rows.values()] }
}

function browserResult(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

const actor: FeedPageActor = {
  url: TRACKER,
  async verifyActor(page) {
    const result = browserResult(await page.evaluate(readLinkedInPage, ORIGIN, 'actor'))
    if (result?.status === 'auth') return null
    if (result?.status !== 'actor' || typeof result.id !== 'string' || !/^[a-f0-9]{64}$/.test(result.id)) {
      throw new Error('LinkedIn actor unavailable')
    }
    return result.id
  },
}

/** Recent native job postings from one employer the verified account already follows. */
export const linkedInFollowedCompanyJobs: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: TRACKER, authPage: actor,
  args: { limit: 20 }, parameters: [{ name: 'account', required: true }, { name: 'limit' }],
  input: { kind: 'account', argument: 'account', pattern: COMPANY.source },
  async read({ page, args }) {
    if (!page) throw new Error('LinkedIn requires a connected browser')
    const value = typeof args.account === 'string' ? args.account : ''
    const company = new RegExp(`^${COMPANY.source}$`).exec(value)
    if (!company?.[1] || !company[2]) throw new Error('Invalid LinkedIn employer selection')
    const limit = typeof args.limit === 'number' ? Math.min(20, args.limit) : 20
    const result = browserResult(await page.evaluate(readLinkedInPage, ORIGIN, 'followed', { id: company[1], slug: company[2], limit }))
    if (result?.status === 'auth') throw new FeedAuthRequiredError()
    if (result?.status !== 'jobs' || !Array.isArray(result.rows)) throw new Error('LinkedIn employer jobs unavailable')
    const rows: unknown[] = result.rows
    return rows
  },
}

/** LinkedIn’s personalized recommendations, in native collection order. */
export const linkedInRecommendedJobs: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: RECOMMENDED, authPage: { ...actor, url: RECOMMENDED },
  args: { limit: 20 }, parameters: [{ name: 'limit' }],
  async read({ page, args }) {
    if (!page) throw new Error('LinkedIn requires a connected browser')
    const result = browserResult(await page.evaluate(readLinkedInPage, ORIGIN, 'recommended'))
    if (result?.status === 'auth') throw new FeedAuthRequiredError()
    if (result?.status !== 'jobs' || !Array.isArray(result.rows)) throw new Error('LinkedIn recommendations unavailable')
    const rows: unknown[] = result.rows
    return rows.slice(0, typeof args.limit === 'number' ? Math.min(20, args.limit) : 20)
  },
}

const TRACKER_STAGES = ['Applied', 'Archived', 'In progress', 'Interview'] as const

// The browser selects native tracker tabs without visiting job detail pages or changing any tracker records.
async function readLinkedInTrackerStage(origin: string, stage: typeof TRACKER_STAGES[number]): Promise<RecommendedJob[] | 'absent' | null> {
  const onTracker = () => location.origin === origin
    && ['/jobs-tracker', '/my-items/saved-jobs'].includes(location.pathname.replace(/\/$/, ''))
  if (!onTracker()) return null
  const selector = 'a[href*="/jobs/view/"]'
  const emptyText = new RegExp(
    String.raw`\b(?:no recent job activity|no (?:archived jobs|job applications|jobs in progress|` +
      String.raw`interviews|jobs to show)|you haven.t (?:archived|applied to) any jobs)\b`,
    'i',
  )

  const findTab = () => {
    const matches = [...document.querySelectorAll<HTMLElement>('main [role="tab"], main [role="tablist"] a, main [role="tablist"] button')]
      .filter(element => (element.getAttribute('aria-label') ?? element.innerText)
        .trim().replace(/\s+/g, ' ').replace(/\s*\(\d+\)$/, '').toLowerCase() === stage.toLowerCase())
    return matches.length === 1 ? matches[0] : undefined
  }
  const active = (tab: HTMLElement) => tab.getAttribute('aria-selected') === 'true' || tab.getAttribute('aria-current') === 'page'
  const deadline = Date.now() + 4_000
  let tab = findTab()
  while (!tab && onTracker() && Date.now() < deadline) {
    if (document.querySelector('main [role="tablist"] [aria-selected="true"]') && (stage === 'In progress' || stage === 'Interview')) return 'absent'
    await new Promise(resolve => setTimeout(resolve, 100))
    tab = findTab()
  }
  if (!tab || !onTracker() || !tab.closest('[role="tablist"]')) return null
  if (tab instanceof HTMLAnchorElement) {
    const link = URL.parse(tab.href)
    if (link?.origin !== origin || link.username || link.password
      || !['/jobs-tracker', '/my-items/saved-jobs'].includes(link.pathname.replace(/\/$/, ''))) return null
  } else if (!(tab instanceof HTMLButtonElement) || tab.type === 'submit' && tab.form) {
    return null
  }
  if (!active(tab)) tab.click()

  const selectedPanel = () => {
    const current = findTab()
    if (!current || !active(current)) return null
    const controls = current.getAttribute('aria-controls')
    const panel = controls ? document.getElementById(controls) : null
    return panel?.getAttribute('role') === 'tabpanel' && !panel.hidden ? panel : null
  }
  const panelDeadline = Date.now() + 4_000
  let panel = selectedPanel()
  while (onTracker() && !panel?.querySelector(selector) && !emptyText.test(panel?.innerText ?? panel?.textContent ?? '')
    && Date.now() < panelDeadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
    panel = selectedPanel()
  }
  if (!onTracker() || !panel) return null
  const rows = new Map<string, RecommendedJob>()
  for (const anchor of [...panel.querySelectorAll<HTMLAnchorElement>(selector)].slice(0, 30)) {
    const link = URL.parse(anchor.href)
    const id = link?.origin === origin && !link.username && !link.password
      ? /^\/jobs\/view\/(?:[^/]+-)?([1-9]\d{0,19})\/?$/.exec(link.pathname)?.[1] : undefined
    const title = anchor.innerText.split('\n').map(line => line.trim()).find(Boolean)?.slice(0, 512)
    if (id && title && !rows.has(id)) rows.set(id, { id, title, url: `${origin}/jobs/view/${id}/`, summary: stage })
  }
  return rows.size || emptyText.test(panel.innerText) ? [...rows.values()] : null
}

/** Bookmarked jobs from the selected Saved panel and the connected account’s visible tracker stages. */
export const linkedInSavedJobs: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: TRACKER, authPage: actor,
  args: { limit: 20 }, parameters: [{ name: 'limit' }, { name: 'view' }],
  inputChoices: { argument: 'view', values: ['favorites', 'history'] },
  async read({ page, args }) {
    if (!page) throw new Error('LinkedIn requires a connected browser')
    const limit = typeof args.limit === 'number' ? Math.min(20, args.limit) : 20
    if (args.view === 'history') {
      const results: RecommendedJob[][] = []
      for (const stage of TRACKER_STAGES) {
        const rows = await page.evaluate(readLinkedInTrackerStage, ORIGIN, stage)
        if (rows === null) throw new Error('LinkedIn Job Tracker stage unavailable')
        if (rows !== 'absent') results.push(rows)
      }
      const unique = new Map<string, RecommendedJob>()
      for (let position = 0; position < limit && unique.size < limit; position++) {
        for (const rows of results) {
          const item = rows[position]
          if (item && !unique.has(item.id)) unique.set(item.id, item)
        }
      }
      return [...unique.values()].slice(0, limit)
    }
    const items = new Map<string, { id: string; title: string; url: string }>()
    for (const start of [0, PAGE_SIZE]) {
      if (start) await page.goto(`${TRACKER}&start=${start}`)
      const data = await page.evaluate(async (origin, offset) => {
        const matches = () => {
          const path = location.pathname.replace(/\/$/, '')
          const params = new URLSearchParams(location.search)
          return location.origin === origin && ['/jobs-tracker', '/my-items/saved-jobs'].includes(path)
            && (params.get('stage') ?? 'saved') === 'saved' && (params.get('start') ?? '0') === String(offset)
            && params.getAll('stage').length < 2 && params.getAll('start').length < 2
        }
        if (!matches()) return null
        const selector = 'a[href*="/jobs/view/"]'
        const visibleRows = (panel: HTMLElement | null) => [...(panel?.querySelectorAll<HTMLAnchorElement>(selector) ?? [])]
          .filter(anchor => !anchor.closest('[hidden], [aria-hidden="true"]'))
        const explicitEmpty = (panel: HTMLElement | null) => /\b(?:no saved jobs|you haven.t saved any jobs)\b/i.test(panel?.innerText ?? panel?.textContent ?? '')
        const savedPanel = () => {
          const main = document.querySelector<HTMLElement>('main')
          const tabs = main?.querySelector('[role="tablist"]')
          if (!tabs) return main
          const saved = [...tabs.querySelectorAll<HTMLElement>('[role="tab"], a, button')].filter((element) => {
            const label = element.getAttribute('aria-label') ?? element.innerText
            return /^saved(?:\s*\(\d+\))?$/i.test(label.trim())
          })
          const tab = saved.length === 1 ? saved[0] : undefined
          if (tab?.getAttribute('aria-selected') !== 'true' && tab?.getAttribute('aria-current') !== 'page') return null
          const controls = tab.getAttribute('aria-controls')
          const panel = controls ? document.getElementById(controls) : null
          return panel?.getAttribute('role') === 'tabpanel' && main?.contains(panel)
            && !panel.closest('[hidden], [aria-hidden="true"]') ? panel : null
        }
        const deadline = Date.now() + 4_000
        let panel = savedPanel()
        while (matches() && !visibleRows(panel).length && !explicitEmpty(panel) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 150))
          panel = savedPanel()
        }
        if (!matches() || !panel) return null
        const rows = new Map<string, { id: string; title: string; url: string }>()
        for (const anchor of visibleRows(panel).slice(0, 100)) {
          const target = URL.parse(anchor.href)
          const id = target?.origin === origin && !target.username && !target.password
            ? /^\/jobs\/view\/(?:[^/]+-)?([1-9]\d{0,19})\/?$/.exec(target.pathname)?.[1] : undefined
          const title = anchor.innerText.split('\n').map(line => line.trim()).find(Boolean)?.slice(0, 512)
          if (id && title && !rows.has(id)) rows.set(id, { id, title, url: `${origin}/jobs/view/${id}/` })
        }
        if (!rows.size && !explicitEmpty(panel)) return null
        const pages = [...panel.querySelectorAll('ul.artdeco-pagination__pages li button')]
          .map(button => Number(button.textContent.trim())).filter(value => Number.isSafeInteger(value) && value > 0)
        return { rows: [...rows.values()], lastPage: pages.length ? Math.max(...pages) : undefined }
      }, ORIGIN, start)
      if (!data) throw new Error('LinkedIn Saved Jobs unavailable')
      for (const item of data.rows) if (!items.has(item.id)) items.set(item.id, item)
      if (items.size >= limit || (data.lastPage ?? (data.rows.length >= PAGE_SIZE ? 2 : 1)) <= 1) break
    }
    return [...items.values()].slice(0, limit)
  },
}
