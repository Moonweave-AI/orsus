/** Desktop session feeds for wave 1 group a16. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const DISCOVER = 'https://soundcloud.com/discover'
const CHARTS = 'https://api-v2.soundcloud.com/charts?kind=trending&genre=soundcloud%3Agenres%3Aall-music&limit=20&client_id='

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

/** The public charts client id expires, so it is read from the discover page for each collection. */
function clientId(html: string): string {
  const marker = 'window.__sc_hydration = '
  const start = html.indexOf(marker)
  const end = start < 0 ? -1 : html.indexOf(';</script>', start + marker.length)
  if (start < 0 || end < 0) throw new Error('Invalid SoundCloud discover page')
  let payload: unknown
  try {
    payload = JSON.parse(html.slice(start + marker.length, end))
  } catch (error) {
    // Discover hydration is not a JSON document.
    void error
    throw new Error('Invalid SoundCloud discover page')
  }
  if (!Array.isArray(payload)) throw new Error('Invalid SoundCloud discover page')
  for (const entry of payload) {
    const row = record(entry)
    const data = record(row?.data)
    if (row?.hydratable !== 'apiClient' || !data || typeof data.id !== 'string' || !/^[A-Za-z0-9]{16,64}$/.test(data.id)) continue
    return data.id
  }
  throw new Error('Missing SoundCloud client id')
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('SoundCloud', 'https://soundcloud.com', {
    F4: {
      driver: 'local', browser: false, args: {}, maxRequests: 2,
      networkOrigins: ['https://soundcloud.com', 'https://api-v2.soundcloud.com'],
      fields: { id: 'id', title: 'title', url: 'permalink_url', publishedAt: 'created_at' },
      read: async ({ fetch }) => {
        const discover = await fetch(DISCOVER)
        const id = clientId(await discover.text())
        const charts = await fetch(`${CHARTS}${id}`)
        const payload = record(JSON.parse(await charts.text()))
        if (!payload || !Array.isArray(payload.collection)) throw new Error('Invalid SoundCloud charts')
        return payload.collection.flatMap((value) => {
          const track = record(record(value)?.track)
          const permalink = track && typeof track.permalink_url === 'string' ? URL.parse(track.permalink_url) : undefined
          if (!track || (typeof track.id !== 'string' && typeof track.id !== 'number') || typeof track.title !== 'string' || !track.title.trim()) return []
          if (!permalink || permalink.protocol !== 'https:' || permalink.username) return []
          const publishedAt = typeof track.created_at === 'string' && track.created_at ? track.created_at : undefined
          return [{
            id: track.id, title: track.title.trim(), permalink_url: permalink.href,
            ...(publishedAt && { created_at: publishedAt }),
          }]
        })
      },
    },
  }),
  defineFeedSource('Google Alerts邮件流', 'https://mail.google.com', {
    F2: { site: 'gmail', name: 'search', args: { query: 'from:googlealerts-noreply@google.com' }, fields: { id: 'threadId', title: 'subject', publishedAt: 'date' } },
    F5: { site: 'gmail', name: 'search', args: { query: 'from:googlealerts-noreply@google.com' }, fields: { id: 'threadId', title: 'subject', publishedAt: 'date' } },
  }),
]
