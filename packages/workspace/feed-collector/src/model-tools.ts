/** Model feed operations bound to the actual owner-authored conversation. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-agent'
import { brandString } from '@moonweaveai/dsh-brand'
import type {} from '@moonweaveai/dsh-session-projection'
import type {} from '@moonweaveai/dsh-api-space-controller'
import { defineTool, type ToolExecution } from '@moonweaveai/dsh-tools'
import type {} from '@moonweaveai/dsh-user-approval'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/dsh-util-values'
import { feedCatalog } from './catalog.ts'
import type { FeedFlow, FeedItemRef, FeedItemResult, FeedSearchRequest, FeedSearchResult, FeedSourceId } from './types.ts'

type Source = typeof feedCatalog[number]

/** Account scopes captured before asking the owner to approve a model read. */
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

interface FeedToolOperations {
  search(request: FeedSearchRequest, signal: AbortSignal, authorization: FeedModelAuthorization): Promise<FeedSearchResult>
  read(source: Source, ref: FeedItemRef, signal: AbortSignal, authorization: FeedModelAuthorization): Promise<FeedItemResult>
  access(source: Source, mode: FeedSearchRequest['mode'] | 'item', flow?: FeedFlow, resource?: string, ref?: FeedItemRef): Promise<FeedModelAccess>
}

function selectedSource(name: string): Source | undefined {
  // Spotify Developer Policy III.14 excludes Spotify content from model inputs.
  return feedCatalog.find(source => source.name !== 'Spotify' && (source.id === name || source.name === name))
}

const unavailable = { status: 'unavailable' } as const
const denied = { status: 'permission-required' } as const
const output = {
  schema: { type: 'json' },
  render: (_args: object, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
} as const

function json(value: FeedSearchResult | FeedItemResult): JsonValue {
  const snapshot = snapshotJsonValue(value)
  if (snapshot === undefined) throw new Error('Feed result is not lossless JSON')
  return snapshot as JsonValue
}

/**
 * Register feed reads in the live tool registry when owner authorization is mounted.
 * @param ctx - Collector-owned plugin context.
 * @param operations - Provider operations after tool authorization.
 */
export function installFeedTools(ctx: Context, operations: FeedToolOperations): void {
  ctx.inject(['tools', 'agents', 'sessionProjections', 'approval'], (scope) => {
    async function authorize(exec: ToolExecution, source: Source, mode: FeedSearchRequest['mode'] | 'item', flow?: FeedFlow, resource?: string, ref?: FeedItemRef) {
      const agent = exec.agent
      const ownerRequest = () => {
        if (agent === undefined || scope.agents.currentInitiator() !== agent
          || agent.session.header.origin === 'subagent') return null
        const caller = scope.sessionProjections.stateOf(agent.session, 'nativeConversationAuthorization')
        return caller?.localOwner === true && caller.continuationAllowed ? caller.requestId : null
      }
      const requestId = ownerRequest()
      if (requestId === null || agent === undefined) return undefined
      const first = await operations.access(source, mode, flow, resource, ref)
      exec.signal.throwIfAborted()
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
        return ownerRequest() === requestId && current.fence === first.fence && current.protected === first.protected
      }
      return await stillAuthorized() ? { access: first, stillAuthorized } : undefined
    }

    scope.tools.register(defineTool({
      name: 'canti_feed_search',
      description: 'Find feed items from one source by exact source name or ID. Collected search uses retained snapshots. Native search queries the selected platform when supported. Web search queries a supported public website. Index search queries Crossref for SSRN records deposited by the publisher. Results include references for canti_feed_read.',
      parameters: {
        source: { type: 'string', required: true, description: 'Exact catalog source name or ID.' },
        query: { type: 'string', required: true, description: 'Search terms. Empty text lists retained items in collected mode.' },
        mode: { type: 'string', enum: ['collected', 'native', 'web', 'index'], description: 'Defaults to collected. Use web or index only for requested public results. Omit flow and send public terms only.' },
        flow: { type: 'string', enum: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] },
        resource: { type: 'string', description: 'Native selector: instance URL, mailbox sender for F2/F5, lsn/ern for SSRN F2, or Confluence cloud ID for F2. For web, supply only the user-selected public HTTPS origin for an independent-site source. Omit for collected, index, and fixed-site web searches.' },
        limit: { type: 'integer', description: 'Maximum items, from 1 to 100.' },
      },
      output,
      presentCall: () => ({ card: 'generic', title: 'Search feeds', kind: 'search' }),
      async execute(args, exec) {
        const source = selectedSource(args.source)
        if (source === undefined) return unavailable
        const mode = args.mode ?? 'collected'
        if (args.query.length > 512) return { status: 'failed' }
        const authorization = await authorize(exec, source, mode, args.flow, args.resource)
        if (!authorization) return denied
        const request: FeedSearchRequest = {
          query: args.query, mode, source: brandString<FeedSourceId>(source.id),
          ...(args.flow !== undefined && { flow: args.flow }), ...(args.limit !== undefined && { limit: args.limit }),
          ...(args.resource !== undefined && { resource: args.resource }),
        }
        const result = await operations.search(request, exec.signal, authorization)
        return await authorization.stillAuthorized() ? json(result) : denied
      },
    }))
    scope.tools.register(defineTool({
      name: 'canti_feed_read',
      description: 'Read one retained feed item by the source and reference from canti_feed_search. A body, a summary, and unavailable content are distinct outcomes. A Crossref summary is a deposited abstract, when available.',
      parameters: {
        source: { type: 'string', required: true, description: 'Exact catalog source name or ID from the search.' },
        ref: { type: 'string', required: true, description: 'Opaque item reference returned by search.' },
      },
      output,
      presentCall: () => ({ card: 'generic', title: 'Read feed item', kind: 'read' }),
      async execute(args, exec) {
        const source = selectedSource(args.source)
        if (source === undefined || !/^[0-9a-f]{64}$/.test(args.ref)) return unavailable
        const ref = brandString<FeedItemRef>(args.ref)
        const authorization = await authorize(exec, source, 'item', undefined, undefined, ref)
        if (!authorization) return denied
        const result = await operations.read(source, ref, exec.signal, authorization)
        return await authorization.stillAuthorized() ? json(result) : denied
      },
    }))
  })
}
