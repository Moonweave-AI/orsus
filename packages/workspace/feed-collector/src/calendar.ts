/** iCalendar event parsing for public calendar feeds. */
import type { ParsedFeedItem } from './types.ts'

function icsValue(event: string, name: string): string | undefined {
  for (const line of event.split(/\r?\n/)) {
    if (!line.startsWith(`${name}:`) && !line.startsWith(`${name};`)) continue
    const raw = line.slice(line.indexOf(':') + 1).trim()
    const value = raw.replace(/\\n/g, ' ').replace(/\\,/g, ',').replace(/\;/g, ';').replace(/\\\\/g, '\\').trim()
    return value || undefined
  }
  return undefined
}

/**
 * Parse the identified, titled events of an iCalendar document.
 * @param body - Calendar text, folded lines allowed.
 * @param message - Error message when the document is not a calendar.
 * @param eventUrl - Accepts or rejects an event's `URL` property.
 * @returns One item per complete event.
 */
export function calendarItems(
  body: string, message: string, eventUrl: (link: string | undefined) => string | undefined,
): readonly ParsedFeedItem[] {
  const document = body.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').trim()
  if (!document.startsWith('BEGIN:VCALENDAR')) throw new Error(message)
  return document.split('BEGIN:VEVENT').slice(1).flatMap((block): ParsedFeedItem[] => {
    const end = block.indexOf('END:VEVENT')
    if (end < 0) return []
    const event = block.slice(0, end)
    const id = icsValue(event, 'UID')
    const title = icsValue(event, 'SUMMARY')
    if (!id || !title) return []
    const publishedAt = icsValue(event, 'DTSTART')
    const url = eventUrl(icsValue(event, 'URL'))
    return [{ id, title, ...(url && { url }), ...(publishedAt && { publishedAt }) }]
  })
}
