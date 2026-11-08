/** Public feeds for wave 3 group c13. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ITEM_LIMIT = 30
const WEEKLY_QUESTIONS = 'https://segmentfault.com/questions/hottest/weekly'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function embeddedJson(body: string, id: string, message: string): unknown {
  const matched = new RegExp(`<script\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</script>`).exec(body)
  if (!matched?.[1]) throw new Error(message)
  return readJson(matched[1].trim(), message)
}

function questionId(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1e14 || value > Number.MAX_SAFE_INTEGER) return undefined
  return String(value)
}

function publishedAt(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1_000_000_000 || value > 10_000_000_000) return undefined
  return new Date(value * 1000).toISOString()
}

function parseSegmentFaultWeekly(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid SegmentFault weekly questions'
  const list = record(record(record(record(record(embeddedJson(body, '__NEXT_DATA__', message))?.props)?.pageProps)?.initialState)?.questionList)
  const rows = record(list?.questionList)?.rows
  if (list?.currentTab !== 'week_hottest' || !Array.isArray(rows)) throw new Error(message)
  const items = rows.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const id = questionId(row?.id)
    const title = text(row?.title)
    if (!id || !title || row?.url !== `/q/${id}`) return []
    const created = publishedAt(row.created)
    return [{ id, title, url: `https://segmentfault.com/q/${id}`, ...(created && { publishedAt: created }) }]
  }).slice(0, ITEM_LIMIT)
  if (items.length === 0) throw new Error(message)
  return items
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'SegmentFault思否', flow: 'F4', url: WEEKLY_QUESTIONS, userAgent: DEFAULT_USER_AGENT, parse: parseSegmentFaultWeekly },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
