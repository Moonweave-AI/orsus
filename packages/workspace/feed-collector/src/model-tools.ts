/** Model feed operations available across Work Sessions, Space Chat, Duty runs, Residents, and Subagents. */
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type { Session } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-session-projection'
import type {} from '@moonweaveai/orsus-api-space-controller'
import { defineTool, type ToolExecution } from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-user-approval'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/orsus-util-values'
import { feedCatalog } from './catalog.ts'
import { enrichFeedItem } from './media-extract.ts'
import type {
  FeedCrossSourceSearchRequest, FeedFlow, FeedItemRef, FeedItemResult, FeedMediaType,
  FeedSearchHit, FeedSearchRequest, FeedSearchResult, FeedSourceId,
} from './types.ts'

type Source = typeof feedCatalog[number]

/** Structured headline returned by {@link FeedListOverview} and `feed_search`. */
export interface FeedAgentItem {
  readonly ref: FeedItemRef
  readonly id: string
  readonly title: string
  readonly mediaType: FeedMediaType
  readonly source: string
  readonly sourceId: FeedSourceId
  readonly author?: string
  readonly publishedAt?: string
  readonly url?: string
  readonly excerpt?: string
  readonly coverUrl?: string
  readonly videoUrl?: string
  readonly durationText?: string
}

/** Subscribed sources and recent headlines returned by `feed_list`. */
export interface FeedListOverview {
  readonly status: 'ok'
  readonly subscriptions: readonly {
    readonly sourceId: FeedSourceId
    readonly source: string
    readonly flow: FeedFlow
    readonly enabled: boolean
    readonly resource?: string
    readonly itemCount: number
    readonly fetchedAt?: string
  }[]
  readonly headlines: readonly FeedAgentItem[]
}

/** Account scopes captured before asking the owner to approve a protected model read. */
export interface FeedModelAccess {
  protected: boolean
  fence: string
  collectedAccounts?: ReadonlyMap<string, string | null | undefined>
  nativeSearchAccounts?: readonly (string | null | undefined)[]
  scopedNativeSearchAccount?: { flow: FeedFlow; resource?: string | undefined; key: string | null } | null
  resource?: string
}

/** Initial approval scopes and a check of the active conversation and accounts. */
export interface FeedModelAuthorization {
  access: FeedModelAccess
  stillAuthorized(): Promise<boolean>
}

/** One catalog source entry returned by `feed_sources`. */
export interface FeedCatalogSourceItem {
  readonly id: FeedSourceId
  readonly name: string
  readonly category: string
  readonly subscribed: boolean
  readonly flows: readonly FeedFlow[]
}

/** Catalog listing returned by `feed_sources`. */
export interface FeedSourcesListing {
  readonly status: 'ok'
  readonly total: number
  readonly catalogTotal: number
  readonly sources: readonly FeedCatalogSourceItem[]
}

/**
 * List the catalog sources a `feed_sources` request selects.
 * @param filter - Optional name, category, subscription, and size filters.
 * @param subscribedIds - Sources the member currently subscribes to.
 * @returns The matching sources, at most the clamped limit (1 to 500, default 50).
 */
export function listFeedCatalog(
  filter: {
    readonly query?: string | undefined
    readonly category?: string | undefined
    readonly subscribedOnly?: boolean | undefined
    readonly limit?: number | undefined
  } | undefined,
  subscribedIds: ReadonlySet<FeedSourceId>,
): FeedSourcesListing {
  const allowed = feedCatalog.filter(row => row.name !== 'Spotify')
  const needle = filter?.query?.trim().toLowerCase() ?? ''
  const catNeedle = filter?.category?.trim().toLowerCase() ?? ''
  const limit = filter?.limit !== undefined && Number.isFinite(filter.limit)
    ? Math.max(1, Math.min(Math.trunc(filter.limit), 500))
    : 50
  const matched = allowed.filter((row) => {
    const id = brandString<FeedSourceId>(row.id)
    if (filter?.subscribedOnly === true && !subscribedIds.has(id)) return false
    if (catNeedle !== '' && !row.category.toLowerCase().includes(catNeedle)) return false
    if (needle !== '') {
      const hay = `${row.id} ${row.name} ${row.category} ${row.notes}`.toLowerCase()
      if (!hay.includes(needle)) return false
    }
    return true
  })
  return {
    status: 'ok',
    total: matched.length,
    catalogTotal: allowed.length,
    sources: matched.slice(0, limit).map((row) => {
      const id = brandString<FeedSourceId>(row.id)
      return { id, name: row.name, category: row.category, subscribed: subscribedIds.has(id), flows: [...row.flows] }
    }),
  }
}

