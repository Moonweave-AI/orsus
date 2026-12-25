/**
 * Miniflux against a real local server. Runs only when `MINIFLUX_URL` and `MINIFLUX_TOKEN` are set; the feed
 * subscription, write read-back, multi-page pagination, live-view, and polling test additionally requires `FEED_URL`.
 */

import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { miniflux } from '../../src/apps/miniflux.ts'
import { appContext, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function draftFields(draft: DraftView): readonly string[] {
  switch (draft.kind) {
    case 'entry': return [draft.title, ...present(draft.place), ...present(draft.text), ...(draft.details ?? [])]
    case 'message': return [...draft.to, draft.text]
    case 'mail': return [draft.to, draft.subject, draft.text]
    case 'event': return [draft.title, draft.start, ...present(draft.end), ...present(draft.place)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

function feedUrlVariant(baseFeedUrl: string, tag: string): string {
  const separator = baseFeedUrl.includes('?') ? '&' : '?'
  return `${baseFeedUrl}${separator}orsus_real=${encodeURIComponent(tag)}`
}

const CategoryRow = z.object({
  id: z.number().int(),
  title: z.string(),
})

const FeedRow = z.object({
  id: z.number().int(),
  title: z.string(),
  feedUrl: z.string(),
  category: z.string(),
  siteUrl: z.string().optional(),
  categoryId: z.number().int().optional(),
  checkedAt: z.string().optional(),
  errors: z.number().optional(),
})

const EntryRow = z.object({
  id: z.number().int(),
  feedId: z.number().int(),
  feed: z.string(),
  title: z.string(),
  url: z.string(),
  author: z.string(),
  published: z.string(),
  status: z.string(),
  starred: z.boolean(),
  readingTime: z.number().optional(),
  tags: z.array(z.string()).optional(),
  content: z.string().optional(),
})

const CreatedFeedData = z.object({
  feedId: z.number().int().positive(),
  feedUrl: z.string(),
})

const CreatedCategory = z.object({
  id: z.number().int().positive(),
  title: z.string(),
})

/** Direct test-setup call for temporary category creation and cleanup on the local Miniflux server. */
async function setupApi(method: string, path: string, body?: object): Promise<unknown> {
  const base = env('MINIFLUX_URL').replace(/\/+$/u, '')
  const response = await fetch(`${base}/${path}`, {
    method,
    headers: {
      'x-auth-token': env('MINIFLUX_TOKEN'),
      accept: 'application/json',
      ...body === undefined ? {} : { 'content-type': 'application/json' },
    },
    ...body === undefined ? {} : { body: JSON.stringify(body) },
    signal: AbortSignal.timeout(15_000),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`Miniflux setup ${method} ${path} failed with ${response.status}: ${text.slice(0, 200)}`)
  return text === '' ? null : JSON.parse(text)
}

describe.skipIf(env('MINIFLUX_URL') === '' || env('MINIFLUX_TOKEN') === '')('a real Miniflux server', () => {
  const baseUrl = (): string => env('MINIFLUX_URL').replace(/\/+$/u, '')

  const context = (overrides?: { readonly token?: string; readonly maxItems?: number }) =>
    appContext(miniflux, {
      baseUrl: baseUrl(),
      values: { token: overrides?.token ?? env('MINIFLUX_TOKEN') },
      maxItems: overrides?.maxItems ?? 50,
    })

  const basicContext = (user: string, password: string) =>
    appContext(miniflux, {
      baseUrl: baseUrl(),
      method: 'password',
      values: { user, password },
    })

  it('checks sign-in acceptance and refusal, read baselines, error handling, and empty polling', async () => {
    // Sign-in accepted (returns account and version) and refused (bad token, empty token, bad Basic Auth).
    const checked = await miniflux.check(context())
    expect(checked.account).not.toBe('')
    expect(checked.version).toMatch(/^\d+\.\d+\.\d+/u)

    await expect(miniflux.check(context({ token: '0'.repeat(44) })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
    await expect(miniflux.check(context({ token: '' })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
    await expect(miniflux.check(basicContext('no-such-user', 'wrong-password')))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })

    // Baseline read operations.
    const categories = await run(miniflux, 'categories.list', {}, context())
    expect(categories.more).toBe(false)
    const categoryRows = z.array(CategoryRow).parse(categories.data)
    expect(categoryRows.length).toBeGreaterThanOrEqual(1)

    const feeds = await run(miniflux, 'feeds.list', {}, context())
    expect(feeds.more).toBe(false)
    expect(z.array(FeedRow).parse(feeds.data)).toBeInstanceOf(Array)

    const entries = await run(miniflux, 'entries.list', {}, context())
    expect(entries.more).toBe(false)
    expect(z.array(EntryRow).parse(entries.data)).toBeInstanceOf(Array)

    // Invalid status rejected before hitting the server (real Miniflux 2.3.7 rejects status=removed with 400).
    await expect(run(miniflux, 'entries.list', { status: 'removed' }, context())).rejects.toThrow()

    // Missing resources: 404 not-found on direct resource paths, 400 rejected on unknown filter IDs.
    await expect(run(miniflux, 'entries.read', { entryId: 999_999 }, context()))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(miniflux, 'entries.toggle-bookmark', { entryId: 999_999 }, context()))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(miniflux, 'feeds.refresh', { feedId: 999_999 }, context()))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(miniflux, 'feeds.delete', { feedId: 999_999 }, context()))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(miniflux, 'entries.list', { feedId: 999_999 }, context()))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(miniflux, 'entries.list', { categoryId: 999_999 }, context()))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })

    // Automation polling: first poll returns empty with a numeric cursor; follow-up poll with no new arrivals stays empty.
    const firstPoll = await miniflux.events?.poll?.(context(), undefined)
    expect(firstPoll?.events).toEqual([])
    expect(firstPoll?.cursor).toMatch(/^\d+$/u)
    const quietPoll = await miniflux.events?.poll?.(context(), firstPoll?.cursor)
    expect(quietPoll).toEqual({ events: [], cursor: firstPoll?.cursor })
  })

  it.skipIf(env('FEED_URL') === '')('covers every read and write with read-back, multi-page pagination, presentation, and polling', async () => {
    const baseFeedUrl = env('FEED_URL')
    const stamp = String(Date.now())
    const tempCategoryTitle = `OrsusCheck-${stamp}`
    const createdFeedIds: number[] = []
    let tempCategoryId: number | undefined

    try {
      // Establish baseline poll cursor before adding feeds.
      const startPoll = await miniflux.events?.poll?.(context(), undefined)
      expect(startPoll?.events).toEqual([])
      expect(startPoll?.cursor).toMatch(/^\d+$/u)

      // Create a second category so categories.list slicing, categoryId assignment, and category filtering are verified.
      const tempCategory = CreatedCategory.parse(await setupApi('POST', 'v1/categories', { title: tempCategoryTitle }))
      tempCategoryId = tempCategory.id

      const allCategories = await run(miniflux, 'categories.list', {}, context())
      const categoryRows = z.array(CategoryRow).parse(allCategories.data)
      expect(allCategories.more).toBe(false)
      expect(categoryRows).toEqual(expect.arrayContaining([expect.objectContaining({ id: tempCategoryId, title: tempCategoryTitle })]))
      const defaultCategoryId = categoryRows.find(row => row.id !== tempCategoryId)?.id
      expect(defaultCategoryId).toBeDefined()

      const limitedCategories = await run(miniflux, 'categories.list', {}, context({ maxItems: 1 }))
      expect(limitedCategories.more).toBe(true)
      expect(z.array(CategoryRow).parse(limitedCategories.data)).toHaveLength(1)

      // feeds.create without categoryId + read-back via feeds.list + duplicate rejection.
      const created1 = await run(miniflux, 'feeds.create', { feedUrl: baseFeedUrl }, context())
      expect(created1.preview).toBe(`Subscribe to Miniflux feed: ${baseFeedUrl}`)
      const feed1 = CreatedFeedData.parse(created1.data)
      expect(feed1.feedUrl).toBe(baseFeedUrl)
      createdFeedIds.push(feed1.feedId)

      await expect(run(miniflux, 'feeds.create', { feedUrl: baseFeedUrl }, context()))
        .rejects.toMatchObject({ problem: 'rejected', status: 400 })
      await expect(run(miniflux, 'feeds.create', { feedUrl: feedUrlVariant(baseFeedUrl, `${stamp}-badcat`), categoryId: 999_999 }, context()))
        .rejects.toMatchObject({ problem: 'rejected', status: 400 })

      const feedsAfter1 = await run(miniflux, 'feeds.list', {}, context())
      const feedRowsAfter1 = z.array(FeedRow).parse(feedsAfter1.data)
      const feed1Row = feedRowsAfter1.find(row => row.id === feed1.feedId)
      expect(feed1Row).toBeDefined()
      if (feed1Row === undefined) return
      expect(feed1Row.feedUrl).toBe(baseFeedUrl)
      expect(feed1Row.title).not.toBe('')
      expect(feed1Row.category).not.toBe('')
      expect(feed1Row.errors).toBe(0)

      // Automation polling after Feed 1 arrives: returns only new entries in ascending id order, then nothing.
      const pollAfterFeed1 = await miniflux.events?.poll?.(context(), startPoll?.cursor)
      const feed1Events = pollAfterFeed1?.events ?? []
      expect(feed1Events.length).toBeGreaterThan(0)
      const startId = Number(startPoll?.cursor ?? '0')
      for (let index = 0; index < feed1Events.length; index++) {
        const event = feed1Events[index]
        if (event === undefined) continue
        const entryId = Number(event.data['id'])
        expect(event.trigger).toBe('entry.created')
        expect(event.id).toBe(`entry.created/${entryId}`)
        expect(event.subject).toBe(feed1Row.title)
        expect(event.data['feedId']).toBe(feed1.feedId)
        expect(Number.isFinite(event.at)).toBe(true)
        expect(entryId).toBeGreaterThan(startId)
        if (index > 0) {
          const previousId = Number(feed1Events[index - 1]?.data['id'])
          expect(entryId).toBeGreaterThan(previousId)
        }
      }
      expect(pollAfterFeed1?.cursor).toBe(String(feed1Events.at(-1)?.data['id']))
      const quietAfterFeed1 = await miniflux.events?.poll?.(context(), pollAfterFeed1?.cursor)
      expect(quietAfterFeed1).toEqual({ events: [], cursor: pollAfterFeed1?.cursor })

      // entries.list filters: feedId, categoryId, status, search, order, direction.
      const feed1EntriesRes = await run(miniflux, 'entries.list', { feedId: feed1.feedId, order: 'id', direction: 'asc' }, context())
      const feed1Entries = z.array(EntryRow).parse(feed1EntriesRes.data)
      expect(feed1Entries.length).toBeGreaterThanOrEqual(2)
      expect(feed1Entries.every(item => item.feedId === feed1.feedId)).toBe(true)
      expect(feed1Entries.map(item => item.id)).toEqual([...feed1Entries.map(item => item.id)].sort((left, right) => left - right))

      const feed1Desc = z.array(EntryRow).parse((await run(miniflux, 'entries.list', { feedId: feed1.feedId, order: 'id', direction: 'desc' }, context())).data)
      expect(feed1Desc.map(item => item.id)).toEqual([...feed1Entries.map(item => item.id)].reverse())

      const byCreated = await run(miniflux, 'entries.list', { feedId: feed1.feedId, order: 'created_at', direction: 'desc' }, context())
      expect(z.array(EntryRow).parse(byCreated.data).length).toBe(feed1Entries.length)

      const byPublished = await run(miniflux, 'entries.list', { feedId: feed1.feedId, order: 'published_at', direction: 'desc' }, context())
      expect(z.array(EntryRow).parse(byPublished.data).length).toBe(feed1Entries.length)

      if (defaultCategoryId !== undefined) {
        const defaultCatEntries = await run(miniflux, 'entries.list', { categoryId: defaultCategoryId }, context())
        expect(z.array(EntryRow).parse(defaultCatEntries.data).some(item => item.feedId === feed1.feedId)).toBe(true)
      }
      const emptyCatEntries = await run(miniflux, 'entries.list', { categoryId: tempCategoryId }, context())
      expect(emptyCatEntries).toEqual({ more: false, data: [] })

      const firstEntry = feed1Entries[0]
      const secondEntry = feed1Entries[1]
      if (firstEntry === undefined || secondEntry === undefined) return

      // Search using an alphanumeric word from the first entry title and a non-matching term.
      const searchWord = firstEntry.title.replace(/<[^>]+>/gu, ' ').split(/\s+/u).find(word => /^[A-Za-z]{4,}$/u.test(word))
      expect(searchWord).toBeDefined()
      if (searchWord !== undefined) {
        const matched = await run(miniflux, 'entries.list', { feedId: feed1.feedId, search: searchWord }, context())
        expect(z.array(EntryRow).parse(matched.data).length).toBeGreaterThan(0)
      }
      const unmatched = await run(miniflux, 'entries.list', { feedId: feed1.feedId, search: `nomatch${stamp}` }, context())
      expect(unmatched).toEqual({ more: false, data: [] })

      // entries.read returns metadata and content.
      const readEntry = await run(miniflux, 'entries.read', { entryId: firstEntry.id }, context())
      expect(readEntry.url).toBe(firstEntry.url)
      const readEntryRow = EntryRow.parse(readEntry.data)
      expect(readEntryRow).toMatchObject({
        id: firstEntry.id,
        feedId: feed1.feedId,
        feed: feed1Row.title,
        title: firstEntry.title,
        url: firstEntry.url,
        status: 'unread',
        starred: false,
      })
      expect(typeof readEntryRow.content).toBe('string')

      // entries.set-status: mark two entries read, read back, restore one (singular preview), then restore the second.
      const markRead = await run(miniflux, 'entries.set-status', { entryIds: [firstEntry.id, secondEntry.id], status: 'read' }, context())
      expect(markRead.preview).toBe(`Mark 2 Miniflux entries as read: ${firstEntry.id}, ${secondEntry.id}`)
      expect(markRead.data).toEqual({ entryIds: [firstEntry.id, secondEntry.id], status: 'read', updated: true })

      await expect(run(miniflux, 'entries.read', { entryId: firstEntry.id }, context())).resolves.toMatchObject({ data: { status: 'read' } })
      await expect(run(miniflux, 'entries.read', { entryId: secondEntry.id }, context())).resolves.toMatchObject({ data: { status: 'read' } })
      const readFiltered = z.array(EntryRow).parse((await run(miniflux, 'entries.list', { feedId: feed1.feedId, status: 'read' }, context())).data)
      expect(readFiltered.map(item => item.id)).toEqual(expect.arrayContaining([firstEntry.id, secondEntry.id]))
      const unreadFiltered = z.array(EntryRow).parse((await run(miniflux, 'entries.list', { feedId: feed1.feedId, status: 'unread' }, context())).data)
      expect(unreadFiltered.map(item => item.id)).not.toContain(firstEntry.id)
      expect(unreadFiltered.map(item => item.id)).not.toContain(secondEntry.id)

      const markUnreadOne = await run(miniflux, 'entries.set-status', { entryIds: [firstEntry.id], status: 'unread' }, context())
      expect(markUnreadOne.preview).toBe(`Mark 1 Miniflux entry as unread: ${firstEntry.id}`)
      await expect(run(miniflux, 'entries.read', { entryId: firstEntry.id }, context())).resolves.toMatchObject({ data: { status: 'unread' } })
      await run(miniflux, 'entries.set-status', { entryIds: [secondEntry.id], status: 'unread' }, context())

      // entries.toggle-bookmark: star firstEntry and read back via entries.read and entries.list (starred true & false).
      const starOn = await run(miniflux, 'entries.toggle-bookmark', { entryId: firstEntry.id }, context())
      expect(starOn.preview).toBe(`Toggle bookmark on Miniflux entry ${firstEntry.id}`)
      expect(starOn.data).toEqual({ entryId: firstEntry.id, toggled: true })

      await expect(run(miniflux, 'entries.read', { entryId: firstEntry.id }, context())).resolves.toMatchObject({ data: { starred: true } })
      const starredOnly = z.array(EntryRow).parse((await run(miniflux, 'entries.list', { feedId: feed1.feedId, starred: true }, context())).data)
      expect(starredOnly.map(item => item.id)).toEqual([firstEntry.id])
      const unstarredOnly = z.array(EntryRow).parse((await run(miniflux, 'entries.list', { feedId: feed1.feedId, starred: false }, context())).data)
      expect(unstarredOnly.map(item => item.id)).not.toContain(firstEntry.id)
      expect(unstarredOnly.length).toBe(feed1Entries.length - 1)

      // Presentation: all live views (unread, starred, feeds), every result form, drafts, and scope list.
      const presentation = miniflux.presentation
      expect(presentation).toBeDefined()
      if (presentation !== undefined) {
        for (const view of presentation.views) {
          const out = await run(miniflux, view.operation, view.input, context())
          expect(Array.isArray(out.data) && out.data.length > 0, `view ${view.id} returned no rows`).toBe(true)
          const form = presentation.results[view.operation]
          expect(form, `missing result form for ${view.operation}`).toBeDefined()
          if (form !== undefined) {
            const row = (out.data as readonly unknown[])[0]
            for (const field of resultFields(form)) {
              expect(readField(row, field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
            }
          }
        }

        const readSamples: Readonly<Record<string, unknown>> = {
          'feeds.list': feedsAfter1.data,
          'categories.list': allCategories.data,
          'entries.list': feed1EntriesRes.data,
          'entries.read': readEntry.data,
        }
        for (const [opId, form] of Object.entries(presentation.results)) {
          const sample = readSamples[opId]
          const row: unknown = Array.isArray(sample) ? (sample as readonly unknown[])[0] : sample
          for (const field of resultFields(form)) {
            expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
          }
        }

        for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
          const op = miniflux.operations.find(item => item.id === opId)
          expect(op, `missing draft operation ${opId}`).toBeDefined()
          if (op === undefined) continue
          const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
          for (const field of draftFields(draft)) {
            expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
          }
        }

        const { scope } = presentation
        expect(scope).toBeDefined()
        if (scope !== undefined) {
          const choices = await run(miniflux, scope.operation, scope.input, context())
          expect(Array.isArray(choices.data) && choices.data.length > 0).toBe(true)
          const rows = choices.data as readonly unknown[]
          for (const row of rows) {
            expect(readField(row, scope.value)).toBeDefined()
            if (scope.label !== undefined) expect(readField(row, scope.label)).toBeDefined()
          }
          expect(rows.map(row => readField(row, scope.value))).toContain(feed1.feedId)
        }
      }

      // Toggle bookmark back off and confirm read-back.
      await run(miniflux, 'entries.toggle-bookmark', { entryId: firstEntry.id }, context())
      await expect(run(miniflux, 'entries.read', { entryId: firstEntry.id }, context())).resolves.toMatchObject({ data: { starred: false } })

      // feeds.refresh: verify preview and checkedAt advances on read-back.
      const beforeCheckedAt = feed1Row.checkedAt
      await sleep(50)
      const refreshed = await run(miniflux, 'feeds.refresh', { feedId: feed1.feedId }, context())
      expect(refreshed.preview).toBe(`Refresh Miniflux feed ${feed1.feedId}`)
      expect(refreshed.data).toEqual({ feedId: feed1.feedId, refreshed: true })
      const afterRefreshRow = z.array(FeedRow).parse((await run(miniflux, 'feeds.list', {}, context())).data).find(row => row.id === feed1.feedId)
      expect(afterRefreshRow?.checkedAt).toBeDefined()
      expect(afterRefreshRow?.checkedAt).not.toBe(beforeCheckedAt)

      // Subscribe Feed 2 in tempCategoryId: verify preview with Category, read-back, feeds.list slicing, and polling.
      const feed2Url = feedUrlVariant(baseFeedUrl, `${stamp}-2`)
      const created2 = await run(miniflux, 'feeds.create', { feedUrl: feed2Url, categoryId: tempCategoryId }, context())
      expect(created2.preview).toBe(`Subscribe to Miniflux feed: ${feed2Url}\nCategory: ${tempCategoryId}`)
      const feed2 = CreatedFeedData.parse(created2.data)
      createdFeedIds.push(feed2.feedId)

      const feedsAfter2 = z.array(FeedRow).parse((await run(miniflux, 'feeds.list', {}, context())).data)
      expect(feedsAfter2).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: feed2.feedId, feedUrl: feed2Url, categoryId: tempCategoryId, category: tempCategoryTitle }),
      ]))
      const feedsLimited = await run(miniflux, 'feeds.list', {}, context({ maxItems: 1 }))
      expect(feedsLimited.more).toBe(true)
      expect(z.array(FeedRow).parse(feedsLimited.data)).toHaveLength(1)

      const tempCatEntries = z.array(EntryRow).parse((await run(miniflux, 'entries.list', { categoryId: tempCategoryId }, context())).data)
      expect(tempCatEntries.length).toBeGreaterThan(0)
      expect(tempCatEntries.every(item => item.feedId === feed2.feedId)).toBe(true)

      // Polling from non-zero cursor returns ONLY Feed 2's entries, then nothing.
      const pollAfterFeed2 = await miniflux.events?.poll?.(context(), pollAfterFeed1?.cursor)
      const feed2Events = pollAfterFeed2?.events ?? []
      expect(feed2Events.length).toBe(tempCatEntries.length)
      expect(feed2Events.every(event => event.data['feedId'] === feed2.feedId)).toBe(true)
      expect(feed2Events.every(event => Number(event.data['id']) > Number(pollAfterFeed1?.cursor))).toBe(true)
      const quietAfterFeed2 = await miniflux.events?.poll?.(context(), pollAfterFeed2?.cursor)
      expect(quietAfterFeed2).toEqual({ events: [], cursor: pollAfterFeed2?.cursor })

      // Multi-page pagination (> 100 entries across two offset pages of perPage=100).
      let totalCount = feed1Entries.length + tempCatEntries.length
      for (let variant = 3; totalCount <= 105 && variant <= 8; variant++) {
        const nextUrl = feedUrlVariant(baseFeedUrl, `${stamp}-${variant}`)
        const added = CreatedFeedData.parse((await run(miniflux, 'feeds.create', { feedUrl: nextUrl }, context())).data)
        createdFeedIds.push(added.feedId)
        const addedEntries = z.array(EntryRow).parse((await run(miniflux, 'entries.list', { feedId: added.feedId }, context())).data)
        totalCount += addedEntries.length
      }
      expect(totalCount).toBeGreaterThan(105)

      const paged = await run(miniflux, 'entries.list', {}, context({ maxItems: 105 }))
      const pagedRows = z.array(EntryRow).parse(paged.data)
      expect(pagedRows).toHaveLength(105)
      expect(paged.more).toBe(true)
      expect(new Set(pagedRows.map(row => row.id)).size).toBe(105)

      const allPaged = await run(miniflux, 'entries.list', {}, context({ maxItems: totalCount + 50 }))
      const allPagedRows = z.array(EntryRow).parse(allPaged.data)
      expect(allPagedRows.length).toBeGreaterThanOrEqual(totalCount)
      expect(allPaged.more).toBe(false)
      expect(new Set(allPagedRows.map(row => row.id)).size).toBe(allPagedRows.length)

      // feeds.delete: verify preview, read-back from feeds.list, 404 on deleted entry, and 404 on repeat delete.
      const deleted1 = await run(miniflux, 'feeds.delete', { feedId: feed1.feedId }, context())
      expect(deleted1.preview).toBe(`Delete Miniflux feed ${feed1.feedId}`)
      expect(deleted1.data).toEqual({ feedId: feed1.feedId, deleted: true })
      const deletedIdx = createdFeedIds.indexOf(feed1.feedId)
      if (deletedIdx >= 0) createdFeedIds.splice(deletedIdx, 1)

      const feedsAfterDelete = z.array(FeedRow).parse((await run(miniflux, 'feeds.list', {}, context())).data)
      expect(feedsAfterDelete.some(row => row.id === feed1.feedId)).toBe(false)
      await expect(run(miniflux, 'entries.read', { entryId: firstEntry.id }, context()))
        .rejects.toMatchObject({ problem: 'not-found', status: 404 })
      await expect(run(miniflux, 'feeds.delete', { feedId: feed1.feedId }, context()))
        .rejects.toMatchObject({ problem: 'not-found', status: 404 })
    } finally {
      for (const feedId of [...createdFeedIds]) {
        try {
          await run(miniflux, 'feeds.delete', { feedId }, context())
        } catch (cleanupError: unknown) {
          // Best-effort cleanup of test feeds when an earlier assertion failed.
          void cleanupError
        }
      }
      if (tempCategoryId !== undefined) {
        try {
          await setupApi('DELETE', `v1/categories/${tempCategoryId}`)
        } catch (cleanupError: unknown) {
          // Best-effort cleanup of the temporary category.
          void cleanupError
        }
      }
    }
  })
})
