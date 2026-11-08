/** Steam's syndicated announcements for a game chosen in Cantilune. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'

const STORE = 'https://store.steampowered.com'

function selectedGame(input: string): string | undefined {
  const url = URL.parse(input)
  if (!url || url.origin !== STORE || url.username || url.password || url.search || url.hash) return undefined
  const id = /^\/app\/([1-9]\d{0,9})(?:\/[^/]+)?\/?$/.exec(url.pathname)?.[1]
  return id && Number(id) <= 0xffffffff ? id : undefined
}

/** Follow the provider's public app announcement RSS for a selected Steam store game URL. */
export const steamGameAnnouncements: FeedInputAdapter = {
  input: 'url', flows: ['F2'], format: 'xml', fixedOrigin: STORE,
  resolve(input, flow) {
    const id = selectedGame(input)
    return flow === 'F2' && id ? new URL(`/feeds/news/app/${id}/`, STORE) : undefined
  },
  async readFixed(url, fetcher) {
    const app = /^\/feeds\/news\/app\/([1-9]\d{0,9})\/$/.exec(url.pathname)?.[1]
    if (!app) throw new Error('Invalid Steam game selection')
    const response = await fetcher(url)
    const prefix = `/news/app/${app}/view/`
    return parseFeed(await response.text(), url.href).map(({ summary: description, ...item }) => {
      const link = item.url ? new URL(item.url) : undefined
      if (!link || link.origin !== STORE || link.username || link.password || link.search || link.hash
        || !link.pathname.startsWith(prefix) || !/^\d{1,24}$/.test(link.pathname.slice(prefix.length))) {
        throw new Error('Invalid Steam announcement identity')
      }
      const summary = description?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      return { ...item, id: link.href, ...(summary && { summary }) }
    })
  },
}
