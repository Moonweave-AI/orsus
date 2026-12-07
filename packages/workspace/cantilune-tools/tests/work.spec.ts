import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import ProjectGraph from '@moonweaveai/cantilune-project-graph'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/cantilune-space'
import { createNativeProjectExecution } from '../src/projects.ts'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { createNativeWorkExecution, type NativeWorkContext, type NativeReviewObservation } from '../src/work.ts'
import type { CantiluneArguments } from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })
const signal = new AbortController().signal
function object(value: JsonValue): { [key: string]: JsonValue } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected an object result')
  return value
}
function text(value: JsonValue | undefined): string {
  if (typeof value !== 'string') throw new Error('expected text')
  return value
}
function number(value: JsonValue | undefined): number {
  if (typeof value !== 'number') throw new Error('expected number')
  return value
}
async function boot() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(ProjectGraph)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Research')
  const owner = await registry.inviteMember(space.id, null, 'Owner', 'owner', 'secret')
  const reviewer = await registry.inviteMember(space.id, owner.principalId, 'Reviewer', 'admin', 'secret')
  const capabilities = async (actorId: string, authority: 'none' | 'human' | 'authorized-agent' = 'none', executingAgentId: string | null = null,
    verifyDataEvidence?: NativeWorkContext['verifyDataEvidence']) => {
    const workSet = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: actorId, runId: null,
      sessionId: `conversation:${actorId}:${authority}`, purpose: 'conversation', aiMemberId: null, spaceReadable: true, spaceWritable: true,
      readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
      toolPreset: 'workspace', maxTokens: null, instruction: null })
    return createNativeWorkExecution({ registry, actorId, spaceId: space.id, workSetId: workSet.id,
      executingAgentId, reviewAuthority: authority, ...(verifyDataEvidence === undefined ? {} : { verifyDataEvidence }),
      assertDestination: (spaceId, parentId) => {
        if (spaceId !== space.id) throw new Error('wrong space')
        if (parentId !== null) registry.assertWorkSetPage(workSet.id, parentId, 'write')
      } })
  }
  return { ctx, registry, graph: ctx.projectGraph, spaceId: space.id, ownerId: owner.principalId,
    reviewerId: reviewer.principalId, capabilities }
}

it('sends an assignment notice to the assignee, including the member the Agent acts for', async () => {
  const { registry, spaceId, ownerId, reviewerId, capabilities } = await boot()
  const execution = await capabilities(ownerId)
  const noticed = (principalId: string) =>
    registry.listAddressedNotices(spaceId, principalId).filter(row => row.kind === 'assignment')
  const create = (requestId: string, principalId: string) => execution.taskApply(
    { spaceId, action: 'create', requestId, task: { title: requestId }, assignee: { principalId } }, signal)
  await create('for-reviewer', reviewerId)
  await create('for-authorizer', ownerId)
  expect(noticed(reviewerId)).toHaveLength(1)
  expect(noticed(ownerId)).toHaveLength(1)
})

