import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createHash } from 'node:crypto'
import Storage, { type KvUnit } from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/cantilune-space'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import ProjectGraph, { type Config } from '../src/index.ts'
import type { ProjectGraphAccess } from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })
async function boot(pool = new MemoryMediaPool(), config: Config = {}) {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Storage)
  const backend = new MemoryStorageBackend(pool), open = backend.kv.open.bind(backend.kv)
  let graphUnit: KvUnit | undefined
  backend.kv.open = async (descriptor) => {
    const unit = await open(descriptor)
    if (descriptor.tables.includes('observations')) graphUnit = unit
    return unit
  }
  ctx.storage.backend.register('memory', backend)
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain); ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry); await ctx.plugin(ProjectGraph, config)
  return { ctx, registry: ctx.spaceRegistry, graph: ctx.projectGraph, pool, graphUnit }
}
async function fixture(config: Config = {}) {
  const state = await boot(undefined, config), space = await state.registry.createSpace('Research')
  const project = await state.registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'create',
    action: 'create', project: { title: 'Project 项目' } })
  const task = await state.registry.createPage({ spaceId: space.id, title: 'Research 研究', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', actorId: 'owner', text: 'PRIVATE BODY MUST NOT BE COPIED' })
  await state.registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: 'associate', expectedRevision: 0,
    projectIds: [project.projectId] })
  const access: ProjectGraphAccess = { spaceId: space.id, projectId: project.projectId, actorId: 'owner', scopeKey: 'workset:1' }
  return { ...state, access, project, task }
}
it('projects current facts and full titles without copying page bodies', async () => {
  const { graph, access, registry, task } = await fixture()
  await registry.applyPlan({ ownerPageId: access.projectId, actorId: 'owner', requestId: 'draft', expectedRevision: 0,
    action: 'create_draft', plan: {
      goal: 'Detailed plan body stays authoritative', phases: [{ id: 'research', title: 'Research phase', dependsOn: [],
        acceptance: [], taskIds: [task.page.id] }],
      milestones: [{ id: 'result', title: 'Reviewed result', phaseId: 'research', acceptance: [], taskIds: [task.page.id] }],
      acceptanceRules: [], taskBlueprints: [],
    } })
  await registry.applyPlan({ ownerPageId: access.projectId, actorId: 'owner', requestId: 'activate', expectedRevision: 1,
    action: 'activate' })
  const result = await graph.overview(access)
  expect(result.projection).toMatchObject({ status: 'current', consistency: 'observed' })
  expect(result.nodes.map(node => node.kind)).toEqual(expect.arrayContaining(['project', 'plan', 'phase', 'milestone', 'task']))
  expect(result.nodes[0]?.kind).toBe('project')
  expect(result.nodes.find(node => node.entityId === task.page.id)?.title).toBe(task.page.title)
  expect(result.edges.some(edge => edge.kind === 'DELIVERS_TO')).toBe(true)
  expect(JSON.stringify(result)).not.toContain('PRIVATE BODY')
  expect(result.summary['goal']).toBe('Detailed plan body stays authoritative')
  expect(result.summary['taskCounts']).toEqual(registry.projectOverview(access.projectId, 'owner').taskCounts)
})
it('binds cursors to the query, delegated scope, current revision and UTF-8 result bytes', async () => {
  const { graph, access, registry, task } = await fixture()
  const first = await graph.overview(access, { limit: 1 })
  expect(first.nextCursor).not.toBeNull()
  const continued = await graph.overview(access, { cursor: first.nextCursor!, limit: 1 })
  expect(continued.nodes[0]?.id).not.toBe(first.nodes[0]?.id)
  await expect(graph.overview({ ...access, scopeKey: 'another' },
    { cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  await expect(graph.expand(access, { focus: `page:${task.page.id}`,
    cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  await expect(graph.overview(access, { maxBytes: 1 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  const size = Buffer.byteLength(JSON.stringify(first))
  expect(size).toBeGreaterThan(JSON.stringify(first).length)
  const exact = await graph.overview(access, { limit: 1, maxBytes: size })
  expect(Buffer.byteLength(JSON.stringify(exact))).toBe(size)
  await expect(graph.overview(access, { limit: 1, maxBytes: size - 1 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await registry.updatePage(task.page.id, { title: 'Changed title' })
  await expect(graph.overview(access, { cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  await expect(graph.overview(access, { cursor: 'broken' })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
})
it('rechecks delegated permission on every read and never traverses a hidden dependency', async () => {
  const { graph, access, task, registry } = await fixture()
  const prerequisite = await registry.createPage({ spaceId: access.spaceId, title: 'Hidden prerequisite', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: 'dependency', expectedRevision: 1,
    dependencies: [{ taskId: prerequisite.page.id, requires: 'accepted' }] })
  const visible = new Set([access.projectId, task.page.id, prerequisite.page.id])
  const scoped = { ...access, canRead: (id: string) => visible.has(id) }
  const first = await graph.overview(scoped, { limit: 1 })
  visible.delete(prerequisite.page.id)
  const hidden = await graph.overview(scoped)
  expect(JSON.stringify(hidden)).not.toContain(prerequisite.page.id)
  expect(JSON.stringify(hidden)).not.toContain('Hidden prerequisite')
  await expect(graph.overview(scoped, { cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  await expect(graph.path(scoped, { from: `page:${task.page.id}`,
    to: `page:${prerequisite.page.id}` })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  visible.delete(access.projectId)
  await expect(graph.overview(scoped)).rejects.toMatchObject({ code: 'page/not-found' })
})
it('preserves observations across restart and reports current visible metadata changes', async () => {
  const { ctx, graph, access, pool, task } = await fixture()
  const first = await graph.overview(access)
  await ctx.fiber.dispose()
  const reopened = await boot(pool)
  await reopened.registry.updatePage(task.page.id, { title: 'Revised after restart' })
  const changed = await reopened.graph.changes(access, { since: first.graphRevision })
  expect(changed.changes).toEqual([{ kind: 'updated', nodeId: `page:${task.page.id}` }])
  expect(changed.nodes[0]?.title).toBe('Revised after restart')
  await expect(reopened.graph.changes({ ...access, scopeKey: 'other' },
    { since: first.graphRevision })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
it('uses bounded neighborhoods and dependency direction for shortest paths', async () => {
  const { graph, access, task, registry } = await fixture()
  const before = await registry.createPage({ spaceId: access.spaceId, title: 'Before', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain' })
  await registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: 'dependency', expectedRevision: 1,
    dependencies: [{ taskId: before.page.id, requires: 'submitted' }] })
  const path = await graph.path(access, { from: `page:${task.page.id}`, to: `page:${before.page.id}`, edgeKinds: ['DEPENDS_ON'] })
  expect(path.nodes.map(node => node.entityId)).toEqual([task.page.id, before.page.id])
  expect(path.edges[0]?.details['satisfied']).toBe(false)
  const inverse = await graph.path(access, { from: `page:${before.page.id}`, to: `page:${task.page.id}`, edgeKinds: ['DEPENDS_ON'] })
  expect(inverse.nodes).toEqual([])
  const shallow = await graph.expand(access, { focus: `page:${access.projectId}`, depth: 0 })
  expect(shallow.nodes.map(node => node.entityId)).toEqual([access.projectId])
  await expect(graph.expand(access, { focus: `page:${task.page.id}`, depth: 99 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
})
it('records idempotent durable project checkpoints without promising source rollback', async () => {
  const { graph, access, ctx, pool } = await fixture()
  const request = { requestId: 'review-gate', title: 'Phase review' }
  const [first, duplicate] = await Promise.all([graph.checkpoint(access, request), graph.checkpoint(access, request)])
  expect(first.checkpoint).toEqual(duplicate.checkpoint)
  expect(first.checkpoint).toMatchObject({ consistency: 'observed', recoverability: 'metadata-only' })
  const overview = await graph.overview(access)
  expect(overview.nodes.some(node => node.kind === 'checkpoint')).toBe(true)
  await expect(graph.checkpoint(access, { ...request, title: 'Different' })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  await expect(graph.checkpoint({ ...access, canWrite: () => false }, { requestId: 'denied',
    title: 'No access' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await ctx.fiber.dispose()
  const reopened = await boot(pool)
  const afterRestart = await reopened.graph.overview(access)
  expect(afterRestart.graphRevision).toBe(overview.graphRevision)
  expect((await reopened.graph.checkpoint(access, { checkpointId: first.checkpoint!.id })).checkpoint).toEqual(first.checkpoint)
  await expect(reopened.graph.checkpoint({ ...access, scopeKey: 'other' },
    { checkpointId: first.checkpoint!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
it('never selects unassigned work as dispatchable and exposes remaining dispatch checks', async () => {
  const { graph, access, task, registry } = await fixture()
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const next = await graph.executionNext(access)
  expect(next.nodes[0]?.details).toMatchObject({ candidate: false, assigned: false })
  expect(next.summary['dispatchValidated']).toBe(false)
  expect(next.nodes[0]?.details['dispatchChecks']).toContain('tool_and_sandbox_capabilities')
})
it('rejects invalid and tiny unchanged-result limits, and expires bounded observations', async () => {
  const { graph, access, task, registry } = await fixture({ maxObservations: 1, maxCheckpoints: 1 })
  const first = await graph.overview(access)
  await expect(graph.overview(access, { ifRevision: first.graphRevision, maxBytes: 1 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect((await graph.overview(access, { ifRevision: first.graphRevision })).unchanged).toBe(true)
  await expect(graph.overview(access, { limit: 0 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await registry.updatePage(task.page.id, { title: 'A newer observation' })
  await graph.overview(access)
  await expect(graph.changes(access, { since: first.graphRevision })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await graph.checkpoint(access, { requestId: 'one', title: 'One' })
  await expect(graph.checkpoint(access, { requestId: 'two', title: 'Two' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
})
it('removes contributed current facts on disposal and invalidates readers without returning revoked identities', async () => {
  const { graph, access, task } = await fixture()
  const { brandString } = await import('@moonweaveai/cantilune-brand')
  const dispose = graph.registerSource('review-owner', () => ({ watermark: 'review:1', nodes: [{
    id: brandString<import('../src/types.ts').ProjectGraphNodeId>('review:pending'),
    ownerPageId: task.page.id, entityId: 'pending', kind: 'review', title: 'Pending independent review', sourceRevision: '1',
    state: 'reviewing', details: {},
  }], edges: [] }))
  const first = await graph.overview(access)
  expect(first.nodes.some(node => node.id === 'review:pending')).toBe(true)
  dispose()
  const changed = await graph.changes(access, { since: first.graphRevision })
  expect(changed.requiresRefresh).toBe(true)
  expect(JSON.stringify(changed)).not.toContain('review:pending')
})
it('keeps first pages connected and bounded while measuring 100 and 1000 task workloads', async () => {
  const { access, ctx, task, pool, registry } = await fixture()
  const relation = registry.taskRelations(task.page.id, 'owner')
  await ctx.fiber.dispose()
  const medium = [...pool.media.values()].find(value => value.tables.has('pages'))!
  const { id: _pageId, ...page } = task.page
  const { id: _revisionId, ...revision } = task.revision
  const reports: object[] = []
  for (let index = 1; index < 1000; index++) {
    // Seed a loaded authoritative ledger; query timings exclude source mutation and search-index maintenance.
    const pageId = `task-${index}`, revisionId = `revision-${index}`
    medium.tables.get('pages')!.set(pageId, { ...page, title: `Research ${index}`, headRevisionId: revisionId })
    medium.tables.get('revisions')!.set(revisionId, { ...revision, pageId, text: 'Full research content. '.repeat(100) })
    medium.tables.get('task_relations')!.set(pageId, { ...relation, requests: [], taskPageId: pageId })
    if (index !== 99 && index !== 999) continue
    const reopened = await boot(pool), graph = reopened.graph
    const start = performance.now()
    const overview = await graph.overview(access, { limit: 40, maxBytes: 16000 })
    const elapsedMs = performance.now() - start
    expect(overview.totalNodes).toBe(index + 2)
    expect(overview.nodes.length + overview.edges.length).toBeLessThanOrEqual(40)
    expect(overview.edges.length).toBeGreaterThan(0)
    expect(overview.edges.every(edge => overview.nodes.some(node => node.id === edge.source) &&
      overview.nodes.some(node => node.id === edge.target))).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(overview))).toBeLessThanOrEqual(16000)
    const expandedAt = performance.now()
    const expansion = await graph.expand(access, { focus: `page:${access.projectId}`, depth: 1, limit: 40, maxBytes: 16000 })
    expect(expansion.totalNodes).toBe(index + 2)
    reports.push({ tasks: index + 1, overviewMs: Math.round(elapsedMs), expandMs: Math.round(performance.now() - expandedAt),
      responseBytes: Buffer.byteLength(JSON.stringify(overview)),
      sourceBodyBytes: reopened.registry.snapshot(access.spaceId).revisions.reduce((sum,
        revision) => sum + Buffer.byteLength(revision.text ?? ''), 0),
      connectedInitialNodes: overview.nodes.length, connectedInitialEdges: overview.edges.length })
    await reopened.ctx.fiber.dispose()
  }
  process.stdout.write(`Project Graph measured workload (serialized bytes proxy, no model token claim): ${JSON.stringify(reports)}\n`)
}, 60000)
it('filters the full authorized project before pagination and repeats edge endpoints on continued pages', async () => {
  const { graph, access, task } = await fixture()
  const filtered = await graph.overview(access, { query: '研究', nodeKinds: ['task'] })
  expect(filtered.summary['matchingNodes']).toBe(1)
  expect(filtered.nodes.map(node => node.entityId)).toEqual([access.projectId, task.page.id])
  const none = await graph.overview(access, { query: 'Absent title' })
  expect(none.nodes).toEqual([])
  const first = await graph.overview(access, { limit: 2 })
  const second = await graph.overview(access, { limit: 3, cursor: first.nextCursor! })
  expect(second.edges).toHaveLength(1)
  expect(second.nodes).toHaveLength(2)
  expect(second.edges.every(edge => second.nodes.some(node => node.id === edge.source)
    && second.nodes.some(node => node.id === edge.target))).toBe(true)
  await expect(graph.overview(access, { query: 'Changed', cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
})
it('projects delegated fixed versions and reports missing retained evidence without copying or following new bytes', async () => {
  const { graph, access, registry } = await fixture()
  const evidence = await registry.createPage({ spaceId: access.spaceId, parentId: access.projectId, title: 'Evidence',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Original bytes' })
  const successor = await registry.appendRevision(evidence.page.id, evidence.revision.id, { text: 'New confidential bytes' })
  const delegated = { ...access, selectVersion: (id: string) => id === evidence.page.id ? evidence.revision.id
    : registry.getPage(id)?.headRevisionId, canReadVersion: (id: string, revisionId: string) => id !== evidence.page.id
      || revisionId === evidence.revision.id }
  const scoped = await graph.overview(delegated)
  const source = scoped.nodes.find(node => node.entityId === evidence.page.id)
  expect(source?.details['headRevisionId']).toBe(evidence.revision.id)
  expect(source?.reference?.selection).toEqual({ mode: 'pinned', versionId: evidence.revision.id })
  expect(JSON.stringify(scoped)).not.toContain(successor.id)
  await registry.applyProject({ spaceId: access.spaceId, actorId: 'owner', requestId: 'missing-evidence', action: 'bind_resource',
    projectId: access.projectId, expectedRevision: 1, resource: { id: 'pinned-evidence', type: 'page', objectId: evidence.page.id,
      label: 'Lost retained bytes', version: 'missing-revision' } })
  const observed = await graph.overview(access)
  expect(observed.nodes.find(node => node.id === `data:${evidence.page.id}:missing-revision`)?.details['availability']).toBe('version_unavailable')
})
it('keeps graph revisions stable when an authoritative source returns the same records in another order', async () => {
  const { graph, access, task } = await fixture()
  const { brandString } = await import('@moonweaveai/cantilune-brand')
  let reversed = false
  graph.registerSource('unordered-owner', () => {
    reversed = !reversed
    const nodes: import('../src/types.ts').ProjectGraphSourceNode[] = ['one', 'two'].map(id => ({
      id: brandString<import('../src/types.ts').ProjectGraphNodeId>(`review:${id}`), ownerPageId: task.page.id,
      entityId: id, kind: 'review', title: id, sourceRevision: '1', state: 'reviewing', details: {},
    }))
    return { nodes: reversed ? nodes.reverse() : nodes, edges: [], watermark: 'stable' }
  })
  const first = await graph.overview(access)
  expect((await graph.overview(access)).graphRevision).toBe(first.graphRevision)
})
it.each(['overview', 'checkpoint'] as const)('rechecks current permission after delayed %s persistence', async (operation) => {
  const { graph, access, graphUnit } = await fixture()
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const original = graphUnit!.putRecord.bind(graphUnit)
  const delayed = vi.spyOn(graphUnit!, 'putRecord').mockImplementationOnce(async (...args) => {
    entered.resolve(undefined); await release.promise
    return original(...args)
  })
  let readable = true, observations = 0, active = false
  const scoped: ProjectGraphAccess = { ...access, withObservation: (read) => {
    observations++; active = true
    const admitted = readable
    try { return read({ ...access, canRead: () => admitted }) } finally { active = false }
  } }
  const pending = operation === 'overview' ? graph.overview(scoped)
    : graph.checkpoint(scoped, { requestId: 'delayed', title: 'Delayed checkpoint' })
  try {
    await entered.promise
    expect(active).toBe(false)
    expect(observations).toBe(1)
    readable = false
    release.resolve(undefined)
    await expect(pending).rejects.toMatchObject({ code: 'page/not-found' })
    expect(observations).toBe(2)
  } finally { release.resolve(undefined); delayed.mockRestore() }
})
it('rejects a delegated fixed-version change while a result observation is being persisted', async () => {
  const { graph, access, graphUnit, task } = await fixture()
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const original = graphUnit!.putRecord.bind(graphUnit)
  const delayed = vi.spyOn(graphUnit!, 'putRecord').mockImplementationOnce(async (...args) => {
    entered.resolve(undefined); await release.promise
    return original(...args)
  })
  let current = true, observations = 0
  const pending = graph.overview({ ...access, withObservation: (read) => {
    observations++
    const admitted = current
    return read({ ...access, canReadVersion: id => id !== task.page.id || admitted })
  } })
  try {
    await entered.promise
    current = false
    release.resolve(undefined)
    await expect(pending).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
    expect(observations).toBe(2)
  } finally { release.resolve(undefined); delayed.mockRestore() }
})
it('rejects a selected evidence candidate replacement during delayed observation persistence', async () => {
  const { graph, access, graphUnit, task, registry } = await fixture()
  const output = await registry.createPage({ spaceId: access.spaceId, title: 'Fixed report', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The same retained output' })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner', readablePageIds: [task.page.id],
    toolPreset: 'write' })).run
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'fixed-output', evidence: 'The original fixed report' }])
  await registry.submitRun(run.id)
  const original = registry.getTaskEvidenceCandidate(task.page.id, 'owner')
  if (original === undefined || graphUnit === undefined) throw new Error('The candidate and graph storage are required')
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const put = graphUnit.putRecord.bind(graphUnit)
  const delayed = vi.spyOn(graphUnit, 'putRecord').mockImplementationOnce(async (...args) => {
    entered.resolve(undefined); await release.promise; return put(...args)
  })
  let observations = 0
  const pending = graph.overview({ ...access, withObservation: (read) => { observations++; return read(access) } })
  try {
    await entered.promise
    const meta = registry.snapshot(access.spaceId).taskMeta.find(meta => meta.pageId === task.page.id)
    if (meta === undefined) throw new Error('The retained task agreement is required')
    await registry.saveTask(task.page.id, meta.revision, { objective: 'Review an additional requirement against the same output' })
    const replacement = await registry.selectTaskEvidenceCandidate(run.id, 'owner', { expectedCandidateId: original.id })
    expect(replacement.id).not.toBe(original.id)
    expect(registry.getPage(output.page.id)?.headRevisionId).toBe(output.revision.id)
    release.resolve(undefined)
    await expect(pending).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
    expect(observations).toBe(2)
  } finally { release.resolve(undefined); delayed.mockRestore() }
})
it.each(['artifact', 'input'] as const)('separates newer working %s from an explicitly selected review candidate', async (changedSource) => {
  const { graph, access, task, registry } = await fixture()
  const output = await registry.createPage({ spaceId: access.spaceId, title: 'Accepted output', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Verified candidate' })
  const input = await registry.createPage({ spaceId: access.spaceId, title: 'Input baseline', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Reviewed input' })
  await registry.saveTask(task.page.id, 1, { outputPageId: output.page.id })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner', readablePageIds: [input.page.id],
    toolPreset: 'write' })).run
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'candidate-1', evidence: 'Retained verified candidate' }])
  await registry.submitRun(run.id)
  const submitted = await graph.executionNext(access)
  expect(submitted.nodes.find(node => node.id === `page:${task.page.id}`)?.details).toMatchObject({
    suggestedAction: 'request_review', candidate: false, dispatchValidated: false,
  })
  await registry.acceptRun(run.id, 'owner', 'Independently checked the retained candidate')
  expect((await graph.executionNext(access)).nodes).toEqual([])
  const changed = changedSource === 'artifact' ? output : input
  await registry.appendRevision(changed.page.id, changed.revision.id, { text: 'Changed after acceptance' })
  expect(registry.getPage(task.page.id)?.status).toBe('done')
  expect((await graph.executionNext(access)).nodes).toEqual([])
  const observation = await graph.overview(access, { limit: 100 })
  expect(observation.nodes.find(node => node.id === `page:${task.page.id}`)?.details).toMatchObject({
    acceptance: { current: true }, workingCopy: { changed: true,
      outputPageIds: changedSource === 'artifact' ? [output.page.id] : [],
      inputPageIds: changedSource === 'input' ? [input.page.id] : [] },
  })
  const selected = registry.getTaskEvidenceCandidate(task.page.id, 'owner')!
  expect(observation.edges).toContainEqual(expect.objectContaining({ source: `page:${task.page.id}`,
    target: `data:${output.page.id}:${output.revision.id}`, kind: 'PRODUCES', details: { selection: 'current', accepted: true, historical: false } }))
  expect(observation.edges).toContainEqual(expect.objectContaining({ source: `review:${run.id}`,
    target: `data:${output.page.id}:${output.revision.id}`, kind: 'SUPPORTED_BY' }))
  const revision = registry.resolveReadableRevision(changed.page.id, 'owner')!
  await registry.selectTaskEvidenceCandidate(run.id, 'owner', { expectedCandidateId: selected.id,
    ...(changedSource === 'artifact' ? { artifacts: selected.artifacts.map(artifact => artifact.pageId === output.page.id
      ? { ...artifact, revisionId: revision.id, digest: createHash('sha256').update(revision.text!).digest('hex') } : artifact) }
      : { inputPins: selected.inputPins.map(pin => pin.pageId === input.page.id ? { ...pin, revisionId: revision.id } : pin) }) })
  const recheck = await graph.executionNext(access)
  expect(recheck.summary['dispatchValidated']).toBe(false)
  expect(recheck.nodes.find(node => node.id === `page:${task.page.id}`)).toMatchObject({ state: 'done', details: {
    acceptance: { current: false }, historicalAcceptance: { accepted: true, decisionId: run.id },
    suggestedAction: 'request_review', candidate: false, dispatchValidated: false,
  } })
  expect(recheck.nodes[0]?.details['reason']).toBe(changedSource === 'artifact' ? 'artifact_changed' : 'recheck_required')
})

it('retains generated verification nodes and execution relationships outside business counts and dispatch candidates', async () => {
  const { graph, access, registry, task } = await fixture()
  const generated = await registry.createPage({ spaceId: access.spaceId, title: task.page.title, kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.relateTask({ taskPageId: generated.page.id, actorId: 'owner', requestId: 'verification', expectedRevision: 0,
    projectIds: [access.projectId] })
  await registry.markVerificationTask(generated.page.id, { projectRunId: 'retained-project-run', projectId: access.projectId,
    kind: 'milestone', milestoneId: 'research' })
  await registry.transitionTask(generated.page.id, 'queued', 'owner')
  const attempt = (await registry.startRun({ taskPageId: generated.page.id, ownerPrincipalId: 'owner',
    readablePageIds: [], toolPreset: 'write' })).run
  await registry.relateTask({ taskPageId: generated.page.id, actorId: 'owner', requestId: 'verification-dependency', expectedRevision: 1,
    dependencies: [{ taskId: task.page.id, requires: 'submitted' }] })
  const current = await graph.overview(access, { limit: 100 })
  expect(current.nodes.some(node => node.entityId === generated.page.id)).toBe(false)
  const overview = await graph.overview(access, { limit: 100, history: true })
  expect(overview.summary['taskCounts']).toMatchObject({ total: 1 })
  expect(overview.nodes.find(node => node.entityId === task.page.id)?.details['taskRole']).toBe('business')
  expect(overview.nodes.find(node => node.entityId === generated.page.id)?.details).toMatchObject({ taskRole: 'verification',
    verificationFor: { projectRunId: 'retained-project-run', kind: 'milestone', milestoneId: 'research' } })
  expect(overview.edges).toContainEqual(expect.objectContaining({ source: `page:${generated.page.id}`,
    target: `page:${task.page.id}`, kind: 'DEPENDS_ON' }))
  expect(overview.nodes).toContainEqual(expect.objectContaining({ kind: 'run', entityId: attempt.id }))
  expect(overview.edges).toContainEqual(expect.objectContaining({ source: `page:${generated.page.id}`,
    target: `run:${attempt.id}`, kind: 'CONTAINS' }))
  expect((await graph.executionNext(access)).nodes.some(node => node.entityId === generated.page.id)).toBe(false)
})

it('keeps frozen references accepted while hiding newer working revisions outside delegated visibility', async () => {
  const { graph, access, registry, task } = await fixture()
  const input = await registry.createPage({ spaceId: access.spaceId, title: 'Reviewed source', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Identical retained source bytes' })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner',
    readablePageIds: [input.page.id], toolPreset: 'write' })).run
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: task.page.id,
    revisionId: task.revision.id, version: 'retained-result', evidence: 'Independent exact-version verification' }])
  await registry.submitRun(run.id)
  await registry.acceptRun(run.id, 'owner', 'The retained result meets the task requirements')
  const equivalent = await registry.appendRevision(input.page.id, input.revision.id, { text: input.revision.text })
  expect(registry.snapshot(access.spaceId).taskMeta.find(meta => meta.pageId === task.page.id)).toMatchObject({
    recheckRequired: false, currentAcceptance: { current: true, reason: null },
  })
  expect((await graph.executionNext(access)).nodes).toEqual([])
  await registry.appendRevision(input.page.id, equivalent.id, { text: 'A later working revision, outside the selected input' })
  expect((await graph.executionNext(access)).nodes).toEqual([])
  const limited = await graph.overview({ ...access, canReadVersion: (pageId, revisionId) => pageId !== input.page.id
    || revisionId === input.revision.id }, { limit: 100 })
  expect(limited.nodes.find(node => node.id === `page:${task.page.id}`)?.details).toMatchObject({
    acceptance: { current: true }, workingCopy: { changed: false, inputPageIds: [], outputPageIds: [] },
  })
})

it('projects successful reads separately from declared inputs and filters their exact versions', async () => {
  const { graph, access, registry, task } = await fixture()
  const input = await registry.createPage({ spaceId: access.spaceId, title: 'Discovered evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'SOURCE BODY NEVER BELONGS IN THE GRAPH' })
  const producer = await registry.upsertAgent({ spaceId: access.spaceId, name: 'Researcher', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: producer.id,
    readablePageIds: [], hold: true, toolPreset: 'read' })).run
  await registry.attachRunSession(run.id, 'producer-session')
  await registry.activateRun(run.id)
  await registry.recordTaskEvidenceRead({ runId: run.id, sessionId: 'producer-session', toolCallId: 'read-call',
    toolName: 'canti_content_read', readIndex: 0,
    reference: { target: { sourceKind: 'space', scopeId: access.spaceId, objectId: input.page.id },
      selection: { mode: 'pinned', versionId: input.revision.id } },
    digest: createHash('sha256').update(input.revision.text!).digest('hex'), range: null, truncated: false,
    availability: 'readable', retention: 'source' })
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: task.page.id,
    revisionId: task.revision.id, version: 'result', evidence: 'Result references the discovered source' }])
  await registry.submitRun(run.id)
  const result = await graph.overview(access, { limit: 100 })
  expect(result.edges.find(edge => edge.source === `page:${task.page.id}` && edge.kind === 'USES'
    && edge.target === `data:${input.page.id}:${input.revision.id}` && edge.details['selection'] === 'observed')?.details)
    .toMatchObject({ selection: 'observed', readCount: 1 })
  expect(JSON.stringify(result)).not.toContain('SOURCE BODY')
  const restricted = await graph.overview({ ...access,
    canReadVersion: pageId => pageId !== input.page.id }, { limit: 100 })
  expect(restricted.nodes.some(node => node.entityId === input.page.id)).toBe(false)
})

it('keeps selected output versions current while exposing retained registrations and approval only in explicit history', async () => {
  const { graph, access, registry, task } = await fixture()
  const output = await registry.createPage({ spaceId: access.spaceId, kind: 'content', title: 'Versioned report',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Original version' })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner',
    readablePageIds: [], toolPreset: 'write' })).run
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: output.revision.id, evidence: 'Exact original report retained' }])
  await registry.submitRun(run.id)
  await registry.acceptRun(run.id, 'owner', 'The original evidence was independently accepted')
  await registry.addReference({ fromPageId: task.page.id, fromSpaceId: access.spaceId, toPageId: output.page.id,
    toSpaceId: access.spaceId, kind: 'output', pin: output.revision.id, anchor: null, createdBy: 'owner' })
  const selected = registry.getTaskEvidenceCandidate(task.page.id, 'owner')
  if (selected === undefined) throw new Error('Submitted candidate missing')
  const next = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Selected working version' })
  await registry.selectTaskEvidenceCandidate(run.id, 'owner', { expectedCandidateId: selected.id,
    artifacts: selected.artifacts.map(item => ({ ...item, revisionId: next.id, version: next.id,
      digest: createHash('sha256').update('Selected working version').digest('hex') })) })
  const current = await graph.overview(access, { limit: 100 })
  expect(current.summary['history']).toBe(false)
  expect(current.nodes.some(node => node.id === `data:${output.page.id}:${next.id}`)).toBe(true)
  expect(current.nodes.some(node => node.id === `data:${output.page.id}:${output.revision.id}`)).toBe(false)
  expect(current.edges.some(edge => edge.source === `page:${task.page.id}` && edge.target === `data:${output.page.id}:${next.id}`
    && edge.kind === 'PRODUCES' && edge.details['selection'] === 'current' && edge.details['accepted'] === false)).toBe(true)
  const history = await graph.overview(access, { limit: 100, history: true })
  expect(history.nodes.find(node => node.id === `data:${output.page.id}:${output.revision.id}`)?.details['historical']).toBe(true)
  expect(history.nodes.find(node => node.id === `decision:${run.id}`)?.details['historical']).toBe(true)
  expect(history.edges.some(edge => edge.details['referenceKind'] === 'output' && edge.details['historical'] === true)).toBe(true)
  const inspect = await graph.inspect(access, { nodeId: `data:${output.page.id}:${output.revision.id}`, history: true })
  expect(inspect.nodes.some(node => node.id === `data:${output.page.id}:${output.revision.id}`)).toBe(true)
  await expect(graph.inspect(access, { nodeId: `data:${output.page.id}:${output.revision.id}` })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

it('binds paging and change baselines to current versus historical view even when no historical nodes exist', async () => {
  const { graph, access } = await fixture()
  const current = await graph.overview(access, { limit: 1 })
  expect(current.nextCursor).not.toBeNull()
  await expect(graph.overview(access, { history: true, limit: 1, cursor: current.nextCursor! }))
    .rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  await expect(graph.changes(access, { since: current.graphRevision, history: true }))
    .rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  const complete = await graph.overview(access, { history: true })
  expect(complete.graphRevision).not.toBe(current.graphRevision)
  expect(complete.summary['history']).toBe(true)
})

it('separates superseded plan versions from current project facts without removing their inspectable history', async () => {
  const { registry, graph, access } = await fixture()
  let revision = 0
  for (const goal of ['Original requirements', 'Current requirements']) {
    await registry.applyPlan({ ownerPageId: access.projectId, actorId: 'owner', requestId: `draft-${revision}`,
      expectedRevision: revision++, action: 'create_draft', plan: { goal, phases: [], milestones: [], acceptanceRules: [], taskBlueprints: [] } })
    await registry.applyPlan({ ownerPageId: access.projectId, actorId: 'owner', requestId: `activate-${revision}`,
      expectedRevision: revision++, action: 'activate' })
  }
  const current = await graph.overview(access)
  expect(current.nodes.filter(node => node.kind === 'plan').map(node => node.entityId)).toEqual(['2'])
  const history = await graph.overview(access, { history: true })
  expect(history.nodes.find(node => node.id === `plan:${access.projectId}:1`)?.details['historical']).toBe(true)
  expect(history.nodes.find(node => node.id === `plan:${access.projectId}:2`)?.details['historical']).toBe(false)
  expect(registry.structuredPlan(access.projectId, 'owner').versions).toHaveLength(2)
})

it('preserves a checkpoint view and rejects replaying its write identity for another history selection', async () => {
  const { graph, access } = await fixture()
  const first = await graph.checkpoint(access, { requestId: 'view-specific-checkpoint', title: 'Current facts' })
  expect(first.checkpoint?.history).toBe(false)
  await expect(graph.checkpoint(access, { requestId: 'view-specific-checkpoint', title: 'Current facts', history: true }))
    .rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  if (first.checkpoint === undefined) throw new Error('Checkpoint missing')
  const retained = await graph.checkpoint(access, { checkpointId: first.checkpoint.id, history: true })
  expect(retained.checkpoint).toEqual(first.checkpoint)
})

it('keeps evidence and Session nodes owned only by historical reviews out of the current view', async () => {
  const { graph, access, task } = await fixture()
  const { brandString } = await import('@moonweaveai/cantilune-brand')
  const id = brandString<import('../src/types.ts').ProjectGraphNodeId>
  const edgeId = brandString<import('../src/types.ts').ProjectGraphEdgeId>
  graph.registerSource('retained-review-history', () => ({ watermark: 'historical:1', nodes: [
    { id: id('old-review'), ownerPageId: task.page.id, entityId: 'old-review', kind: 'review', title: 'Old review',
      state: 'approved', sourceRevision: '1', details: { historical: true } },
    { id: id('old-review-evidence'), ownerPageId: task.page.id, entityId: 'old-proof', kind: 'data-reference', title: 'Old evidence',
      state: 'pinned', sourceRevision: '1', details: {} },
    { id: id('old-review-session'), ownerPageId: task.page.id, entityId: 'old-session', kind: 'data-reference', title: 'Old reviewer Session',
      state: 'linked', sourceRevision: '1', details: {} },
    { id: id('old-project-run'), ownerPageId: access.projectId, entityId: 'old-project-run', kind: 'run', title: 'Cancelled project execution',
      state: 'cancelled', sourceRevision: '1', details: { source: 'project-execution' } },
  ], edges: [{ id: edgeId('old-review-proof'), source: id('old-review'), target: id('old-review-evidence'),
    kind: 'SUPPORTED_BY', details: {} }, { id: edgeId('old-review-session-link'), source: id('old-review'), target: id('old-review-session'),
    kind: 'USES', details: {} }] }))
  const current = await graph.overview(access)
  expect(current.nodes.some(node => String(node.id).startsWith('old-'))).toBe(false)
  const history = await graph.overview(access, { history: true })
  expect(history.nodes.find(node => node.id === 'old-review-evidence')?.details['historical']).toBe(true)
  expect(history.nodes.find(node => node.id === 'old-project-run')?.details['historical']).toBe(true)
  expect(history.nodes.find(node => node.id === 'old-review-session')?.details['historical']).toBe(true)
  const denied = await graph.overview({ ...access, canRead: pageId => pageId !== task.page.id }, { history: true })
  expect(denied.nodes.some(node => node.id === 'old-review' || node.id === 'old-review-evidence')).toBe(false)
})

it('compare-and-set replaces the single task owner and rejects a stale revision', async () => {
  const { graph, access, registry, task } = await fixture()
  const overview = await graph.overview(access)
  expect(overview.nodes.find(node => node.entityId === task.page.id)?.details['taskRevision']).toBe(1)
  expect(graph.taskRevision(access, task.page.id)).toBe(1)
  const next = await graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 1, ownerPrincipalId: 'worker' })
  expect(next).toBe(2)
  expect(registry.snapshot(access.spaceId).taskMeta.find(meta => meta.pageId === task.page.id)?.ownerPrincipalId).toBe('worker')
  await expect(graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 1, ownerPrincipalId: 'other' }))
    .rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  expect(registry.snapshot(access.spaceId).taskMeta.find(meta => meta.pageId === task.page.id)?.ownerPrincipalId).toBe('worker')
  await expect(graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 2, ownerPrincipalId: '  ' }))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(graph.setTaskOwner({ ...access, canWrite: () => false },
    { taskPageId: task.page.id, expectedRevision: 2, ownerPrincipalId: 'other' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(graph.setTaskOwner(access, { taskPageId: access.projectId, expectedRevision: 1, ownerPrincipalId: 'worker' }))
    .rejects.toMatchObject({ code: 'NOT_FOUND' })
  vi.spyOn(registry, 'saveTask').mockRejectedValueOnce(new SpaceStateError('page/revision-conflict', 'task revision is stale'))
  await expect(graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 2, ownerPrincipalId: 'other' }))
    .rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  vi.spyOn(registry, 'saveTask').mockRejectedValueOnce(new Error('save failed'))
  await expect(graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 2, ownerPrincipalId: 'other' }))
    .rejects.toThrow('save failed')
  vi.spyOn(registry, 'saveTask').mockRejectedValueOnce(new SpaceStateError('not-a-task', 'only a task has an agreement'))
  await expect(graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 2, ownerPrincipalId: 'other' }))
    .rejects.toBeInstanceOf(SpaceStateError)
  expect(graph.candidateAuthors(access, task.page.id)).toEqual(expect.arrayContaining(['worker']))
  expect(() => graph.taskRevision(access, 'missing-page')).toThrow(/unavailable/)
})

it('refuses acceptance evidence from a candidate author and allows an independent member', async () => {
  const { graph, access, registry, task } = await fixture()
  const producer = await registry.upsertAgent({ spaceId: access.spaceId, name: 'Maker', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: producer.id,
    readablePageIds: [task.page.id], toolPreset: 'write' })).run
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: task.page.id,
    revisionId: task.revision.id, version: 'result', evidence: 'Candidate from the producer' }])
  const authors = graph.candidateAuthors(access, task.page.id)
  expect(authors).toEqual(expect.arrayContaining([producer.id, 'owner']))
  expect(graph.independentAcceptance(access, { taskPageId: task.page.id, actorId: producer.id }).allowed).toBe(false)
  expect(graph.independentAcceptance(access, { taskPageId: task.page.id, actorId: 'reviewer' }).allowed).toBe(true)
  graph.assertIndependentReviewer(access, task.page.id, 'reviewer')
  await registry.updatePage(task.page.id, { assigneeAgentId: producer.id })
  expect(graph.candidateAuthors(access, task.page.id)).toEqual(expect.arrayContaining([producer.id]))
  expect(() => graph.taskRevision({ ...access, spaceId: 'missing-space' }, task.page.id)).toThrow(/unavailable/)
  const original = registry.snapshot.bind(registry)
  vi.spyOn(registry, 'snapshot').mockImplementation((spaceId, actor) => {
    const snap = original(spaceId, actor)
    const runs = snap.runs.map(run => ({
      ...run,
      artifacts: run.artifacts.map(artifact => ({
        ...artifact,
        evidenceHistory: [...artifact.evidenceHistory, { evidence: 'prior', submittedAt: 't', submittedBy: 'historian' }],
      })),
    }))
    const elsewhere = { ...runs[0]!, taskPageId: 'other-task', ownerPrincipalId: 'stranger' }
    return { ...snap, runs: [...runs, elsewhere] }
  })
  const withHistory = graph.candidateAuthors(access, task.page.id)
  expect(withHistory).toEqual(expect.arrayContaining(['historian']))
  expect(withHistory).not.toContain('stranger')
  vi.spyOn(registry, 'snapshot').mockImplementation((spaceId, actor) => {
    const snap = original(spaceId, actor)
    return {
      ...snap,
      taskMeta: snap.taskMeta.map(meta => meta.pageId === task.page.id
        ? { ...meta, humanTask: { startedAt: null, submission: { submittedBy: 'submitter', submittedAt: 't', note: 'n' }, acceptance: null } }
        : meta),
    }
  })
  expect(graph.candidateAuthors(access, task.page.id)).toEqual(expect.arrayContaining(['submitter']))
  expect(() => { graph.assertIndependentReviewer(access, task.page.id, producer.id) }).toThrow(/authored a candidate/)
  expect(() => { graph.assertIndependentReviewer(access, task.page.id, '  ') }).toThrow(/acceptor/)
  expect(() => graph.candidateAuthors({ ...access, canRead: () => false }, task.page.id)).toThrow(/unavailable/)
  vi.spyOn(registry, 'resolveReadableRevision').mockReturnValueOnce(undefined)
  expect(() => graph.taskRevision(access, task.page.id)).toThrow(/unavailable/)
})

it('lets a claim run after an earlier queued claim was rejected', async () => {
  const { graph, access, task } = await fixture()
  const results = await Promise.allSettled([
    graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 9, ownerPrincipalId: 'stale' }),
    graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 1, ownerPrincipalId: 'fresh' }),
  ])
  expect(results.map(result => result.status)).toEqual(['rejected', 'fulfilled'])
})

it('keeps one owner when two claims use the same agreement revision', async () => {
  const { graph, access, registry, task } = await fixture()
  const results = await Promise.allSettled([
    graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 1, ownerPrincipalId: 'owner-a' }),
    graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 1, ownerPrincipalId: 'owner-b' }),
  ])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
  const owner = registry.snapshot(access.spaceId).taskMeta.find(meta => meta.pageId === task.page.id)?.ownerPrincipalId
  expect(owner === 'owner-a' || owner === 'owner-b').toBe(true)
  const again = graph.taskRevision(access, task.page.id)
  await expect(graph.setTaskOwner(access, { taskPageId: task.page.id, expectedRevision: 1, ownerPrincipalId: 'owner-c' }))
    .rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  expect(registry.snapshot(access.spaceId).taskMeta.find(meta => meta.pageId === task.page.id)?.ownerPrincipalId).toBe(owner)
  expect(again).toBeGreaterThan(1)
})
