/**
 * The plugin market source: every configured market index, read through `ctx.pluginMarket`.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/sources/market
 */

import type { MarketIndexSummary, MarketListingEntry, MarketListingVersion, MarketQuery, MarketSearchResult } from '@moonweaveai/cantilune-plugin-market'
import { CapabilityError } from '../errors.ts'
import { capabilityEntryId } from '../ids.ts'
import type { CapabilityEntry, CapabilitySource, RejectedItem } from '../types.ts'

/** The part of `ctx.pluginMarket` this source reads. */
export interface MarketPort {
  /**
   * List the configured index sources.
   * @returns every source with its URL and, when unusable, its error.
   */
  listIndexes(): readonly MarketIndexSummary[]
  /**
   * Read one page of one index.
   * @param url - configured index URL.
   * @param query - page request.
   * @returns the page.
   */
  search(url: string, query: MarketQuery): Promise<MarketSearchResult>
}

/** Source name of the plugin market. */
export const MARKET_SOURCE = 'plugin-market'

/** Plugins requested per page; the market accepts at most 100. */
const PAGE_SIZE = 100

function text(value: MarketListingEntry['description']): string {
  if (value === undefined) return ''
  return typeof value === 'string' ? value : value.en
}

function permissionTags(declared: NonNullable<MarketListingVersion['permissions']>, verified: boolean): string[] {
  return [
    `effect:${declared.effect}`,
    ...declared.secrets ? ['secrets'] : [],
    ...declared.dataDestinations.map(destination => `data:${destination}`),
    ...verified ? [] : ['unverified'],
  ]
}

function toEntry(plugin: MarketListingEntry): CapabilityEntry | undefined {
  const version = plugin.versions.find(candidate => candidate.version === plugin.defaultVersion)
  if (version === undefined) return undefined
  const verified = version.trust === 'verified'
  const declared = version.permissions
  const tags = declared === undefined ? ['undeclared'] : permissionTags(declared, verified)
  const signedBy = verified ? version.permissionsSignature?.publisher : undefined
  return {
    id: capabilityEntryId('plugin', plugin.name, version.version),
    kind: 'plugin',
    name: plugin.name,
    description: text(plugin.description),
    publisher: signedBy ?? plugin.author ?? 'unknown',
    publisherEvidence: signedBy === undefined ? 'none' : 'signature',
    version: version.version,
    digest: version.source.type === 'git' ? `git:${version.source.commit}` : undefined,
    installTarget: version.install,
    permissions: tags,
    network: declared?.domains ?? [],
    credentials: declared?.secrets === true ? ['secret-store'] : [],
    costNotes: '',
  }
}

/**
 * Build the plugin market source. Each index is read page by page; an index that fails is rejected as one item, and
 * the read fails only when every index failed.
 * @param market - the `ctx.pluginMarket` service.
 * @returns the source; its reads reject with `CAPABILITY_SOURCE_UNREACHABLE` when at least one index is configured and none could be read.
 */
export function marketSource(market: MarketPort): CapabilitySource {
  return {
    name: MARKET_SOURCE,
    async read(signal) {
      const indexes = market.listIndexes()
      const entries: CapabilityEntry[] = []
      const rejected: RejectedItem[] = []
      let failed = 0
      for (const [position, index] of indexes.entries()) {
        const label = `index ${position + 1}`
        if (index.error !== undefined) {
          failed += 1
          rejected.push({ item: label, reason: 'the configured index address is unusable' })
          continue
        }
        try {
          await readIndex(market, index.url, label, signal, entries, rejected)
        } catch (error: unknown) {
          if (signal.aborted) throw signal.reason
          failed += 1
          rejected.push({ item: label, reason: `the index could not be read (${errorCode(error)})` })
        }
      }
      if (indexes.length > 0 && failed === indexes.length) {
        throw new CapabilityError('No configured plugin market index could be read.', 'CAPABILITY_SOURCE_UNREACHABLE')
      }
      return { entries, rejected }
    },
  }
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'unknown'
}

async function readIndex(
  market: MarketPort,
  url: string,
  label: string,
  signal: AbortSignal,
  entries: CapabilityEntry[],
  rejected: RejectedItem[],
): Promise<void> {
  let offset: number | null = 0
  let fetchedAt: number | undefined
  while (offset !== null) {
    signal.throwIfAborted()
    const page: MarketSearchResult = await market.search(url, {
      sort: { kind: 'index' },
      offset,
      limit: PAGE_SIZE,
      ...fetchedAt === undefined ? {} : { fetchedAt },
    })
    fetchedAt = page.fetchedAt
    for (const plugin of page.entries) {
      const entry = toEntry(plugin)
      if (entry === undefined) rejected.push({ item: `${label} ${plugin.name}`, reason: 'no version is compatible with this installation' })
      else entries.push(entry)
    }
    offset = page.nextOffset
  }
}
