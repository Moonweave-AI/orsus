/** Native public note search from Jianshu's browser application. */
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'

const JIANSHU = 'https://www.jianshu.com'
const MAX_BYTES = 512 * 1024

const searchNotes: LocalFeedReader = async ({ page, args }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!page || !query || query.length > 200) throw new Error('Invalid Jianshu note search')
  const url = new URL('/search/do', JIANSHU)
  url.search = new URLSearchParams({ q: query, type: 'note', page: '1', order_by: 'default' }).toString()
  return page.evaluate(async ({ href, query, origin, maxBytes }) => {
    function record(value: unknown): Record<string, unknown> | undefined {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value))
        : undefined
    }
    function displayText(value: string): string {
      const template = document.createElement('template')
      template.innerHTML = value
      return template.content.textContent.replace(/\s+/g, ' ').trim()
    }
    if (location.origin !== origin || new URL(href).origin !== origin) throw new Error('Unexpected Jianshu browser origin')
    const csrf = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content')
    if (!csrf || csrf.length > 1024) throw new Error('Missing Jianshu search session')
    const response = await fetch(href, {
      method: 'POST', headers: { accept: 'application/json', 'X-CSRF-Token': csrf },
      credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(6000),
    })
    if (!response.ok || !response.body) throw new Error(`Jianshu search returned HTTP ${response.status}`)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let bytes = 0
    let json = ''
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > maxBytes) throw new Error('Jianshu search response too large')
        json += decoder.decode(chunk.value, { stream: true })
      }
    } finally {
      await reader.cancel()
      reader.releaseLock()
    }
    const body = record(JSON.parse(json + decoder.decode()))
    if (body?.type !== 'note' || body.q !== query || body.page !== 1 || !Array.isArray(body.entries) || body.entries.length > 20) {
      throw new Error('Invalid Jianshu note search results')
    }
    const found = new Map<string, { id: string; title: string; url: string; summary?: string; publishedAt?: string }>()
    for (const value of body.entries) {
      const note = record(value)
      const id = typeof note?.id === 'number' || typeof note?.id === 'string' ? String(note.id) : ''
      const slug = note?.slug
      const title = typeof note?.title === 'string' ? displayText(note.title) : ''
      if (!/^[1-9]\d{0,14}$/.test(id) || typeof slug !== 'string' || !/^[a-f0-9]{12}$/.test(slug) || !title) {
        throw new Error('Invalid Jianshu note search item')
      }
      if (found.has(id)) continue
      const summary = typeof note?.content === 'string' ? displayText(note.content) : ''
      const publishedAt = typeof note?.first_shared_at === 'string' && Number.isFinite(Date.parse(note.first_shared_at))
        ? note.first_shared_at
        : undefined
      found.set(id, { id, title, url: `${origin}/p/${slug}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
    }
    return [...found.values()]
  }, { href: url.href, query, origin: JIANSHU, maxBytes: MAX_BYTES })
}

/** Returns Jianshu's native note results in the site's default order. */
export const jianshuSearchFeed = defineFeedSource('简书', JIANSHU, {}, {
  search: {
    flow: 'F5',
    command: {
      driver: 'local', browser: true, authentication: 'anonymous', origin: JIANSHU, args: {},
      parameters: [{ name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: '.{1,200}' }, read: searchNotes,
    },
  },
})
