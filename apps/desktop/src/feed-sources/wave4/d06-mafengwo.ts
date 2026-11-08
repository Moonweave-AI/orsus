/** Mafengwo account-backed profile previews, public group topics, and mobile travel notes. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, FeedPublicVerificationRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const desktop = 'https://www.mafengwo.cn'
const mobile = 'https://m.mafengwo.cn'
const passport = 'https://passport.mafengwo.cn'
const directory = `${desktop}/group/`
const rudder = `${desktop}/rudder/`
const decimal = '[1-9][0-9]{0,15}'
const authorInput = `(?:${decimal}|https://www\\.mafengwo\\.cn/u/(?:${decimal}|[a-z][a-z0-9_-]{1,31})(?:\\.html|/note\\.html))`
const groupInput = `(?:${decimal}|https://www\\.mafengwo\\.cn/g/${decimal}\\.html|rudder/${decimal})`
const noteInput = `https://(?:www|m)\\.mafengwo\\.cn/i/${decimal}\\.html`
const previewLimit = 5
const bodyLimit = 24000

interface NoteRow {
  id: string
  title: string
  url: string
  publishedAt: string
  summary?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function digits(value: unknown): string | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value)
  return new RegExp(`^${decimal}$`).test(id) ? id : undefined
}

function profileKey(input: unknown): string {
  const value = text(input)
  if (!new RegExp(`^${authorInput}$`).test(value)) throw new Error('Invalid Mafengwo author')
  const key = digits(value) ?? /^https:\/\/www\.mafengwo\.cn\/u\/([^/.]+)/.exec(value)?.[1]
  if (!key) throw new Error('Invalid Mafengwo author')
  return key
}

const mafengwoActor: FeedPageActor = {
  url: directory,
  async verifyActor(page) {
    const response = await page.evaluate<unknown>(`(() => {
      if (location.href !== ${JSON.stringify(directory)}) return undefined;
      return window.Env?.UID;
    })()`)
    if (response === 0 || response === '0') return null
    const actor = digits(response)
    if (!actor) throw new Error('Mafengwo did not identify the current account')
    return actor
  },
}

async function rendered(page: IPage, script: string) {
  let lastError: unknown
  let challenged = false
  for (let attempt = 0; attempt < 9; attempt++) {
    let value: Record<string, unknown> | undefined
    try { value = record(await page.evaluate<unknown>(script)) }
    catch (error) { lastError = error }
    if (value?.signedOut === true) throw new FeedAuthRequiredError()
    if (value?.challenged === true) challenged = true
    else if (value) return value
    if (attempt < 8) await page.wait(0.25)
  }
  if (challenged) throw new FeedPublicVerificationRequiredError()
  if (lastError) throw new Error('Mafengwo page did not finish rendering', { cause: lastError })
  return undefined
}

async function readProfile(page: IPage, selected: string, actor?: string) {
  await page.goto(`${desktop}/u/${selected}.html`, { waitUntil: 'none' })
  return readCurrentProfile(page, selected, actor)
}

async function readCurrentProfile(page: IPage, selected: string, actor?: string, previousFirst?: string) {
  const result = await rendered(page, `(() => {
    const expected = ${JSON.stringify({ desktop, passport, selected, actor, previousFirst })};
    if (location.origin === expected.passport) return { signedOut: true };
    if (location.origin !== expected.desktop) return null;
    if (document.querySelector('script[src*="/TCaptcha.js"]')) return { challenged: true };
    const profile = /^\\/u\\/([a-z0-9_-]+)\\.html$/.exec(location.pathname)?.[1];
    const target = String(window.Env?.target_uid ?? '');
    if (!profile || (/^[0-9]+$/.test(expected.selected) ? target !== expected.selected : profile !== expected.selected)
      || !document.querySelector('a.tags_link[href="/u/' + target + '/note.html"]')) return null;
    const name = document.querySelector('.MAvatar .MAvaName')?.textContent?.trim();
    if (!name) return null;
    if (expected.actor !== undefined && String(window.Env?.UID) !== expected.actor) return { signedOut: true };
    const list = document.querySelector('.my_notes .notes_list > ul');
    const notes = [...(list?.querySelectorAll(':scope > li[data-order]') ?? [])].slice(0, ${previewLimit}).map(card => {
      const voteId = card.querySelector('.note_title [data-japp="articleding"]')?.getAttribute('data-iid');
      const link = card.querySelector('.note_info h3 a[href="/i/' + voteId + '.html"]');
      return { id: voteId, title: link?.textContent, url: link?.getAttribute('href'),
        date: card.querySelector('.note_info .time')?.textContent, excerpt: card.querySelector('.note_word')?.textContent };
    });
    if (expected.actor === undefined) return { target, name, notes };
    const following = document.querySelector('.MAvatar a[href="/friend/index/follow?uid=' + target + '"]');
    const count = following?.textContent?.trim();
    const roster = [...document.querySelectorAll('#_j_followcnt ._j_followlist > li > p > a[href]')]
      .map(link => link.getAttribute('href'));
    if (expected.previousFirst && (!roster.length || roster[0] === expected.previousFirst ||
      document.querySelector('#_j_followcnt ._j_followlist > .block-loading'))) return null;
    const pagination = document.querySelector('#_j_followcnt ._j_follow_page_action');
    const hasNext = Boolean(pagination?.querySelector('._j_next:not(.disabled)'));
    return { target, name, notes, count, roster, hasNext, total: pagination?.getAttribute('data-total') };
  })()`)
  if (!result || !digits(result.target) || !text(result.name) || !Array.isArray(result.notes)) {
    throw new Error('Mafengwo did not identify the selected author profile')
  }
  return result
}

function parseNotes(profile: Record<string, unknown>, limit: number): NoteRow[] {
  if (!Array.isArray(profile.notes)) throw new Error('Mafengwo did not show the author’s travel-note preview')
  const notes = new Map<string, NoteRow>()
  for (const value of profile.notes) {
    const row = record(value)
    const id = digits(row?.id)
    const title = text(row?.title)
    const date = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text(row?.date)) ? text(row?.date).replace(' ', 'T') + '+08:00' : ''
    if (!id || !title || row?.url !== `/i/${id}.html` || !Number.isFinite(Date.parse(date))) {
      throw new Error('Mafengwo returned an unidentified travel note')
    }
    const excerpt = text(row.excerpt)
    notes.set(id, { id, title, url: `${mobile}/i/${id}.html`, publishedAt: date,
      summary: [text(profile.name), excerpt].filter(Boolean).join(' · ') })
    if (notes.size >= limit) break
  }
  return [...notes.values()]
}

async function readRoster(page: IPage, actor: string): Promise<string[]> {
  let profile = await readProfile(page, actor, actor)
  const count = text(profile.count)
  if (!/^\d{1,10}$/.test(count)) throw new Error('Mafengwo did not show the current account’s following count')
  const total = Number(count)
  const authors = new Set<string>()
  for (;;) {
    if (profile.count !== count || !Array.isArray(profile.roster)
      || (profile.total !== undefined && profile.total !== count)) {
      throw new Error('Mafengwo following roster changed during collection')
    }
    for (const entry of profile.roster) {
      const author = new RegExp(`^/u/(${decimal})\\.html$`).exec(text(entry))?.[1]
      if (!author || author === actor || authors.has(author)) {
        throw new Error('Mafengwo did not identify a distinct followed author')
      }
      authors.add(author)
    }
    if (profile.hasNext === false && authors.size === total) return [...authors]
    const first = text(profile.roster[0])
    if (profile.hasNext !== true || !first || authors.size >= total) {
      throw new Error('Mafengwo did not confirm the complete following roster')
    }
    const advanced = await page.evaluate<unknown>(`(() => {
      const { desktop, actor } = ${JSON.stringify({ desktop, actor })};
      if (location.origin !== desktop || String(window.Env?.target_uid) !== actor || String(window.Env?.UID) !== actor) return false;
      const next = document.querySelector('#_j_followcnt ._j_follow_page_action ._j_next:not(.disabled)');
      if (!next) return false;
      next.click();
      return true;
    })()`)
    if (advanced !== true) throw new Error('Mafengwo could not advance the following roster')
    profile = await readCurrentProfile(page, actor, actor, first)
  }
}

const readCreator: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Mafengwo author previews require the platform browser')
  const profile = await readProfile(page, profileKey(args.author))
  const rows = parseNotes(profile, typeof args.limit === 'number' ? args.limit : previewLimit)
  if (!rows.length) throw new Error('Mafengwo did not show any travel notes in this author’s preview')
  await page.goto(directory)
  return rows
}

const readFollowing: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Mafengwo following requires the signed-in browser')
  await page.goto(directory)
  const actor = await mafengwoActor.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const authors = await readRoster(page, actor)
  const notes = new Map<string, NoteRow>()
  for (const author of authors) {
    const profile = await readProfile(page, author, actor)
    for (const note of parseNotes(profile, previewLimit)) notes.set(note.id, note)
  }
  const current = await readRoster(page, actor)
  if (authors.length !== current.length || authors.some((author, index) => author !== current[index])) {
    throw new Error('Mafengwo following roster changed during collection')
  }
  await page.goto(directory)
  if (await mafengwoActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  const limit = typeof args.limit === 'number' ? args.limit : 20
  return [...notes.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, limit)
}

async function readRudderPosts(page: IPage, fetcher: typeof fetch, group: string, limit: number) {
  const directoryPage = await fetcher(rudder, { headers: { accept: 'text/html' } })
  if (!directoryPage.ok) throw new Error(`Mafengwo regional community directory returned HTTP ${directoryPage.status}`)
  const directoryHtml = await directoryPage.text()
  const name = text(await page.evaluate<unknown>(`(() => {
    const { directoryHtml, group } = ${JSON.stringify({ directoryHtml, group })};
    const doc = new DOMParser().parseFromString(directoryHtml, 'text/html');
    const tab = doc.querySelector('._j_get_topic[data-type="1"]');
    if (tab?.textContent?.trim() !== '最新帖子') return null;
    const entry = doc.querySelector('.duo-mark .dm-pop ._j_set_default[data-rid="' + group + '"]')?.parentElement;
    const groupLink = entry?.querySelector('a[href^="/g/"]');
    const name = groupLink?.querySelector('.d-name')?.textContent?.trim();
    const verified = entry?.querySelector('._j_set_follow[data-rid="' + group + '"]')?.getAttribute('data-name');
    return name && name === verified && /^\\/g\\/[1-9]\\d{0,15}\\.html$/.test(groupLink.getAttribute('href')) ? name : null;
  })()`))
  if (!name) throw new Error('Mafengwo did not show the selected regional community')
  const endpoint = new URL('ajax.php', rudder)
  endpoint.search = new URLSearchParams({ action: 'change_topic', rid: group, type: '1' }).toString()
  const response = await fetcher(endpoint, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Mafengwo regional community returned HTTP ${response.status}`)
  const payload = record(record(await response.json())?.payload)
  if (payload?.ret !== 1 || typeof payload.html !== 'string') throw new Error('Mafengwo did not return the selected community posts')
  if (payload.html.trim() === '') return []
  const rows = await page.evaluate<unknown>(`(() => {
    const { mobile, name, html, limit } = ${JSON.stringify({ mobile, name, html: payload.html, limit })};
    const doc = new DOMParser().parseFromString('<ul>' + html + '</ul>', 'text/html');
    const items = new Map();
    for (const li of doc.querySelectorAll('body > ul > li')) {
      const link = li.querySelector(':scope > a[href]');
      const id = /^\\/i\\/([1-9]\\d{0,15})\\.html$/.exec(link?.getAttribute('href') ?? '')?.[1];
      const title = link?.textContent?.trim();
      if (!id || !title || items.has(id)) return null;
      items.set(id, { id, title, url: mobile + '/i/' + id + '.html', summary: name });
      if (items.size >= limit) break;
    }
    return items.size ? [...items.values()] : null;
  })()`)
  if (!Array.isArray(rows)) throw new Error('Mafengwo did not identify the selected regional community posts')
  const items: unknown[] = rows
  return items
}

const readGroupPreview: LocalFeedReader = async ({ page, args, fetch }) => {
  const input = text(args.group)
  const regional = new RegExp(`^rudder/(${decimal})$`).exec(input)?.[1]
  const limit = typeof args.limit === 'number' ? args.limit : 15
  if (page && regional) return readRudderPosts(page, fetch, regional, limit)
  const group = digits(input) ?? new RegExp(`^https://www\\.mafengwo\\.cn/g/(${decimal})\\.html$`).exec(input)?.[1]
  if (!page || !group) throw new Error('Mafengwo group previews require a valid group and the platform browser')
  await page.goto(directory)
  const value = await page.evaluate<unknown>(`(() => {
    if (location.href !== ${JSON.stringify(directory)}) return null;
    const body = document.querySelector('#new_article.topic_new');
    return body && [...body.querySelectorAll(':scope > tr')].map(row => ({
      group: row.querySelector('.group_tit a[href]')?.getAttribute('href'),
      url: row.querySelector('.topic_tit h3 a[href]')?.getAttribute('href'),
      title: row.querySelector('.topic_tit h3 a[href]')?.textContent,
      author: row.querySelector('.author a[href] span')?.textContent,
    }));
  })()`)
  if (!Array.isArray(value)) throw new Error('Mafengwo did not show its latest group directory topics')
  const rows = new Map<string, { id: string; title: string; url: string; summary?: string }>()
  for (const item of value) {
    const row = record(item)
    if (row?.group !== `/g/${group}.html`) continue
    const id = new RegExp(`^/g/i/(${decimal})\\.html$`).exec(text(row.url))?.[1]
    const title = text(row.title)
    if (!id || !title) throw new Error('Mafengwo returned an unidentified topic for the selected group')
    const author = text(row.author)
    rows.set(id, { id, title, url: `${desktop}/g/i/${id}.html`, ...(author && { summary: author }) })
    if (rows.size >= limit) break
  }
  if (!rows.size) throw new Error('Mafengwo’s public directory does not show topics for the selected group')
  return [...rows.values()]
}

const readSearch: LocalFeedReader = async ({ page, args }) => {
  const query = text(args.query)
  if (!page || !/^[^\r\n]{1,100}$/.test(query)) throw new Error('Mafengwo search requires a keyword and the platform browser')
  const target = new URL('/search/q.php', desktop)
  target.search = new URLSearchParams({ q: query, t: 'notes' }).toString()
  const limit = typeof args.limit === 'number' ? args.limit : 20
  await page.goto(target.href)
  const result = record(await page.evaluate<unknown>(`(() => {
    if (location.origin === ${JSON.stringify(passport)}) return { signedOut: true };
    if (location.origin + location.pathname !== ${JSON.stringify(desktop + '/search/q.php')}) return null;
    if (document.querySelector('script[src*="/TCaptcha.js"]')) return { challenged: true };
    const query = ${JSON.stringify(query)};
    if (window.Env?.search_keyword !== query || window.Env?.search_type !== 'notes' || window.Env?.search_page !== 1) return null;
    const list = document.querySelector('#_j_search_result_left ._j_search_section[data-category="info"] .att-list > ul');
    return list && { rows: [...list.querySelectorAll(':scope > li')].slice(0, ${limit}).map(card => {
      const link = card.querySelector('.ct-text h3 a[href]');
      return { title: link?.textContent, url: link?.href, summary: card.querySelector('.seg-desc')?.textContent };
    }) };
  })()`))
  if (result?.signedOut === true) throw new FeedAuthRequiredError()
  if (result?.challenged === true) throw new FeedPublicVerificationRequiredError()
  if (!Array.isArray(result?.rows)) throw new Error('Mafengwo did not show the requested travel-note search results')
  const rows = new Map<string, { id: string; title: string; url: string; summary?: string }>()
  for (const value of result.rows) {
    const row = record(value)
    const href = text(row?.url)
    const key = new RegExp(`^https://www\\.mafengwo\\.cn/i/(${decimal})\\.html$`).exec(href)?.[1]
    const title = text(row?.title)
    if (!key || !title) throw new Error('Mafengwo returned an unidentified search result')
    const summary = text(row?.summary)
    rows.set(key, { id: key, title, url: `${mobile}/i/${key}.html`, ...(summary && { summary }) })
  }
  return [...rows.values()]
}

const readNote: LocalFeedReader = async ({ page, args }) => {
  const input = text(args.url)
  const id = new RegExp(`^${noteInput}$`).test(input) && /\/i\/([0-9]+)\.html$/.exec(input)?.[1]
  if (!page || !id) throw new Error('Mafengwo travel notes require a valid note URL and the platform browser')
  const url = `${mobile}/i/${id}.html`
  await page.goto(url, { waitUntil: 'none' })
  const row = await rendered(page, `(() => {
    if (location.origin === ${JSON.stringify(passport)}) return { signedOut: true };
    if (location.href !== ${JSON.stringify(url)}) return null;
    if (document.querySelector('script[src*="/TCaptcha.js"]')) return { challenged: true };
    const note = Object.values(window.__NUXT__?.fetch ?? {}).find(value =>
      String(value?.noteId) === ${JSON.stringify(id)} && String(value?.detail?.id) === ${JSON.stringify(id)});
    const title = document.querySelector('.note-detail-page .note-title')?.textContent?.trim();
    if (!note || note.initError || note.detail.is_hidden !== 0 || !title || title !== note.detail.title) return null;
    const parts = [...document.querySelectorAll('.note-content .note-chapter .chapter-title, .note-content .note-chapter .chapter-desc')];
    const body = parts.map(part => part.innerText.trim()).filter(Boolean).join('\\n\\n');
    const limit = ${bodyLimit};
    return { title, author: note.detail.user?.name, timestamp: note.detail.ctimestamp,
      content: body.slice(0, limit), truncated: body.length > limit || note.detail.is_part === true || note.isTruncate === true };
  })()`)
  if (!row || !text(row.title) || !text(row.content)) throw new Error('Mafengwo did not show the requested travel note')
  const stamp = row.timestamp
  const publishedAt = typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp > 0 && stamp < 1e10
    ? new Date(stamp * 1000).toISOString() : undefined
  const summary = text(row.author)
  return [{ id, title: text(row.title), url, publishedAt, ...(summary && { summary }),
    content: { text: text(row.content), format: 'text', ...(row.truncated === true && { truncated: true }) } }]
}

const following: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: directory, authPage: mafengwoActor,
  args: { limit: 20 }, parameters: [{ name: 'limit' }], read: readFollowing,
}
const groupPreview: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous',
  networkOrigins: [desktop], maxRequests: 2,
  args: { limit: 15 }, parameters: [{ name: 'group', required: true }, { name: 'limit' }],
  input: { kind: 'community', argument: 'group', pattern: groupInput }, read: readGroupPreview,
}
const creator: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: directory, authPage: mafengwoActor,
  args: { limit: previewLimit }, parameters: [{ name: 'author', required: true }, { name: 'limit' }],
  input: { kind: 'account', argument: 'author', pattern: authorInput }, read: readCreator,
}
const noteDetail: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', networkOrigins: [mobile],
  args: {}, parameters: [{ name: 'url', required: true }],
  input: { kind: 'url', argument: 'url', pattern: noteInput }, read: readNote,
}
const search: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous',
  args: { limit: 20 }, parameters: [{ name: 'query', required: true }, { name: 'limit' }],
  input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,100}' }, read: readSearch,
}

/** Public group previews and travel-note search and detail, plus recent notes by selected and followed authors. */
export const mafengwoTravelFeeds = defineFeedSource('马蜂窝', desktop, { F2: following, F3: groupPreview, F5: creator }, {
  loginUrl: `${passport}/`, search: { flow: 'F5', command: search }, detail: { input: 'url', command: noteDetail },
})