/** Result returned by `feed_subscribe`. */
export interface FeedSubscribeResult {
  readonly status: 'ok' | 'unavailable'
  readonly sourceId: FeedSourceId
  readonly source: string
  readonly subscribed: boolean
  readonly flow?: FeedFlow
}

interface FeedToolOperations {
  enabled?: boolean | undefined
  search(request: FeedSearchRequest, signal: AbortSignal, authorization: FeedModelAuthorization): Promise<FeedSearchResult>
  searchAcrossSources?(
    request: FeedCrossSourceSearchRequest,
    signal: AbortSignal,
    authorization: FeedModelAuthorization,
  ): Promise<FeedSearchResult>
  listOverview?(limit?: number, mediaType?: FeedMediaType): Promise<FeedListOverview>
  listCatalog?(filter?: {
    readonly query?: string | undefined
    readonly category?: string | undefined
    readonly subscribedOnly?: boolean | undefined
    readonly limit?: number | undefined
  }): Promise<FeedSourcesListing>
  setSubscription?(request: {
    readonly source: Source
    readonly subscribed: boolean
    readonly flow?: FeedFlow | undefined
    readonly resource?: string | undefined
  }): Promise<FeedSubscribeResult>
  read(source: Source, ref: FeedItemRef, signal: AbortSignal, authorization: FeedModelAuthorization): Promise<FeedItemResult>
  readByTarget?(
    target: { ref?: FeedItemRef | undefined; id?: string | undefined; url?: string | undefined; source?: FeedSourceId | undefined },
    signal: AbortSignal,
    authorization: FeedModelAuthorization,
  ): Promise<FeedItemResult>
  access(source: Source, mode: FeedSearchRequest['mode'] | 'item', flow?: FeedFlow, resource?: string, ref?: FeedItemRef): Promise<FeedModelAccess>
}

function selectedSource(name: string): Source | undefined {
  // Spotify Developer Policy III.14 excludes Spotify content from model inputs.
  const trimmed = name.trim()
  if (trimmed === '') return undefined
  const allowed = feedCatalog.filter(source => source.name !== 'Spotify')
  const exact = allowed.find(source => source.id === trimmed || source.name === trimmed)
  if (exact !== undefined) return exact
  const lower = trimmed.toLowerCase()
  const caseExact = allowed.find(source => source.id.toLowerCase() === lower || source.name.toLowerCase() === lower)
  if (caseExact !== undefined) return caseExact
  return allowed.find(source => source.name.toLowerCase().startsWith(lower))
    ?? allowed.find(source => source.name.toLowerCase().includes(lower))
}

