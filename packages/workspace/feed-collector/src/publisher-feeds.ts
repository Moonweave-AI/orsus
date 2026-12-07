/** Owner-only, ephemeral publisher feeds backed by a provisioned viewing seat. */
import { credentialRef, type CredentialProvider } from '@moonweaveai/cantilune-credentials'
import { boundedFetch, FeedHttpError } from './bounded-fetch.ts'
import type { FeedFlow, ParsedFeedItem } from './types.ts'

const SEATS = {
  ap: credentialRef('CANTILUNE_FEED_AP_SEAT'),
  etsy: credentialRef('CANTILUNE_FEED_ETSY_SEAT'),
  nextdoor: credentialRef('CANTILUNE_FEED_NEXTDOOR_SEAT'),
  trustpilot: credentialRef('CANTILUNE_FEED_TRUSTPILOT_SEAT'),
  expedia: credentialRef('CANTILUNE_FEED_EXPEDIA_SEAT'),
}
const TOKEN = /^[A-Za-z0-9_-]{43}$/
type Publisher = keyof typeof SEATS

/** Map a catalog flow or explicit selection to its licensed publisher.
 * @param name - Catalog display name.
 * @param flow - Selected flow.
 * @param resource - When supplied, select the publisher resource instead of a native page or account read.
 * @returns The publisher for an ephemeral selected read.
 */
export function publisherSource(name: string | undefined, flow: FeedFlow, resource?: string): Publisher | undefined {
  const selected = resource?.trim()
  if (name === 'Trustpilot' && (flow === 'F3' || flow === 'F5')) {
    if (selected === undefined || /^[a-f0-9]{24}$/.test(selected)) return 'trustpilot'
    return undefined
  }
  if (name === 'Nextdoor') {
    if ((flow === 'F3' && (selected === undefined || selected.startsWith('topic:')))
      || (flow === 'F4' && (selected === undefined || selected.startsWith('city:') || selected.startsWith('popular_city_post_v1__')))
      || (flow === 'F5' && (selected === undefined || selected.startsWith('agency:')))) return 'nextdoor'
    return undefined
  }
  if (flow !== 'F5') return undefined
  if (name === 'Associated Press AP' && (selected === undefined
    || /^[\p{L}\p{M}\p{N} .,’'\-]{2,80}$/u.test(selected.normalize('NFKC').trim().replace(/ +/g, ' ')))) return 'ap'
  if (name === 'Etsy' && (selected === undefined || /^[1-9][0-9]{0,15}$/.test(selected))) return 'etsy'
  if (name === 'Expedia' && (resource === undefined || resource.trim() === 'newsroom')) return 'expedia'
}

/** Read publisher metadata using the current Host seat without retaining it. */
export class PublisherFeeds {
  private available: Publisher[] = []
  private revision = 0
  private readonly endpoint: URL

  constructor(
    private readonly credentials: Pick<CredentialProvider, 'resolve'>,
    broker: string,
    private readonly timeoutMs: number,
    private readonly maxBytes: number,
    private readonly fetchImpl: typeof fetch,
  ) {
    this.endpoint = new URL('/oauth/feeds/publisher', broker)
  }

  /** Load the locally provisioned publisher labels for catalog visibility. */
  async initialize(): Promise<void> {
    const revision = ++this.revision
    const sources = Object.keys(SEATS) as Publisher[]
    const seats = await Promise.all(sources.map(source => this.seat(source)))
    if (revision === this.revision) this.available = sources.filter((_source, index) => seats[index] !== undefined)
  }

  /** Check whether this Host has a local seat for the catalog selection.
   * @param publisher - Exact publisher selected by the catalog.
   * @returns Whether to advertise the ephemeral read.
   */
  has(publisher: Publisher): boolean {
    return this.available.includes(publisher)
  }

  /** Resolve the current seat, read a selected publisher, and check the seat again before returning.
   * @param source - Exact publisher assigned to the catalog flow.
   * @param flow - Catalog flow matched to the resource.
   * @param resource - Exact publisher resource selected by the caller.
   * @param signal - Host invocation lifetime.
   * @returns A bounded set of display-only rows or undefined if access was withdrawn.
   */
  async read(source: Publisher, flow: FeedFlow, resource: string, signal: AbortSignal): Promise<ParsedFeedItem[] | undefined> {
    const proof = await this.seat(source)
    const selection = resource.trim()
    if (!proof || !selection || selection.length > (source === 'nextdoor' ? 340 : 128)) return undefined
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])
    let response: Response
    try {
      response = await boundedFetch(this.endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${proof}`, 'content-type': 'application/json' },
        body: JSON.stringify({ source, resource: selection, ...((source === 'nextdoor' || source === 'trustpilot' || source === 'expedia') && { flow }) }),
      }, deadline, this.maxBytes, this.fetchImpl)
    } catch (error) {
      if (error instanceof FeedHttpError && ([401, 403, 404, 503].includes(error.status) || (source === 'nextdoor' && error.status === 400))) return undefined
      throw error
    }
    const data: unknown = await response.json()
    const current = await this.seat(source)
    deadline.throwIfAborted()
    if (current !== proof) return undefined
    if (!data || typeof data !== 'object' || !('items' in data) || !Array.isArray(data.items) || data.items.length > (source === 'nextdoor' ? 100 : 20)) {
      throw new Error('Invalid publisher response')
    }
    return data.items.map((item: unknown): ParsedFeedItem => {
      if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string' || !item.id
        || !('title' in item) || typeof item.title !== 'string' || !item.title) throw new Error('Invalid publisher item')
      const url = source !== 'ap' && 'url' in item && typeof item.url === 'string' ? URL.parse(item.url) : undefined
      const safeOrigin = source === 'nextdoor'
        ? (url?.origin === 'https://nextdoor.com' || url?.origin === 'https://www.nextdoor.com')
          && !url.hash && url.pathname.replace(/\/$/, '') === `/p/${item.id}`
        : source === 'trustpilot'
          ? url?.origin === 'https://www.trustpilot.com' && !url.hash && !url.search && url.pathname === `/reviews/${item.id}`
          : source === 'expedia'
            ? url?.origin === 'https://ir.expediagroup.com' && !url.hash && !url.search
              && /^\/news-and-events\/news\/news-details\/20[0-9]{2}\/[A-Z0-9_-]{1,300}\/default\.aspx$/i.test(url.pathname)
            : url?.origin === 'https://www.etsy.com'
      return {
        id: item.id, title: item.title,
        ...(safeOrigin && url && !url.username && !url.password && { url: url.href }),
        ...('summary' in item && typeof item.summary === 'string' && { summary: item.summary }),
        ...('publishedAt' in item && typeof item.publishedAt === 'string' && { publishedAt: item.publishedAt }),
      }
    })
  }

  private async seat(source: Publisher): Promise<string | undefined> {
    const secret = await this.credentials.resolve(SEATS[source])
    if (secret && TOKEN.test(secret.value)) return secret.value
  }
}
