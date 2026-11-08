/** Current native Home operations, friend relationships and authoritative daily posting state. */
import protobuf from 'protobufjs'
import { defaultTreeAdapter, html, serializeOuter } from 'parse5'
import { z } from 'zod'
import { FeedAccountError } from '../../account-errors.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { requestBeRealNativeRpc, type BeRealNativeRpcTransport } from './bereal-native-rpc.ts'

const root = protobuf.Root.fromJSON({ nested: {
  Empty: { fields: {} },
  StateRequest: { fields: { knownEntities: { id: 2, type: 'Empty' } } },
  HomeRequest: { fields: { refreshMode: { id: 11, type: 'string' } } },
  Moment: { fields: { id: { id: 1, type: 'string' } } },
  Timestamp: { fields: { seconds: { id: 1, type: 'int64' }, nanos: { id: 2, type: 'int32' } } },
  Media: { fields: { url: { id: 1, type: 'string' }, type: { id: 4, type: 'int32' } } },
  User: { fields: { id: { id: 1, type: 'string' }, username: { id: 3, type: 'string' } } },
  Tag: { fields: { targetedUserId: { id: 1, type: 'string' }, isUntagged: { id: 5, type: 'bool' }, type: { id: 6, type: 'int32' } } },
  Post: { fields: { id: { id: 1, type: 'string' }, userId: { id: 2, type: 'string' }, momentId: { id: 3, type: 'string' },
    primary: { id: 4, type: 'Media' }, secondary: { id: 5, type: 'Media' }, tags: { id: 12, type: 'Tag', rule: 'repeated' },
    caption: { id: 13, type: 'string' },
    visibilities: { id: 18, type: 'int32', rule: 'repeated' }, postedAt: { id: 21, type: 'Timestamp' } } },
  Entities: { fields: { users: { id: 1, type: 'User', rule: 'repeated' }, posts: { id: 2, type: 'Post', rule: 'repeated' } } },
  Relationship: { fields: { graphType: { id: 1, type: 'int32' }, sourceId: { id: 2, type: 'string' },
    targetId: { id: 3, type: 'string' }, isInverse: { id: 4, type: 'bool' } } },
  Member: { fields: { id: { id: 1, type: 'string' }, isSponsored: { id: 3, type: 'bool' } } },
  Add: { fields: { posts: { id: 1, type: 'Member', rule: 'repeated' }, ad: { id: 2, type: 'Empty' } } },
  Delete: { fields: { posts: { id: 1, type: 'Member', rule: 'repeated' } } },
  Operation: { fields: { add: { id: 1, type: 'Add' }, delete: { id: 2, type: 'Delete' },
    clear: { id: 3, type: 'Empty' }, terminate: { id: 4, type: 'Empty' } } },
  Error: { fields: { statusCode: { id: 1, type: 'int64' } } },
  State: { fields: { moment: { id: 4, type: 'Moment' }, errors: { id: 6, type: 'Error', rule: 'repeated' },
    postIds: { id: 8, type: 'string', rule: 'repeated' } } },
  Home: { fields: { entities: { id: 2, type: 'Entities' }, relationships: { id: 3, type: 'Relationship', rule: 'repeated' },
    operations: { id: 4, type: 'Operation', rule: 'repeated' }, errors: { id: 5, type: 'Error', rule: 'repeated' },
    completeGraphs: { id: 6, type: 'int32', rule: 'repeated' } } },
} })
const identifier = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/u)
const media = z.object({ url: z.string(), type: z.number().int() }).nullable()
const post = z.object({ id: identifier, userId: identifier, momentId: identifier, primary: media, secondary: media,
  tags: z.array(z.object({ targetedUserId: z.string(), isUntagged: z.boolean(), type: z.number().int() })),
  caption: z.string(), visibilities: z.array(z.number().int()),
  postedAt: z.object({ seconds: z.number().int().nonnegative(), nanos: z.number().int().min(0).max(999_999_999) }).nullable() })
