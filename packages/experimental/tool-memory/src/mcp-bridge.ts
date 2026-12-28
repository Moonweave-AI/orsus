/**
 * Orsus Memory MCP bridge over the host's client permissions and configured memory scopes.
 * @module @moonweaveai/orsus-experimental-tool-memory/mcp-bridge
 */

import {
  FactId,
  MemoryError,
  resolveCanonicalMemoryScopes,
  scopeKey,
  type CanonicalMemoryScopeInput,
  type CanonicalMemoryScopes,
  type MemoryKind,
  type MemoryRelationLink,
  type MemoryScope,
  type MemoryScopeLayer,
  type MemoryService,
  type Trust,
} from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'

/** Supported MCP tool names exposed by {@link createMemoryMcpServer}. */
export type MemoryMcpToolName =
  | 'search_memory'
  | 'add_memory'
  | 'list_memories'
  | 'pause_memory'
  | 'trace_memory'
  | 'forget_memory'
  | 'consolidate_memory'
  | 'get_entity'
  | 'get_fact_history'

/** JSON Schema descriptor for one Memory MCP tool. */
export interface MemoryMcpToolDescriptor {
  readonly name: MemoryMcpToolName
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

/** Standard MCP tool call response content block. */
export interface MemoryMcpTextContent {
  readonly type: 'text'
  readonly text: string
}

/** Standard MCP `tools/call` response payload. */
export interface MemoryMcpToolCallResult {
  readonly content: readonly MemoryMcpTextContent[]
  readonly structuredContent?: Readonly<Record<string, unknown>> | undefined
  readonly isError?: boolean | undefined
}

/** Minimal JSON-RPC 2.0 request accepted by {@link MemoryMcpServer.handleJsonRpc}. */
export interface MemoryMcpJsonRpcRequest {
  readonly jsonrpc?: '2.0' | undefined
  readonly id?: string | number | null | undefined
  readonly method: string
  readonly params?: Readonly<Record<string, unknown>> | undefined
}

/** Minimal JSON-RPC 2.0 response returned by {@link MemoryMcpServer.handleJsonRpc}. */
export interface MemoryMcpJsonRpcResponse {
  readonly jsonrpc: '2.0'
  readonly id: string | number | null
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string } | undefined
}

/** Configuration for {@link createMemoryMcpServer}. */
export interface MemoryMcpServerOptions {
  /** Backing memory service provider. */
  readonly memory: MemoryService
  /** Host-granted identity and scopes. Call arguments can narrow the authorized layers. */
  readonly defaultScope?: CanonicalMemoryScopeInput | undefined
  /** Client attribution recorded on lifecycle and recall events; defaults to `'mcp'`. */
  readonly clientId?: string | undefined
  /** Server name announced in MCP `initialize`; defaults to `'orsus-memory-mcp'`. */
  readonly serverName?: string | undefined
  /** Server version announced in MCP `initialize`; defaults to `'1.0.0'`. */
  readonly serverVersion?: string | undefined
  /** Optional clock for deterministic timestamps; defaults to `() => new Date()`. */
  readonly now?: (() => Date) | undefined
}

/** Zero-dependency MCP server facade over `MemoryService`. */
export interface MemoryMcpServer {
  readonly name: string
  readonly version: string
  readonly clientId: string
  /**
   * Return descriptors for the supported memory operations.
   * @returns immutable array of tool descriptors.
   */
  listTools(): readonly MemoryMcpToolDescriptor[]
  /**
   * Execute one Memory MCP tool directly with structured arguments.
   * @param name - MCP tool name from `listTools()`.
   * @param args - tool arguments object.
   * @returns MCP-formatted text and structured result payload.
   */
  callTool(name: string, args?: Readonly<Record<string, unknown>>): Promise<MemoryMcpToolCallResult>
  /**
   * Handle one JSON-RPC 2.0 MCP message (`initialize`, `ping`, `tools/list`, `tools/call`).
   * @param request - incoming JSON-RPC request object.
   * @returns JSON-RPC response object.
   */
  handleJsonRpc(request: MemoryMcpJsonRpcRequest): Promise<MemoryMcpJsonRpcResponse>
}

