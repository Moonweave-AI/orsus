/** Upcoming CFPs grouped by the CCF venue grades recorded by CCFDDL. */
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const CCFDDL = 'https://ccfddl.com/conference/allconf.json'
const VENUE_ID = /^[A-Za-z0-9_-]{1,80}$/
const DEADLINE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
const pacificTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function localTime(now: number, zone: unknown): string | undefined {
  if (zone === 'PT') return pacificTime.format(now)
  const offset = zone === 'AoE' ? -12 : zone === 'UTC' ? 0
    : typeof zone === 'string' && /^UTC[+-](?:[0-9]|1[0-4])$/.test(zone) ? Number(zone.slice(3)) : NaN
  if (Number.isFinite(offset)) return new Date(now + offset * 3_600_000).toISOString().slice(0, 19).replace('T', ' ')
}

function rankCfps(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload) || !payload.length) throw new Error('Invalid CCFDDL conference ranking')
  const now = Date.now()
  const items = new Map<string, { tier: string; deadline: string; item: ParsedFeedItem }>()
  for (const rawSeries of payload) {
    const series = record(rawSeries)
    const tier = record(series.rank).ccf
    if ((tier !== 'A' && tier !== 'B' && tier !== 'C') || typeof series.title !== 'string' || !series.title.trim()
      || !Array.isArray(series.confs)) continue
    for (const rawEdition of series.confs) {
      const edition = record(rawEdition)
      const { id, year, timezone } = edition
      const url = typeof edition.link === 'string' && URL.parse(edition.link)
      if (typeof id !== 'string' || !VENUE_ID.test(id) || typeof year !== 'number' || !Number.isInteger(year)
        || year < 1900 || year > 9999 || !url || url.protocol !== 'https:' || url.username || url.password || url.port
        || !Array.isArray(edition.timeline)) continue
      const localNow = localTime(now, timezone)
      if (!localNow) continue
      const deadline = edition.timeline.map(value => record(value).deadline)
        .filter((value): value is string => {
          if (typeof value !== 'string' || !DEADLINE.test(value) || value < localNow) return false
          const date = new Date(value.replace(' ', 'T') + 'Z')
          return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 19).replace('T', ' ') === value
        }).sort()[0]
      if (!deadline) continue
      const item = {
        id, title: `${series.title.trim()} ${year}`.slice(0, 512), url: url.href,
        summary: `CCF ${tier} · submission deadline ${deadline} ${String(timezone)}`,
      }
      if (items.has(id)) throw new Error('Duplicate ranked CCFDDL conference edition')
      items.set(id, { tier, deadline, item })
    }
  }
  if (!items.size) throw new Error('No upcoming ranked CCFDDL conference deadlines')
  return [...items.values()].sort((a, b) => a.tier.localeCompare(b.tier)
    || a.deadline.localeCompare(b.deadline) || a.item.id.localeCompare(b.item.id)).slice(0, 20).map(row => row.item)
}

/** Upcoming CFPs by CCF venue grade, then by their published local submission deadline. */
export const ccfCfpRanking: FeedRoute = { sourceName: '学术会议CFP', flow: 'F4', url: CCFDDL, parse: rankCfps }