const member = z.object({ id: identifier, isSponsored: z.boolean() })
const operation = z.object({ add: z.object({ posts: z.array(member), ad: z.object({}).nullable() }).nullable(),
  delete: z.object({ posts: z.array(member) }).nullable(), clear: z.object({}).nullable(), terminate: z.object({}).nullable() })
const state = z.object({ moment: z.object({ id: identifier }).nullable(), postIds: z.array(identifier), errors: z.array(z.object({})) })
const home = z.object({
  entities: z.object({ users: z.array(z.object({ id: identifier, username: z.string() })), posts: z.array(post) }).nullable(),
  relationships: z.array(z.object({ graphType: z.number().int(), sourceId: z.string(), targetId: z.string(), isInverse: z.boolean() })),
  operations: z.array(operation), errors: z.array(z.object({})), completeGraphs: z.array(z.number().int()) })

function nativeMedia(value: z.infer<typeof media>): string {
  if (!value || ![1, 2].includes(value.type)) throw new FeedAccountError('protocol')
  const url = URL.parse(value.url)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
    || !['cdn-us1.bereal.network', 'cdn-eu1.bereal.network', 'cdn.bereal.network', 'storage.bere.al'].includes(url.hostname)) throw new FeedAccountError('protocol')
  const element = defaultTreeAdapter.createElement(value.type === 1 ? 'img' : 'video', html.NS.HTML,
    [{ name: 'src', value: url.href }, ...(value.type === 1 ? [{ name: 'alt', value: '' }] : [{ name: 'controls', value: '' }])])
  return serializeOuter(element)
}

function postBody(value: z.infer<typeof post>): string {
  const caption = defaultTreeAdapter.createElement('p', html.NS.HTML, [])
  defaultTreeAdapter.insertText(caption, value.caption)
  return [value.caption.trim() ? serializeOuter(caption) : '', nativeMedia(value.primary), nativeMedia(value.secondary)].filter(Boolean).join('\n')
}

function unique<T extends { id: string }>(values: T[]): Map<string, T> {
  const result = new Map<string, T>()
  for (const value of values) {
    if (result.has(value.id)) throw new FeedAccountError('protocol')
    result.set(value.id, value)
  }
  return result
}

/** Read a fresh native Home page and select its verified friend posts without view/progress mutations. */
export class BeRealNativeHome {
  /** @param maxResponseBytes - Existing Feed response limit.
   * @param transport - Host unary carrier; omitted uses the installed process dispatcher.
   */
  constructor(private readonly maxResponseBytes: number, private readonly transport: BeRealNativeRpcTransport = requestBeRealNativeRpc) {}