const VALID_LAYERS = new Set<MemoryScopeLayer>(['session', 'agent', 'project', 'space', 'global'])
const VALID_KINDS = new Set<MemoryKind>(['fact', 'episode', 'procedure', 'preference'])
const WRITE_TOOLS = new Set<MemoryMcpToolName>(['add_memory', 'pause_memory', 'forget_memory', 'consolidate_memory'])

const TOOL_DESCRIPTORS: readonly MemoryMcpToolDescriptor[] = [
  {
    name: 'search_memory',
    description: 'Search stored facts across authorized global, space, project, agent, and session scopes. Call it first when the person refers to something earlier, their preferences, a person, a project, or a decision.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search text query.' },
        spaceId: { type: 'string' },
        projectId: { type: 'string' },
        residentId: { type: 'string' },
        sessionId: { type: 'string' },
        principalId: { type: 'string' },
        layers: { type: 'array', items: { type: 'string', enum: ['session', 'agent', 'project', 'space', 'global'] } },
        entities: { type: 'array', items: { type: 'string' } },
        asOf: { type: 'string', description: 'Optional ISO-8601 point-in-time timestamp.' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: ['query'],
    },
  },
  {
    name: 'add_memory',
    description: 'Record a memory in a configured scope when the person states a preference, decision, correction, or other lasting fact. Only human confirmation can mark a fact verified.',
    inputSchema: {
      type: 'object',
      properties: {
        statement: { type: 'string' },
        layer: { type: 'string', enum: ['session', 'agent', 'project', 'space', 'global'] },
        scopeId: { type: 'string' },
        kind: { type: 'string', enum: ['fact', 'preference', 'episode', 'procedure'] },
        entities: { type: 'array', items: { type: 'string' } },
        entity: { type: 'string' },
        predicate: { type: 'string' },
        relations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              sourceEntity: { type: 'string' },
              relation: { type: 'string' },
              targetEntity: { type: 'string' },
              weight: { type: 'number' },
            },
            required: ['sourceEntity', 'relation', 'targetEntity'],
          },
        },
        pinned: { type: 'boolean' },
        retract: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' } },
        trust: { type: 'string', enum: ['internal', 'untrusted'] },
        spaceId: { type: 'string' },
        projectId: { type: 'string' },
        residentId: { type: 'string' },
        sessionId: { type: 'string' },
        principalId: { type: 'string' },
      },
      required: ['statement'],
    },
  },
  {
    name: 'list_memories',
    description: 'Browse stored memories across vaults, including paused and optionally archived items.',
    inputSchema: {
      type: 'object',
      properties: {
        layer: { type: 'string', enum: ['all', 'session', 'agent', 'project', 'space', 'global'] },
        search: { type: 'string' },
        includeArchived: { type: 'boolean' },
        includePaused: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        spaceId: { type: 'string' },
        projectId: { type: 'string' },
        residentId: { type: 'string' },
        sessionId: { type: 'string' },
        principalId: { type: 'string' },
      },
    },
  },
  {
    name: 'pause_memory',
    description: 'Pause or resume a stored memory fact so it stays in the Vault while being excluded from prompt injection and recall.',
    inputSchema: {
      type: 'object',
      properties: {
        factId: { type: 'string' },
        paused: { type: 'boolean' },
        spaceId: { type: 'string' },
        residentId: { type: 'string' },
        sessionId: { type: 'string' },
        principalId: { type: 'string' },
      },
      required: ['factId', 'paused'],
    },
  },
  {
    name: 'trace_memory',
    description: 'Read budgeted, dated source evidence with citations and a scoped retrieval trace.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        entities: { type: 'array', items: { type: 'string' } },
        layers: { type: 'array', items: { type: 'string', enum: ['session', 'agent', 'project', 'space', 'global'] } },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        tokenBudget: { type: 'integer', minimum: 64, maximum: 32000 },
        asOf: { type: 'string', description: 'Valid-time cutoff as an ISO 8601 timestamp.' },
        recordedBy: { type: 'string', description: 'Recorded-time cutoff as an ISO 8601 timestamp.' },
        spaceId: { type: 'string' },
        projectId: { type: 'string' },
        residentId: { type: 'string' },
        sessionId: { type: 'string' },
        principalId: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'forget_memory',
    description: 'Soft-archive one fact by factId or selectively forget active facts matching an entity/session filter.',
    inputSchema: {
      type: 'object',
      properties: {
        factId: { type: 'string' },
        entity: { type: 'string' },
        reason: { type: 'string' },
        spaceId: { type: 'string' },
        residentId: { type: 'string' },
        sessionId: { type: 'string' },
        principalId: { type: 'string' },
      },
    },
  },
  {
    name: 'consolidate_memory',
    description: 'Run sleep-time consolidation to merge duplicates, resolve predicate conflicts, refresh communities, and promote high-utility memories.',
    inputSchema: {
      type: 'object',
      properties: {
        layer: { type: 'string', enum: ['session', 'agent', 'project', 'space', 'global'] },
        promoteToLayer: { type: 'string', enum: ['agent', 'project', 'space', 'global'] },
        spaceId: { type: 'string' },
        residentId: { type: 'string' },
        sessionId: { type: 'string' },
        principalId: { type: 'string' },
      },
    },
  },
  {
    name: 'get_entity',
    description: 'Inspect an entity narrative summary, aliases, connected facts, and bi-temporal knowledge graph edges.',
    inputSchema: {
      type: 'object',
      properties: {
        entity: { type: 'string' },
        asOf: { type: 'string' },
        spaceId: { type: 'string' },
        residentId: { type: 'string' },
        principalId: { type: 'string' },
      },
      required: ['entity'],
    },
  },
  {
    name: 'get_fact_history',
    description: 'Read the exact bi-temporal version chain and lifecycle audit events for one fact.',
    inputSchema: {
      type: 'object',
      properties: {
        factId: { type: 'string' },
        spaceId: { type: 'string' },
        residentId: { type: 'string' },
        principalId: { type: 'string' },
      },
      required: ['factId'],
    },
  },
]

