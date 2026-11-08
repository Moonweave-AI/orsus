/** Anonymous ActivityPub actor outbox reads. */
import type { FeedInputAdapter } from '../input-routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../types.ts'
import { vivaldiPublicActor } from './vivaldi-activitypub.ts'

const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public'

const WEBFINGER_PATH = '/.well-known/webfinger'

function actorInput(input: string): URL | undefined {
  const handle = /^@?([a-z\d_.-]+)@([a-z\d.-]+)$/i.exec(input)
  const name = handle?.[1]
  const domain = handle?.[2]
  if (!name || !domain) return URL.parse(input) ?? undefined
  const url = URL.parse(`https://${domain}${WEBFINGER_PATH}`)
  if (!url) return undefined
  url.searchParams.set('resource', `acct:${name}@${url.hostname}`)
  return url
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : {}
}

function sameOrigin(value: unknown, origin: URL): URL | undefined {
  if (typeof value !== 'string') return undefined
  const url = URL.parse(value)
  return url?.origin === origin.origin && !url.username && !url.password && !url.hash ? url : undefined
}

async function actorDocument(input: URL, get: (url: URL) => Promise<string>): Promise<Record<string, unknown>> {
  const resource = input.pathname === WEBFINGER_PATH ? input.searchParams.get('resource') : null
  if (!resource) return fields(JSON.parse(await get(input)))
  const descriptor = fields(JSON.parse(await get(input)))
  if (typeof descriptor.subject !== 'string' || descriptor.subject.toLowerCase() !== resource.toLowerCase() || !Array.isArray(descriptor.links)) {
    throw new Error('Invalid WebFinger subject')
  }
  const link = descriptor.links.map(fields).find(link =>
    link.rel === 'self' && typeof link.type === 'string'
    && /^(?:application\/activity\+json|application\/ld\+json)(?:;|$)/.test(link.type))
  const actor = sameOrigin(link?.href, input)
  if (!actor || actor.pathname === WEBFINGER_PATH) throw new Error('Missing same-origin WebFinger actor')
  return fields(JSON.parse(await get(actor)))
}

function publiclyListed(value: unknown): boolean {
  const audiences: unknown[] = Array.isArray(value) ? value : [value]
  return audiences.some(audience => audience === PUBLIC || audience === 'Public' || audience === 'as:Public')
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.slice(0, 4096).replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim() || undefined
}

function attributedTo(value: unknown, actor: URL): boolean {
  const values: unknown[] = Array.isArray(value) ? value : [value]
  return values.some((entry) => {
    const link = fields(entry)
    return entry === actor.href || link.id === actor.href || (link.type === 'Link' && link.href === actor.href)
  })
}

function items(page: Record<string, unknown>, actor: URL, retainBody = false): readonly ParsedFeedItem[] {
  if (!Array.isArray(page.orderedItems)) throw new Error('Missing ActivityPub outbox entries')
  const seen = new Set<string>()
  return page.orderedItems.flatMap((value: unknown): ParsedFeedItem[] => {
    const activity = fields(value)
    if (activity.type !== 'Create' || activity.actor !== actor.href) return []
    const object = fields(activity.object)
    if (!publiclyListed(object.to ?? activity.to)) return []
    if (retainBody && object.attributedTo !== undefined && !attributedTo(object.attributedTo, actor)) return []
    const id = sameOrigin(object.id, actor)
    if (!id || seen.has(id.href)) return []
    seen.add(id.href)
    const url = sameOrigin(object.url, actor)?.href ?? id.href
    const warning = text(object.summary)
    const hidden = (typeof object.summary === 'string' && !!object.summary.trim()) || object.sensitive === true
    const content = hidden ? undefined : text(object.content)
    const title = text(object.name) ?? warning ?? content ?? url
    const publishedAt = typeof object.published === 'string' ? object.published : undefined
    return [{
      id: id.href, title, url, ...(publishedAt && { publishedAt }), ...(content && content !== title && { summary: content }),
      ...(retainBody && content && typeof object.content === 'string' && { content: { text: object.content, format: 'html' } }),
    }]
  })
}

function selectedFlow(url: URL): FeedFlow {
  const flow = url.searchParams.get('cantilune-flow') === 'following' ? 'F2' : 'F5'
  url.searchParams.delete('cantilune-flow')
  return flow
}