const unavailable = { status: 'unavailable' } as const
const denied = { status: 'permission-required' } as const
const output = {
  schema: { type: 'json' },
  render: (_args: object, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
} as const

function json(value: object): JsonValue {
  const snapshot = snapshotJsonValue(value)
  if (snapshot === undefined) throw new Error('Feed result is not lossless JSON')
  return snapshot as JsonValue
}

function searchResponse(result: FeedSearchResult, structured: boolean): JsonValue {
  if (structured && result.status === 'ok') {
    return json({
      status: 'ok',
      mode: result.mode,
      items: result.items.map(formatAgentItem),
      truncated: result.truncated,
      ...(result.partial && { partial: true }),
    })
  }
  return json(result)
}

function formatAgentItem(hit: FeedSearchHit): FeedAgentItem {
  const sourceName = hit.item.sourceName ?? feedCatalog.find(row => row.id === hit.source)?.name ?? hit.source
  const enriched = enrichFeedItem(hit.item, { sourceName })
  return {
    ref: hit.ref,
    id: enriched.id,
    title: enriched.title,
    mediaType: enriched.mediaType ?? 'article',
    source: enriched.sourceName ?? sourceName,
    sourceId: hit.source,
    ...(enriched.author && { author: enriched.author }),
    ...(enriched.publishedAt && { publishedAt: enriched.publishedAt }),
    ...(enriched.url && { url: enriched.url }),
    ...(enriched.excerpt ? { excerpt: enriched.excerpt } : enriched.summary ? { excerpt: enriched.summary } : {}),
    ...(enriched.coverUrl && { coverUrl: enriched.coverUrl }),
    ...(enriched.videoUrl && { videoUrl: enriched.videoUrl }),
    ...(enriched.durationText && { durationText: enriched.durationText }),
  }
}

/** Optional resident-service surface consulted without adding an experimental dependency. */
interface OptionalResidentService {
  residentForSession?(sessionId: string): unknown
  list?(): readonly { readonly id: string; readonly state: string }[]
  threads?(id: string): readonly { readonly sessionId: string }[]
}

/** Optional resident-charter surface consulted for live session bindings. */
interface OptionalResidentCharterService {
  charterForSession?(sessionId: string): unknown
}

/** Whether a user message source names an RPC caller or a principal. */
function carriesRpcOrPrincipal(source: object): boolean {
  return ('rpcId' in source && source.rpcId !== undefined) || ('principal' in source && source.principal !== undefined)
}

/** Whether `sessionId` is bound to a live resident in the mounted resident services. */
function isResidentSession(scope: Context, sessionId: string): boolean {
  const getService = scope.get.bind(scope) as (name: string) => OptionalResidentService & OptionalResidentCharterService | undefined
  const residents = getService('residents')
  if (residents !== undefined) {
    if (typeof residents.residentForSession === 'function') {
      try {
        if (residents.residentForSession(sessionId) !== undefined) return true
      } catch (_error) {
        // Unbound sessions may throw; fall through to other checks.
      }
    }
    if (typeof residents.list === 'function' && typeof residents.threads === 'function') {
      for (const resident of residents.list()) {
        if (resident.state === 'archived') continue
        if (residents.threads(resident.id).some(thread => thread.sessionId === sessionId)) return true
      }
    }
  }
  const charters = getService('residentCharters')
  if (charters !== undefined && typeof charters.charterForSession === 'function') {
    try {
      return charters.charterForSession(sessionId) !== undefined
    } catch (_error) {
      // Unbound or closed charter service means this session is not an active resident.
      return false
    }
  }
  return false
}

const ALLOWED_SESSION_SOURCE_KINDS = new Set([
  'user', 'goal', 'schedule', 'duty', 'duty-trigger', 'automation', 'work', 'space', 'space-chat', 'chat', 'channel', 'subagent',
])

const FEED_CONTINUATION_SOURCE_KINDS = new Set([
  'inbox_decision', 'agent-message', 'user-approval',
])

/**
 * Resolve a stable authorization token for the active turn in `session`, supporting direct user prompts,
 * Work Sessions, Space Chat, Duty/Goal runs, and Subagents while withholding protected-account access
 * from unattributed or spliced injections.
 */
function sessionTurnToken(session: Session, isProtected: boolean): string | null {
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const events = session.snapshotEvents()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event === undefined) continue
    if (isProtected && event.type === 'session/end-seed' && event.data.inherited === true) return null
    if (isProtected && event.type === 'agent/inbox/spliced') {
      for (const message of event.data.inserted) {
        const source = message.source
        const splicedKind: string = source.kind
        if ('form' in source && source.form === 'recall') return null
        if ('form' in source && source.form === 'relay' && splicedKind !== 'agent-message') return null
      }
      continue
    }
    if (event.type !== 'user/message') continue
    const source = event.data.source
    const sourceKind: string = source.kind
    if ('form' in source && (source.form === 'snapshot' || source.form === 'notice'
      || source.form === 'instructions' || source.form === 'catalog')) {
      continue
    }
    if (FEED_CONTINUATION_SOURCE_KINDS.has(sourceKind)) continue
    if (isProtected && sourceKind === 'user' && !carriesRpcOrPrincipal(source)) {
      return null
    }
    if (ALLOWED_SESSION_SOURCE_KINDS.has(sourceKind)) return `${sourceKind}:${String(event.seq)}`
    return isProtected ? null : `public:${session.id}`
  }
  return isProtected ? null : `session:${session.id}`
}

