/**
 * FreshRSS against a real local server. Runs only when `FRESHRSS_URL`, `FRESHRSS_USER`, and `FRESHRSS_PASSWORD` are
 * set; the feed subscription lifecycle test additionally requires `FEED_URL` to be readable by the server.
 */

import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { freshrss } from '../../src/apps/freshrss.ts'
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

/** Remove a FreshRSS label created during testing (FreshRSS creates labels in `subscription/edit` before fetching a feed). */
async function deleteCategory(baseUrl: string, user: string, apiPassword: string, label: string): Promise<void> {
  const loginRes = await fetch(`${baseUrl}/api/greader.php/accounts/ClientLogin`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/plain' },
    body: new URLSearchParams({ Email: user, Passwd: apiPassword }).toString(),
    signal: AbortSignal.timeout(10_000),
  })
  if (!loginRes.ok) return
  const authLine = (await loginRes.text()).split(/\r?\n/u).find(line => line.startsWith('Auth='))
  const auth = authLine === undefined ? '' : authLine.slice('Auth='.length).trim()
  if (auth === '') return
  const headers = { authorization: `GoogleLogin auth=${auth}`, accept: 'text/plain' }
  const tokenRes = await fetch(`${baseUrl}/api/greader.php/reader/api/0/token`, { headers, signal: AbortSignal.timeout(10_000) })
  if (!tokenRes.ok) return
  const token = (await tokenRes.text()).trim()
  if (token === '') return
  await fetch(`${baseUrl}/api/greader.php/reader/api/0/disable-tag`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ T: token, s: `user/-/label/${label}` }).toString(),
    signal: AbortSignal.timeout(10_000),
  })
}

const SubscriptionRow = z.object({
  id: z.string(),
  title: z.string(),
  feedUrl: z.string().optional(),
  siteUrl: z.string().optional(),
  categories: z.array(z.string()),
})

const UnreadRow = z.object({
  id: z.string(),
  count: z.number(),
})

const EntryRow = z.object({
  id: z.string(),
  title: z.string(),
  author: z.string(),
  published: z.string(),
  url: z.string(),
  feedId: z.string(),
  feedTitle: z.string(),
  read: z.boolean(),
  starred: z.boolean(),
  summary: z.string(),
})

