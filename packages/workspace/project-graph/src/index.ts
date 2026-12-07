/** Bounded, currently authorized project navigation over authoritative Space records.
 * @module @moonweaveai/cantilune-project-graph
 */
import assert from 'node:assert/strict'
import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { projectGraphDomainSpec } from './spec.ts'
import { ProjectGraphError } from './errors.ts'
import {
  candidateAuthors as authorsOf, independentAcceptance as independenceOf, setTaskOwner as claimTaskOwner,
  taskAgreementRevision,
} from './ownership.ts'
import { digest, projectGraph, type Projection } from './projection.ts'
import type { ProjectGraphAccess, ProjectGraphChangesRequest, ProjectGraphCheckpoint, ProjectGraphCheckpointId,
  ProjectGraphCheckpointRequest,
  ProjectGraphCursor, ProjectGraphEdge, ProjectGraphEdgeId, ProjectGraphExpandRequest, ProjectGraphInspectRequest, ProjectGraphNode,
  ProjectGraphNodeId, ProjectGraphOptions, ProjectGraphOverviewRequest, ProjectGraphRevision, ProjectGraphSource, ProjectGraphPathRequest,
  ProjectGraphIndependentAcceptance, ProjectGraphIndependentAcceptanceRequest, ProjectGraphResult,
  ProjectGraphSetTaskOwnerRequest } from './types.ts'
import '@moonweaveai/cantilune-space'

export type * from './types.ts'
export { ProjectGraphError } from './errors.ts'
declare module '@moonweaveai/cordis' { interface Context { projectGraph: ProjectGraph } }

/** Deployment caps; requests may select smaller complete-response limits. */
export interface Config {
  /** Maximum graph entries per response; defaults to 100. */
  maxPageSize?: number
  /** Maximum serialized UTF-8 response bytes; defaults to 65536. */
  maxResultBytes?: number
  /** Maximum serialized full projection retained for an observation; defaults to 4 MiB. */
  maxProjectionBytes?: number
  /** Maximum persisted observations per actor and delegated project scope; defaults to 32. */
  maxObservations?: number
  /** Maximum traversal hop count; defaults to 8. */
  maxDepth?: number
  /** Maximum durable project checkpoints per actor and scope; defaults to 1000. */
  maxCheckpoints?: number
}
const bytes = (value: object): number => Buffer.byteLength(JSON.stringify(value))
const scopeOf = (access: ProjectGraphAccess): string => digest({ actor: access.actorId, space: access.spaceId,
  project: access.projectId, scope: access.scopeKey ?? 'principal' })

interface ResultExtras {
  checkpoint?: ProjectGraphCheckpoint
  changes?: NonNullable<ProjectGraphResult['changes']>
  requiresRefresh?: boolean
  summary?: Record<string, JsonValue>
}

