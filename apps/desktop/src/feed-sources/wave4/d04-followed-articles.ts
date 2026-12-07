/** Collect published articles for the same account that supplied the follow relationships. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

type DatedItem = ParsedFeedItem & { publishedAt: string }

/** The fixed provider reads required for a followed-author article snapshot. */
export interface FollowedArticleReads {
  account(fetcher: typeof fetch): Promise<string>
  authors(fetcher: typeof fetch, account: string): Promise<readonly string[]>
  articles(fetcher: typeof fetch, author: string): Promise<readonly DatedItem[]>
  /** Provider events explicitly classified as activity from followed resources. */
  activity?(fetcher: typeof fetch): Promise<readonly DatedItem[]>
}

/** Collect a bounded, deduplicated snapshot after confirming the account stayed the same.
 * @param reads - The provider's account, relationship and published article reads.
 * @returns A Desktop reader requiring the connected provider session.
 */
export function followedArticles(reads: FollowedArticleReads): LocalFeedReader {
  return async ({ sessionFetch }) => {
    if (!sessionFetch) throw new FeedAuthRequiredError()
    const account = await reads.account(sessionFetch)
    const authors = await reads.authors(sessionFetch, account)
    const items = new Map<string, DatedItem>()
    for (const author of authors) {
      for (const article of await reads.articles(sessionFetch, author)) {
        if (!items.has(article.id)) items.set(article.id, article)
      }
    }
    for (const item of await reads.activity?.(sessionFetch) ?? []) {
      if (!items.has(item.id)) items.set(item.id, item)
    }
    if (await reads.account(sessionFetch) !== account) throw new FeedAuthRequiredError()
    return [...items.values()].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt)).slice(0, 20)
  }
}