function optString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function optStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.flatMap((entry) => {
    const trimmed = optString(entry)
    return trimmed === undefined ? [] : [trimmed]
  })
  return items.length > 0 ? items : undefined
}

function parseLayer(value: unknown): MemoryScopeLayer {
  if (typeof value !== 'string' || !VALID_LAYERS.has(value as MemoryScopeLayer)) {
    throw new MemoryError('Choose a valid memory layer.', 'MEMORY_INVALID_REQUEST')
  }
  return value as MemoryScopeLayer
}

function writeTarget(canonical: CanonicalMemoryScopes, layer: unknown, scopeId?: unknown): MemoryScope {
  const target = layer === undefined ? canonical.defaultWriteScope : canonical.writeScopes[parseLayer(layer)]
  if ((scopeId !== undefined && optString(scopeId) !== target.id)
    || !canonical.readScopes.some(scope => scopeKey(scope) === scopeKey(target))) {
    throw new MemoryError('This memory write is outside the configured grants.', 'MEMORY_FORBIDDEN')
  }
  return target
}

function optRelations(value: unknown): readonly MemoryRelationLink[] | undefined {
  if (!Array.isArray(value)) return undefined
  const links: MemoryRelationLink[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Record<string, unknown>
    const sourceEntity = optString(rec['sourceEntity'])
    const relation = optString(rec['relation'])
    const targetEntity = optString(rec['targetEntity'])
    const weight = typeof rec['weight'] === 'number' && Number.isFinite(rec['weight']) ? rec['weight'] : undefined
    if (sourceEntity !== undefined && relation !== undefined && targetEntity !== undefined) {
      links.push({
        sourceEntity,
        relation,
        targetEntity,
        ...(weight === undefined ? {} : { weight }),
      })
    }
  }
  return links.length > 0 ? links : undefined
}

function optPositiveInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function okResult(payload: Readonly<Record<string, unknown>>): MemoryMcpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  }
}

function errorResult(message: string): MemoryMcpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
    structuredContent: { error: message },
    isError: true,
  }
}