/** Replaceable query service. Task-owner compare-and-set is the only write; other mutations remain with Space owners. */
export default class ProjectGraph extends Service {
  static inject = ['spaceRegistry', 'storageDomain']
  static Config = z.object({ maxPageSize: z.natural().min(1).default(100), maxResultBytes: z.natural().min(1).default(65536),
    maxProjectionBytes: z.natural().min(1).default(4 * 1024 * 1024), maxObservations: z.natural().min(1).default(32),
    maxDepth: z.natural().min(1).default(8), maxCheckpoints: z.natural().min(1).default(1000) })
  private readonly config: Required<Config>
  private domain?: Domain<typeof projectGraphDomainSpec>
  private readonly pending = new Set<Promise<unknown>>()
  private readonly sources = new Map<string, ProjectGraphSource>()
  private closing = false
  private readonly checkpointLocks = new Map<string, Promise<unknown>>()
  /**
   * @param ctx - Current authoritative Space and durable metadata services.
   * @param config - Deployment resource caps.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'projectGraph'); this.config = ProjectGraph.Config(config)
  }
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(projectGraphDomainSpec)
    this.domain = domain
    this.ctx.effect(() => async () => { this.closing = true; await Promise.allSettled([...this.pending])
      this.sources.clear(); await domain.close() })
  }
  /** Register current metadata from an owning business module; callers own the returned disposer with ctx.effect.
   * @param name - Unique source name, also used for its watermark.
   * @param source - Synchronous metadata observation; must check record and exact-evidence authorization.
   * @returns Disposer removing these facts from subsequent graph reads.
   */
  registerSource(name: string, source: ProjectGraphSource): () => void {
    if (this.sources.has(name)) throw new ProjectGraphError('INVALID_ARGUMENT', 'A project graph source already owns this name.')
    this.sources.set(name, source)
    return () => { if (this.sources.get(name) === source) this.sources.delete(name) }
  }
  private requireDomain(): Domain<typeof projectGraphDomainSpec> {
    if (!this.domain || this.closing) throw new ProjectGraphError('UNAVAILABLE',
      'Project Graph is unavailable; wait for its storage service.')
    return this.domain
  }
  private observe(access: ProjectGraphAccess, history = false): Projection {
    const observe = (scoped: ProjectGraphAccess): Projection => {
      const graph = this.observeCurrent(scoped)
      const nodes = history ? graph.nodes : graph.nodes.filter(node => node.details['historical'] !== true)
      const visible = new Set(nodes.map(node => String(node.id)))
      const edges = graph.edges.filter(edge => visible.has(edge.source) && visible.has(edge.target)
        && (history || edge.details['historical'] !== true))
      return { ...graph, nodes, edges, summary: { ...graph.summary, history },
        revision: brandString<ProjectGraphRevision>(digest({ revision: graph.revision, history })) }
    }
    return access.withObservation === undefined ? observe(access) : access.withObservation(observe)
  }
  private observeCurrent(access: ProjectGraphAccess): Projection {
    this.requireDomain()
    const source = projectGraph(this.ctx.spaceRegistry, access)
    const checkpoints = [...this.requireDomain().table('checkpoints').entries()].map(([,
      row]) => row).filter(row => row.scope === scopeOf(access)).sort((a, b) => a.id.localeCompare(b.id))
    const nodes: ProjectGraphNode[] = [...source.nodes,
      ...checkpoints.map(row => ({ id: brandString<ProjectGraphNodeId>(`checkpoint:${row.id}`),
        entityId: row.id, kind: 'checkpoint' as const, title: row.title, sourceRevision: digest(row), state: 'observed',
        details: { createdAt: row.createdAt, history: row.history, graphRevision: row.graphRevision, consistency: row.consistency,
          recoverability: row.recoverability } }))]
    const edges: ProjectGraphEdge[] = [...source.edges, ...checkpoints.map(row => ({
      id: brandString<ProjectGraphEdgeId>(digest({ checkpoint: row.id })),
      kind: 'CONTAINS' as const,
      source: brandString<ProjectGraphNodeId>(`page:${access.projectId}`),
      target: brandString<ProjectGraphNodeId>(`checkpoint:${row.id}`), details: {} }))]
    const sourceWatermarks: Record<string, string> = {}
    const visible = new Set(nodes.map(node => String(node.id))), contributed = new Set<string>()
    for (const [name, read] of [...this.sources].sort(([a], [b]) => a.localeCompare(b))) {
      const contribution = read(access)
      sourceWatermarks[`source:${name}`] = contribution.watermark
      for (const node of [...contribution.nodes].sort((a, b) => a.id.localeCompare(b.id))) {
        if (access.canRead?.(node.ownerPageId) === false || this.ctx.spaceRegistry.resolveReadableRevision(node.ownerPageId,
          access.actorId) === undefined) continue
        if (this.ctx.spaceRegistry.getPage(node.ownerPageId)?.spaceId !== access.spaceId) continue
        if (visible.has(node.id)) throw new ProjectGraphError('INVALID_ARGUMENT',
          'Project graph sources contributed duplicate node identities.')
        const owner = nodes.find(value => value.id === `page:${node.ownerPageId}`)
        const runHistory = contribution.edges.some(edge => edge.source === node.id && String(edge.target).startsWith('run:')
          && nodes.find(value => value.id === edge.target)?.details['historical'] === true)
        const candidateHistory = typeof node.details['candidateId'] === 'string' && typeof owner?.details['candidateId'] === 'string'
          && node.details['candidateId'] !== owner.details['candidateId']
        const acceptance = owner?.details['acceptance']
        const currentAcceptance = acceptance !== null && typeof acceptance === 'object' && !Array.isArray(acceptance)
          && acceptance['current'] === true
        const approvalHistory = node.details['source'] === 'native-review' && node.state === 'approved'
          && (owner?.details['acceptanceRuleId'] !== `native-review:${node.entityId}` || !currentAcceptance)
        const executionHistory = node.details['source'] === 'project-execution' && (node.state === 'completed' || node.state === 'cancelled')
        nodes.push({ ...node, details: { ...node.details, historical: node.details['historical'] === true
          || owner?.details['historical'] === true || runHistory || candidateHistory || approvalHistory || executionHistory } })
        visible.add(node.id); contributed.add(node.id)
      }
      for (const edge of [...contribution.edges].sort((a, b) => a.id.localeCompare(b.id))) {
        if (visible.has(edge.source) && visible.has(edge.target)) edges.push(edge)
      }
    }
    const byId = new Map(nodes.map(node => [String(node.id), node]))
    const reviewOwners = new Map<string, ProjectGraphNode[]>()
    for (const edge of edges) {
      const owner = byId.get(edge.source), target = byId.get(edge.target)
      if (owner?.kind !== 'review' || target?.kind !== 'data-reference' || !contributed.has(target.id)) continue
      const owners = reviewOwners.get(target.id) ?? []
      owners.push(owner); reviewOwners.set(target.id, owners)
    }
    for (let index = 0; index < nodes.length; index++) {
      const value = nodes[index]
      if (value === undefined) continue
      const owners = reviewOwners.get(value.id)
      if (owners?.length && owners.every(owner => owner.details['historical'] === true)) {
        nodes[index] = { ...value, details: { ...value.details, historical: true } }
      }
    }
    const watermarks = { ...source.watermarks, ...sourceWatermarks, checkpoints: digest(checkpoints) }
    const graph: Projection = { ...source, nodes, edges, watermarks,
      revision: brandString<ProjectGraphRevision>(digest({ source: source.revision, checkpoints, nodes, edges, sourceWatermarks })) }
    if (bytes(graph) > this.config.maxProjectionBytes) throw new ProjectGraphError('INVALID_ARGUMENT',
      'The project exceeds the deployment projection byte limit.')
    return graph
  }
  private track<T>(operation: () => Promise<T>): Promise<T> {
    const promise = operation(); this.pending.add(promise)
    void promise.then(() => this.pending.delete(promise), () => this.pending.delete(promise))
    return promise
  }
  private async remember(access: ProjectGraphAccess, graph: Projection): Promise<void> {
    const table = this.requireDomain().table('observations'), scope = scopeOf(access)
    const key = `${scope}:${graph.revision}`
    if (table.get(key) === undefined) await table.put(key, { scope, revision: graph.revision, createdAt: new Date().toISOString(), history: graph.summary['history'] === true,
      nodes: Object.fromEntries(graph.nodes.map(node => [node.id, digest(node)])),
      edges: Object.fromEntries(graph.edges.map(edge => [edge.id, digest(edge)])) })
    const previous = [...table.entries()].filter(([, row]) => row.scope === scope).sort((a,
      b) => b[1].createdAt.localeCompare(a[1].createdAt) || b[0].localeCompare(a[0]))
    for (const [id] of previous.slice(this.config.maxObservations)) await table.delete(id)
  }
  private verify(access: ProjectGraphAccess, graph: Projection, history = false): void {
    if (this.observe(access, history).revision !== graph.revision) throw new ProjectGraphError('REVISION_CONFLICT',
      'Project facts or permissions changed during the read; retry the query.')
  }
  private result(access: ProjectGraphAccess, graph: Projection, options: ProjectGraphOptions, query: object,
    nodes = graph.nodes, edges = graph.edges, extras: ResultExtras = {}): ProjectGraphResult {
    const limit = options.limit ?? this.config.maxPageSize, maxBytes = options.maxBytes ?? this.config.maxResultBytes
    if (!Number.isInteger(limit) || limit < 1 || limit > this.config.maxPageSize || !Number.isInteger(maxBytes) ||
      maxBytes < 1 || maxBytes > this.config.maxResultBytes) {
      throw new ProjectGraphError('INVALID_ARGUMENT', 'Graph item and byte limits must be positive integers within deployment caps.')
    }
    if (options.cursor !== undefined && options.ifRevision !== undefined) throw new ProjectGraphError('INVALID_ARGUMENT',
      'Omit ifRevision when continuing a cursor.')
    const token = digest({ scope: scopeOf(access), revision: graph.revision, query, history: options.history === true })
    const entries: ({ node: ProjectGraphNode } | { edge: ProjectGraphEdge })[] = []
    const emitted = new Set<string>(), emittedEdges = new Set<string>(), incident = new Map<string, ProjectGraphEdge[]>()
    for (const edge of edges) for (const id of [edge.source, edge.target]) { const list = incident.get(id) ?? []
      list.push(edge); incident.set(id, list) }
    for (const node of nodes) {
      entries.push({ node }); emitted.add(node.id)
      for (const edge of incident.get(node.id) ?? []) if (!emittedEdges.has(edge.id) && emitted.has(edge.source) &&
        emitted.has(edge.target)) {
        entries.push({ edge }); emittedEdges.add(edge.id)
      }
    }
    for (const edge of edges) if (!emittedEdges.has(edge.id)) entries.push({ edge })
    let offset = 0
    if (options.cursor !== undefined) {
      const match = /^([a-f0-9]{64}):(\d+)$/.exec(options.cursor)
      if (!match || match[1] !== token) throw new ProjectGraphError('REVISION_CONFLICT',
        'Graph cursor belongs to changed facts, permissions or another query; restart the query.')
      offset = Number(match[2])
      if (!Number.isSafeInteger(offset) || offset < 0 ||
        offset >= entries.length) throw new ProjectGraphError('INVALID_ARGUMENT', 'Graph cursor is outside the result.')
    }
    const unchanged = options.ifRevision === graph.revision
    const selectedNodes: ProjectGraphNode[] = [], selectedEdges: ProjectGraphEdge[] = []
    const make = (end: number): ProjectGraphResult => ({ projectId: access.projectId, graphRevision: graph.revision,
      projection: { status: 'current', consistency: 'observed', observedAt: new Date().toISOString(), sourceWatermarks: graph.watermarks },
      summary: extras.summary ?? graph.summary, nodes: selectedNodes, edges: selectedEdges, totalNodes: nodes.length,
      totalEdges: edges.length,
      truncated: !unchanged && end < entries.length, unchanged, nextCursor: !unchanged &&
        end < entries.length ? brandString<ProjectGraphCursor>(`${token}:${end}`) : null,
      ...(extras.checkpoint === undefined ? {} : { checkpoint: extras.checkpoint }),
      ...(extras.requiresRefresh === undefined ? {} : { requiresRefresh: extras.requiresRefresh }),
      ...(extras.changes === undefined ? {} : { changes: extras.changes.filter(item =>
        selectedNodes.some(node => node.id === item.nodeId)) }) })
    let end = offset
    const contextNodes = new Map(graph.nodes.map(node => [node.id, node]))
    if (!unchanged) for (const item of entries.slice(offset)) {
      const nodeCount = selectedNodes.length, edgeCount = selectedEdges.length
      if ('node' in item) {
        if (!selectedNodes.some(node => node.id === item.node.id)) selectedNodes.push(item.node)
      } else {
        for (const id of [item.edge.source, item.edge.target]) if (!selectedNodes.some(node => node.id === id)) {
          const endpoint = contextNodes.get(id)
          if (endpoint) selectedNodes.push(endpoint)
        }
        selectedEdges.push(item.edge)
      }
      if (selectedNodes.length + selectedEdges.length > limit || bytes(make(end + 1)) > maxBytes) {
        selectedNodes.splice(nodeCount); selectedEdges.splice(edgeCount); break
      }
      end++
    }
    const result = make(end)
    if (bytes(result) > maxBytes || (!unchanged && entries.length > offset &&
      end === offset)) throw new ProjectGraphError('INVALID_ARGUMENT',
      'The limits cannot hold graph metadata and one entry with its endpoints; increase limit/maxBytes or narrow the query.')
    return result
  }
  private read(access: ProjectGraphAccess, options: ProjectGraphOptions, query: object,
    select: (graph: Projection) => ResultExtras & { nodes?: ProjectGraphNode[]; edges?: ProjectGraphEdge[] } = () => ({}),
  ): Promise<ProjectGraphResult> {
    return this.track(async () => {
      const graph = this.observe(access, options.history === true), selected = select(graph)
      const result = this.result(access, graph, options, query, selected.nodes, selected.edges, selected)
      await this.remember(access, graph)
      this.verify(access, graph, options.history === true)
      return result
    })
  }
  /** Read initial project, phase, milestone and attention-task metadata under current permissions.
   * @param access - Trusted current caller scope.
   * @param request - Full-project metadata filters, response limits and continuation.
   * @returns Fresh projection metadata and a bounded initial graph page.
   */
  overview(access: ProjectGraphAccess, request: ProjectGraphOverviewRequest = {}): Promise<ProjectGraphResult> {
    const query = request.query?.trim().toLocaleLowerCase() ?? ''
    const phase = request.phaseId === undefined ? undefined : request.phaseId.startsWith('phase:')
      ? request.phaseId : `phase:${access.projectId}:${request.phaseId}`
    return this.read(access, request, { operation: 'overview', query, nodeKinds: request.nodeKinds ?? [],
      edgeKinds: request.edgeKinds ?? [], ownerId: request.ownerId, phaseId: phase, state: request.state }, (graph) => {
      const matches = new Set(graph.nodes.filter((node) => {
        if (query && !`${node.title} ${node.entityId}`.toLocaleLowerCase().includes(query)) return false
        if (request.nodeKinds?.length && !request.nodeKinds.includes(node.kind)) return false
        if (request.ownerId !== undefined && node.details['ownerPrincipalId'] !== request.ownerId) return false
        if (request.state !== undefined && node.state !== request.state) return false
        if (phase !== undefined && node.id !== phase && !graph.edges.some(edge =>
          edge.kind === 'CONTAINS' && edge.source === phase && edge.target === node.id)) return false
        return true
      }).map(node => String(node.id)))
      const selected = new Set(matches)
      let grew = true
      while (grew) {
        grew = false
        for (const edge of graph.edges) if (edge.kind === 'CONTAINS' && selected.has(edge.target) && !selected.has(edge.source)) {
          selected.add(edge.source); grew = true
        }
      }
      const nodes = graph.nodes.filter(node => selected.has(node.id))
      const edges = graph.edges.filter(edge => selected.has(edge.source) && selected.has(edge.target)
        && (!request.edgeKinds?.length || request.edgeKinds.includes(edge.kind)))
      return { nodes, edges, summary: { ...graph.summary, matchingNodes: matches.size } }
    })
  }
  /** Traverse visible adjacent relations without crossing filtered nodes.
   * @param access - Trusted current caller scope.
   * @param request - Focus, direction, kinds, depth and complete-result limits.
   * @returns Bounded neighborhood; cursors are bound to the entire query.
   */
  expand(access: ProjectGraphAccess, request: ProjectGraphExpandRequest): Promise<ProjectGraphResult> {
    const depth = request.depth ?? 1
    if (!Number.isInteger(depth) || depth < 0 ||
      depth > this.config.maxDepth) return Promise.reject(new ProjectGraphError('INVALID_ARGUMENT',
      'Graph depth exceeds the deployment hop limit.'))
    return this.read(access, request, { operation: 'expand', focus: request.focus, direction: request.direction ?? 'both',
      depth, nodeKinds: request.nodeKinds ?? [], edgeKinds: request.edgeKinds ?? [] }, (graph) => {
      if (!graph.nodes.some(node => node.id === request.focus)) throw new ProjectGraphError('NOT_FOUND', 'The graph node is unavailable.')
      const eligible = new Set(graph.nodes.filter(node => node.id === request.focus || !request.nodeKinds?.length ||
        request.nodeKinds.includes(node.kind)).map(node => String(node.id)))
      const edges = graph.edges.filter(edge => eligible.has(edge.source) && eligible.has(edge.target) &&
        (!request.edgeKinds?.length || request.edgeKinds.includes(edge.kind)))
      const selected = new Set([request.focus]), direction = request.direction ?? 'both'
      for (let hop = 0; hop < depth; hop++) for (const id of [...selected]) for (const edge of edges) {
        if (direction !== 'in' && edge.source === id) selected.add(edge.target)
        if (direction !== 'out' && edge.target === id) selected.add(edge.source)
      }
      return { nodes: graph.nodes.filter(node => selected.has(node.id)),
        edges: edges.filter(edge => selected.has(edge.source) && selected.has(edge.target)) }
    })
  }
  /** Inspect one visible node and immediate relations.
   * @param access - Trusted current caller scope.
   * @param request - Node and response limits.
   * @returns Current node metadata and its bounded one-hop neighborhood.
   */
  inspect(access: ProjectGraphAccess,
    request: ProjectGraphInspectRequest): Promise<ProjectGraphResult> { return this.expand(access, { ...request,
    focus: request.nodeId, depth: 1 }) }
  /** Find a shortest visible relation path within the configured hop limit.
   * @param access - Trusted current caller scope.
   * @param request - Endpoints, relation filter and limits.
   * @returns Path nodes and edges, or empty arrays when no visible path exists.
   */
  path(access: ProjectGraphAccess, request: ProjectGraphPathRequest): Promise<ProjectGraphResult> {
    const maxDepth = request.maxDepth ?? this.config.maxDepth
    if (!Number.isInteger(maxDepth) || maxDepth < 0 ||
      maxDepth > this.config.maxDepth) return Promise.reject(new ProjectGraphError('INVALID_ARGUMENT',
      'Graph path depth exceeds the deployment hop limit.'))
    return this.read(access, request, { operation: 'path', from: request.from, to: request.to,
      direction: request.direction ?? 'out', maxDepth, edgeKinds: request.edgeKinds ?? [] }, (graph) => {
      if (![request.from,
        request.to].every(id => graph.nodes.some(node => node.id === id))) throw new ProjectGraphError('NOT_FOUND',
        'A graph endpoint is unavailable.')
      const queue = [{ id: request.from, ids: [request.from], edges: [] as ProjectGraphEdge[] }], seen = new Set([request.from])
      for (const next of queue) {
        if (next.id === request.to) {
          const nodes = next.ids.map((id) => {
            const node = graph.nodes.find(value => value.id === id)
            assert(node)
            return node
          })
          return { nodes, edges: next.edges }
        }
        if (next.edges.length >= maxDepth) continue
        for (const edge of graph.edges) {
          if (request.edgeKinds?.length && !request.edgeKinds.includes(edge.kind)) continue
          const direction = request.direction ?? 'out'
          const target = direction !== 'in' && edge.source === next.id ? edge.target : direction !== 'out' &&
            edge.target === next.id ? edge.source : null
          if (target === null || seen.has(target)) continue
          seen.add(target); queue.push({ id: target, ids: [...next.ids, target], edges: [...next.edges, edge] })
        }
      }
      return { nodes: [], edges: [] }
    })
  }
  /** Compare currently readable metadata with a retained observation from the same actor and scope.
   * @param access - Trusted current caller scope.
   * @param request - Previously observed revision and response limits.
   * @returns Added or updated visible nodes. Removed identities are suppressed because current visibility cannot authorize them.
   */
  changes(access: ProjectGraphAccess, request: ProjectGraphChangesRequest): Promise<ProjectGraphResult> {
    return this.read(access, request, { operation: 'changes', since: request.since }, (graph) => {
      const previous = this.requireDomain().table('observations').get(`${scopeOf(access)}:${request.since}`)
      if (previous && previous.history !== (request.history === true)) throw new ProjectGraphError('REVISION_CONFLICT',
        'The change baseline uses another history view; read an overview in the requested view.')
      if (!previous) throw new ProjectGraphError('NOT_FOUND', 'The graph baseline is unavailable or expired; read a current overview.')
      const nodes = graph.nodes.filter(node => previous.nodes[node.id] !== digest(node))
      const currentNodes = new Set(graph.nodes.map(node => String(node.id))),
        currentEdges = new Set(graph.edges.map(edge => String(edge.id)))
      const requiresRefresh = Object.keys(previous.nodes).some(id => !currentNodes.has(id)) ||
        Object.keys(previous.edges).some(id => !currentEdges.has(id))
      return { requiresRefresh, nodes, edges: graph.edges.filter(edge => previous.edges[edge.id] !== digest(edge)),
        changes: nodes.map(node => ({ kind: previous.nodes[node.id] === undefined ? 'added' : 'updated', nodeId: node.id })) }
    })
  }
  /** Explain task readiness from current domain facts; dispatch still performs its authoritative checks.
   * @param access - Trusted current caller scope.
   * @param options - Complete result limits.
   * @returns Task candidates with unmet dependencies and explicit dispatch obligations.
   */
  executionNext(access: ProjectGraphAccess, options: ProjectGraphOptions = {}): Promise<ProjectGraphResult> {
    return this.read(access, options, { operation: 'executionNext' }, (graph) => {
      const nodes = graph.nodes.filter((node) => {
        if (node.kind !== 'task' || node.state === 'cancelled' || node.details['taskRole'] === 'verification') return false
        const acceptance = node.details['acceptance']
        const current = typeof acceptance === 'object' && acceptance !== null && !Array.isArray(acceptance)
          ? acceptance['current'] : undefined
        if (node.state === 'done' && current === true) return false
        return node.state !== 'done' || current === false || node.details['recheckRequired'] === true || node.details['needsAttention'] === true
      }).map((node) => {
        const blockers = graph.edges.filter(edge => edge.kind === 'DEPENDS_ON' && edge.source === node.id &&
          edge.details['satisfied'] !== true)
        const active = graph.edges.filter(edge => edge.kind === 'CONTAINS' &&
          edge.source === node.id).some(edge => graph.nodes.some(run => run.id === edge.target && run.kind === 'run' &&
          ['starting', 'running', 'waiting', 'paused'].includes(run.state ?? '')))
        const assigned = node.details['ownerPrincipalId'] !== null && node.details['assigneeAvailable'] === true
        const writable = node.details['writeAllowed'] === true
        const candidate = node.state === 'queued' && !active && assigned && writable
          && node.details['dependencyReady'] === true && blockers.length === 0
        const acceptance = node.details['acceptance']
        const acceptanceReason = typeof acceptance === 'object' && acceptance !== null && !Array.isArray(acceptance)
          ? acceptance['reason'] : null
        const needsReview = node.state === 'done' || node.state === 'review' || node.state === 'submitted'
        const suggestedAction = needsReview ? 'request_review' : active ? 'follow_run' : candidate ? 'dispatch'
          : !assigned ? 'assign_owner' : blockers.length > 0 || node.details['dependencyReady'] !== true
            ? 'resolve_dependencies' : node.state === 'failed' ? 'recover_run' : 'plan_work'
        const reason = needsReview ? typeof acceptanceReason === 'string' ? acceptanceReason
          : node.details['recheckRequired'] === true ? 'recheck_required' : 'awaiting_review' : null
        return { ...node, details: { ...node.details, dependencyBlockers: blockers.length, activeAttempt: active, assigned,
          candidate, suggestedAction, reason, dispatchValidated: false,
          dispatchChecks: ['current_task_revision', 'active_assignee', 'task_ownership', 'work_scope',
            'tool_and_sandbox_capabilities', 'reconcile_unknown_attempts'] } }
      })
      return { nodes, edges: [], summary: { ...graph.summary, dispatchValidated: false } }
    })
  }
  /** Create or read an idempotent metadata-only project checkpoint after current authorization.
   * @param access - Trusted current caller scope.
   * @param request - Existing checkpoint id, or stable request id and title for creation.
   * @returns Durable observed watermarks; no file snapshot, execution resume, or rollback is implied.
   */
  checkpoint(access: ProjectGraphAccess, request: ProjectGraphCheckpointRequest): Promise<ProjectGraphResult> {
    const scopeKey = scopeOf(access), previous = this.checkpointLocks.get(scopeKey) ?? Promise.resolve()
    const operation = this.track(async () => {
      await previous.catch(() => undefined)
      const graph = this.observe(access, request.history === true), scope = scopeOf(access), table = this.requireDomain().table('checkpoints')
      const id = request.checkpointId ?? digest({ scope, requestId: request.requestId })
      let row = table.get(id)
      if (request.checkpointId !== undefined) {
        if (!row || row.scope !== scope) throw new ProjectGraphError('NOT_FOUND', 'The project checkpoint is unavailable.')
      } else {
        if (!request.requestId || !request.title ||
          request.title.length > 180) throw new ProjectGraphError('INVALID_ARGUMENT',
          'A checkpoint requires requestId and a title of 1–180 characters.')
        if (access.canWrite?.(access.projectId) === false) throw new ProjectGraphError('NOT_FOUND',
          'The project checkpoint is unavailable.')
        this.ctx.spaceRegistry.assertPageAction(access.projectId, access.actorId, 'write')
        const fingerprint = digest({ requestId: request.requestId, title: request.title, history: request.history === true })
        const legacyFingerprint = digest({ requestId: request.requestId, title: request.title })
        if (row && (row.scope !== scope || row.history !== (request.history === true)
          || row.fingerprint !== fingerprint && row.fingerprint !== legacyFingerprint)) throw new ProjectGraphError('REVISION_CONFLICT',
          'The checkpoint request id already identifies different fields.')
        if (!row) {
          if ([...table.entries()].filter(([,
            item]) => item.scope === scope).length >= this.config.maxCheckpoints) throw new ProjectGraphError('INVALID_ARGUMENT', 'The project checkpoint storage limit is reached.')
          row = { id, scope, requestId: request.requestId, fingerprint, history: request.history === true, title: request.title,
            createdAt: new Date().toISOString(),
            graphRevision: graph.revision, consistency: 'observed', recoverability: 'metadata-only', sourceWatermarks: graph.watermarks }
          const checkpoint = { id: brandString<ProjectGraphCheckpointId>(row.id), history: row.history,
            title: row.title, createdAt: row.createdAt,
            graphRevision: brandString<ProjectGraphRevision>(row.graphRevision),
            consistency: row.consistency, recoverability: row.recoverability, sourceWatermarks: row.sourceWatermarks }
          this.result(access, graph, request, { operation: 'checkpoint', id }, [], [], { checkpoint })
          await table.put(id, row)
        }
      }
      const checkpoint: ProjectGraphCheckpoint = { id: brandString<ProjectGraphCheckpointId>(row.id), history: row.history,
        title: row.title, createdAt: row.createdAt,
        graphRevision: brandString<ProjectGraphRevision>(row.graphRevision),
        consistency: row.consistency, recoverability: row.recoverability, sourceWatermarks: row.sourceWatermarks }
      const current = this.observe(access, request.history === true)
      await this.remember(access, current)
      this.verify(access, current, request.history === true)
      return this.result(access, current, request, { operation: 'checkpoint', id }, [], [], { checkpoint })
    })
    this.checkpointLocks.set(scopeKey, operation)
    const release = (): void => { if (this.checkpointLocks.get(scopeKey) === operation) this.checkpointLocks.delete(scopeKey) }
    void operation.then(release, release)
    return operation
  }
  /**
   * Replace the task owner when the agreement revision still matches.
   * The agreement stores one owner principal; a successful write is the sole owner at that instant.
   * @param access - Trusted current caller scope.
   * @param request - Task page, expected agreement revision, and the next owner.
   * @returns The agreement revision after the write.
   */
  setTaskOwner(access: ProjectGraphAccess, request: ProjectGraphSetTaskOwnerRequest): Promise<number> {
    this.requireDomain()
    const key = `${access.spaceId}:${request.taskPageId}`
    const previous = this.checkpointLocks.get(key) ?? Promise.resolve()
    const operation = this.track(async () => {
      await previous.catch(() => undefined)
      return claimTaskOwner(this.ctx.spaceRegistry, access, request.taskPageId, request.expectedRevision, request.ownerPrincipalId)
    })
    this.checkpointLocks.set(key, operation)
    const release = (): void => { if (this.checkpointLocks.get(key) === operation) this.checkpointLocks.delete(key) }
    void operation.then(release, release)
    return operation
  }
  /**
   * Agreement revision currently stored for a visible task.
   * @param access - Trusted current caller scope.
   * @param taskPageId - Task page.
   * @returns The current agreement revision, or 1 when none is stored.
   */
  taskRevision(access: ProjectGraphAccess, taskPageId: string): number {
    this.requireDomain()
    return taskAgreementRevision(this.ctx.spaceRegistry, access, taskPageId)
  }
  /**
   * Principals who authored a candidate on the task, plus the current owner and assignee.
   * @param access - Trusted current caller scope.
   * @param taskPageId - Task page.
   * @returns Unique principal ids, sorted.
   */
  candidateAuthors(access: ProjectGraphAccess, taskPageId: string): readonly string[] {
    this.requireDomain()
    return authorsOf(this.ctx.spaceRegistry, access, taskPageId)
  }
  /**
   * Whether a principal may accept the task: they must not have authored any candidate on it.
   * @param access - Trusted current caller scope.
   * @param request - Task page and the principal offering acceptance evidence.
   * @returns authors and whether the actor is independent of them.
   */
  independentAcceptance(access: ProjectGraphAccess,
    request: ProjectGraphIndependentAcceptanceRequest): ProjectGraphIndependentAcceptance {
    this.requireDomain()
    if (request.actorId.trim().length === 0) {
      throw new ProjectGraphError('INVALID_ARGUMENT', 'An acceptor principal is required.')
    }
    return independenceOf(this.ctx.spaceRegistry, access, request.taskPageId, request.actorId)
  }
  /**
   * Refuse an acceptor who authored any candidate on the task.
   * @param access - Trusted current caller scope.
   * @param taskPageId - Task page.
   * @param acceptorId - Principal who would accept the task.
   */
  assertIndependentReviewer(access: ProjectGraphAccess, taskPageId: string, acceptorId: string): void {
    const check = this.independentAcceptance(access, { taskPageId, actorId: acceptorId })
    if (!check.allowed) {
      throw new ProjectGraphError('REVIEWER_CONFLICT',
        `Principal '${acceptorId}' authored a candidate on this task and cannot accept it.`)
    }
  }
}
