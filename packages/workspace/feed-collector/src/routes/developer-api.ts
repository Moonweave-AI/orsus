/** Public developer platform update listings. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function parseCrates(body: string): readonly ParsedFeedItem[] {
  const crates = object(JSON.parse(body)).crates
  if (!Array.isArray(crates)) throw new Error('Invalid crates.io feed')
  return crates.flatMap((value): ParsedFeedItem[] => {
    const crate = object(value)
    if (typeof crate.name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(crate.name) || typeof crate.updated_at !== 'string' || !crate.updated_at) return []
    const summary = typeof crate.description === 'string' && crate.description.trim() ? crate.description.trim() : undefined
    return [{ id: `${crate.name}:${crate.updated_at}`, title: crate.name, url: `https://crates.io/crates/${crate.name}`, publishedAt: crate.updated_at, ...(summary && { summary }) }]
  })
}

function parseMarketplace(body: string): readonly ParsedFeedItem[] {
  const results = object(JSON.parse(body)).results
  if (!Array.isArray(results)) throw new Error('Invalid VS Code Marketplace feed')
  return results.flatMap((result): ParsedFeedItem[] => {
    const extensions = object(result).extensions
    if (!Array.isArray(extensions)) throw new Error('Invalid VS Code Marketplace feed')
    return extensions.flatMap((value): ParsedFeedItem[] => {
      const extension = object(value)
      const publisher = object(extension.publisher).publisherName
      if (typeof extension.extensionId !== 'string' || !extension.extensionId || typeof publisher !== 'string' || !/^[A-Za-z0-9-]+$/.test(publisher) || typeof extension.extensionName !== 'string' || !/^[A-Za-z0-9-]+$/.test(extension.extensionName) || typeof extension.lastUpdated !== 'string' || !extension.lastUpdated) return []
      const title = typeof extension.displayName === 'string' && extension.displayName.trim() ? extension.displayName.trim() : extension.extensionName
      const summary = typeof extension.shortDescription === 'string' && extension.shortDescription.trim() ? extension.shortDescription.trim() : undefined
      return [{ id: `${extension.extensionId}:${extension.lastUpdated}`, title, url: `https://marketplace.visualstudio.com/items?itemName=${publisher}.${extension.extensionName}`, publishedAt: extension.lastUpdated, ...(summary && { summary }) }]
    })
  })
}

/** Anonymous listings ordered by recent updates. */
export const developerApiRoutes: readonly FeedRoute[] = [
  { sourceName: 'Crates.io', userAgent: DEFAULT_USER_AGENT, flow: 'F5', url: 'https://crates.io/api/v1/crates?page=1&per_page=10&sort=recent-updates', parse: parseCrates },
  { sourceName: 'VS Code Marketplace', flow: 'F5', url: 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?api-version=7.2-preview.1', postJson: JSON.stringify({ filters: [{ criteria: [{ filterType: 8, value: 'Microsoft.VisualStudio.Code' }], pageNumber: 1, pageSize: 10, sortBy: 1, sortOrder: 2 }], flags: 0 }), parse: parseMarketplace },
]