async function outboxItems(actor: URL, profile: Record<string, unknown>,
  get: (url: URL) => Promise<string>): Promise<readonly ParsedFeedItem[]> {
  const outboxUrl = sameOrigin(profile.outbox, actor)
  if (!outboxUrl || outboxUrl.href === actor.href) return []
  const outbox = fields(JSON.parse(await get(outboxUrl)))
  if (outbox.type !== 'OrderedCollection') return []
  if (Array.isArray(outbox.orderedItems)) return items(outbox, actor)
  if (outbox.totalItems === 0) return []
  const pageUrl = sameOrigin(outbox.first, actor)
  if (!pageUrl || pageUrl.href === outboxUrl.href || pageUrl.href === actor.href) return []
  const page = fields(JSON.parse(await get(pageUrl)))
  if (page.type !== 'OrderedCollectionPage') return []
  return items(page, actor)
}

function followedActors(page: Record<string, unknown>, origin: URL): URL[] {
  const values = Array.isArray(page.orderedItems) ? page.orderedItems : Array.isArray(page.items) ? page.items : []
  const actors: URL[] = []
  for (const value of values) {
    if (actors.length >= 3) break
    const href = typeof value === 'string' ? value : fields(value).id
    const actor = sameOrigin(href, origin)
    if (actor) actors.push(actor)
  }
  return actors
}

async function followingItems(profile: Record<string, unknown>, origin: URL,
  get: (url: URL) => Promise<string>): Promise<readonly ParsedFeedItem[]> {
  const followingUrl = sameOrigin(profile.following, origin)
  if (!followingUrl) throw new Error('Missing same-origin ActivityPub following collection')
  const collection = fields(JSON.parse(await get(followingUrl)))
  if (collection.type !== 'OrderedCollection' && collection.type !== 'Collection') {
    throw new Error('Invalid ActivityPub following collection')
  }
  let page = collection
  if (!Array.isArray(collection.orderedItems) && !Array.isArray(collection.items)) {
    if (collection.totalItems === 0) return []
    const pageUrl = sameOrigin(collection.first, origin)
    if (!pageUrl || pageUrl.href === followingUrl.href) throw new Error('Cyclic ActivityPub following page')
    page = fields(JSON.parse(await get(pageUrl)))
  }
  const merged: ParsedFeedItem[] = []
  const self = sameOrigin(profile.id, origin)?.href
  for (const actor of followedActors(page, origin)) {
    if (actor.href === self) continue
    try {
      const followed = fields(JSON.parse(await get(actor)))
      const id = sameOrigin(followed.id, origin)
      if (!id) continue
      merged.push(...await outboxItems(id, followed, get))
    } catch (error) {
      if (!(error instanceof Error)) throw error
      // A followed actor with no public outbox stays out of the merged timeline.
    }
  }
  return merged.sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? '')).slice(0, 30)
}

/** ActivityPub actor selection retains available public outbox text and respects content warnings. */
export const activityPubInput: FeedInputAdapter = {
  input: 'actor', flows: ['F2', 'F5'], format: 'json', negotiation: 'activitypub', maxRequests: 12,
  resolve(input, flow) {
    const url = actorInput(input)
    if (!url || (flow !== 'F2' && flow !== 'F5')) return undefined
    if (flow === 'F2') url.searchParams.set('cantilune-flow', 'following')
    return url
  },
  async read(url, get) {
    const target = new URL(url.href)
    const flow = selectedFlow(target)
    if (flow === 'F5') {
      const native = await vivaldiPublicActor(target, get)
      if (native !== undefined) return native
    }
    const profile = await actorDocument(target, get)
    const actor = sameOrigin(profile.id, target)
    if (!actor) throw new Error('Missing same-origin ActivityPub outbox')
    if (flow === 'F2') return followingItems(profile, target, get)
    const outboxUrl = sameOrigin(profile.outbox, target)
    if (!outboxUrl || actor.href === outboxUrl.href) throw new Error('Missing same-origin ActivityPub outbox')
    const outbox = fields(JSON.parse(await get(outboxUrl)))
    if (outbox.type !== 'OrderedCollection') throw new Error('Invalid ActivityPub outbox')
    if (Array.isArray(outbox.orderedItems)) return items(outbox, actor, true)
    if (outbox.totalItems === 0) return []
    const pageUrl = sameOrigin(outbox.first, target)
    if (pageUrl?.href === outboxUrl.href || pageUrl?.href === actor.href) throw new Error('Cyclic ActivityPub outbox page')
    const page = pageUrl ? fields(JSON.parse(await get(pageUrl))) : fields(outbox.first)
    if (page.type !== 'OrderedCollectionPage') throw new Error('Invalid ActivityPub outbox page')
    return items(page, actor, true)
  },
}
