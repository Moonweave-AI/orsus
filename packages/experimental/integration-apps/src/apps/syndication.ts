/** Member-selected feed routes, shared by the live view and new-entry automations. */

import { createHash } from 'node:crypto'
import { clip } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppEvent, AuthMethod, EventSource } from '@moonweaveai/orsus-experimental-integrations/types'
import { XMLParser } from 'fast-xml-parser'
import { SyntaxValidator } from 'fast-xml-validator'
import { z } from 'zod'
import { collectionApp } from './collection.ts'

const text = z.union([z.string(), z.object({ '#text': z.string() }).transform(value => value['#text'])])
const link = z.union([z.string(), z.object({ '@_href': z.string(), '@_rel': z.string().optional() })])
const item = z.object({
  id: text.optional(), guid: text.optional(), title: text.optional(), description: text.optional(),
  published: text.optional(), updated: text.optional(), pubDate: text.optional(), link: z.array(link).default([]),
})
const xml = z.union([
  z.object({ rss: z.object({ channel: z.object({ title: text, item: z.array(item).default([]) }) }) }),
  z.object({ feed: z.object({ title: text, entry: z.array(item).default([]) }) }),
])
const jsonFeed = z.object({
  version: z.enum(['https://jsonfeed.org/version/1', 'https://jsonfeed.org/version/1.1']),
  title: z.string(), items: z.array(z.object({
    id: z.string().min(1), url: z.string().optional(), title: z.string().optional(), summary: z.string().optional(),
    content_text: z.string().optional(), date_published: z.string().optional(), date_modified: z.string().optional(),
  })),
})

function invalidFeed(cause?: unknown): IntegrationError {
  return new IntegrationError('Expected an RSS, Atom or JSON Feed response', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', cause })
}

function entry(key: string | undefined, name: string | undefined, href: string | undefined, date: string | undefined) {
  const parsed = href && URL.canParse(href) ? new URL(href) : undefined
  const url = parsed && ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : ''
  const at = date ? Date.parse(date) : NaN
  const title = clip(name?.trim() || url || key, 300)
  if (!title) throw invalidFeed()
  return {
    id: createHash('sha256').update(key?.trim() || url || JSON.stringify([name, date])).digest('hex'),
    title, url, published: Number.isFinite(at) ? new Date(at).toISOString() : null,
  }
}

/**
 * Decode entries from a public feed read through the integration HTTP client.
 * @param body - Size-limited RSS, Atom or JSON Feed response.
 * @returns Entry metadata in source order.
 */
export function decodeSyndication(body: string): ReturnType<typeof entry>[] {
  try {
    if (body.trimStart().startsWith('{')) {
      return jsonFeed.parse(JSON.parse(body)).items.map(row =>
        entry(row.id, row.title || row.summary || row.content_text, row.url, row.date_published ?? row.date_modified))
    }
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(body)) throw invalidFeed()
    SyntaxValidator.validate(body)
    const parser = new XMLParser({
      ignoreAttributes: false, parseTagValue: false, processEntities: false, removeNSPrefix: false,
      isArray: name => ['item', 'entry', 'link'].includes(name),
    })
    const result = xml.parse(parser.parse(body))
    const rows = 'feed' in result ? result.feed.entry : result.rss.channel.item
    return rows.map((row) => {
      const target = row.link.find(value => typeof value === 'string' || value['@_rel'] === undefined || value['@_rel'] === 'alternate')
      const address = typeof target === 'string' ? target : target?.['@_href']
      return entry(row.id || row.guid, row.title || row.description, address?.replaceAll('&amp;', '&'), row.published ?? row.pubDate ?? row.updated)
    })
  } catch (error: unknown) {
    throw invalidFeed(error)
  }
}

const feedRoute: AuthMethod = {
  id: 'route', kind: 'fields', label: { en: 'Public feed', zh: '公开订阅源' },
  help: {
    en: 'Enter the site origin above and the public feed path below, including any query. Never enter credentials.',
    zh: '上方填写站点地址，下方填写公开订阅路径，可带查询参数。请勿填写凭据。',
  },
  fields: [{ key: 'route', kind: 'text', label: { en: 'Feed path', zh: '订阅路径' }, placeholder: '/feed.xml' }],
  authorize: request => request,
}

async function read(context: AppContext) {
  const route = context.secret('route')?.trim()
  if (!route || !/^\/(?!\/)[^\\#{}\s]*$/u.test(route)) {
    throw new IntegrationError('Enter a public feed path starting with /', 'INTEGRATION_INVALID_INPUT')
  }
  const response = await context.http.send({ path: route, headers: { accept: 'application/atom+xml, application/rss+xml, application/feed+json, application/xml, text/xml, application/json' } })
  const entries = decodeSyndication(response.text())
  return [...new Map(entries.map(row => [row.id, row])).values()]
}

/**
 * Watch a public index without delivering entries present at the first poll.
 * @param load - Read the current page with stable source identifiers.
 * @returns An opt-in trigger for entries first seen on subsequent polls.
 */
export function watchSyndication(load: typeof read): EventSource {
  return {
    triggers: [{
      id: 'entry.published', title: { en: 'New feed item', zh: '新增订阅内容' },
      fields: { title: { en: 'Title', zh: '标题' }, url: { en: 'Source link', zh: '原文链接' }, published: { en: 'Published', zh: '发布时间' } },
    }],
    async poll(context, cursor) {
      const rows = await load(context)
      const previous = cursor === undefined ? [] : z.array(z.string()).parse(JSON.parse(cursor))
      const known = new Set(previous)
      const received = Date.now()
      const updates: AppEvent[] = []
      if (cursor !== undefined) {
        for (const { id, title, url, published } of rows) {
          if (known.has(id)) continue
          updates.push({
            id, title, subject: title, trigger: 'entry.published', ...url ? { url } : {},
            at: published === null ? received : Date.parse(published), data: { title, url, published },
          })
        }
      }
      const sorted = updates.sort((a, b) => a.at - b.at).slice(0, context.maxItems)
      const pending = new Set(updates.slice(context.maxItems).map(row => row.id))
      const next = rows.filter(row => !pending.has(row.id)).map(row => row.id)
      return { events: sorted, cursor: JSON.stringify([...new Set([...next, ...previous.slice(0, context.maxItems)])]) }
    },
  }
}

/** A feed can be an RSSHub route, a publisher feed, or a podcast. Automation watches are opt-in. */
export const syndication = collectionApp({
  id: 'rsshub', name: 'RSSHub · RSS / Atom / JSON Feed', family: 'feeds', accent: '#ea6e2d', cost: 'free',
  server: { kind: 'self-hosted', placeholder: 'https://feeds.example.com' }, auth: [feedRoute], events: watchSyndication(read),
  tested: 'RSS 2.0, Atom 1.0, JSON Feed 1 / 1.1',
  summary: { en: 'Read a public feed and watch for new entries.', zh: '读取公开订阅源，用新条目触发自动化。' },
  example: { en: 'Collect links to new articles in a reading list', zh: '将新文章链接整理成阅读清单' },
  list: {
    id: 'entries.list', title: { en: 'Recent entries', zh: '最近更新' }, read,
    description: 'Read recent titles, original links and publication dates from the public feed configured by the member.',
    view: { kind: 'items', title: 'title', url: 'url', at: 'published' },
  },
})