describe.skipIf(
  env('FRESHRSS_URL') === '' || env('FRESHRSS_USER') === '' || env('FRESHRSS_PASSWORD') === '',
)('a real FreshRSS server', () => {
  const baseUrl = (): string => env('FRESHRSS_URL').replace(/\/+$/u, '')
  const user = (): string => env('FRESHRSS_USER')
  const password = (): string => env('FRESHRSS_PASSWORD')

  const context = (
    overrides?: {
      readonly user?: string
      readonly apiPassword?: string
      readonly maxItems?: number
      readonly baseUrl?: string
    },
  ) => appContext(freshrss, {
    baseUrl: overrides?.baseUrl ?? baseUrl(),
    values: { user: overrides?.user ?? user(), apiPassword: overrides?.apiPassword ?? password() },
    maxItems: overrides?.maxItems ?? 50,
  })

  it('verifies sign-in, reads, state and mark-read writes, error paths, presentation, and polling', async () => {
    // Sign-in accepted and refused (wrong password, unknown user, empty credentials).
    const checked = await freshrss.check(context())
    expect(checked).toEqual({ account: user() })

    await expect(freshrss.check(context({ apiPassword: 'wrong-api-password' })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
    await expect(freshrss.check(context({ user: 'no-such-freshrss-user', apiPassword: 'wrong-api-password' })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
    await expect(freshrss.check(context({ user: '', apiPassword: '' })))
      .rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })

    // subscriptions.list
    const subs = await run(freshrss, 'subscriptions.list', {}, context())
    expect(subs.more).toBe(false)
    expect(z.array(SubscriptionRow).parse(subs.data)).toBeInstanceOf(Array)

    // unread.counts: FreshRSS returns Uncategorized and reading-list even on an empty account, enabling maxItems slicing.
    const countsFull = await run(freshrss, 'unread.counts', {}, context())
    expect(countsFull.more).toBe(false)
    const countRows = z.array(UnreadRow).parse(countsFull.data)
    expect(countRows.length).toBeGreaterThanOrEqual(2)
    expect(countRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'user/-/state/com.google/reading-list' }),
      expect.objectContaining({ id: 'user/-/label/Uncategorized' }),
    ]))

    const countsLimited = await run(freshrss, 'unread.counts', {}, context({ maxItems: 1 }))
    expect(countsLimited.more).toBe(true)
    expect(z.array(UnreadRow).parse(countsLimited.data)).toHaveLength(1)

    // entries.list across reading-list, unreadOnly, since, starred, default and Unicode labels, missing feed, and invalid streams.
    const readingList = await run(freshrss, 'entries.list', {}, context())
    expect(readingList.more).toBe(false)
    expect(z.array(EntryRow).parse(readingList.data)).toBeInstanceOf(Array)

    const unreadList = await run(freshrss, 'entries.list', { unreadOnly: true }, context())
    expect(unreadList.more).toBe(false)
    expect(z.array(EntryRow).parse(unreadList.data)).toBeInstanceOf(Array)

    const sinceList = await run(freshrss, 'entries.list', { since: '2026-01-01T00:00:00Z' }, context())
    expect(sinceList.more).toBe(false)
    expect(z.array(EntryRow).parse(sinceList.data)).toBeInstanceOf(Array)

    const starredList = await run(freshrss, 'entries.list', { stream: 'user/-/state/com.google/starred' }, context())
    expect(starredList.more).toBe(false)
    expect(z.array(EntryRow).parse(starredList.data)).toBeInstanceOf(Array)

    const uncategorizedList = await run(freshrss, 'entries.list', { stream: 'user/-/label/Uncategorized' }, context())
    expect(uncategorizedList.more).toBe(false)
    expect(z.array(EntryRow).parse(uncategorizedList.data)).toBeInstanceOf(Array)

    const unicodeLabelList = await run(freshrss, 'entries.list', { stream: 'user/-/label/中文分类' }, context())
    expect(unicodeLabelList.more).toBe(false)
    expect(z.array(EntryRow).parse(unicodeLabelList.data)).toEqual([])

    // Real FreshRSS returns 200 with empty items for an unknown numeric feed id, and 400 Bad Request for invalid stream prefixes.
    const missingFeedEntries = await run(freshrss, 'entries.list', { stream: 'feed/999999' }, context())
    expect(missingFeedEntries).toEqual({ more: false, data: [] })

    await expect(run(freshrss, 'entries.list', { stream: 'invalid/999' }, context()))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(freshrss, 'entries.list', { stream: 'user/-/state/unknown' }, context()))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })

    // entries.set-state: all 4 actions succeed with exact previews against /reader/api/0/edit-tag.
    const syntheticId = 'tag:google.com,2005:reader/item/0000000000000001'
    const stateExpectations = [
      ['read', `Mark article as read: ${syntheticId}`],
      ['unread', `Mark article as unread: ${syntheticId}`],
      ['star', `Star article: ${syntheticId}`],
      ['unstar', `Remove star from article: ${syntheticId}`],
    ] as const
    for (const [action, expectedPreview] of stateExpectations) {
      const result = await run(freshrss, 'entries.set-state', { itemId: syntheticId, action }, context())
      expect(result.preview).toBe(expectedPreview)
      expect(result.data).toEqual({ itemId: syntheticId, action, updated: true })
    }

    // stream.mark-read: default reading-list, with nanosecond `before` cutoff, and with Uncategorized label.
    const markAll = await run(freshrss, 'stream.mark-read', {}, context())
    expect(markAll.preview).toBe('Mark all articles as read in user/-/state/com.google/reading-list')
    expect(markAll.data).toEqual({ stream: 'user/-/state/com.google/reading-list', markedRead: true })

    const markBefore = await run(
      freshrss,
      'stream.mark-read',
      { stream: 'user/-/state/com.google/reading-list', before: '2026-12-24T10:00:00Z' },
      context(),
    )
    expect(markBefore.preview).toBe('Mark articles up to 2026-12-24T10:00:00Z as read in user/-/state/com.google/reading-list')
    expect(markBefore.data).toEqual({ stream: 'user/-/state/com.google/reading-list', markedRead: true })

    const markLabel = await run(freshrss, 'stream.mark-read', { stream: 'user/-/label/Uncategorized' }, context())
    expect(markLabel.preview).toBe('Mark all articles as read in user/-/label/Uncategorized')
    expect(markLabel.data).toEqual({ stream: 'user/-/label/Uncategorized', markedRead: true })

    await expect(run(freshrss, 'stream.mark-read', { stream: 'user/-/label/DoesNotExist999' }, context()))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(freshrss, 'stream.mark-read', { stream: 'invalid/999' }, context()))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })

    // subscriptions.remove on a missing feed is rejected with HTTP 400 Bad Request by real FreshRSS.
    await expect(run(freshrss, 'subscriptions.remove', { streamId: 'feed/999999' }, context()))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })

    // Not found: unknown server subpath returns HTTP 404 mapped to problem: 'not-found'.
    const missingContext = context({ baseUrl: `${baseUrl()}/does-not-exist-404` })
    await expect(freshrss.check(missingContext)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(freshrss, 'subscriptions.list', {}, missingContext)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(freshrss, 'unread.counts', {}, missingContext)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(freshrss, 'entries.list', {}, missingContext)).rejects.toMatchObject({ problem: 'not-found', status: 404 })

    // Presentation: live views run cleanly, unread.counts rows carry all declared fields, scope is omitted, draft matches schema.
    const presentation = freshrss.presentation
    expect(presentation).toBeDefined()
    if (presentation !== undefined) {
      expect(presentation.scope).toBeUndefined()
      for (const view of presentation.views) {
        const out = await run(freshrss, view.operation, view.input, context())
        const form = presentation.results[view.operation]
        expect(form, `missing result form for ${view.operation}`).toBeDefined()
        expect(Array.isArray(out.data)).toBe(true)
        if (form !== undefined && Array.isArray(out.data) && out.data.length > 0) {
          for (const field of resultFields(form)) {
            expect(readField(out.data[0], field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
          }
        }
      }

      const unreadForm = presentation.results['unread.counts']
      expect(unreadForm).toBeDefined()
      if (unreadForm !== undefined) {
        for (const field of resultFields(unreadForm)) {
          expect(readField(countRows[0], field), `unread.counts missing ${field}`).toBeDefined()
        }
      }

      for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
        const op = freshrss.operations.find(item => item.id === opId)
        expect(op, `missing draft operation ${opId}`).toBeDefined()
        if (op === undefined) continue
        const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
        for (const field of draftFields(draft)) {
          expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
        }
      }
    }

    // Automation polling: first poll returns empty with an ISO cursor; follow-up poll with no new arrivals stays empty.
    const firstPoll = await freshrss.events?.poll?.(context(), undefined)
    expect(firstPoll?.events).toEqual([])
    expect(firstPoll?.cursor).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u)
    const quietPoll = await freshrss.events?.poll?.(context(), firstPoll?.cursor)
    expect(quietPoll).toEqual({ events: [], cursor: firstPoll?.cursor })
  })

  it.skipIf(env('FEED_URL') === '')('subscribes to FEED_URL, reads back items, toggles state, polls new articles, and unsubscribes', async () => {
    const feedUrl = env('FEED_URL')
    const stamp = Date.now()
    const feedTitle = `Orsus Feed ${stamp}`
    const category = `OrsusCheck${stamp}`
    let feedId: string | undefined

    const start = await freshrss.events?.poll?.(context(), undefined)
    expect(start?.events).toEqual([])
    expect(start?.cursor).toMatch(/^\d{4}-\d{2}-\d{2}T/u)
    await sleep(1_100)

    try {
      const added = await run(freshrss, 'subscriptions.add', { feedUrl, title: feedTitle, category }, context())
      expect(added.preview).toBe(`Subscribe to feed: ${feedUrl}\nTitle: ${feedTitle}\nCategory: ${category}`)
      expect(added.data).toEqual({ feedUrl, subscribed: true })

      const subs = await run(freshrss, 'subscriptions.list', {}, context())
      const subRows = z.array(SubscriptionRow).parse(subs.data)
      const sub = subRows.find(row => row.feedUrl === feedUrl || row.title === feedTitle)
      expect(sub, 'subscribed feed missing from subscriptions.list').toBeDefined()
      if (sub === undefined) return
      feedId = sub.id
      expect(sub.id).toMatch(/^feed\/\d+$/u)
      expect(sub.categories).toContain(category)

      const feedEntries = await run(freshrss, 'entries.list', { stream: feedId }, context())
      const items = z.array(EntryRow).parse(feedEntries.data)
      expect(items.length, 'subscribed feed produced no articles').toBeGreaterThan(0)
      const firstItem = items[0]
      if (firstItem === undefined) return
      expect(firstItem.feedId).toBe(feedId)
      expect(firstItem.read).toBe(false)
      expect(firstItem.starred).toBe(false)

      const categoryEntries = await run(freshrss, 'entries.list', { stream: `user/-/label/${category}` }, context())
      expect(z.array(EntryRow).parse(categoryEntries.data)).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: firstItem.id })]),
      )

      const counts = await run(freshrss, 'unread.counts', {}, context())
      expect(z.array(UnreadRow).parse(counts.data)).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: feedId, count: items.length })]),
      )

      if (items.length >= 2) {
        const limited = await run(freshrss, 'entries.list', { stream: feedId }, context({ maxItems: 1 }))
        expect(limited.more).toBe(true)
        expect(z.array(EntryRow).parse(limited.data)).toHaveLength(1)
      }

      // Star and verify read-back plus non-empty live views across unread, starred, and feeds.
      const starred = await run(freshrss, 'entries.set-state', { itemId: firstItem.id, action: 'star' }, context())
      expect(starred.preview).toBe(`Star article: ${firstItem.id}`)
      expect(starred.data).toEqual({ itemId: firstItem.id, action: 'star', updated: true })

      const starredEntries = await run(freshrss, 'entries.list', { stream: 'user/-/state/com.google/starred' }, context())
      expect(z.array(EntryRow).parse(starredEntries.data)).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: firstItem.id, starred: true })]),
      )

      const presentation = freshrss.presentation
      if (presentation !== undefined) {
        for (const view of presentation.views) {
          const out = await run(freshrss, view.operation, view.input, context())
          const form = presentation.results[view.operation]
          expect(form, `missing result form for ${view.operation}`).toBeDefined()
          expect(Array.isArray(out.data) && out.data.length > 0, `view ${view.id} returned no rows`).toBe(true)
          if (form !== undefined && Array.isArray(out.data) && out.data.length > 0) {
            for (const field of resultFields(form)) {
              expect(readField(out.data[0], field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
            }
          }
        }
      }

      // Mark read, verify read-back, then restore unread and unstar.
      await run(freshrss, 'entries.set-state', { itemId: firstItem.id, action: 'read' }, context())
      const afterRead = await run(freshrss, 'entries.list', { stream: feedId }, context())
      expect(z.array(EntryRow).parse(afterRead.data)).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: firstItem.id, read: true })]),
      )
      const unreadAfterRead = await run(freshrss, 'entries.list', { stream: feedId, unreadOnly: true }, context())
      expect(z.array(EntryRow).parse(unreadAfterRead.data).some(item => item.id === firstItem.id)).toBe(false)

      await run(freshrss, 'entries.set-state', { itemId: firstItem.id, action: 'unread' }, context())
      const unreadAfterRestore = await run(freshrss, 'entries.list', { stream: feedId, unreadOnly: true }, context())
      expect(z.array(EntryRow).parse(unreadAfterRestore.data)).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: firstItem.id, read: false })]),
      )

      await run(freshrss, 'entries.set-state', { itemId: firstItem.id, action: 'unstar' }, context())
      const starredAfterUnstar = await run(freshrss, 'entries.list', { stream: 'user/-/state/com.google/starred' }, context())
      expect(z.array(EntryRow).parse(starredAfterUnstar.data).some(item => item.id === firstItem.id)).toBe(false)

      // Polling: only newly ingested articles appear, followed by an empty quiet poll.
      const changes = await freshrss.events?.poll?.(context(), start?.cursor)
      expect(changes?.events.length).toBeGreaterThan(0)
      expect(changes?.events.every(event => event.trigger === 'entry.published')).toBe(true)
      expect(changes?.events.map(event => event.data['id'])).toContain(firstItem.id)
      const quiet = await freshrss.events?.poll?.(context(), changes?.cursor)
      expect(quiet?.events).toEqual([])

      // Mark the entire feed stream as read and confirm zero unread items remain.
      const marked = await run(freshrss, 'stream.mark-read', { stream: feedId }, context())
      expect(marked.preview).toBe(`Mark all articles as read in ${feedId}`)
      expect(marked.data).toEqual({ stream: feedId, markedRead: true })
      const afterMarkAll = await run(freshrss, 'entries.list', { stream: feedId, unreadOnly: true }, context())
      expect(afterMarkAll.data).toEqual([])

      // Unsubscribe and confirm the feed is gone from subscriptions.list.
      const removed = await run(freshrss, 'subscriptions.remove', { streamId: feedId }, context())
      expect(removed.preview).toBe(`Unsubscribe from FreshRSS feed ${feedId}`)
      expect(removed.data).toEqual({ streamId: feedId, unsubscribed: true })
      const removedId = feedId
      feedId = undefined
      const subsAfterRemove = await run(freshrss, 'subscriptions.list', {}, context())
      expect(z.array(SubscriptionRow).parse(subsAfterRemove.data).some(row => row.id === removedId)).toBe(false)
    } finally {
      if (feedId !== undefined) {
        try {
          await run(freshrss, 'subscriptions.remove', { streamId: feedId }, context())
        } catch (cleanupError: unknown) {
          // Best-effort teardown when an earlier assertion failed.
          void cleanupError
        }
      }
      try {
        await deleteCategory(baseUrl(), user(), password(), category)
      } catch (cleanupError: unknown) {
        // Best-effort teardown of the label created before feed fetch.
        void cleanupError
      }
    }
  })
})
