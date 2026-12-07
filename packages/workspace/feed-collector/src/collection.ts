/** Shared bounded search and read projections for retained feed snapshots. */
import { createHash } from 'node:crypto'
import { brandString } from '@moonweaveai/cantilune-brand'
import { detectMediaType } from './media-extract.ts'
import type {
  FeedFlow, FeedIndexProvider, FeedItemRef, FeedItemResult, FeedReadResult, FeedSearchHit, FeedSearchRequest,
  FeedSearchResult, FeedSourceId, ParsedFeedItem,
} from './types.ts'

export { decodeGmailOriginal } from './gmail-original.ts'

type Snapshot = Extract<FeedReadResult, { status: 'ok' }>

/** A retained snapshot and the source selection that produced it. */
export interface FeedCollectionSnapshot {
  source: FeedSourceId
  flow: FeedFlow
  resource?: string | undefined
  /** Current account identity fence, when the snapshot used a signed-in session. */
  accountKey?: string | undefined
  /** Search terms distinguish transient query snapshots. */
  nativeQuery?: string | undefined
  /** External index responsible for the query, when present. */
  indexProvider?: FeedIndexProvider | undefined
  snapshot: Snapshot
}

type RetainedItem = { entry: FeedCollectionSnapshot; result: Extract<FeedItemResult, { status: 'ok' }> }

function projection({ source, flow, resource, accountKey, nativeQuery, indexProvider, snapshot }: FeedCollectionSnapshot,
  item: ParsedFeedItem): FeedSearchHit {
  const { content: _body, ref: _ref, ...metadata } = item
  const scope = accountKey === undefined && nativeQuery === undefined ? [] : [accountKey ?? null, nativeQuery ?? null]
  const index = indexProvider === undefined ? [] : [indexProvider]
  const digest = createHash('sha256').update(JSON.stringify([source, flow, resource ?? null, metadata, _body ?? null, ...scope, ...index])).digest('hex')
  const ref = brandString<FeedItemRef>(digest)
  return { source, ...(indexProvider === undefined ? { flow } : { origin: indexProvider }), ref,
    fetchedAt: snapshot.fetchedAt, item: { ...metadata, ref } }
}

function matches(item: ParsedFeedItem, terms: readonly string[]): boolean {
  if (terms.length === 0) return true
  const text = [
    item.title, item.summary, item.excerpt, item.bodyText, item.author, item.sourceName,
    ...(item.tags ?? []), item.content?.text,
  ].filter(Boolean).join('\n').normalize('NFKC').toLowerCase()
  return terms.every(term => text.includes(term))
}

function relevanceScore(item: ParsedFeedItem, terms: readonly string[]): number {
  if (terms.length === 0) return 0
  const title = item.title.normalize('NFKC').toLowerCase()
  const meta = [item.author, item.sourceName, ...(item.tags ?? [])].filter(Boolean).join(' ').normalize('NFKC').toLowerCase()
  const preview = [item.excerpt, item.summary].filter(Boolean).join(' ').normalize('NFKC').toLowerCase()
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) score += 10
    if (meta.includes(term)) score += 5
    if (preview.includes(term)) score += 3
  }
  return score
}

function timestamp(hit: FeedSearchHit): number {
  const published = Date.parse(hit.item.publishedAt ?? '')
  return Number.isFinite(published) ? published : Date.parse(hit.fetchedAt)
}

/** Bounded in-memory snapshots combined with caller-owned durable snapshots at read time. */
export class FeedCollection {
  private readonly latest = new Map<string, { entry: FeedCollectionSnapshot; bytes: number }>()
  private bytes = 0

  /** @param maxBytes - Limit for retained snapshots and an individual search response. */
  constructor(private readonly maxBytes: number) {}

  /**
   * Remove item bodies from an ordinary snapshot and attach retained item references.
   * @param entry - Selected source and retained snapshot.
   * @returns Snapshot metadata suitable for clients.
   */
  project(entry: FeedCollectionSnapshot): Snapshot {
    return { ...entry.snapshot, items: entry.snapshot.items.map(item => projection(entry, item).item) }
  }

  /**
   * Replace the latest transient snapshot for the selected stream.
   * @param source - Catalog identity.
   * @param flow - Selected stream.
   * @param resource - Optional selector used to read the stream.
   * @param snapshot - Latest successful result.
   * @param accountKey - Identity fence for a signed-in collection.
   * @param nativeQuery - Search terms for a transient result.
   * @param indexProvider - External index responsible for the query.
   * @returns Client metadata with references if the snapshot fit the retention limit.
   */
  retain(source: FeedSourceId, flow: FeedFlow, resource: string | undefined, snapshot: Snapshot, accountKey?: string, nativeQuery?: string,
    indexProvider?: FeedIndexProvider): Snapshot {
    const key = JSON.stringify([source, flow, resource ?? null, nativeQuery ?? null, indexProvider ?? null])
    const entry = { source, flow, resource, snapshot, accountKey, nativeQuery, indexProvider }
    const bytes = Buffer.byteLength(JSON.stringify(entry))
    this.remove(key)
    if (bytes > this.maxBytes) {
      return { ...snapshot, items: snapshot.items.map(({ content: _content, ref: _ref, ...item }) => item) }
    }
    for (const expired of this.latest.keys()) {
      if (this.bytes + bytes <= this.maxBytes) break
      this.remove(expired)
    }
    this.latest.set(key, { entry, bytes })
    this.bytes += bytes
    return this.project(entry)
  }