it('creates and assigns one task, preserves expected outputs, and replays the exact create result', async () => {
  const { registry, spaceId, ownerId, capabilities } = await boot()
  const work = await capabilities(ownerId)
  const args = { spaceId, action: 'create' as const, requestId: 'task-create', task: { title: 'Check baseline', objective: 'Reproduce',
    acceptanceCriteria: ['Metrics checked'], expectedOutputs: ['Report'] }, assignee: { principalId: ownerId } }
  const created = object(await work.taskApply(args, signal))
  const taskId = text(created['taskId'])
  expect(registry.listRevisions(taskId).find(item => item.id === registry.getPage(taskId)?.headRevisionId)).toMatchObject({ text: '' })
  expect(created['expectedOutputs']).toEqual(['Report'])
  expect(created['assigneeId']).toBe(ownerId)
  expect(registry.snapshot(spaceId, ownerId).pages.filter(page => page.kind === 'task')).toHaveLength(1)
  await registry.updatePage(taskId, { title: 'Renamed in editor' })
  expect(await work.taskApply(args, signal)).toEqual(created)
  expect(registry.getPage(taskId)?.title).toBe('Renamed in editor')
  await expect(work.taskApply({ ...args, task: { title: 'Different' } }, signal)).rejects.toMatchObject({ code: 'command/request-conflict' })
  await expect(work.taskApply({ spaceId, action: 'update', taskId, expectedRevision: number(created['revision']),
    requestId: 'stale', task: { title: 'Stale overwrite' } }, signal)).rejects.toMatchObject({ code: 'page/revision-conflict' })
  await registry.trashPage(taskId)
  await expect(work.taskApply(args, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
})

it('inspects selected acceptance independently of scoped working-copy drift and exposes the review CAS selector', async () => {
  const { ctx, registry, spaceId, ownerId, reviewerId, capabilities } = await boot()
  const work = await capabilities(ownerId)
  const worker = await registry.upsertAgent({ spaceId, name: 'Producer', duty: '', instructions: '', modelId: 'fixture/model',
    toolPreset: 'workspace', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = object(await work.taskApply({ spaceId, action: 'create', requestId: 'candidate-inspection',
    task: { title: 'Inspect selected evidence', objective: 'Check the fixed result', acceptanceCriteria: ['The result is independently checked'],
      expectedOutputs: ['Result'] }, assignee: { principalId: worker.id } }, signal))
  const taskId = text(task['taskId'])
  await registry.transitionTask(taskId, 'queued', ownerId)
  const output = await registry.createPage({ spaceId, actorId: ownerId, kind: 'content', title: 'Selected output',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The independently checked result.' })
  const hidden = await registry.createPage({ spaceId, actorId: ownerId, kind: 'content', title: 'Out-of-scope feedback',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Frozen feedback.' })
  const source = await registry.startRun({ taskPageId: taskId, actorId: ownerId, ownerPrincipalId: worker.id,
    readablePageIds: [taskId, hidden.page.id], toolPreset: 'workspace' })
  await registry.registerRunArtifacts(source.run.id, ownerId, [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'selected-v1', evidence: 'Independently checked the exact original result.' }])
  await registry.submitRun(source.run.id)
  await registry.acceptRun(source.run.id, reviewerId, 'Independently accepted the fixed result.')
  const candidate = registry.getTaskEvidenceCandidate(taskId, ownerId)
  if (candidate === undefined) throw new Error('The selected immutable candidate is required')
  let legacyRecheck = true
  const liveSnapshot = registry.snapshot.bind(registry)
  const projection = vi.spyOn(registry, 'snapshot').mockImplementation((...args) => {
    const state = liveSnapshot(...args)
    return { ...state, taskMeta: state.taskMeta.map(meta => meta.pageId === taskId ? { ...meta, recheckRequired: legacyRecheck } : meta) }
  })
  ctx.effect(() => () => { projection.mockRestore() })
  const accepted = object(await work.taskQuery({ spaceId, view: 'get', taskId }, signal))
  expect(accepted['recheckRequired']).toBe(false)
  expect(registry.snapshot(spaceId, ownerId).taskMeta.find(item => item.pageId === taskId)?.recheckRequired).toBe(true)
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'Later working output.' })
  await registry.appendRevision(hidden.page.id, hidden.revision.id, { text: 'Later out-of-scope working feedback.' })
  const scope = await registry.bindWorkSet({ spaceId, authorizedBy: ownerId, runId: null, sessionId: 'scoped-evidence-inspection',
    aiMemberId: null, readablePageIds: [taskId, output.page.id], writablePageIds: [], searchRootIds: [], includeChildren: false,
    followReferences: false, toolPreset: 'read-only', maxTokens: null, instruction: null })
  const scoped = createNativeWorkExecution({ registry, actorId: ownerId, spaceId, workSetId: scope.id,
    executingAgentId: null, reviewAuthority: 'none',
    assertDestination: () => { throw new Error('The inspection-only delegation cannot create pages') } })
  const unchanged = object(await work.taskQuery({ spaceId, view: 'get', taskId }, signal))
  expect(unchanged['revision']).toBe(accepted['revision'])
  const inspected = object(await scoped.taskQuery({ spaceId, view: 'get', taskId }, signal))
  expect(inspected['selectedCandidateId']).toBe(candidate.id)
  expect(inspected['currentAcceptance']).toEqual({ current: true, reason: null })
  expect(inspected['workingCopy']).toEqual({ candidateId: candidate.id, changed: true, outputPageIds: [output.page.id],
    inputPageIds: [], complete: false })
  const visible = JSON.stringify({ recheckRequired: inspected['recheckRequired'], selectedCandidateId: inspected['selectedCandidateId'], currentAcceptance: inspected['currentAcceptance'],
    workingCopy: inspected['workingCopy'] }, null, 2).replaceAll(candidate.id, 'candidate').replaceAll(output.page.id, 'output')
  await expect(`${visible}\n`).toMatchFileSnapshot('./expected/task-evidence-query.expected.json')
  const current = registry.snapshot(spaceId, ownerId).taskMeta.find(item => item.pageId === taskId)
  if (current === undefined) throw new Error('The retained task agreement is required')
  await registry.saveTask(taskId, current.revision, { acceptanceCriteria: 'Independently check an additional requirement' })
  legacyRecheck = false
  const stale = object(await work.taskQuery({ spaceId, view: 'get', taskId }, signal))
  expect(stale['recheckRequired']).toBe(true)
  expect(stale['currentAcceptance']).toMatchObject({ current: false })
  expect(stale['revision']).not.toBe(accepted['revision'])
})

it('queues, starts, submits, and independently accepts manual work while denying self-review and unapproved agents', async () => {
  const { registry, spaceId, ownerId, reviewerId, capabilities } = await boot()
  const owner = await capabilities(ownerId, 'human')
  let task = object(await owner.taskApply({ spaceId, action: 'create', requestId: 'create',
    task: { title: 'Manual task', objective: 'Verify the report' }, assignee: { principalId: ownerId } }, signal))
  const taskId = text(task['taskId'])
  task = object(await owner.taskTransition({ taskId, transition: 'ready', expectedRevision: number(task['revision']), requestId: 'ready' }, signal))
  task = object(await owner.taskTransition({ taskId, transition: 'start', expectedRevision: number(task['revision']), requestId: 'start' }, signal))
  expect(task['status']).toBe('running')
  expect(task['humanTaskActions']).toEqual(['submit'])
  task = object(await owner.taskTransition({ taskId, transition: 'request_review', reason: 'Report and evidence attached',
    expectedRevision: number(task['revision']), requestId: 'submit' }, signal))
  const reviewId = text(task['reviewId'])
  expect(task['status']).toBe('awaiting_review')
  await expect(owner.reviewDecide({ reviewId, decision: 'approve', expectedRevision: number(task['revision']),
    requestId: 'self-review', comment: 'My work' }, signal)).rejects.toMatchObject({ code: 'self-accept' })
  const noAuthority = await capabilities(reviewerId)
  const current = object(await noAuthority.taskQuery({ spaceId, view: 'get', taskId }, signal))
  await expect(noAuthority.reviewDecide({ reviewId, decision: 'approve', expectedRevision: number(current['revision']),
    requestId: 'unapproved', comment: 'Reviewed' }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  const reviewer = await capabilities(reviewerId, 'human')
  const approve = { reviewId, decision: 'approve' as const, expectedRevision: number(current['revision']), requestId: 'approve', comment: 'Evidence checked independently' }
  const decision = await reviewer.reviewDecide(approve, signal)
  expect(object(object(decision)['task'] ?? null)['status']).toBe('completed')
  expect(await reviewer.reviewDecide(approve, signal)).toEqual(decision)
  expect(registry.snapshot(spaceId, ownerId).runs).toEqual([])
})

it('retains structured task plan history and rejects cyclic task relation replacements', async () => {
  const { registry, spaceId, ownerId, capabilities } = await boot()
  const work = await capabilities(ownerId)
  const first = object(await work.taskApply({ spaceId, action: 'create', requestId: 'one', task: { title: 'One' } }, signal))
  const second = object(await work.taskApply({ spaceId, action: 'create', requestId: 'two', task: { title: 'Two' } }, signal))
  const a = text(first['taskId'])
  const b = text(second['taskId'])
  await work.taskApply({ spaceId, action: 'relate', taskId: a, requestId: 'a-b', expectedRevision: number(first['revision']),
    relations: { dependencyTaskIds: [b] } }, signal)
  await expect(work.taskApply({ spaceId, action: 'relate', taskId: b, requestId: 'b-a', expectedRevision: number(second['revision']),
    relations: { dependencyTaskIds: [a] } }, signal)).rejects.toMatchObject({ code: 'page/cycle' })
  expect(registry.taskRelations(b, ownerId).dependencyTaskIds).toEqual([])
  expect(object(await work.taskQuery({ spaceId, view: 'get', taskId: a }, signal))['dependencyStates'])
    .toEqual([{ taskId: b, requires: 'accepted', status: 'draft', satisfied: false }])
  const draft = object(await work.taskPlan({ taskId: a, action: 'create_draft', requestId: 'plan', expectedRevision: 0,
    plan: { goal: 'Verify', phases: [{ id: 'check', title: 'Check' }] } }, signal))
  expect(draft['activeVersion']).toBeNull()
  const active = object(await work.taskPlan({ taskId: a, action: 'activate', requestId: 'activate', expectedRevision: number(draft['revision']) }, signal))
  expect(active['activeVersion']).toBe(1)
  expect(registry.snapshot(spaceId, ownerId).runs).toEqual([])
})


it('denies an executing agent self-review and permits a distinct task-authorized reviewer', async () => {
  const { registry, spaceId, ownerId, capabilities } = await boot()
  const agent = await registry.upsertAgent({ spaceId, name: 'Worker', duty: '', instructions: '', modelId: 'provider/model',
    toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const reviewer = await registry.upsertAgent({ spaceId, name: 'Verifier', duty: '', instructions: '', modelId: 'provider/model',
    toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
  const owner = await capabilities(ownerId)
  let task = object(await owner.taskApply({ spaceId, action: 'create', requestId: 'ai-task',
    task: { title: 'AI task', objective: 'Verify a result' }, assignee: { principalId: agent.id } }, signal))
  const taskId = text(task['taskId'])
  task = object(await owner.taskTransition({ taskId, transition: 'ready', expectedRevision: number(task['revision']), requestId: 'ready-ai' }, signal))
  const run = (await registry.startRun({ taskPageId: taskId, ownerPrincipalId: agent.id, actorId: ownerId,
    readablePageIds: [taskId], writablePageIds: [taskId], toolPreset: 'read' })).run
  const output = await registry.createPage({ spaceId, actorId: ownerId, kind: 'content', title: 'Independent result',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The independently checked result is 3 ms.' })
  await registry.registerRunArtifacts(run.id, ownerId, [{ kind: 'page', pageId: output.page.id, revisionId: output.revision.id,
    version: 'selected-result', evidence: 'Independently checked the original source and result.' }])
  await registry.submitRun(run.id, null, 'Output evidence is ready')
  const meta = registry.snapshot(spaceId, ownerId).taskMeta.find(item => item.pageId === taskId)
  if (meta === undefined) throw new Error('task agreement is missing')
  await registry.saveTask(taskId, meta.revision, { acceptanceRuleId: 'review-rule-authorized-by-owner' })
  const self = await capabilities(ownerId, 'authorized-agent', agent.id)
  const current = object(await self.taskQuery({ spaceId, view: 'get', taskId }, signal))
  await expect(self.reviewDecide({ reviewId: run.id, decision: 'approve', expectedRevision: number(current['revision']),
    requestId: 'self-agent', comment: 'I approve' }, signal)).rejects.toMatchObject({ code: 'self-accept' })
  const independent = await capabilities(ownerId, 'authorized-agent', reviewer.id)
  const approved = object(await independent.reviewDecide({ reviewId: run.id, decision: 'approve',
    expectedRevision: number(current['revision']), requestId: 'approved-agent', comment: 'Independent evidence verified' }, signal))
  expect(object(approved['task'] ?? null)['status']).toBe('completed')
  expect(registry.snapshot(spaceId, ownerId).acceptances).toHaveLength(1)
})


it('creates logical projects without mounts, filters delegated reads, and retains project draft activation history', async () => {
  const { registry, graph, spaceId, ownerId } = await boot()
  let selected: string | null = null
  const read = (pageId: string): void => {
    registry.assertPageAction(pageId, ownerId, 'read')
    if (selected !== null && selected !== pageId) throw new SpaceStateError('page/forbidden', 'outside delegated scope')
  }
  const projects = createNativeProjectExecution({ registry, graph, spaceId, actorId: ownerId, assertRead: read, assertWrite: read,
    assertDestination: () => { if (selected !== null) throw new SpaceStateError('page/forbidden', 'root creation is not delegated') },
    assertManageSpace: () => {} })
  const a = object(await projects.projectApply({ spaceId, action: 'create', requestId: 'project-a', project: { title: 'A' } }, signal))
  const b = object(await projects.projectApply({ spaceId, action: 'create', requestId: 'project-b', project: { title: 'B' } }, signal))
  const projectId = text(a['projectId'])
  await projects.projectApply({ spaceId, projectId, action: 'bind_resource', requestId: 'bind-b', expectedRevision: number(a['revision']),
    resource: { id: 'other', type: 'page', objectId: text(b['projectId']), label: 'Other project' } }, signal)
  selected = projectId
  const list = object(await projects.projectQuery({ spaceId, view: 'list', limit: 1 }, signal))
  expect(Array.isArray(list['items']) ? list['items'].length : 0).toBe(1)
  const overview = object(await projects.projectQuery({ spaceId, view: 'overview', projectId }, signal))
  expect(overview['resourceRefs']).toEqual([])
  const draft = object(await projects.projectPlan({ projectId, action: 'create_draft', expectedRevision: 0, requestId: 'draft',
    plan: { goal: 'Verified result', phases: [{ id: 'prepare', title: 'Prepare' }] } }, signal))
  expect(await projects.projectPlan({ projectId, action: 'revise_draft', expectedRevision: number(draft['revision']), requestId: 'same-draft',
    plan: { goal: 'Verified result', phases: [{ title: 'Prepare', id: 'prepare', taskIds: [], acceptance: [], dependsOn: [] }],
      milestones: [], acceptanceRules: [], taskBlueprints: [] } }, signal)).toEqual(draft)
  const active = object(await projects.projectPlan({ projectId, action: 'activate', expectedRevision: number(draft['revision']), requestId: 'activate' }, signal))
  expect(active['activeVersion']).toBe(1)
  expect(await projects.projectPlan({ projectId, action: 'create_draft', expectedRevision: number(active['revision']), requestId: 'same-active',
    plan: { phases: [{ id: 'prepare', title: 'Prepare' }], goal: 'Verified result' } }, signal)).toEqual(active)
  expect(await projects.projectPlan({ projectId, action: 'activate', expectedRevision: number(active['revision']), requestId: 'same-activation' }, signal))
    .toEqual(active)
  const revised = object(await projects.projectPlan({ projectId, action: 'create_draft', expectedRevision: number(active['revision']),
    requestId: 'revised-draft', plan: { goal: 'Second goal', phases: [{ id: 'next', title: 'Next' }] } }, signal))
  for (const view of ['get', 'overview'] as const) {
    const current = object(await projects.projectQuery({ spaceId, view, projectId }, signal))
    expect(object(current['formalPlan'] ?? null)).toMatchObject({ revision: revised['revision'], activeVersion: 1, draftVersion: 2,
      versions: [{ version: 1, status: 'active', plan: { goal: 'Verified result' } },
        { version: 2, status: 'draft', plan: { goal: 'Second goal' } }], milestoneAcceptances: [] })
  }
  expect(registry.snapshot(spaceId, ownerId).mounts).toEqual([])
  expect(registry.snapshot(spaceId, ownerId).pages.filter(page => page.kind === 'task')).toEqual([])
})

it('rechecks project delegation inside the serialized writer before changing its page', async () => {
  const { registry, graph, spaceId, ownerId } = await boot()
  const project = await registry.applyProject({ spaceId, actorId: ownerId, action: 'create', requestId: 'project', project: { title: 'Before' } })
  let checks = 0
  const projects = createNativeProjectExecution({ registry, graph, spaceId, actorId: ownerId, assertRead: () => {},
    assertWrite: () => { checks += 1; if (checks > 1) throw new SpaceStateError('page/forbidden', 'delegation revoked while queued') },
    assertDestination: () => {}, assertManageSpace: () => {} })
  await expect(projects.projectApply({ spaceId, projectId: project.projectId, action: 'update', expectedRevision: project.revision,
    requestId: 'rename', project: { title: 'After' } }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.getPage(project.projectId)?.title).toBe('Before')
})

it('assigns a task page that has no task metadata yet and creates its metadata on assignment', async () => {
  const { registry, spaceId, ownerId, capabilities } = await boot()
  const work = await capabilities(ownerId, 'human')
  const page = (await registry.createPage({ spaceId, title: 'Bare task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })).page
  expect(registry.snapshot(spaceId, ownerId).taskMeta.some(item => item.pageId === page.id)).toBe(false)
  const current = object(await work.taskQuery({ spaceId, view: 'get', taskId: page.id }, signal))
  const updated = object(await work.taskApply({ spaceId, action: 'update', taskId: page.id, expectedRevision: number(current['revision']),
    requestId: 'assign-bare', assignee: { principalId: ownerId } }, signal))
  expect(updated['assigneeId']).toBe(ownerId)
  expect(registry.snapshot(spaceId, ownerId).taskMeta.find(item => item.pageId === page.id)).toMatchObject({ ownerPrincipalId: ownerId })
})

it('limits project task and participant statistics to delegated task and Agent visibility before pagination', async () => {
  const { registry, graph, spaceId, ownerId } = await boot()
  const project = await registry.applyProject({ spaceId, actorId: ownerId, action: 'create', requestId: 'project', project: { title: 'Research' } })
  const agent = await registry.upsertAgent({ spaceId, name: 'Researcher', duty: '', instructions: '', modelId: 'provider/model',
    toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const tasks = []
  for (let i = 0; i < 2; i++) {
    const page = (await registry.createPage({ spaceId, title: `Task ${i}`, kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', assigneeAgentId: agent.id })).page
    await registry.relateTask({ taskPageId: page.id, actorId: ownerId, requestId: `link-${i}`, expectedRevision: 0, projectIds: [project.projectId] })
    tasks.push(page.id)
  }
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: ownerId, requestId: 'draft', expectedRevision: 0, action: 'create_draft',
    plan: { goal: 'Research', phases: [{ id: 'research', title: 'Research', taskIds: tasks, acceptance: [], dependsOn: [] }],
      milestones: [], acceptanceRules: [], taskBlueprints: [] } })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: ownerId, requestId: 'activate', expectedRevision: 1, action: 'activate' })
  const visible = new Set([project.projectId, ...tasks, agent.pageId])
  const read = (id: string): void => { if (!visible.has(id)) throw new SpaceStateError('page/forbidden', 'outside selected pages') }
  const execution = createNativeProjectExecution({ registry, graph, spaceId, actorId: ownerId, assertRead: read, assertWrite: read,
    assertDestination: () => {}, assertManageSpace: () => {} })
  const full = object(await execution.projectQuery({ spaceId, projectId: project.projectId, view: 'overview', limit: 1 }, signal))
  expect(full).toMatchObject({ taskCount: 2, taskCounts: { total: 2, notStarted: 2 }, participantCounts: { total: 1, ai: 1 },
    taskIds: [tasks[0]], truncated: true })
  visible.delete(tasks[1]!)
  const scoped = object(await execution.projectQuery({ spaceId, projectId: project.projectId, view: 'overview' }, signal))
  expect(scoped).toMatchObject({ taskCount: 1, taskCounts: { total: 1 }, participants: [{ taskIds: [tasks[0]] }],
    phases: [{ state: 'unmapped', taskIds: [tasks[0]] }] })
  expect(JSON.stringify(scoped)).not.toContain(tasks[1])
  visible.delete(agent.pageId)
  const hiddenAgent = object(await execution.projectQuery({ spaceId, projectId: project.projectId, view: 'overview' }, signal))
  expect(hiddenAgent).toMatchObject({ participantCounts: { total: 0, human: 0, ai: 0 }, participants: [] })
  const list = object(await execution.projectQuery({ spaceId, view: 'list' }, signal))
  expect(list).toMatchObject({ items: [{ taskCounts: { total: 1 }, participantCounts: { total: 0 } }] })
})


it('persists task collaborators, priority, budget, and output destination with readable tracking details', async () => {
  const { registry, spaceId, ownerId, reviewerId, capabilities } = await boot()
  const work = await capabilities(ownerId)
  const output = (await registry.createPage({ spaceId, actorId: ownerId, title: 'Report', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })).page
  const created = object(await work.taskApply({ spaceId, action: 'create', requestId: 'complete-agreement',
    task: { title: 'Measure', weight: 3, collaboratorIds: [reviewerId], priority: 2, budget: { currency: 'USD', amount: 15 },
      outputPageId: output.id } }, signal))
  const taskId = text(created['taskId'])
  expect(created).toMatchObject({ weight: 3, collaboratorIds: [reviewerId], priority: 2,
    budget: { currency: 'USD', amount: 15 }, outputPageId: output.id, blockedReason: null, failedChecks: [], recheckRequired: false })
  const meta = registry.snapshot(spaceId, ownerId).taskMeta.find(item => item.pageId === taskId)!
  await registry.saveTask(taskId, meta.revision, { failedChecks: [{ code: 'metrics', message: 'Missing baseline' }] })
  const current = object(await work.taskQuery({ spaceId, view: 'get', taskId }, signal))
  expect(current['failedChecks']).toEqual([{ code: 'metrics', message: 'Missing baseline' }])
  const cleared = object(await work.taskApply({ spaceId, action: 'update', taskId, expectedRevision: number(current['revision']),
    requestId: 'clear-options', task: { collaboratorIds: [], priority: null, budget: null, outputPageId: null } }, signal))
  expect(cleared).toMatchObject({ collaboratorIds: [], priority: null, budget: null, outputPageId: null })
  const invalidTasks: [string, NonNullable<CantiluneArguments<'taskApply'>['task']>][] = [
    ['bad-collaborator', { collaboratorIds: ['absent'] }],
    ['bad-budget', { budget: { currency: 'USD', amount: -1 } }],
    ['bad-priority', { priority: 1.5 }],
  ]
  for (const [requestId, task] of invalidTasks) {
    await expect(work.taskApply({ spaceId, action: 'update', taskId, expectedRevision: number(cleared['revision']),
      requestId, task }, signal)).rejects.toBeInstanceOf(SpaceStateError)
  }
  expect(registry.snapshot(spaceId, ownerId).taskMeta.find(item => item.pageId === taskId)?.revision).toBeGreaterThan(meta.revision)
  const workSet = await registry.bindWorkSet({ spaceId, authorizedBy: ownerId, runId: null, sessionId: 'restricted-metadata',
    purpose: 'conversation', aiMemberId: null, spaceReadable: false, spaceWritable: false, readablePageIds: [taskId],
    writablePageIds: [taskId], searchRootIds: [], includeChildren: false, followReferences: false, toolPreset: 'workspace',
    maxTokens: null, instruction: null })
  const restricted = createNativeWorkExecution({ registry, spaceId, actorId: ownerId, workSetId: workSet.id,
    executingAgentId: null, reviewAuthority: 'none', assertDestination: () => {} })
  await expect(restricted.taskApply({ spaceId, action: 'update', taskId, expectedRevision: number(cleared['revision']),
    requestId: 'outside-output', task: { outputPageId: output.id } }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
})

it('pins nested task reference blocks and rejects unsupported source descriptors before mutation', async () => {
  const { registry, spaceId, ownerId, capabilities } = await boot()
  const work = await capabilities(ownerId)
  const source = await registry.createPage({ spaceId, actorId: ownerId, title: 'Evidence', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', blocks: [{ id: 'outer', type: 'toggle', text: 'Evidence',
      children: [{ id: 'nested', type: 'paragraph', text: 'Exact evidence' }] }] })
  const ref = { spaceId, nodeId: source.page.id, revision: source.revision.id, blockId: 'nested' }
  const created = object(await work.taskApply({ spaceId, action: 'create', requestId: 'nested-references',
    task: { title: 'Review evidence' }, relations: { inputRefs: [ref], outputRefs: [ref] } }, signal))
  expect(created['references']).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'input', pin: source.revision.id, anchor: 'nested' }),
    expect.objectContaining({ kind: 'output', pin: source.revision.id, anchor: 'nested' }),
  ]))
  const taskId = text(created['taskId'])
  for (const [requestId, inputRefs] of [
    ['absent-block', [{ ...ref, blockId: 'missing' }]],
    ['unsupported-source', [{ ...ref, source: { provider: 'external' as const, locator: 'https://example.com' } }]],
  ] as const) {
    await expect(work.taskApply({ spaceId, action: 'relate', taskId, expectedRevision: number(created['revision']),
      requestId, relations: { inputRefs: [...inputRefs] } }, signal)).rejects.toBeInstanceOf(SpaceStateError)
  }
  expect((await work.taskQuery({ spaceId, view: 'get', taskId }, signal))).toEqual(created)
})

it('replaces task reference sets once, retains matching identities, and rechecks queued pin delegation atomically', async () => {
  const { ctx, registry, spaceId, ownerId, capabilities } = await boot()
  const work = await capabilities(ownerId), sources = []
  for (let index = 0; index < 16; index++) sources.push(await registry.createPage({ spaceId, actorId: ownerId, kind: 'content',
    title: `Input ${index}`, bodyKind: 'prose', mediaType: 'text/plain', text: `Retained source ${index}` }))
  const refs = sources.slice(0, 15).map(source => ({ spaceId, nodeId: source.page.id, revision: source.revision.id }))
  const events: string[] = []
  ctx.on('space/changed', ({ reason }) => { if (reason.includes('reference')) events.push(reason) })
  const write = registry.writeReferences.bind(registry)
  const batches = vi.spyOn(registry, 'writeReferences'), add = vi.spyOn(registry, 'addReference'), remove = vi.spyOn(registry, 'uncite')
  const created = object(await work.taskApply({ spaceId, action: 'create', requestId: 'batch-reference-create',
    task: { title: 'Retain all fixed inputs' }, relations: { inputRefs: refs } }, signal))
  const taskId = text(created['taskId'])
  expect(batches).toHaveBeenCalledTimes(1)
  expect(batches.mock.calls[0]?.[0]).toMatchObject({ fromPageId: taskId, mode: 'replace', kind: 'input' })
  const before = registry.snapshot(spaceId, ownerId).references.filter(ref => ref.fromPageId === taskId)
  expect(before).toHaveLength(15)
  expect(events).toHaveLength(1)
  const repeated = object(await work.taskApply({ spaceId, action: 'relate', taskId, expectedRevision: number(created['revision']),
    requestId: 'batch-reference-same-set', relations: { inputRefs: [...refs].reverse() } }, signal))
  expect(repeated['revision']).toBe(created['revision'])
  expect(registry.snapshot(spaceId, ownerId).references.filter(ref => ref.fromPageId === taskId)).toEqual(before)
  expect(events).toHaveLength(1)
  expect(add).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  const next = sources[15]
  if (next === undefined) throw new Error('The replacement source is required')
  let revoked = false
  const resolve = registry.resolveWorkSetRevision.bind(registry)
  vi.spyOn(registry, 'resolveWorkSetRevision').mockImplementation((...args) => revoked && args[1] === next.page.id ? undefined : resolve(...args))
  batches.mockImplementationOnce(async (...args) => { revoked = true; return write(...args) })
  await expect(work.taskApply({ spaceId, action: 'relate', taskId, expectedRevision: number(repeated['revision']),
    requestId: 'batch-reference-revoked', relations: { inputRefs: [{ spaceId, nodeId: next.page.id, revision: next.revision.id }] } }, signal))
    .rejects.toMatchObject({ code: 'command/outcome-unknown', cause: { code: 'page/forbidden' } })
  expect(registry.snapshot(spaceId, ownerId).references.filter(ref => ref.fromPageId === taskId)).toEqual(before)
  expect(events).toHaveLength(1)
})

it('resolves explicit output destinations while keeping revision evidence read-only and requiring a matching primary', async () => {
  const { registry, spaceId, ownerId, capabilities } = await boot()
  const work = await capabilities(ownerId)
  const first = await registry.createPage({ spaceId, actorId: ownerId, title: 'Destination', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Template' })
  const second = await registry.createPage({ spaceId, actorId: ownerId, title: 'Other destination', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Other template' })
  const firstRef = { spaceId, nodeId: first.page.id }, secondRef = { spaceId, nodeId: second.page.id }
  const targets = [firstRef, secondRef]
  const single = object(await work.taskApply({ spaceId, action: 'create', requestId: 'single-target', task: { title: 'Fill target' },
    relations: { outputRefs: [firstRef] } }, signal))
  expect(single['outputPageId']).toBe(first.page.id)
  expect(single['references']).toEqual([expect.objectContaining({ toPageId: first.page.id, kind: 'output', pin: 'head' })])
  const evidence = object(await work.taskApply({ spaceId, action: 'create', requestId: 'fixed-evidence', task: { title: 'Inspect prior result' },
    relations: { outputRefs: [{ spaceId, nodeId: first.page.id, revision: first.revision.id }] } }, signal))
  expect(evidence['outputPageId']).toBeNull()
  expect(registry.taskOutputPageIds(text(evidence['taskId']), ownerId)).toEqual([])
  for (const [requestId, outputPageId] of [['ambiguous-primary', undefined], ['conflicting-primary', second.page.id]] as const) {
    await expect(work.taskApply({ spaceId, action: 'create', requestId, task: { title: 'Invalid target',
      ...(outputPageId === undefined ? {} : { outputPageId }) },
    relations: { outputRefs: outputPageId === undefined ? targets : [firstRef] } }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  }
  const multi = object(await work.taskApply({ spaceId, action: 'create', requestId: 'multi-target',
    task: { title: 'Fill both targets', outputPageId: second.page.id }, relations: { outputRefs: targets } }, signal))
  expect(registry.taskOutputPageIds(text(multi['taskId']), ownerId)).toEqual([second.page.id, first.page.id])
  await expect(work.taskApply({ spaceId, action: 'relate', taskId: text(single['taskId']), expectedRevision: number(single['revision']),
    requestId: 'silent-retarget', relations: { outputRefs: [secondRef] } }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
})

it('rejects unversioned output targets outside delegated writes without mutating the task or granting access', async () => {
  const { registry, spaceId, ownerId, capabilities } = await boot()
  const full = await capabilities(ownerId)
  const created = object(await full.taskApply({ spaceId, action: 'create', requestId: 'task', task: { title: 'Restricted target' } }, signal))
  const taskId = text(created['taskId'])
  const target = await registry.createPage({ spaceId, actorId: ownerId, title: 'Read-only evidence', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Evidence' })
  const scope = await registry.bindWorkSet({ spaceId, authorizedBy: ownerId, runId: null, sessionId: null, aiMemberId: null,
    readablePageIds: [taskId, target.page.id], writablePageIds: [taskId], searchRootIds: [], includeChildren: false,
    followReferences: false, toolPreset: 'workspace', maxTokens: null, instruction: null })
  const restricted = createNativeWorkExecution({ registry, spaceId, actorId: ownerId, workSetId: scope.id,
    executingAgentId: null, reviewAuthority: 'none', assertDestination: () => {} })
  await expect(restricted.taskApply({ spaceId, action: 'relate', taskId, expectedRevision: number(created['revision']),
    requestId: 'outside-target', relations: { outputRefs: [{ spaceId, nodeId: target.page.id }] } }, signal))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.taskOutputPageIds(taskId, ownerId)).toEqual([])
  expect(registry.grantsFor(target.page.id)).toEqual([])
})

it('permits pinned output evidence but rejects destination intent when the current actor only has a read grant', async () => {
  const { registry, spaceId, ownerId, reviewerId, capabilities } = await boot()
  const target = await registry.createPage({ spaceId, actorId: ownerId, title: 'Shared evidence', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Privately owned evidence' })
  await registry.setAudience(target.page.id, 'private', ownerId)
  const request = { pageId: target.page.id, actorId: ownerId, granteePrincipalId: reviewerId,
    actions: ['read'] as const, expiresAt: null, previewId: null }
  const previewId = await registry.share(request)
  await registry.share({ ...request, previewId })
  const work = await capabilities(reviewerId)
  const evidence = object(await work.taskApply({ spaceId, action: 'create', requestId: 'read-evidence', task: { title: 'Read evidence' },
    relations: { outputRefs: [{ spaceId, nodeId: target.page.id, revision: target.revision.id }] } }, signal))
  expect(evidence['outputPageId']).toBeNull()
  await expect(work.taskApply({ spaceId, action: 'create', requestId: 'write-evidence', task: { title: 'Write evidence' },
    relations: { outputRefs: [{ spaceId, nodeId: target.page.id }] } }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.grantsFor(target.page.id).find(grant => grant.granteePrincipalId === reviewerId)?.actions).toEqual(['read'])
})


it('returns explicit prerequisite requirements and evaluates current candidate evidence through the launch predicate', async () => {
  const { registry, spaceId, ownerId, capabilities } = await boot()
  const work = await capabilities(ownerId)
  const source = object(await work.taskApply({ spaceId, action: 'create', requestId: 'source', task: { title: 'Source' } }, signal))
  const sourceId = text(source['taskId'])
  const target = object(await work.taskApply({ spaceId, action: 'create', requestId: 'review', task: { title: 'Review' },
    relations: { dependencies: [{ taskId: sourceId, requires: 'submitted' }] } }, signal))
  const targetId = text(target['taskId'])
  expect(target['dependencies']).toEqual([{ taskId: sourceId, requires: 'submitted' }])
  expect(target['dependencyStates']).toEqual([{ taskId: sourceId, requires: 'submitted', status: 'draft', satisfied: false }])
  await registry.transitionTask(sourceId, 'queued', 'owner')
  const { run } = await registry.startRun({ taskPageId: sourceId, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' })
  const revisionId = registry.getPage(sourceId)?.headRevisionId
  if (revisionId == null) throw new Error('candidate revision is missing')
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: sourceId, revisionId, version: 'v1', evidence: 'Draft' }])
  await registry.submitRun(run.id)
  const queried = object(await work.taskQuery({ spaceId, view: 'get', taskId: targetId }, signal))
  expect(queried['dependencyStates']).toEqual([{ taskId: sourceId, requires: 'submitted', status: 'awaiting_review', satisfied: true }])
  await registry.reworkTask(sourceId, 'owner')
  const stale = object(await work.taskQuery({ spaceId, view: 'get', taskId: targetId }, signal))
  expect(stale['dependencyStates']).toEqual([{ taskId: sourceId, requires: 'submitted', status: 'ready', satisfied: false }])
  const before = registry.snapshot(spaceId).pages.length
  await expect(work.taskApply({ spaceId, action: 'create', requestId: 'mixed', task: { title: 'Invalid' },
    relations: { dependencyTaskIds: [sourceId], dependencies: [] } }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(work.taskApply({ spaceId, action: 'create', requestId: 'duplicate', task: { title: 'Invalid' },
    relations: { dependencies: [{ taskId: sourceId, requires: 'accepted' }, { taskId: sourceId, requires: 'submitted' }] } }, signal))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.snapshot(spaceId).pages).toHaveLength(before)
})

it('navigates the live project graph without bodies, detects edits, and keeps pagination on one revision', async () => {
  const { registry, graph, spaceId, ownerId, capabilities } = await boot()
  const denied = new Set<string>()
  const read = (id: string): void => {
    registry.assertPageAction(id, ownerId, 'read')
    if (denied.has(id)) throw new SpaceStateError('page/forbidden', 'not delegated')
  }
  const projects = createNativeProjectExecution({ registry, graph, spaceId, actorId: ownerId, assertRead: read, assertWrite: read,
    assertDestination: () => {}, assertManageSpace: () => {} })
  const work = await capabilities(ownerId)
  const created = object(await projects.projectApply({ spaceId, action: 'create', requestId: 'graph-project',
    project: { title: 'Research', description: 'Verified delivery' } }, signal))
  const projectId = text(created['projectId'])
  const first = object(await work.taskApply({ spaceId, action: 'create', requestId: 'graph-first', projectIds: [projectId],
    task: { title: 'Collect', objective: 'Collect original sources' }, assignee: { principalId: ownerId } }, signal))
  const firstId = text(first['taskId'])
  const second = object(await work.taskApply({ spaceId, action: 'create', requestId: 'graph-second', projectIds: [projectId],
    task: { title: 'Check', objective: 'Check evidence' }, relations: { dependencies: [{ taskId: firstId, requires: 'accepted' }] } }, signal))
  const secondId = text(second['taskId'])
  const source = await registry.createPage({ spaceId, parentId: projectId, title: '中文证据与引用'.repeat(20), kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Private long document body. '.repeat(5000) })
  await registry.addReference({ fromPageId: firstId, fromSpaceId: spaceId, toPageId: source.page.id, toSpaceId: spaceId,
    kind: 'input', pin: source.revision.id, anchor: null, createdBy: ownerId })
  await projects.projectPlan({ projectId, action: 'create_draft', expectedRevision: 0, requestId: 'graph-plan',
    plan: { goal: 'Verified delivery', phases: [{ id: 'collect', title: 'Collect', taskIds: [firstId] },
      { id: 'check', title: 'Check', taskIds: [secondId], dependsOn: ['collect'] }],
    milestones: [{ id: 'verified', title: 'Verified', phaseId: 'check', taskIds: [secondId] }] } }, signal)
  await projects.projectPlan({ projectId, action: 'activate', expectedRevision: 1, requestId: 'graph-activate' }, signal)
  const query = { spaceId, projectId, view: 'graph' as const, limit: 100, maxChars: 50000 }
  const full = object(await projects.projectQuery(query, signal))
  expect(full).toMatchObject({ summary: { activeVersion: 1, draftVersion: null }, truncated: false, unchanged: false })
  const nodes = full['nodes'] as { [key: string]: JsonValue }[]
  const edges = full['edges'] as { [key: string]: JsonValue }[]
  expect(nodes.map(node => node['kind'])).toEqual(expect.arrayContaining(['project', 'phase', 'milestone', 'task', 'data-reference', 'member']))
  expect(edges).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: `page:${secondId}`, target: `page:${firstId}`, kind: 'DEPENDS_ON', details: { requires: 'accepted', satisfied: false } }),
    expect.objectContaining({ source: `phase:${projectId}:check`, target: `phase:${projectId}:collect`, kind: 'DEPENDS_ON' }),
    expect.objectContaining({ source: `page:${secondId}`, target: `milestone:${projectId}:verified`, kind: 'DELIVERS_TO' }),
    expect.objectContaining({ source: `page:${firstId}`, target: `data:${source.page.id}:${source.revision.id}`, kind: 'USES' }),
  ]))
  expect(JSON.stringify(full)).not.toContain('Private long document body')
  expect(JSON.stringify(full).length).toBeLessThan(source.revision.text!.length / 10)
  const same = await projects.projectQuery({ ...query, ifRevision: text(full['graphRevision']) }, signal)
  expect(same).toMatchObject({ projectId, graphRevision: full['graphRevision'], unchanged: true, nodes: [], edges: [] })
  expect(JSON.stringify(same).length).toBeLessThan(JSON.stringify(full).length / 3)
  const focus = object(await projects.projectQuery({ ...query, focus: `data:${source.page.id}:${source.revision.id}` }, signal))
  expect((focus['nodes'] as { [key: string]: JsonValue }[]).map(node => node['entityId'])).toContain(firstId)
  expect((focus['nodes'] as { [key: string]: JsonValue }[]).map(node => node['entityId'])).not.toContain(secondId)
  const gathered: JsonValue[] = [], linked: JsonValue[] = []
  let cursor: string | undefined
  do {
    const page = object(await projects.projectQuery({ ...query, limit: 3, maxChars: 4096,
      ...(cursor === undefined ? {} : { cursor }) }, signal))
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(4096)
    gathered.push(...page['nodes'] as JsonValue[]); linked.push(...page['edges'] as JsonValue[])
    cursor = page['nextCursor'] === null ? undefined : text(page['nextCursor'])
  } while (cursor !== undefined)
  expect([...new Map(gathered.map(node => [object(node)['id'], node])).values()]).toEqual(nodes); expect(linked).toEqual(edges)
  const page = object(await projects.projectQuery({ ...query, limit: 1 }, signal))
  await registry.appendRevision(source.page.id, source.revision.id, { text: 'Changed original evidence.' })
  const changed = object(await projects.projectQuery({ ...query, ifRevision: text(full['graphRevision']) }, signal))
  expect(changed['unchanged']).toBe(false)
  expect(changed['graphRevision']).not.toBe(full['graphRevision'])
  await expect(projects.projectQuery({ ...query, cursor: text(page['nextCursor']) }, signal)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  expect(registry.structuredPlan(projectId, ownerId).versions).toHaveLength(1)
  denied.add(source.page.id)
  const scoped = await projects.projectQuery(query, signal)
  expect(JSON.stringify(scoped)).not.toContain(source.page.id)
  await expect(projects.projectQuery({ ...query, focus: `data:${source.page.id}:${source.revision.id}` }, signal)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  denied.add(firstId)
  expect(JSON.stringify(await projects.projectQuery(query, signal))).not.toContain(firstId)
  for (const invalid of [{ filters: { query: 'ignored' } }, { limit: 0 }, { limit: 101 }, { maxChars: 1023 }, { maxChars: 50001 }, { cursor: 'bad' },
    { cursor: `${text(changed['graphRevision'])}:99999999999999999999` }, { cursor: text(page['nextCursor']), ifRevision: text(full['graphRevision']) }]) {
    await expect(projects.projectQuery({ ...query, ...invalid }, signal)).rejects.toThrow()
  }
})


it('pins task input evidence before asynchronous resolution and denies unavailable evidence before creation', async () => {
  const fixture = await boot()
  const source = await fixture.registry.createPage({ spaceId: fixture.spaceId, actorId: fixture.ownerId,
    title: 'Evidence', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Original evidence' })
  const selected: object[] = []
  const work = await fixture.capabilities(fixture.ownerId, 'none', null, async (reference) => {
    selected.push(reference)
    await fixture.registry.appendRevision(source.page.id, source.revision.id, { text: 'New evidence during resolution' })
  })
  const result = object(await work.taskApply({ spaceId: fixture.spaceId, action: 'create', requestId: 'fixed-input',
    task: { title: 'Use exact evidence' }, relations: { inputRefs: [{ spaceId: fixture.spaceId, nodeId: source.page.id }] } }, signal))
  expect(selected).toEqual([{ target: { sourceKind: 'space', scopeId: fixture.spaceId, objectId: source.page.id },
    selection: { mode: 'pinned', versionId: source.revision.id } }])
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.ownerId).references.find(reference => reference.fromPageId === result['taskId'])?.pin)
    .toBe(source.revision.id)
  const denied = await fixture.capabilities(fixture.ownerId, 'none', null, async () => {
    throw new SpaceStateError('page/forbidden', 'fixed Data Tree evidence is unavailable')
  })
  const before = fixture.registry.snapshot(fixture.spaceId, fixture.ownerId).pages.length
  await expect(denied.taskApply({ spaceId: fixture.spaceId, action: 'create', requestId: 'unavailable-input',
    task: { title: 'Reject unavailable evidence' }, relations: { inputRefs: [{ spaceId: fixture.spaceId, nodeId: source.page.id }] } }, signal))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.ownerId).pages).toHaveLength(before)
})

it('projects compact canonical business progress before pagination and retains verification-like business titles', async () => {
  const { registry, spaceId, ownerId, reviewerId, capabilities } = await boot()
  const project = await registry.applyProject({ spaceId, actorId: ownerId, action: 'create', requestId: 'compact-project',
    project: { title: 'Business closure' } })
  const worker = await registry.upsertAgent({ spaceId, name: 'Worker', duty: '', instructions: '', modelId: 'fixture/model',
    toolPreset: 'workspace', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const full = await capabilities(ownerId), businessIds: string[] = []
  const report = await registry.createPage({ spaceId, actorId: ownerId, kind: 'content', title: 'Checked report',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The retained result is 3 ms.' })
  for (let index = 0; index < 3; index++) {
    const created = object(await full.taskApply({ spaceId, action: 'create', requestId: `compact-task-${index}`,
      task: { title: 'Delivery review', objective: 'Check the retained report', acceptanceCriteria: ['The result is checked'],
        expectedOutputs: ['Checked report'] }, assignee: { principalId: worker.id }, projectIds: [project.projectId] }, signal))
    const taskId = text(created['taskId'])
    await registry.transitionTask(taskId, 'queued', ownerId)
    const run = await registry.startRun({ taskPageId: taskId, actorId: ownerId, ownerPrincipalId: worker.id,
      readablePageIds: [taskId], toolPreset: 'workspace' })
    await registry.registerRunArtifacts(run.run.id, ownerId, [{ kind: 'page', pageId: report.page.id,
      revisionId: report.revision.id, version: 'checked', evidence: 'Independently reproducible evidence.' }])
    await registry.submitRun(run.run.id)
    if (index < 2) {
      await registry.acceptRun(run.run.id, reviewerId, 'Independently verified the retained business result.')
      businessIds.push(taskId)
    } else await registry.markVerificationTask(taskId, { projectRunId: 'proof-owner', projectId: project.projectId,
      kind: 'delivery', milestoneId: null })
  }
  const scope = await registry.bindWorkSet({ spaceId, authorizedBy: ownerId, runId: null, sessionId: 'compact-task-query',
    aiMemberId: null, spaceReadable: true, spaceWritable: false, readablePageIds: [], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: 'read-only', maxTokens: null, instruction: null })
  const receipt: NativeReviewObservation = {
    reviewId: brandString<NativeReviewObservation['reviewId']>('review-proof'), sourceRunId: 'checked-attempt', candidateId: null,
    decisionProtocolVersion: 2, criterionRequirementCount: 1, criterionRequirements: [{ id: 'criterion', source: 'task-objective:0',
      text: 'PRIVATE DETAIL requirement' }], criterionResultCount: 1, criterionResults: [{ criterionId: 'criterion', status: 'passed',
      comment: 'PRIVATE DETAIL assessment', evidenceCount: 1, evidenceTruncated: false,
      evidence: [{ pageId: report.page.id, revisionId: report.revision.id }] }], observedReadCount: 0, observedReads: [],
    phase: 'approved', reviewerAgentId: 'reviewer', reviewerSessionId: 'private-review-session',
    basis: 'PRIVATE DETAIL basis '.repeat(1000), findings: [], error: null, failureCode: null, failureDetail: null,
    continuationCount: 0, recoveryPending: false, updatedAt: '2026-10-31T00:00:00.000Z',
  }
  const work = createNativeWorkExecution({ registry, actorId: ownerId, spaceId, workSetId: scope.id, executingAgentId: null,
    reviewAuthority: 'none', assertDestination: () => {}, reviewStatus: taskId => businessIds.includes(taskId) ? receipt : null })
  for (const view of ['list', 'progress'] as const) {
    const result = object(await work.taskQuery({ spaceId, view, projectId: project.projectId, limit: 1 }, signal))
    const items = result['items']
    if (!Array.isArray(items)) throw new Error('The compact task page is required')
    expect(items).toHaveLength(1)
    expect(object(items[0] ?? null)).toMatchObject({ title: 'Delivery review', verificationKind: null,
      status: 'completed', currentAcceptance: { current: true }, independentReview: { phase: 'approved' } })
    expect(result['nextCursor']).not.toBeNull()
    if (view === 'progress') expect(result).toMatchObject({ accepted: 2, planned: 2, ratio: 1 })
    else expect(result['total']).toBe(2)
    expect(JSON.stringify(result)).not.toContain('PRIVATE DETAIL')
    expect(JSON.stringify(result)).not.toContain('private-review-session')
  }
  const listed = object(await work.taskQuery({ spaceId, view: 'list', projectId: project.projectId }, signal))
  const listedItems = listed['items']
  if (!Array.isArray(listedItems)) throw new Error('The listed business tasks are required')
  expect(listedItems.map(item => object(item)['taskId']).sort()).toEqual([...businessIds].sort())
  const all = object(await work.taskQuery({ spaceId, view: 'list' }, signal))
  const allItems = all['items']
  if (!Array.isArray(allItems)) throw new Error('The explicitly classified task rows are required')
  expect(allItems.map(item => object(item)['verificationKind']).sort()).toEqual([null, null])
  const taskId = [...businessIds].sort()[0]
  if (taskId === undefined) throw new Error('A business task is required')
  const detail = object(await work.taskQuery({ spaceId, view: 'get', taskId }, signal))
  expect(JSON.stringify(detail)).toContain('PRIVATE DETAIL basis')
  const page = object(await work.taskQuery({ spaceId, view: 'progress', projectId: project.projectId, limit: 1 }, signal))
  let serialized = JSON.stringify(page, null, 2).replaceAll(project.projectId, 'project').replaceAll(spaceId, 'space')
    .replaceAll(worker.id, 'worker')
  for (const [index, id] of [...businessIds].sort().entries()) serialized = serialized.replaceAll(id, `business-${index + 1}`)
  serialized = serialized.replace(/"revision": \d+/g, '"revision": 1').replace(/"selectedCandidateId": "[a-f0-9]{64}"/g,
    '"selectedCandidateId": "candidate"')
  await expect(`${serialized}\n`).toMatchFileSnapshot('./expected/task-progress-business.expected.json')
})