/**
 * Create a Memory MCP server. Each call checks the configured client policy before passing authorized scopes to the provider.
 * @param options - memory service, default scope coordinates, client id, and optional clock.
 * @returns zero-dependency MCP server instance supporting direct tool invocation and JSON-RPC 2.0 dispatch.
 */
export function createMemoryMcpServer(options: MemoryMcpServerOptions): MemoryMcpServer {
  const { memory } = options
  const clientId = optString(options.clientId) ?? 'mcp'
  const name = optString(options.serverName) ?? 'orsus-memory-mcp'
  const version = optString(options.serverVersion) ?? '1.0.0'
  const now = options.now ?? (() => new Date())
  const configured = resolveCanonicalMemoryScopes(options.defaultScope)
  const identity = {
    clientId, principalId: configured.globalId, spaceId: configured.spaceId, projectId: configured.projectId,
    residentId: configured.residentId, sessionId: configured.sessionId,
  }

  const resolveForCall = async (tool: MemoryMcpToolName, args: Readonly<Record<string, unknown>>) => {
    for (const [key, value] of Object.entries(identity)) {
      if (args[key] !== undefined && (value === undefined || optString(args[key]) !== value)) {
        throw new MemoryError('Use the identity and workspace configured by the host.', 'MEMORY_FORBIDDEN')
      }
    }
    const policy = (await memory.listClientAcls()).find(entry => entry.clientId === clientId)
    const writes = WRITE_TOOLS.has(tool)
    if (policy?.paused || (writes && policy?.canWrite === false)
      || ((!writes || tool === 'consolidate_memory') && policy?.canRead === false)) {
      throw new MemoryError('The host has disabled this memory operation for this client.', 'MEMORY_FORBIDDEN')
    }
    const requested = args['layers']
    if (requested !== undefined && (!Array.isArray(requested) || requested.length === 0)) {
      throw new MemoryError('Choose at least one memory layer.', 'MEMORY_INVALID_REQUEST')
    }
    const layers = requested?.map(parseLayer)
    const layer = tool === 'list_memories' && args['layer'] !== undefined && args['layer'] !== 'all'
      ? parseLayer(args['layer']) : undefined
    const readScopes = configured.readScopes.filter(scope =>
      (!writes || scope.id === configured.writeScopes[scope.layer].id)
      && (layer === undefined || layer === scope.layer)
      && (layers === undefined || layers.includes(scope.layer))
      && (policy?.allowedLayers === undefined || policy.allowedLayers.includes(scope.layer)))
    if (readScopes.length === 0) throw new MemoryError('No memory scopes are authorized for this request.', 'MEMORY_FORBIDDEN')
    return { ...configured, readScopes }
  }

  const callTool = async (
    toolName: string,
    rawArgs: Readonly<Record<string, unknown>> = {},
  ): Promise<MemoryMcpToolCallResult> => {
    try {
      const descriptor = TOOL_DESCRIPTORS.find(tool => tool.name === toolName)
      if (descriptor === undefined) return errorResult(`Unknown memory MCP tool: "${toolName}"`)
      const canonical = await resolveForCall(descriptor.name, rawArgs)

      if (toolName === 'search_memory') {
        const query = optString(rawArgs['query'])
        if (query === undefined) return errorResult('search_memory requires a non-empty query string')
        const limit = optPositiveInt(rawArgs['limit'], 10, 1, 100)
        const entities = optStringArray(rawArgs['entities'])
        const asOfStr = optString(rawArgs['asOf'])
        const asOf = asOfStr === undefined ? undefined : new Date(asOfStr)
        if (asOf !== undefined && Number.isNaN(asOf.getTime())) {
          return errorResult(`Invalid asOf timestamp: "${asOfStr}"`)
        }
        const items = await memory.recall({
          resident: canonical.ownerId,
          scopes: canonical.readScopes,
          text: query,
          ...(entities === undefined ? {} : { entities }),
          ...(asOf === undefined ? {} : { asOf }),
          limit,
          clientId,
        })
        return okResult({
          clientId,
          count: items.length,
          scopesSearched: canonical.readScopes.map(s => ({ layer: s.layer, id: s.id })),
          items: items.map(item => ({
            id: item.id,
            statement: item.statement,
            entities: [...item.entities],
            scope: item.scope,
            kind: item.kind ?? 'fact',
            trust: item.trust,
            score: item.score,
            validFrom: item.validFrom.toISOString(),
          })),
        })
      }

      if (toolName === 'add_memory') {
        const statement = optString(rawArgs['statement'])
        if (statement === undefined) return errorResult('add_memory requires a non-empty statement string')
        const targetScope = writeTarget(canonical, rawArgs['layer'], rawArgs['scopeId'])
        const rawKind = optString(rawArgs['kind'])
        const kind: MemoryKind = rawKind !== undefined && VALID_KINDS.has(rawKind as MemoryKind)
          ? (rawKind as MemoryKind)
          : 'fact'
        const rawTrust = rawArgs['trust']
        if (rawTrust !== undefined && rawTrust !== 'internal' && rawTrust !== 'untrusted') {
          return errorResult('Choose internal or untrusted. Verification requires human confirmation.')
        }
        const trust: Trust = rawTrust ?? 'internal'
        const entities = optStringArray(rawArgs['entities']) ?? []
        const entity = optString(rawArgs['entity'])
        const predicate = optString(rawArgs['predicate'])
        const relations = optRelations(rawArgs['relations'])
        const pinned = rawArgs['pinned'] === true
        const retract = rawArgs['retract'] === true
        const tags = optStringArray(rawArgs['tags'])
        const sessionId = SessionId(canonical.sessionId ?? `mcp:${canonical.spaceId ?? 'default'}`)
        const outcome = await memory.recordFact({
          resident: canonical.ownerId,
          scope: targetScope,
          kind,
          statement,
          entities,
          ...(entity === undefined ? {} : { entity }),
          ...(predicate === undefined ? {} : { predicate }),
          ...(relations === undefined ? {} : { relations }),
          ...(tags === undefined ? {} : { tags }),
          validFrom: now(),
          source: { session: sessionId, seq: 0 },
          trust,
          pinned,
          retract,
          clientId,
          ...(canonical.spaceId === undefined ? {} : { spaceId: canonical.spaceId }),
        })
        return okResult({
          clientId,
          operation: outcome.operation,
          ...(outcome.factId === undefined ? {} : { factId: outcome.factId }),
          ...(outcome.supersededFactId === undefined ? {} : { supersededFactId: outcome.supersededFactId }),
          ...(outcome.governanceProposalId === undefined ? {} : { governanceProposalId: outcome.governanceProposalId }),
          ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
          scope: { layer: targetScope.layer, id: targetScope.id },
        })
      }

      if (toolName === 'list_memories') {
        const search = optString(rawArgs['search'])
        const includeArchived = rawArgs['includeArchived'] === true
        const includePaused = rawArgs['includePaused'] !== false
        const limit = optPositiveInt(rawArgs['limit'], 50, 1, 200)
        const page = await memory.listFacts({
          resident: canonical.ownerId,
          scopes: canonical.readScopes,
          ...(search === undefined ? {} : { search }),
          includeArchived,
          includePaused,
          limit,
        })
        return okResult({
          clientId,
          count: page.items.length,
          items: page.items.map(item => ({
            id: item.id,
            statement: item.statement,
            entities: [...item.entities],
            scope: item.scope,
            kind: item.kind ?? 'fact',
            trust: item.trust,
            pinned: item.pinned === true,
            paused: item.paused === true,
            accessCount: item.accessCount ?? 0,
            validFrom: item.validFrom.toISOString(),
            ...(item.invalidAt === undefined ? {} : { invalidAt: item.invalidAt.toISOString() }),
          })),
        })
      }

      if (toolName === 'pause_memory') {
        const factId = optString(rawArgs['factId'])
        if (factId === undefined) return errorResult('pause_memory requires a non-empty factId string')
        if (typeof rawArgs['paused'] !== 'boolean') return errorResult('pause_memory requires a boolean paused flag')
        await memory.pauseFact(canonical.ownerId, FactId(factId), rawArgs['paused'], clientId, canonical.readScopes)
        return okResult({
          ok: true,
          clientId,
          factId,
          paused: rawArgs['paused'],
        })
      }

      if (toolName === 'trace_memory') {
        const query = optString(rawArgs['query'])
        if (query === undefined) return errorResult('trace_memory requires a non-empty query string')
        const limit = optPositiveInt(rawArgs['limit'], 12, 1, 100)
        const tokenBudget = optPositiveInt(rawArgs['tokenBudget'], memory.recallTokenBudget?.() ?? 1200, 64, 32_000)
        const entities = optStringArray(rawArgs['entities'])
        const asOfText = optString(rawArgs['asOf'])
        const recordedByText = optString(rawArgs['recordedBy'])
        const asOf = asOfText === undefined ? undefined : new Date(asOfText)
        const recordedBy = recordedByText === undefined ? undefined : new Date(recordedByText)
        if (rawArgs['asOf'] !== undefined && (asOf === undefined || Number.isNaN(asOf.getTime()))) {
          return errorResult('asOf must be a valid timestamp')
        }
        if (rawArgs['recordedBy'] !== undefined && (recordedBy === undefined || Number.isNaN(recordedBy.getTime()))) {
          return errorResult('recordedBy must be a valid timestamp')
        }
        const bundle = await memory.compile({
          resident: configured.ownerId,
          scopes: canonical.readScopes,
          ...(entities === undefined ? {} : { entities }),
          text: query,
          limit,
          recordUse: false,
          includeProcedures: true,
          clientId,
        }, {
          tokenBudget,
          ...(asOf === undefined ? {} : { asOf }),
          ...(recordedBy === undefined ? {} : { recordedBy }),
        })
        const result = {
          clientId,
          query,
          compiledFactsCount: bundle.facts.length,
          compiledEpisodesCount: bundle.episodes.length,
          compiledProceduresCount: bundle.procedures?.length ?? 0,
          tokenBudgetUsed: bundle.tokens,
          tokenBudgetMax: tokenBudget,
          contradictions: bundle.contradictions,
          ...(bundle.renderedContext === undefined ? {} : { context: bundle.renderedContext }),
          ...(bundle.sourceEvidence === undefined ? {} : { sourceEvidence: bundle.sourceEvidence }),
          ...(bundle.readerReceipt === undefined ? {} : { readerReceipt: bundle.readerReceipt }),
          ...(bundle.trace === undefined ? {} : { trace: bundle.trace }),
          facts: bundle.facts.map(fact => ({
            id: fact.id,
            statement: fact.statement,
            scope: fact.scope,
            score: fact.score,
          })),
        }
        if (bundle.renderedContext === undefined) return okResult(result)
        return { content: [{ type: 'text', text: bundle.renderedContext }], structuredContent: result }
      }

      if (toolName === 'forget_memory') {
        const factId = optString(rawArgs['factId'])
        const entity = optString(rawArgs['entity'])
        const reason = optString(rawArgs['reason']) ?? `Archived via MCP (${clientId})`
        if (factId !== undefined) {
          await memory.correctFact(canonical.ownerId, FactId(factId), now(), reason, { kind: 'agent', resident: canonical.ownerId }, canonical.readScopes)
          return okResult({ ok: true, clientId, factId, archivedCount: 1 })
        }
        if (entity !== undefined) {
          const archivedCount = await memory.forgetByFilter(
            canonical.ownerId,
            { scopes: canonical.readScopes, entity, reason },
            { kind: 'agent', resident: canonical.ownerId },
            now(),
          )
          return okResult({ ok: true, clientId, entity, archivedCount })
        }
        return errorResult('forget_memory requires either factId or entity')
      }

      if (toolName === 'consolidate_memory') {
        const scope = writeTarget(canonical, rawArgs['layer'], rawArgs['scopeId'])
        const promoteToLayer = rawArgs['promoteToLayer']
        if (promoteToLayer === 'session') return errorResult('Choose an agent, project, space or global promotion target.')
        const report = await memory.consolidate(canonical.ownerId, { from: new Date(0), to: now() }, {
          scope,
          ...(promoteToLayer === undefined ? {} : { promoteToScope: writeTarget(canonical, promoteToLayer) }),
        })
        return okResult({
          ok: true,
          clientId,
          promoted: report.promoted ?? 0,
          merged: report.merged,
          invalidatedCount: report.invalidated.length,
          decayed: report.decayed,
          summary: report.summary ?? '',
        })
      }

      if (toolName === 'get_entity') {
        const entity = optString(rawArgs['entity'])
        if (entity === undefined) return errorResult('get_entity requires a non-empty entity string')
        const asOf = optString(rawArgs['asOf'])
        const scopeId = canonical.readScopes.find(scope => scope.layer === 'space')?.id
        const [summaries, aliases, edges, factsPage] = await Promise.all([
          scopeId === undefined ? [] : memory.listEntitySummaries({ scopes: canonical.readScopes, scopeIds: [scopeId], limit: 200 }),
          scopeId === undefined ? [] : memory.listEntityAliases(scopeId),
          memory.listEdges(canonical.ownerId, {
            scopes: canonical.readScopes,
            entity,
            ...(asOf === undefined ? { includeInvalidated: false } : { asOf }),
            limit: 60,
          }),
          memory.listFacts({
            resident: canonical.ownerId,
            scopes: canonical.readScopes,
            entity,
            includeArchived: false,
            limit: 40,
          }),
        ])
        const normalized = entity.toLowerCase()
        const profile = summaries.find(item => item.entityName.toLowerCase() === normalized)
        return okResult({
          clientId,
          entity,
          ...(profile === undefined ? {} : { profile }),
          aliases: aliases.filter(a => a.canonicalName.toLowerCase() === normalized || a.alias.toLowerCase() === normalized),
          edges: edges.map(edge => ({
            id: edge.id,
            sourceEntity: edge.sourceEntity,
            relation: edge.relation,
            targetEntity: edge.targetEntity,
            validFrom: edge.validFrom.toISOString(),
            ...(edge.invalidatedAt === undefined ? {} : { invalidatedAt: edge.invalidatedAt.toISOString() }),
          })),
          facts: factsPage.items.map(fact => ({
            id: fact.id,
            statement: fact.statement,
            kind: fact.kind ?? 'fact',
            validFrom: fact.validFrom.toISOString(),
          })),
        })
      }

      if (toolName === 'get_fact_history') {
        const factId = optString(rawArgs['factId'])
        if (factId === undefined) return errorResult('get_fact_history requires a non-empty factId string')
        const history = await memory.getFactHistory(canonical.ownerId, FactId(factId), canonical.readScopes)
        return okResult({
          clientId,
          factId,
          versions: history.versions.map(v => ({
            id: v.id,
            statement: v.statement,
            validFrom: v.validFrom.toISOString(),
            ...(v.invalidAt === undefined ? {} : { invalidAt: v.invalidAt.toISOString() }),
            ...(v.supersedesFactId === undefined ? {} : { supersedesFactId: v.supersedesFactId }),
          })),
        })
      }

      return errorResult(`Unknown memory MCP tool: "${toolName}"`)
    } catch (error: unknown) {
      return errorResult(error instanceof Error ? error.message : String(error))
    }
  }

  const handleJsonRpc = async (request: MemoryMcpJsonRpcRequest): Promise<MemoryMcpJsonRpcResponse> => {
    const id = request.id ?? null
    if (request.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-03-26',
          serverInfo: { name, version },
          capabilities: { tools: {} },
        },
      }
    }
    if (request.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} }
    }
    if (request.method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOL_DESCRIPTORS } }
    }
    if (request.method === 'tools/call') {
      const params = request.params ?? {}
      const targetName = optString(params['name'])
      if (targetName === undefined) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'tools/call requires params.name' } }
      }
      const toolArgs = typeof params['arguments'] === 'object' && params['arguments'] !== null
        ? (params['arguments'] as Record<string, unknown>)
        : {}
      const result = await callTool(targetName, toolArgs)
      return { jsonrpc: '2.0', id, result }
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${request.method}` },
    }
  }

  return {
    name,
    version,
    clientId,
    listTools: () => TOOL_DESCRIPTORS,
    callTool,
    handleJsonRpc,
  }
}