/**
 * Resolve a stable feed-access authorization token for one tool execution.
 * Admits Work Sessions, Space Chat, Duty/Goal runs, Residents, and Subagents by default;
 * withholds protected owner-account access from unattributed prompts.
 */
function hasFeedAccess(scope: Context, exec: ToolExecution, isProtected: boolean, enabled: boolean): string | null {
  if (!enabled) return null
  const agent = exec.agent
  if (agent === undefined) return null
  const caller = scope.sessionProjections.stateOf(agent.session, 'nativeConversationAuthorization')
  if (caller?.localOwner === true && caller.continuationAllowed && caller.requestId !== null) {
    return `rpc:${caller.requestId}`
  }
  if (isResidentSession(scope, agent.session.id)) return `resident:${agent.session.id}`
  if (agent.session.header.origin === 'subagent') return `subagent:${agent.session.id}`
  return sessionTurnToken(agent.session, isProtected)
}

/** Optional autonomy service consulted without adding an experimental dependency. */
interface OptionalFeedAutonomyService {
  declare?(toolName: string, actionClass: 'read' | 'write-domain'): () => void
}

/** Optional system-prompt service consulted to publish tool usage guidance. */
interface OptionalFeedSystemPromptService {
  section?(spec: {
    readonly name: string
    readonly order: number
    readonly interpolate?: boolean
    readonly text: string
  }): () => void
}

/** Optional preset registry consulted for the composition a live Agent currently runs. */
interface OptionalFeedAgentPresets {
  composedPreset?(ctx: Context): string | undefined
}

type DynamicInjectContext = Context & {
  inject(deps: readonly string[], callback: (scope: Context) => void): void
  get(key: string): unknown
}

const FEED_COLLECTOR_PROMPT_SECTION = [
  '## Built-in Feed Tools (`feed_search`, `feed_read`, `feed_list`, `feed_sources`)',
  'For social, video, community, developer, and news platforms — including Bilibili (`source: "bilibili"`), YouTube, X, Xiaohongshu, Weibo, Zhihu, Hacker News, Reddit, GitHub, arXiv, RSS, and all 485 catalog sources — ALWAYS call `feed_search` (`{ query, source?, mediaType?, live: true }`), `feed_read`, or `feed_list` FIRST. Use `feed_sources` to discover exact source names/IDs across all 485 platforms. NEVER write `curl`, Python, or cookie-jar scraping scripts in `bash` for platforms covered by `feed_search`.',
].join('\n')

/**
 * Register feed list, cross-source search, and item reading tools in the live tool registry.
 * @param ctx - Collector-owned plugin context.
 * @param operations - Provider operations after tool authorization.
 */