  /**
   * Remove transient entries for a disconnected source.
   * @param source - Catalog identity.
   * @param flows - Restrict removal to these flows when supplied.
   * @param resource - Restrict removal to an exact selected resource when supplied.
   */
  removeSource(source: FeedSourceId, flows?: readonly FeedFlow[], resource?: string): void {
    for (const [key, { entry }] of this.latest) {
      if (entry.source === source && (flows === undefined || flows.includes(entry.flow))
        && (resource === undefined || entry.resource === resource)) this.remove(key)
    }
  }

  private remove(key: string): void {
    const previous = this.latest.get(key)
    if (previous === undefined) return
    this.bytes -= previous.bytes
    this.latest.delete(key)
  }

  /**
   * List in-memory snapshots before the caller applies its account visibility check.
   * @returns Transient snapshots with their recorded account scopes.
   */
  snapshots(): readonly FeedCollectionSnapshot[] {
    return [...this.latest.values()].map(value => value.entry)
  }

  /**
   * Filter collected snapshots or present one provider query result.
   * @param request - Scope, terms, and result limit.
   * @param durable - Additional visible snapshots, or the completed provider query snapshot.
   * @returns A bounded result preserving provider order for platform and index queries.
   */
  search(request: FeedSearchRequest, durable: readonly FeedCollectionSnapshot[] = []): FeedSearchResult {
    if (request.mode === 'web') return { status: 'unavailable', reason: 'web-provider' }
    const limit = request.limit ?? 20
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || request.query.length > 512) return { status: 'failed' }
    const terms = request.query.trim().normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean)
    const localMode = request.mode === 'collected' || request.mode === 'all'
    if (!localMode && (request.source === undefined || terms.length === 0)) return { status: 'failed' }
    const latest = localMode ? [...durable, ...this.snapshots().filter(entry => entry.accountKey === undefined)] : durable
    const hits = new Map<FeedItemRef, { hit: FeedSearchHit; score: number }>()
    for (const entry of latest) {
      if ((request.source !== undefined && entry.source !== request.source) || (request.flow !== undefined
        && entry.flow !== request.flow)) continue
      for (const item of entry.snapshot.items) {
        if (localMode && !matches(item, terms)) continue
        if (request.mediaType !== undefined) {
          const itemType = detectMediaType({
            explicit: item.mediaType,
            url: item.url,
            videoUrl: item.videoUrl,
            coverUrl: item.coverUrl,
            images: item.images,
            textLength: (item.bodyText ?? item.excerpt ?? item.summary ?? '').length,
            sourceName: item.sourceName,
          })
          if (itemType !== request.mediaType) continue
        }
        const hit = projection(entry, item)
        const score = localMode ? relevanceScore(item, terms) : 0
        const previous = hits.get(hit.ref)
        if (previous === undefined || previous.hit.fetchedAt < hit.fetchedAt) hits.set(hit.ref, { hit, score })
      }
    }
    const candidates = [...hits.values()]
    if (localMode) {
      candidates.sort((left, right) =>
        right.score - left.score || timestamp(right.hit) - timestamp(left.hit) || left.hit.ref.localeCompare(right.hit.ref))
    }
    const result: Extract<FeedSearchResult, { status: 'ok' }> = { status: 'ok', mode: request.mode, items: [], truncated: true }
    let bytes = Buffer.byteLength(JSON.stringify(result))
    for (const { hit } of candidates.slice(0, limit)) {
      bytes += Buffer.byteLength(JSON.stringify(hit)) + (result.items.length === 0 ? 0 : 1)
      if (bytes + 1 > this.maxBytes) break
      result.items.push(hit)
    }
    result.truncated = result.items.length < candidates.length
    return result
  }

  /**
   * Read the body or summary of one retained revision without following a link.
   * @param ref - Reference returned by collection or search.
   * @param durable - Additional visible durable snapshots.
   * @returns Item details or an unavailable outcome after eviction.
   */
  readItem(ref: FeedItemRef, durable: readonly FeedCollectionSnapshot[] = []): FeedItemResult {
    return this.lookup(ref, durable)?.result ?? { status: 'unavailable' }
  }

  /**
   * Find a retained item together with the selection that supplied it.
   * @param ref - Reference returned by collection or search.
   * @param visible - Additional snapshots that passed the caller's account visibility checks.
   * @returns The item and its selection, or undefined after eviction or loss of visibility.
   */
  lookup(ref: FeedItemRef, visible: readonly FeedCollectionSnapshot[]): RetainedItem | undefined {
    for (const entry of [...this.snapshots().filter(entry => entry.accountKey === undefined), ...visible]) {
      for (const item of entry.snapshot.items) {
        const hit = projection(entry, item)
        if (hit.ref !== ref) continue
        const content: RetainedItem['result']['content'] = item.content ? { kind: 'full', ...item.content }
          : item.summary ? { kind: 'summary', text: item.summary, format: 'text' } : { kind: 'unavailable' }
        return { entry, result: { status: 'ok', hit, content } }
      }
    }
  }
}