  /** Apply current native posting-state, feed-operation, friendship and visibility checks.
   * @param actorId - Canonical actor confirmed by authenticated person/me.
   * @param selected - Exact friend username for F5; omitted for F2.
   * @param maxItems - Existing Feed item limit, applied after native membership selection.
   * @param headers - Current metadata and bearer token for this verified actor.
   * @param signal - Account epoch, plugin and caller cancellation with a request deadline.
   * @returns Native current-page friend posts; unknown access state and empty selections reject.
   */
  async collect(actorId: string, selected: string | undefined, maxItems: number, headers: Readonly<Record<string, string>>,
    signal: AbortSignal): Promise<ParsedFeedItem[]> {
    const page = await this.call('HomeRequest', 'Home', '/public.home.v2.FeedService/GetHomeFeed', { refreshMode: 'hard_refresh' },
      { ...headers, 'bereal-flag-close-friends-ranking': 'true' }, signal, home)
    const current = await this.call('StateRequest', 'State', '/public.home.v2.StateService/GetMyState', { knownEntities: {} }, headers, signal, state)
    if (current.errors.length || !current.moment) throw new FeedAccountError('unavailable')
    if (page.errors.length || !page.entities || !page.completeGraphs.includes(13)) throw new FeedAccountError('unavailable')
    const friends = new Set<string>(), blocked = new Set<string>()
    for (const relation of page.relationships) {
      if (![2, 13].includes(relation.graphType)) continue
      const effectiveSource = relation.sourceId.trim() || actorId
      const [source, target] = relation.isInverse ? [relation.targetId, effectiveSource] : [effectiveSource, relation.targetId]
      if (!identifier.safeParse(source).success || !identifier.safeParse(target).success) throw new FeedAccountError('protocol')
      if (relation.graphType === 13 && source === actorId) friends.add(target)
      if (relation.graphType === 2 && (source === actorId || target === actorId)) blocked.add(source === actorId ? target : source)
    }
    const users = unique(page.entities.users), posts = unique(page.entities.posts), ordered = new Map<string, boolean>()
    for (const update of page.operations) {
      if ([update.add, update.delete, update.clear, update.terminate].filter(value => value !== null).length > 1) throw new FeedAccountError('protocol')
      if (update.clear) ordered.clear()
      else if (update.delete) for (const entry of update.delete.posts) ordered.delete(entry.id)
      else if (update.add && update.add.ad === null) for (const entry of update.add.posts) ordered.set(entry.id, entry.isSponsored)
    }
    const items: ParsedFeedItem[] = []
    let locked = false
    for (const [id, sponsored] of ordered) {
      if (sponsored) continue
      const value = posts.get(id)
      if (!value) throw new FeedAccountError('protocol')
      if (value.userId === actorId || !friends.has(value.userId) || blocked.has(value.userId)
        || !value.visibilities.includes(2) || value.visibilities.includes(1) || value.visibilities.includes(3)) continue
      const author = users.get(value.userId)
      if (!author || !/^[A-Za-z0-9_.-]{1,50}$/u.test(author.username)) throw new FeedAccountError('protocol')
      if (selected && selected.toLowerCase() !== author.username.toLowerCase()) continue
      const tagged = value.tags.some(tag => [1, 2].includes(tag.type) && tag.targetedUserId === actorId)
      if (!current.postIds.length && !tagged && value.momentId === current.moment.id) { locked = true; continue }
      if (!value.postedAt) throw new FeedAccountError('protocol')
      const date = new Date(value.postedAt.seconds * 1000 + Math.floor(value.postedAt.nanos / 1_000_000))
      if (!Number.isFinite(date.getTime())) throw new FeedAccountError('protocol')
      items.push({ id: value.id, title: value.caption.trim() || `@${author.username}`, url: `https://bere.al/${author.username}`,
        publishedAt: date.toISOString(), content: { text: postBody(value), format: 'html' } })
    }
    signal.throwIfAborted()
    if (!items.length) throw new FeedAccountError(locked ? 'denied' : 'unavailable')
    return items.slice(0, maxItems)
  }

  private async call<T>(requestType: string, responseType: string, method: Parameters<BeRealNativeRpcTransport>[0]['method'],
    values: object, headers: Readonly<Record<string, string>>, signal: AbortSignal, schema: z.ZodType<T>): Promise<T> {
    const codec = root.lookupType(requestType)
    const bytes = await this.transport({ method, headers, body: codec.encode(codec.create(values)).finish(), signal,
      maxResponseBytes: this.maxResponseBytes })
    signal.throwIfAborted()
    if (bytes.length > this.maxResponseBytes) throw new FeedAccountError('protocol')
    let value: unknown
    try {
      const reply = root.lookupType(responseType)
      value = reply.toObject(reply.decode(bytes), { defaults: true, longs: Number })
    } catch (error) {
      if (!(error instanceof Error)) throw error
      throw new FeedAccountError('protocol')
    }
    const parsed = schema.safeParse(value)
    if (!parsed.success) throw new FeedAccountError('protocol')
    return parsed.data
  }
}