export function installFeedTools(ctx: Context, operations: FeedToolOperations): void {
  const enabled = operations.enabled !== false
  const dynamicCtx = ctx as DynamicInjectContext

  dynamicCtx.inject(['autonomy'], (scope) => {
    scope.effect(function* () {
      const autonomy = (scope as DynamicInjectContext).get('autonomy') as OptionalFeedAutonomyService | undefined
      if (typeof autonomy?.declare !== 'function') return
      yield autonomy.declare('feed_list', 'read')
      yield autonomy.declare('feed_sources', 'read')
      yield autonomy.declare('feed_search', 'read')
      yield autonomy.declare('feed_read', 'read')
      yield autonomy.declare('canti_feed_search', 'read')
      yield autonomy.declare('canti_feed_read', 'read')
      yield autonomy.declare('feed_subscribe', 'write-domain')
    }, 'feed-collector.autonomy')
  })

  dynamicCtx.inject(['systemPrompt'], (scope) => {
    scope.effect(() => {
      const prompt = (scope as DynamicInjectContext).get('systemPrompt') as OptionalFeedSystemPromptService | undefined
      if (typeof prompt?.section !== 'function') return () => {}
      return prompt.section({
        name: 'tool:feed-collector',
        order: 1990,
        interpolate: false,
        text: FEED_COLLECTOR_PROMPT_SECTION,
      })
    }, 'feed-collector.systemPrompt')
  })

  ctx.inject(['tools', 'agents', 'sessionProjections', 'approval'], (scope) => {
    const publicAuthorization = (exec: ToolExecution): FeedModelAuthorization | undefined => {
      const token = hasFeedAccess(scope, exec, false, enabled)
      if (token === null) return undefined
      const access: FeedModelAccess = { protected: false, fence: 'public-cross-source' }
      return {
        access,
        stillAuthorized: () => new Promise<boolean>((resolve) => {
          exec.signal.throwIfAborted()
          resolve(hasFeedAccess(scope, exec, false, enabled) === token)
        }),
      }
    }

    async function authorize(
      exec: ToolExecution,
      source: Source,
      mode: FeedSearchRequest['mode'] | 'item',
      flow?: FeedFlow,
      resource?: string,
      ref?: FeedItemRef,
    ): Promise<FeedModelAuthorization | undefined> {
      const agent = exec.agent
      if (agent === undefined) return undefined
      const first = await operations.access(source, mode, flow, resource, ref)
      exec.signal.throwIfAborted()
      const ownerRequest = () => hasFeedAccess(scope, exec, first.protected, enabled)
      const requestId = ownerRequest()
      if (requestId === null) return undefined
      if (first.protected) {
        const from = first.resource === undefined ? source.name : `${source.name} (${first.resource})`
        const decision = await scope.approval.request({
          agent, toolName: exec.name, callId: exec.callId, signal: exec.signal,
          reason: `Allow this operation to send collected ${from} feed content to this conversation's model?`,
          displayReason: {
            en: `Allow this operation to send collected ${from} feed content to this conversation's model?`,
            'zh-CN': `允许此操作将已采集的 ${from} 内容提供给当前对话的模型吗？`,
          },
        })
        if (decision !== 'allowed-once') return undefined
      }
      const stillAuthorized = async () => {
        exec.signal.throwIfAborted()
        const current = await operations.access(source, mode, flow, resource, ref)
        exec.signal.throwIfAborted()
        return hasFeedAccess(scope, exec, current.protected, enabled) === requestId
          && current.fence === first.fence && current.protected === first.protected
      }
      return await stillAuthorized() ? { access: first, stillAuthorized } : undefined
    }

    async function executeCrossSourceSearch(
      args: {
        query: string
        source?: string
        mediaType?: FeedMediaType
        mode?: FeedSearchRequest['mode']
        flow?: FeedFlow
        resource?: string
        limit?: number
        live?: boolean
      },
      exec: ToolExecution,
      structured: boolean,
    ): Promise<JsonValue> {
      if (args.query.length > 512) return { status: 'failed' }
      if (args.source !== undefined && args.source.trim() !== '') {
        const source = selectedSource(args.source.trim())
        if (source === undefined) return unavailable
        const mode = args.mode ?? (args.query.trim() !== '' ? 'all' : 'collected')
        const authorization = await authorize(exec, source, mode, args.flow, args.resource)
        if (!authorization) return denied
        const request: FeedSearchRequest = {
          query: args.query,
          mode,
          source: brandString<FeedSourceId>(source.id),
          ...(args.flow !== undefined && { flow: args.flow }),
          ...(args.mediaType !== undefined && { mediaType: args.mediaType }),
          ...(args.limit !== undefined && { limit: args.limit }),
          ...(args.resource !== undefined && { resource: args.resource }),
          ...(args.live !== undefined && { live: args.live }),
        }
        const result = await operations.search(request, exec.signal, authorization)
        if (!await authorization.stillAuthorized()) return denied
        return searchResponse(result, structured)
      }

      const authorization = publicAuthorization(exec)
      if (!authorization) return denied
      const result = operations.searchAcrossSources
        ? await operations.searchAcrossSources({
          query: args.query,
          ...(args.mediaType !== undefined && { mediaType: args.mediaType }),
          ...(args.limit !== undefined && { limit: args.limit }),
          ...(args.live !== undefined && { live: args.live }),
        }, exec.signal, authorization)
        : await operations.search({
          query: args.query,
          mode: args.mode ?? 'all',
          ...(args.mediaType !== undefined && { mediaType: args.mediaType }),
          ...(args.limit !== undefined && { limit: args.limit }),
          ...(args.live !== undefined && { live: args.live }),
        }, exec.signal, authorization)
      if (!await authorization.stillAuthorized()) return denied
      return searchResponse(result, structured)
    }

    async function executeFeedRead(
      args: { source?: string; ref?: string; id?: string; url?: string },
      exec: ToolExecution,
    ): Promise<JsonValue> {
      const hasRef = typeof args.ref === 'string' && /^[0-9a-f]{64}$/.test(args.ref)
      if (args.source !== undefined && args.source.trim() !== '') {
        const source = selectedSource(args.source.trim())
        if (source === undefined) return unavailable
        if (hasRef && args.ref !== undefined) {
          const ref = brandString<FeedItemRef>(args.ref)
          const authorization = await authorize(exec, source, 'item', undefined, undefined, ref)
          if (!authorization) return denied
          const result = await operations.read(source, ref, exec.signal, authorization)
          return await authorization.stillAuthorized() ? json(result) : denied
        }
        if (operations.readByTarget && (args.id || args.url)) {
          const authorization = await authorize(exec, source, 'item')
          if (!authorization) return denied
          const result = await operations.readByTarget({
            id: args.id, url: args.url, source: brandString<FeedSourceId>(source.id),
          }, exec.signal, authorization)
          return await authorization.stillAuthorized() ? json(result) : denied
        }
        return unavailable
      }

      const authorization = publicAuthorization(exec)
      if (!authorization) return denied
      if (!operations.readByTarget) return unavailable
      if (!hasRef && !args.id && !args.url) return unavailable
      const result = await operations.readByTarget({
        ...(hasRef && args.ref !== undefined && { ref: brandString<FeedItemRef>(args.ref) }),
        ...(args.id && { id: args.id }),
        ...(args.url && { url: args.url }),
      }, exec.signal, authorization)
      return await authorization.stillAuthorized() ? json(result) : denied
    }

    const listTool = defineTool({
      name: 'feed_list',
      description: 'List subscribed feed sources and recent headlines across all collected feeds. Works without specifying a source.',
      parameters: {
        limit: { type: 'integer', description: 'Maximum recent headlines to return, from 1 to 50. Defaults to 20.' },
        mediaType: { type: 'string', enum: ['video', 'image', 'article'], description: 'Optional media category filter.' },
      },
      output,
      presentCall: () => ({ card: 'generic', title: 'List feeds', kind: 'read' }),
      async execute(args, exec) {
        const authorization = publicAuthorization(exec)
        if (!authorization) return denied
        if (!operations.listOverview) return json({ status: 'ok', subscriptions: [], headlines: [] })
        const overview = await operations.listOverview(args.limit, args.mediaType)
        return await authorization.stillAuthorized() ? json(overview) : denied
      },
    })
    scope.tools.register(listTool)
    scope.tools.attestEffect(listTool, { plugin: '@moonweaveai/orsus-feed-collector', effect: 'read' })

    const sourcesTool = defineTool({
      name: 'feed_sources',
      description: 'List or search all catalog feed sources (485 platforms) by optional query, category, subscribedOnly, and limit. Returns id, name, category, subscribed, and flows so you can discover any source.',
      parameters: {
        query: { type: 'string', description: 'Optional case-insensitive filter matched against source id, name, category, or notes.' },
        category: { type: 'string', description: 'Optional category name or substring filter.' },
        subscribedOnly: { type: 'boolean', description: 'Set true to return only currently subscribed sources.' },
        limit: { type: 'integer', description: 'Maximum sources to return, from 1 to 500. Defaults to 50.' },
      },
      output,
      presentCall: () => ({ card: 'generic', title: 'List feed sources', kind: 'read' }),
      async execute(args, exec) {
        const authorization = publicAuthorization(exec)
        if (!authorization) return denied
        const limit = args.limit !== undefined && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(Math.trunc(args.limit), 500))
          : 50
        if (operations.listCatalog) {
          const listing = await operations.listCatalog({
            ...(args.query !== undefined && { query: args.query }),
            ...(args.category !== undefined && { category: args.category }),
            ...(args.subscribedOnly !== undefined && { subscribedOnly: args.subscribedOnly }),
            limit,
          })
          return await authorization.stillAuthorized() ? json(listing) : denied
        }
        const overview = operations.listOverview ? await operations.listOverview(1) : undefined
        const subscribedIds = new Set((overview?.subscriptions ?? []).filter(item => item.enabled).map(item => item.sourceId))
        const result = listFeedCatalog({ ...args, limit }, subscribedIds)
        return await authorization.stillAuthorized() ? json(result) : denied
      },
    })
    scope.tools.register(sourcesTool)
    scope.tools.attestEffect(sourcesTool, { plugin: '@moonweaveai/orsus-feed-collector', effect: 'read' })

    const subscribeTool = defineTool({
      name: 'feed_subscribe',
      description: 'Subscribe to or unsubscribe from any catalog feed source by name or ID.',
      parameters: {
        source: { type: 'string', required: true, description: 'Catalog source name or ID (discoverable via feed_sources).' },
        subscribed: { type: 'boolean', description: 'Set true to subscribe (default) or false to unsubscribe.' },
        flow: { type: 'string', enum: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'], description: 'Optional flow to subscribe or unsubscribe.' },
        resource: { type: 'string', description: 'Optional resource selector for parameterized feed flows.' },
      },
      output,
      presentCall: args => ({ card: 'generic', title: args.subscribed === false ? `Unsubscribe ${args.source}` : `Subscribe ${args.source}`, kind: 'execute' }),
      async execute(args, exec) {
        const authorization = publicAuthorization(exec)
        if (!authorization) return denied
        const source = selectedSource(args.source)
        if (source === undefined || !operations.setSubscription) return unavailable
        const result = await operations.setSubscription({
          source,
          subscribed: args.subscribed !== false,
          ...(args.flow !== undefined && { flow: args.flow }),
          ...(args.resource !== undefined && { resource: args.resource }),
        })
        return await authorization.stillAuthorized() ? json(result) : denied
      },
    })
    scope.tools.register(subscribeTool)
    scope.tools.attestEffect(subscribeTool, { plugin: '@moonweaveai/orsus-feed-collector', effect: 'write' })

    const feedSearchTool = defineTool({
      name: 'feed_search',
      description: 'Search feeds freely across all 485 catalog sources, subscribed snapshots, live adapters, and public discovery (Hacker News, GitHub, arXiv, web). The source parameter is optional—pass just query to search everywhere, or pass any source name/ID to search collected and live results for that source.',
      parameters: {
        query: { type: 'string', required: true, description: 'Topic, keyword, author, or phrase to search for. Empty text lists recent collected items.' },
        source: { type: 'string', description: 'Optional catalog source name or ID to restrict the search.' },
        mediaType: { type: 'string', enum: ['video', 'image', 'article'], description: 'Optional filter for videos, images, or articles.' },
        mode: { type: 'string', enum: ['all', 'collected', 'native', 'web', 'index'], description: 'Defaults to all (collected + live search) when query is non-empty, or collected when query is empty.' },
        flow: { type: 'string', enum: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] },
        resource: { type: 'string', description: 'Optional native selector or public HTTPS site origin.' },
        limit: { type: 'integer', description: 'Maximum items to return, from 1 to 100.' },
        live: { type: 'boolean', description: 'Set true to force live adapter and public discovery lookup even when local snapshots already match.' },
      },
      output,
      presentCall: () => ({ card: 'generic', title: 'Search feeds', kind: 'search' }),
      execute: (args, exec) => executeCrossSourceSearch(args, exec, true),
    })
    scope.tools.register(feedSearchTool)
    scope.tools.attestEffect(feedSearchTool, { plugin: '@moonweaveai/orsus-feed-collector', effect: 'read' })

    const feedReadTool = defineTool({
      name: 'feed_read',
      description: 'Read full clean readable content of a feed item by ref, id, or url. Fetches and extracts readable article text when not already cached.',
      parameters: {
        ref: { type: 'string', description: 'Opaque item reference returned by feed_search or feed_list.' },
        id: { type: 'string', description: 'Item ID from feed_search or feed_list.' },
        url: { type: 'string', description: 'Public HTTPS article or item URL to read.' },
        source: { type: 'string', description: 'Optional catalog source name or ID.' },
      },
      output,
      presentCall: () => ({ card: 'generic', title: 'Read feed item', kind: 'read' }),
      execute: (args, exec) => executeFeedRead(args, exec),
    })
    scope.tools.register(feedReadTool)
    scope.tools.attestEffect(feedReadTool, { plugin: '@moonweaveai/orsus-feed-collector', effect: 'read' })

    const legacySearchTool = defineTool({
      name: 'canti_feed_search',
      description: 'Alias for feed_search. Find feed items across all sources or from one source by name or ID. Source is optional.',
      parameters: {
        source: { type: 'string', description: 'Optional exact catalog source name or ID. Omit to search across all sources.' },
        query: { type: 'string', required: true, description: 'Search terms. Empty text lists retained items in collected mode.' },
        mediaType: { type: 'string', enum: ['video', 'image', 'article'], description: 'Optional media category filter.' },
        mode: { type: 'string', enum: ['all', 'collected', 'native', 'web', 'index'], description: 'Defaults to collected when source is given, or all when source is omitted.' },
        flow: { type: 'string', enum: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] },
        resource: { type: 'string', description: 'Optional native selector or public HTTPS origin.' },
        limit: { type: 'integer', description: 'Maximum items, from 1 to 100.' },
        live: { type: 'boolean', description: 'Set true to force live cross-source lookup.' },
      },
      output,
      presentCall: () => ({ card: 'generic', title: 'Search feeds', kind: 'search' }),
      execute: (args, exec) => executeCrossSourceSearch(args, exec, false),
    })
    scope.tools.register(legacySearchTool)
    scope.tools.attestEffect(legacySearchTool, { plugin: '@moonweaveai/orsus-feed-collector', effect: 'read' })

    const legacyReadTool = defineTool({
      name: 'canti_feed_read',
      description: 'Alias for feed_read. Read one feed item by ref, id, or url, with optional source.',
      parameters: {
        source: { type: 'string', description: 'Optional exact catalog source name or ID from the search.' },
        ref: { type: 'string', description: 'Opaque item reference returned by search.' },
        id: { type: 'string', description: 'Item ID returned by search.' },
        url: { type: 'string', description: 'Public HTTPS URL to read.' },
      },
      output,
      presentCall: () => ({ card: 'generic', title: 'Read feed item', kind: 'read' }),
      execute: (args, exec) => executeFeedRead(args, exec),
    })
    scope.tools.register(legacyReadTool)
    scope.tools.attestEffect(legacyReadTool, { plugin: '@moonweaveai/orsus-feed-collector', effect: 'read' })

    // Keep the RL minimal preset strictly isolated to its own tools while leaving global lookups intact.
    const FEED_TOOL_NAMES = [
      'feed_list',
      'feed_sources',
      'feed_subscribe',
      'feed_search',
      'feed_read',
      'canti_feed_search',
      'canti_feed_read',
    ] as const
    // The live composition decides; the header names only the preset the Session was created with.
    const restrictions = new WeakMap<Agent, () => void>()
    const restrictMinimalAgent = (agent: Agent): void => {
      const presets = (scope as DynamicInjectContext).get('agentPresets') as OptionalFeedAgentPresets | undefined
      const minimal = (presets?.composedPreset?.(agent.ctx) ?? agent.session.header.agentPreset) === 'minimal'
      const lift = restrictions.get(agent)
      if (minimal && lift === undefined) restrictions.set(agent, agent.ctx.tools.restrict({ deny: FEED_TOOL_NAMES }))
      else if (!minimal && lift !== undefined) {
        restrictions.delete(agent)
        lift()
      }
    }
    scope.on('agent/created', ({ agent }) => { restrictMinimalAgent(agent) })
    scope.on('session/event', (session, event) => {
      const type: string = event.type
      if (type !== 'agent-preset/selected') return
      const agent = scope.agents.get(session.id)
      if (agent !== undefined) restrictMinimalAgent(agent)
    })
    for (const agent of scope.agents.list()) restrictMinimalAgent(agent)
  })
}
