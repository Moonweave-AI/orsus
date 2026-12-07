/** First native Maimai pages and exact article, discussion and posting identities from publisher Hermes card consumers. */
import { z } from 'zod'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import { FeedAccountError } from './account-errors.ts'
import type { MaimaiNativeCollection } from './maimai-native-protocol.ts'
import type { ParsedFeedItem } from './types.ts'

const numericId = z.union([z.string().regex(/^[1-9]\d{0,15}$/), z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String)])
const socialRow = z.object({ id: numericId, efid: z.string().regex(/^[A-Za-z0-9_-]{12,64}$/).nullish(),
  egid: z.string().regex(/^[a-f0-9]{32}$/).nullish(), title: z.string().nullish(), copy_text: z.string().nullish(),
  text: z.string().nullish(),
  author_info: z.object({ name: z.string().nullish() }).nullish(), style1: z.object({ title: z.string().nullish(),
    copy_text: z.string().nullish(),
    header: z.object({ name: z.string().nullish() }).nullish() }).nullish() })
const jobRow = z.object({ ejid: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/), position: z.string().trim().min(1),
  company: z.unknown().optional(),
  province: z.unknown().optional(), city: z.unknown().optional(), salary_info: z.unknown().optional(),
  degree: z.unknown().optional(), worktime: z.unknown().optional() })
const pageSchema = z.object({ result: z.literal('ok'), error_code: z.number().int().optional(), feeds: z.array(z.unknown()).optional(),
  data: z.array(z.unknown()).optional() })

function text(value: unknown): string | undefined { return typeof value === 'string' ? value.trim() || undefined : undefined }

function socialItem(value: unknown): ParsedFeedItem {
  const parsed = socialRow.safeParse(value)
  if (!parsed.success) throw new FeedAccountError('protocol')
  const row = parsed.data
  const gossip = row.egid != null
  const encodedId = row.egid ?? row.efid
  if (gossip === (row.efid != null) || encodedId == null) throw new FeedAccountError('protocol')
  const body = text(gossip ? row.copy_text ?? row.text : row.style1?.copy_text)
  const title = text(gossip ? row.title : row.style1?.title) ?? body?.split('\n', 1)[0]
  if (!title) throw new FeedAccountError('protocol')
  const url = gossip ? new URL(`/community/gossip-detail/${row.id}`, 'https://maimai.cn') : new URL('/article/detail', 'https://maimai.cn')
  url.search = new URLSearchParams(gossip ? { gid: row.id, egid: encodedId } : { fid: row.id, efid: encodedId }).toString()
  const author = text(gossip ? row.author_info?.name : row.style1?.header?.name)
  const summary = [author, body].filter(Boolean).join('\n')
  return { id: gossip ? `gossip:${row.id}` : row.id, title: title.slice(0, 160), url: url.href,
    ...(summary && { summary: summary.slice(0, 1600) }), ...(body && { content: { text: body.slice(0, 16_000), format: 'text', truncated: true } }) }
}

function jobItem(value: unknown): ParsedFeedItem {
  const parsed = jobRow.safeParse(value)
  if (!parsed.success) throw new FeedAccountError('protocol')
  const row = parsed.data
  const url = new URL('/jobs/job_detail', 'https://maimai.cn')
  url.searchParams.set('ejid', row.ejid)
  const summary = [row.company, row.province, row.city, row.salary_info, row.degree, row.worktime].map(text).filter(Boolean).join(' · ')
  return { id: row.ejid, title: row.position.trim(), url: url.href, ...(summary && { summary }) }
}

/** Native first-page query parameters, preserving the Recommendation/Following distinction.
 * @param collection - Publisher collection.
 * @param maxItems - Owner Feed item bound; Recommendation's native count follows this limit.
 * @returns Method-specific first-page query fields. The page is finite and makes no whole-account completeness claim.
 */
export function maimaiNativeFirstPage(collection: MaimaiNativeCollection, maxItems: number): Readonly<Record<string, string>> {
  if (!Number.isSafeInteger(maxItems) || maxItems <= 0) throw new FeedAccountError('invalid-input')
  switch (collection) {
    case 'recommendations': return { action: 'unknown', page: '0', count: String(maxItems), new_rn_feed_v7: '1', not_show_ad_banner: '0',
      content_merged: '1', page_version: '15', home_feed_list_style_6: '1', support_network_template_card: '1', creator_card: '1' }
    case 'following': return { page: '0', page_version: '10' }
    case 'job-recommendations': return {}
    case 'job-subscriptions': return { type: '1', page_size: String(maxItems), first_page: '1' }
    default: return assertNever(collection)
  }
}

/** Parse one native page without substituting roster/search data or treating empty/unrecognized output as a usable feed.
 * @param collection - Exact method that produced the response.
 * @param value - Native JSON response after authenticated transport.
 * @param maxItems - Owner Feed item bound.
 * @returns Ordered, deduplicated native cards with stable public item identities and summary-only list content.
 */
export function parseMaimaiNativePage(collection: MaimaiNativeCollection, value: unknown, maxItems: number): ParsedFeedItem[] {
  if (!Number.isSafeInteger(maxItems) || maxItems <= 0) throw new FeedAccountError('invalid-input')
  const page = pageSchema.safeParse(value)
  if (!page.success || page.data.error_code !== undefined && page.data.error_code !== 0) throw new FeedAccountError('protocol')
  const social = collection === 'recommendations' || collection === 'following'
  const rows = social ? page.data.feeds : page.data.data
  if (!rows?.length) throw new FeedAccountError('protocol')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of rows) {
    const item = social ? socialItem(row) : jobItem(row)
    if (!items.has(item.id)) items.set(item.id, item)
  }
  return [...items.values()].slice(0, maxItems)
}
