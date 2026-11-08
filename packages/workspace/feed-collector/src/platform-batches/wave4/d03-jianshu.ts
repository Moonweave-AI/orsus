/** Selected public Jianshu author subscriptions. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { inputSources } from '../wave2/b06.ts'

const JIANSHU = 'https://www.jianshu.com'
const SLUG = /^[a-f0-9]{12}$/
const AUTHOR_PATH = /^\/u\/([a-f0-9]{12})\/?$/
const NOTES_PATH = /^\/asimov\/users\/slug\/([a-f0-9]{12})\/public_notes$/

const authorNotes = inputSources.get('简书')

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

/** New publications by a Jianshu author chosen within Cantilune. */
export const jianshuSubscription: FeedInputAdapter = {
  input: 'account', flows: ['F2'], format: 'json', fixedOrigin: JIANSHU,
  resolve(input) {
    const author = SLUG.test(input) ? input : undefined
    const url = !author && URL.parse(input)
    const fromUrl = url && url.origin === JIANSHU && !url.username && !url.password ? AUTHOR_PATH.exec(url.pathname)?.[1] : undefined
    const slug = author ?? fromUrl
    return slug ? authorNotes?.resolve(slug, 'F5') : undefined
  },
  async readFixed(url, fetcher) {
    const author = NOTES_PATH.exec(url.pathname)?.[1]
    if (!author || !authorNotes?.parse) throw new Error('Invalid Jianshu author subscription')
    const response = await fetcher(url, { headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'application/json' } })
    if (!response.ok) throw new Error(`Jianshu author returned HTTP ${response.status}`)
    const body = await response.text()
    const notes: unknown = JSON.parse(body)
    if (!Array.isArray(notes) || notes.length > 20) throw new Error('Invalid Jianshu author notes')
    for (const value of notes) {
      const note = record(record(record(value)?.object)?.data)
      if (record(note?.user)?.slug !== author) throw new Error('Jianshu note belongs to another author')
    }
    const items = authorNotes.parse(body)
    if (items.length !== notes.length) throw new Error('Invalid Jianshu author note')
    return items
  },
}
