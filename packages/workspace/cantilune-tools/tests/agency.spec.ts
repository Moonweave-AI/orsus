import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/cantilune-space'
import { structuredPlan } from '@moonweaveai/cantilune-space/types'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { createNativeAgencyExecution, type NativeAgencyContext, type NativeAgencyExecution } from '../src/agency.ts'
import { createNativeWorkExecution, nativeTaskRevision } from '../src/work.ts'
import { createContentCapabilities } from '../src/content.ts'

const contexts: Context[] = []
const homes: { path: string; previous: string | undefined }[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const home of homes.splice(0).reverse()) {
    if (home.previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = home.previous
    await rm(home.path, { recursive: true, force: true })
  }
})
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
async function boot(withMount = true) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Research')
  const owner = await registry.inviteMember(space.id, null, 'Owner', 'owner', 'secret')
  const reviewer = await registry.inviteMember(space.id, owner.principalId, 'Reviewer', 'admin', 'secret')
  const actorId = owner.principalId
  const project = await registry.applyProject({ spaceId: space.id, actorId, requestId: 'project', action: 'create', project: { title: 'Research' } })
  const mount = withMount ? await registry.attachMount(space.id, 'directory', 'Directory', actorId) : null
  if (mount !== null) await registry.applyProject({ spaceId: space.id, actorId, projectId: project.projectId, expectedRevision: 1,
    requestId: 'binding', action: 'bind_resource', resource: { id: 'execution', type: 'mount', objectId: mount.id, label: 'Directory', version: null } })
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Worker', duty: '', instructions: '', modelId: 'provider/model',
    toolPreset: 'workspace', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await registry.createPage({ spaceId: space.id, actorId, kind: 'task', title: 'Verify', bodyKind: 'prose', mediaType: 'text/plain' })
  const taskId = task.page.id
  await registry.saveTask(taskId, 1, { objective: 'Check retained evidence', acceptanceCriteria: 'Independent verification', expectedOutputs: ['Report'] })
  await registry.updatePage(taskId, { assigneeAgentId: agent.id })
  await registry.relateTask({ taskPageId: taskId, actorId, requestId: 'relation', expectedRevision: 0, projectIds: [project.projectId] })
  await registry.transitionTask(taskId, 'queued', actorId)
  const source = await registry.createPage({ spaceId: space.id, actorId, kind: 'content', title: 'Input', bodyKind: 'prose', mediaType: 'text/plain', text: 'Old evidence' })
  await registry.appendRevision(source.page.id, source.revision.id, { text: 'Current evidence' })
  const launches: NativeAgencyExecution[] = []
  const messages: string[] = []
  const cancellations: string[] = []
  let allowWrite = true
  const capabilities = async (personId = actorId, overrides: Partial<NativeAgencyContext> = {}) => {
    const workSet = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: personId, runId: null, purpose: 'conversation',
      sessionId: `conversation:${personId}`, aiMemberId: null, spaceReadable: true, spaceWritable: true,
      readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
      toolPreset: 'workspace', maxTokens: null, instruction: null })
    return createNativeAgencyExecution({ registry, spaceId: space.id, actorId: personId, workSetId: workSet.id, executingAgentId: null,
      assertRead: (pageId, revisionId) => { registry.assertPageAction(pageId, personId, 'read', revisionId) },
      assertWrite: (pageId) => {
        if (!allowWrite) throw new SpaceStateError('page/forbidden', 'the current preset is read only')
        registry.assertPageAction(pageId, personId, 'write')
      },
      dispatch: async (started, execution, existingSessionId) => {
        launches.push(execution)
        await registry.attachRunSession(started.run.id, existingSessionId ?? `session:${started.run.id}`)
        await registry.activateRun(started.run.id)
      }, message: async (_sessionId, message) => { messages.push(message) },
      cancel: async (sessionId) => { cancellations.push(sessionId) }, ...overrides })
  }
  const dispatch = { taskId, agentProfile: agent.id, projectBindingId: 'execution',
    inputRefs: [{ spaceId: space.id, nodeId: source.page.id, revision: source.revision.id }], limits: { maxTokens: 321 }, requestId: 'dispatch' }
  return { ctx, registry, spaceId: space.id, actorId, reviewerId: reviewer.principalId, agentId: agent.id, taskId, source,
    projectId: project.projectId, mountId: mount?.id ?? null, capabilities, dispatch, launches, messages, cancellations,
    revokeWrite: () => { allowWrite = false } }
}

it('dispatches once with exact historical inputs and requires an actual Session before reporting execution', async () => {
  const fixture = await boot()
  const { registry, capabilities, dispatch, launches, source, taskId } = fixture
  const agency = await capabilities()
  for (const limits of [{ ...dispatch.limits, maxTurns: 4 }, { ...dispatch.limits, timeoutMs: 1000 }]) {
    await expect(agency.agentDispatch({ ...dispatch, limits }, signal)).rejects.toMatchObject({ code: 'agency/unsupported' })
  }
  expect(registry.snapshot(fixture.spaceId, fixture.actorId).runs).toEqual([])
  const result = object(await agency.agentDispatch(dispatch, signal))
  const attemptId = text(result['attemptId'])
  expect(result).toMatchObject({ phase: 'running', revision: 3, sessionId: `session:${attemptId}` })
  expect(registry.getRun(attemptId).inputPins).toContainEqual({ pageId: source.page.id, revisionId: source.revision.id, anchor: null })
  expect(registry.snapshot(fixture.spaceId, fixture.actorId).references).toContainEqual(expect.objectContaining({
    fromPageId: taskId, toPageId: source.page.id, kind: 'input', pin: source.revision.id, anchor: null,
  }))
  const workSetId = registry.getRunWorkSet(attemptId).id
  expect(registry.resolveWorkSetRevision(workSetId, source.page.id, source.revision.id)?.id).toBe(source.revision.id)
  expect(registry.resolveWorkSetRevision(workSetId, source.page.id, registry.getPage(source.page.id)?.headRevisionId)).toBeUndefined()
  expect(registry.getRunWorkSet(attemptId).maxTokens).toBe(321)
  expect(launches[0]).toMatchObject({ workspaceId: 'directory', maxTokens: 321, agentId: fixture.agentId })
  expect(JSON.parse(launches[0]?.instruction ?? '{}')).toMatchObject({ objective: 'Check retained evidence', expectedOutputs: ['Report'] })
  await registry.updatePage(taskId, { title: 'Renamed while executing' })
  expect(await agency.agentDispatch(dispatch, signal)).toEqual(result)
  expect(launches).toHaveLength(1)
  expect(registry.snapshot(fixture.spaceId, fixture.actorId).references.filter(item => item.kind === 'input')).toHaveLength(1)
  const logs = object(await agency.agentObserve({ attemptId, view: 'logs' }, signal))
  expect(logs['availability']).toBe('unavailable')
  fixture.revokeWrite()
  await expect(agency.agentDispatch(dispatch, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
})

it('retains fifteen dispatch pins in one authorized reference batch without per-pin snapshots or replay writes', async () => {
  const fixture = await boot(false)
  const { ctx, registry, actorId, spaceId, taskId } = fixture
  const sources = [fixture.source]
  for (let index = 1; index < 15; index++) sources.push(await registry.createPage({ spaceId, actorId, kind: 'content',
    title: `Input ${index}`, bodyKind: 'prose', mediaType: 'text/plain', text: `Retained input ${index}` }))
  const agency = await fixture.capabilities()
  const references: string[] = []
  ctx.on('space/changed', ({ reason }) => { if (reason.includes('reference')) references.push(reason) })
  const snapshots = vi.spyOn(registry, 'snapshot'), add = vi.spyOn(registry, 'addReference')
  const write = registry.writeReferences.bind(registry), snapshotCounts: number[] = []
  const batches = vi.spyOn(registry, 'writeReferences').mockImplementation(async (...args) => {
    const before = snapshots.mock.calls.length
    try { return await write(...args) } finally { snapshotCounts.push(snapshots.mock.calls.length - before) }
  })
  const args = { ...fixture.dispatch, projectBindingId: fixture.projectId,
    inputRefs: sources.map(source => ({ spaceId, nodeId: source.page.id, revision: source.revision.id })) }
  const result = await agency.agentDispatch(args, signal)
  expect(batches).toHaveBeenCalledTimes(1)
  expect(batches.mock.calls[0]?.[0]).toMatchObject({ mode: 'retain', kind: 'input', fromPageId: taskId })
  expect(batches.mock.calls[0]?.[0].references).toHaveLength(15)
  expect(snapshotCounts).toEqual([0])
  expect(add).not.toHaveBeenCalled()
  const ids = registry.snapshot(spaceId, actorId).references.filter(ref => ref.fromPageId === taskId && ref.kind === 'input').map(ref => ref.id)
  expect(ids).toHaveLength(15)
  expect(references).toHaveLength(1)
  expect(await agency.agentDispatch(args, signal)).toEqual(result)
  expect(batches).toHaveBeenCalledTimes(1)
  expect(registry.snapshot(spaceId, actorId).references.filter(ref => ref.fromPageId === taskId && ref.kind === 'input').map(ref => ref.id))
    .toEqual(ids)
  expect(references).toHaveLength(1)
})

it.each([{ owner: 'project', taskPlanActive: false }, { owner: 'task', taskPlanActive: true }])(
  'carries the active $owner plan with its actual project and resource identities', async ({ taskPlanActive }) => {
    const fixture = await boot(false)
    const { registry, actorId, taskId, projectId } = fixture
    const projectPlan = await registry.applyPlan({ ownerPageId: projectId, actorId, requestId: 'project-plan',
      action: 'create_draft', expectedRevision: 0, plan: structuredPlan.parse({ goal: 'Project delivery', phases: [{ id: 'deliver', title: 'Deliver' }] }) })
    await registry.applyPlan({ ownerPageId: projectId, actorId, requestId: 'project-activate', action: 'activate', expectedRevision: projectPlan.revision })
    const taskPlan = await registry.applyPlan({ ownerPageId: taskId, actorId, requestId: 'task-plan',
      action: 'create_draft', expectedRevision: 0, plan: structuredPlan.parse({ goal: 'Specific task', phases: [{ id: 'verify', title: 'Verify' }] }) })
    if (taskPlanActive) {
      await registry.applyPlan({ ownerPageId: taskId, actorId, requestId: 'task-activate', action: 'activate', expectedRevision: taskPlan.revision })
    }
    const agency = await fixture.capabilities()
    await agency.agentDispatch({ ...fixture.dispatch, projectBindingId: projectId }, signal)
    expect(JSON.parse(fixture.launches[0]?.instruction ?? '{}')).toMatchObject({
      spaceId: fixture.spaceId, projectId, taskPageId: taskId,
      executionResource: { bindingId: projectId, projectId, mountId: null, workspaceId: null, resourceRef: null },
      formalPlanSource: { ownerPageId: taskPlanActive ? taskId : projectId, level: taskPlanActive ? 'task' : 'project', revision: 2 },
      formalPlanVersion: 1, formalPlan: { goal: taskPlanActive ? 'Specific task' : 'Project delivery' },
      inputPins: [{ pageId: fixture.source.page.id, revisionId: fixture.source.revision.id, anchor: null }],
    })
    expect(registry.structuredPlan(taskId, actorId).activeVersion).toBe(taskPlanActive ? 1 : null)
  })

it('controls only the authorizer runtime, compares attempt revisions, and retries canceled work as a new attempt', async () => {
  const fixture = await boot()
  const agency = await fixture.capabilities()
  let run = object(await agency.agentDispatch(fixture.dispatch, signal))
  const attemptId = text(run['attemptId'])
  const message = { attemptId, action: 'message' as const, payload: { message: 'Retain the evidence' }, expectedRevision: number(run['revision']), requestId: 'message' }
  run = object(await agency.agentControl(message, signal))
  expect(await agency.agentControl(message, signal)).toEqual(run)
  expect(fixture.messages).toEqual(['Retain the evidence'])
  await expect(agency.agentControl({ ...message, requestId: 'stale' }, signal)).rejects.toMatchObject({ code: 'page/revision-conflict' })
  const other = await fixture.capabilities(fixture.reviewerId)
  await expect(other.agentControl({ ...message, expectedRevision: number(run['revision']), requestId: 'other' }, signal))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  run = object(await agency.agentControl({ attemptId, action: 'cancel', expectedRevision: number(run['revision']), requestId: 'cancel' }, signal))
  expect(run['phase']).toBe('cancelled')
  expect(fixture.cancellations).toHaveLength(1)
  const retried = object(await agency.agentControl({ attemptId, action: 'retry', expectedRevision: number(run['revision']), requestId: 'retry' }, signal))
  expect(retried).toMatchObject({ attempt: 2, phase: 'running', taskId: fixture.taskId })
  expect(retried['attemptId']).not.toBe(attemptId)
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.actorId).acceptances).toEqual([])
})

it('retains candidate artifact digests and evidence without accepting or completing the task', async () => {
  const fixture = await boot()
  const agency = await fixture.capabilities()
  const dispatched = object(await agency.agentDispatch(fixture.dispatch, signal))
  const attemptId = text(dispatched['attemptId'])
  const output = await fixture.registry.createPage({ spaceId: fixture.spaceId, actorId: fixture.actorId, title: 'Result',
    kind: 'content', bodyKind: 'file', mediaType: 'text/plain', text: 'Retained result' })
  const submit = { taskId: fixture.taskId, attemptId, requestId: 'artifact', items: [{
    sourceRef: { spaceId: fixture.spaceId, nodeId: output.page.id, revision: output.revision.id },
    kind: 'file' as const, revision: 'result-v1', evidence: 'Checks recorded' }] }
  const result = object(await agency.artifactSubmit(submit, signal))
  expect(await agency.artifactSubmit(submit, signal)).toEqual(result)
  expect(fixture.registry.getRun(attemptId).artifacts).toMatchObject([{ status: 'candidate',
    revisionId: output.revision.id, version: 'result-v1', evidence: 'Checks recorded' }])
  expect(fixture.registry.getRun(attemptId).artifacts[0]?.digest).toMatch(/^[a-f\d]{64}$/)
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.actorId).references.filter(item => item.kind === 'output')).toMatchObject([
    { fromPageId: fixture.taskId, toPageId: output.page.id, pin: output.revision.id },
  ])
  expect(fixture.registry.getPage(fixture.taskId)?.status).toBe('running')
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.actorId).acceptances).toEqual([])
})

it('returns the task revision after artifact retention for immediate review submission and rejects the stale earlier token', async () => {
  const fixture = await boot()
  const agency = await fixture.capabilities()
  const launched = object(await agency.agentDispatch(fixture.dispatch, signal))
  const attemptId = text(launched['attemptId'])
  const workSet = fixture.registry.getRunWorkSet(attemptId)
  const work = createNativeWorkExecution({ registry: fixture.registry, spaceId: fixture.spaceId, actorId: fixture.actorId,
    workSetId: workSet.id, executingAgentId: fixture.agentId, reviewAuthority: 'none', assertDestination: () => {},
    submitCurrentAttempt: async (id, note, preconditions) => { await fixture.registry.submitRun(id, null, note, preconditions) } })
  const before = object(await work.taskQuery({ view: 'get', taskId: fixture.taskId, spaceId: fixture.spaceId }, signal))
  const result = object(await agency.artifactSubmit({ taskId: fixture.taskId, attemptId, requestId: 'candidate-task-revision',
    items: [{ kind: 'page', revision: fixture.source.revision.id, evidence: 'Checked exact historical source.',
      sourceRef: { spaceId: fixture.spaceId, nodeId: fixture.source.page.id, revision: fixture.source.revision.id } }] }, signal))
  const page = fixture.registry.getPage(fixture.taskId)
  if (page === undefined) throw new Error('the task disappeared')
  expect(result['attemptRevision']).toBe(result['revision'])
  expect(result['taskRevision']).toBe(nativeTaskRevision(page, fixture.registry.snapshot(fixture.spaceId, fixture.actorId)))
  expect(result['taskRevision']).not.toBe(before['revision'])
  await expect(work.taskTransition({ taskId: fixture.taskId, transition: 'request_review', expectedRevision: number(before['revision']),
    requestId: 'stale-candidate-submit', reason: 'Exact candidate and checks are retained.' }, signal)).rejects.toMatchObject({ code: 'page/revision-conflict' })
  const submitted = object(await work.taskTransition({ taskId: fixture.taskId, transition: 'request_review',
    expectedRevision: number(result['taskRevision']), requestId: 'current-candidate-submit', reason: 'Exact candidate and checks are retained.' }, signal))
  expect(submitted['status']).toBe('awaiting_review')
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.actorId).acceptances).toEqual([])
})

it('retains unknown dispatch outcomes and never launches the same request twice', async () => {
  const fixture = await boot()
  let calls = 0
  const agency = await fixture.capabilities(fixture.actorId, { dispatch: async () => { calls += 1; throw new Error('runtime transport disconnected') } })
  await expect(agency.agentDispatch(fixture.dispatch, signal)).rejects.toMatchObject({ code: 'command/outcome-unknown' })
  await expect(agency.agentDispatch(fixture.dispatch, signal)).rejects.toMatchObject({ code: 'command/outcome-unknown' })
  expect(calls).toBe(1)
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.actorId).runs).toMatchObject([{ phase: 'starting', sessionId: null }])
})

it('reuses only an explicitly selected conversation belonging to the same authorizer and member', async () => {
  const fixture = await boot()
  await fixture.registry.bindWorkSet({ spaceId: fixture.spaceId, authorizedBy: fixture.actorId, runId: null,
    sessionId: 'existing-conversation', purpose: 'conversation', aiMemberId: fixture.agentId, spaceReadable: true, spaceWritable: true,
    readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
    toolPreset: 'workspace', maxTokens: null, instruction: null })
  const agency = await fixture.capabilities()
  await expect(agency.agentDispatch({ ...fixture.dispatch, sessionId: 'foreign-conversation' }, signal))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  const dispatched = object(await agency.agentDispatch({ ...fixture.dispatch, sessionId: 'existing-conversation' }, signal))
  expect(dispatched['sessionId']).toBe('existing-conversation')
  expect(fixture.launches).toHaveLength(1)
})

it('lets only its exact native attempt request review and retains independent acceptance', async () => {
  const fixture = await boot()
  const agency = await fixture.capabilities()
  const dispatched = object(await agency.agentDispatch(fixture.dispatch, signal))
  const attemptId = text(dispatched['attemptId'])
  const runWorkSet = fixture.registry.getRunWorkSet(attemptId)
  let submissions = 0
  const work = createNativeWorkExecution({ registry: fixture.registry, spaceId: fixture.spaceId, actorId: fixture.actorId,
    workSetId: runWorkSet.id, executingAgentId: fixture.agentId, reviewAuthority: 'none', assertDestination: () => {},
    submitCurrentAttempt: async (runId, note, preconditions) => {
      submissions += 1
      await fixture.registry.submitRun(runId, 42, note, preconditions)
    } })
  const current = object(await work.taskQuery({ spaceId: fixture.spaceId, taskId: fixture.taskId, view: 'get' }, signal))
  const args = { taskId: fixture.taskId, transition: 'request_review' as const, reason: 'Evidence and outputs retained',
    expectedRevision: number(current['revision']), requestId: 'request-review' }
  const submitted = object(await work.taskTransition(args, signal))
  expect(submitted['status']).toBe('awaiting_review')
  expect(fixture.registry.getRun(attemptId)).toMatchObject({ phase: 'submitted', sessionSeqTo: 42, submissionNote: args.reason })
  await expect(work.taskTransition(args, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(submissions).toBe(1)
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.actorId).acceptances).toEqual([])
})

it('retains an explicitly selected nested input block across dispatch and a new retry attempt', async () => {
  const fixture = await boot()
  const selected = await fixture.registry.createPage({ spaceId: fixture.spaceId, actorId: fixture.actorId, title: 'Selected input',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', blocks: [{ id: 'group', type: 'toggle', text: 'Group',
      children: [{ id: 'evidence', type: 'paragraph', text: 'Selected evidence' }] }] })
  const agency = await fixture.capabilities()
  const first = object(await agency.agentDispatch({ ...fixture.dispatch, inputRefs: [{ spaceId: fixture.spaceId,
    nodeId: selected.page.id, revision: selected.revision.id, blockId: 'evidence' }] }, signal))
  const attemptId = text(first['attemptId'])
  const pin = { pageId: selected.page.id, revisionId: selected.revision.id,
    anchor: { start: 0, end: 'Selected evidence'.length, unit: 'block', blockId: 'evidence' } }
  expect(fixture.registry.getRun(attemptId).inputPins).toContainEqual(pin)
  const canceled = object(await agency.agentControl({ attemptId, action: 'cancel', expectedRevision: number(first['revision']),
    requestId: 'cancel-selection' }, signal))
  const retried = object(await agency.agentControl({ attemptId, action: 'retry', expectedRevision: number(canceled['revision']),
    requestId: 'retry-selection' }, signal))
  expect(fixture.registry.getRun(text(retried['attemptId'])).inputPins).toContainEqual(pin)
})

it('requests bounded actual events and denies their return when an input loses access during loading', async () => {
  const fixture = await boot()
  let denySource = false
  const windows: { offset: number; limit: number }[] = []
  const agency = await fixture.capabilities(fixture.actorId, {
    assertRead: (pageId, revisionId) => {
      if (denySource && pageId === fixture.source.page.id) throw new SpaceStateError('page/forbidden', 'input access was revoked')
      fixture.registry.assertPageAction(pageId, fixture.actorId, 'read', revisionId)
    },
    runtimeEvents: async (_run, page) => {
      windows.push({ offset: page.offset, limit: page.limit })
      const items: JsonValue[] = [{ seq: 0 }, { seq: 1 }, { seq: 2 }]
      if (page.offset === 2) denySource = true
      return { total: items.length, items: items.slice(page.offset, page.offset + page.limit) }
    },
  })
  const dispatched = object(await agency.agentDispatch(fixture.dispatch, signal))
  const attemptId = text(dispatched['attemptId'])
  const first = object(await agency.agentObserve({ attemptId, view: 'logs', limit: 1 }, signal))
  expect(first).toMatchObject({ availability: 'available', items: [{ seq: 0 }], nextCursor: '1' })
  await expect(agency.agentObserve({ attemptId, view: 'logs', cursor: '2', limit: 1 }, signal))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(windows).toEqual([{ offset: 0, limit: 1 }, { offset: 2, limit: 1 }])
})

it('keeps the space Agent-start setting effective when a human authorizes the executing Agent', async () => {
  const fixture = await boot()
  const agency = await fixture.capabilities(fixture.actorId, { executingAgentId: fixture.agentId })
  await expect(agency.agentDispatch(fixture.dispatch, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.actorId).runs).toEqual([])
  const settings = fixture.registry.getSpace(fixture.spaceId)?.settings
  if (settings === undefined) throw new Error('space settings are missing')
  await fixture.registry.updateSettings(fixture.spaceId, settings.revision, { ...settings, agentMayStartRuns: true })
  expect(object(await agency.agentDispatch(fixture.dispatch, signal))['phase']).toBe('running')
})

it('registers new task outputs before scoped reads and allows the executing attempt to submit their candidates', async () => {
  const fixture = await boot()
  const authorizer = await fixture.capabilities()
  const dispatched = object(await authorizer.agentDispatch(fixture.dispatch, signal))
  const attemptId = text(dispatched['attemptId'])
  const workSet = fixture.registry.getRunWorkSet(attemptId)
  const assertRead = (pageId: string, revisionId?: string): void => {
    if (fixture.registry.resolveWorkSetRevision(workSet.id, pageId, revisionId) === undefined) {
      throw new SpaceStateError('page/forbidden', 'the page is outside this execution scope')
    }
  }
  const assertWrite = (pageId: string): void => { fixture.registry.assertWorkSetPage(workSet.id, pageId, 'write') }
  let registrations = 0
  const content = createContentCapabilities(fixture.registry, { spaceId: fixture.spaceId, actorId: fixture.actorId,
    assertRead, assertWrite, assertSpace: () => {}, assertDestination: (spaceId, parentId) => {
      if (spaceId !== fixture.spaceId || parentId === null) throw new SpaceStateError('page/forbidden', 'select an authorized page parent')
      assertWrite(parentId)
    }, readRevision: (pageId, revisionId) => {
      const revision = fixture.registry.resolveWorkSetRevision(workSet.id, pageId, revisionId)
      if (revision === undefined) throw new SpaceStateError('page/forbidden', 'the revision is unavailable')
      return revision
    }, onOutput: async (_pageId, revisionId) => {
      registrations += 1
      await fixture.registry.appendOutput(attemptId, revisionId)
    } })
  const create = { spaceId: fixture.spaceId, parentNodeId: fixture.taskId, action: 'create' as const,
    title: 'Evidence', text: 'Checks retained', requestId: 'new-output' }
  const created = object(await content.contentEdit(create, signal))
  const pageId = text(created['nodeId'])
  const revisionId = text(created['revisionId'])
  assertRead(pageId, revisionId)
  expect(await content.contentEdit(create, signal)).toEqual(created)
  const copied = object(await content.contentOrganize({ targetId: pageId, action: 'copy',
    destination: { spaceId: fixture.spaceId, parentNodeId: fixture.taskId }, expectedRevision: text(created['expectedRevision']),
    requestId: 'copy-output' }, signal))
  assertRead(text(copied['nodeId']), text(copied['revisionId']))
  expect(registrations).toBe(2)
  const own = createNativeAgencyExecution({ registry: fixture.registry, spaceId: fixture.spaceId, actorId: fixture.actorId,
    workSetId: workSet.id, executingAgentId: fixture.agentId, assertRead, assertWrite,
    dispatch: async () => { throw new Error('this task test does not dispatch another attempt') },
    message: async () => {}, cancel: async () => {} })
  const submitted = object(await own.artifactSubmit({ taskId: fixture.taskId, attemptId, requestId: 'own-artifact', items: [{
    kind: 'page', revision: revisionId, evidence: 'Checks retained', sourceRef: { spaceId: fixture.spaceId, nodeId: pageId, revision: revisionId },
  }] }, signal))
  expect(submitted['artifactCount']).toBe(1)
  expect(fixture.registry.getPage(fixture.taskId)?.status).toBe('running')
})

it('dispatches an associated logical project without selecting an additional filesystem workspace', async () => {
  const fixture = await boot(false)
  const agency = await fixture.capabilities()
  const result = object(await agency.agentDispatch({ ...fixture.dispatch, projectBindingId: fixture.projectId }, signal))
  const run = fixture.registry.getRun(text(result['attemptId']))
  expect(run.executionResource).toEqual({ projectId: fixture.projectId, bindingId: fixture.projectId,
    mountId: null, workspaceId: null, resourceRef: null })
  expect(fixture.launches[0]?.workspaceId).toBeNull()
  expect(fixture.registry.snapshot(fixture.spaceId, fixture.actorId).mounts).toEqual([])
})

it.each(['page', 'external', 'experiment', 'repository'] as const)(
  'retains an exact %s binding for native execution and denies retry after its referenced identity changes', async (type) => {
    const fixture = await boot(false)
    const resource = { id: 'native-context', type, objectId: type === 'page' ? fixture.source.page.id : `${type}:source`,
      version: 'source-v1', label: 'Execution context' }
    await fixture.registry.applyProject({ spaceId: fixture.spaceId, actorId: fixture.actorId, projectId: fixture.projectId,
      action: 'bind_resource', requestId: 'native-binding', expectedRevision: 1, resource })
    const agency = await fixture.capabilities()
    const result = object(await agency.agentDispatch({ ...fixture.dispatch, projectBindingId: resource.id }, signal))
    const attemptId = text(result['attemptId'])
    expect(fixture.registry.getRun(attemptId).executionResource).toEqual({ bindingId: resource.id, projectId: fixture.projectId,
      mountId: null, workspaceId: null, resourceRef: { type, objectId: resource.objectId, version: resource.version } })
    expect(fixture.launches[0]?.workspaceId).toBeNull()
    const canceled = object(await agency.agentControl({ attemptId, action: 'cancel', expectedRevision: number(result['revision']),
      requestId: 'cancel-provider' }, signal))
    await fixture.registry.applyProject({ spaceId: fixture.spaceId, actorId: fixture.actorId, projectId: fixture.projectId,
      action: 'bind_resource', requestId: 'replace-native-binding', expectedRevision: 2, resource: { ...resource, version: 'source-v2' } })
    await expect(agency.agentControl({ attemptId, action: 'retry', expectedRevision: number(canceled['revision']), requestId: 'retry-provider' }, signal))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
    expect(fixture.registry.getRun(attemptId).revision).toBe(number(canceled['revision']))
    expect(fixture.launches).toHaveLength(1)
  })

it('passes the reserved control revision to an actual resume and never fabricates runtime activation', async () => {
  const fixture = await boot()
  let resumes = 0
  const agency = await fixture.capabilities(fixture.actorId, { resume: async (sessionId, preconditions) => {
    const run = fixture.registry.getSessionRun(sessionId)
    if (run === undefined) throw new Error('the actual Session is missing')
    expect(preconditions.expectedRevision).toBe(run.revision)
    resumes += 1
    await fixture.registry.setRunPhase(run.id, 'running', 'Actual host resumed', null, preconditions)
  } })
  const dispatched = object(await agency.agentDispatch(fixture.dispatch, signal))
  const attemptId = text(dispatched['attemptId'])
  const paused = await fixture.registry.setRunPhase(attemptId, 'paused', 'Awaiting continuation', null)
  const resume = { attemptId, action: 'resume_if_supported' as const, expectedRevision: paused.revision, requestId: 'resume' }
  const result = object(await agency.agentControl(resume, signal))
  expect(result).toMatchObject({ phase: 'running', stageLabel: 'Actual host resumed' })
  expect(await agency.agentControl(resume, signal)).toEqual(result)
  expect(resumes).toBe(1)
  const pausedAgain = await fixture.registry.setRunPhase(attemptId, 'paused', 'Awaiting continuation', null)
  const unavailable = await fixture.capabilities(fixture.actorId, { resume: async () => {} })
  await expect(unavailable.agentControl({ ...resume, expectedRevision: pausedAgain.revision, requestId: 'unacknowledged-resume' }, signal))
    .rejects.toMatchObject({ code: 'command/outcome-unknown' })
  expect(fixture.registry.getRun(attemptId).phase).toBe('paused')
})

it('retains Session file bytes without a mount and replays the receipt without reading files again', async () => {
  const path = await mkdtemp(join(tmpdir(), 'native-artifact-home-'))
  homes.push({ path, previous: process.env.DSH_HOME })
  process.env.DSH_HOME = path
  const fixture = await boot(false)
  let reads = 0
  let available = false
  const bytes = new TextEncoder().encode('print("verified")\n')
  const agency = await fixture.capabilities(fixture.actorId, { readArtifactFile: async () => {
    reads += 1
    if (!available) throw new SpaceStateError('page/not-found', 'the selected file is missing')
    return { fileName: 'verify.py', mediaType: 'text/x-python', bytes, byteLimit: bytes.byteLength }
  } })
  const dispatched = object(await agency.agentDispatch({ ...fixture.dispatch, projectBindingId: fixture.projectId }, signal))
  const attemptId = text(dispatched['attemptId'])
  available = true
  await expect(agency.artifactSubmit({ taskId: fixture.taskId, attemptId, requestId: 'too-many-bytes', items: [],
    files: [{ path: 'verify.py' }, { path: 'another-copy.py' }] }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(fixture.registry.getRun(attemptId).artifacts).toEqual([])
  reads = 0
  available = false
  const args = { taskId: fixture.taskId, attemptId, requestId: 'retain-file', items: [], files: [{ path: 'verify.py', evidence: 'Executable check' }] }
  await expect(agency.artifactSubmit(args, signal)).rejects.toMatchObject({ code: 'page/not-found' })
  available = true
  const retained = object(await agency.artifactSubmit(args, signal))
  expect(retained['artifactCount']).toBe(1)
  const artifact = fixture.registry.getRun(attemptId).artifacts[0]
  expect(artifact?.kind).toBe('file')
  expect(artifact?.mountId).toBeNull()
  if (artifact === undefined) throw new Error('retained candidate is missing')
  const revision = fixture.registry.snapshot(fixture.spaceId).revisions.find(item => item.id === artifact.revisionId)
  if (revision?.blobId == null) throw new Error('retained file blob is missing')
  const blob = fixture.registry.getBlob(revision.blobId)
  expect(blob?.data).toBe(Buffer.from(bytes).toString('base64'))
  expect(artifact.digest).toBe(blob?.digest)
  expect(fixture.registry.snapshot(fixture.spaceId).references).toContainEqual(expect.objectContaining({
    fromPageId: fixture.taskId, toPageId: artifact.pageId, pin: artifact.revisionId, kind: 'output' }))
  available = false
  expect(await agency.artifactSubmit(args, signal)).toEqual(retained)
  expect(reads).toBe(2)
  fixture.revokeWrite()
  await expect(agency.artifactSubmit({ ...args, requestId: 'read-only-import' }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(reads).toBe(2)
})

it('refuses invalid artifact sources before reserving commands and appends evidence without replacing its original', async () => {
  const fixture = await boot()
  const agency = await fixture.capabilities()
  const dispatched = object(await agency.agentDispatch(fixture.dispatch, signal))
  const attemptId = text(dispatched['attemptId'])
  const sourceRef = { spaceId: fixture.spaceId, nodeId: fixture.source.page.id, revision: fixture.source.revision.id }
  const base = { taskId: fixture.taskId, attemptId, requestId: 'preflight', items: [{ sourceRef, kind: 'experiment' as const,
    revision: 'v1', evidence: 'test' }] }
  await expect(agency.artifactSubmit(base, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  await agency.artifactSubmit({ ...base, items: [{ ...base.items[0], sourceRef, kind: 'page', revision: 'v1' }] }, signal)
  const amended = object(await agency.artifactSubmit({ ...base, requestId: 'supplement', items: [{ sourceRef,
    kind: 'page', revision: 'v1', evidence: 'Reproduced and checked retained output' }] }, signal))
  expect(amended['artifactCount']).toBe(1)
  const artifact = fixture.registry.getRun(attemptId).artifacts[0]
  expect(artifact?.evidence).toBe('test')
  expect(artifact?.evidenceHistory).toEqual([expect.objectContaining({ evidence: 'Reproduced and checked retained output' })])
})

it('refuses an output destination outside current delegated write access before reserving dispatch', async () => {
  const fixture = await boot()
  const output = await fixture.registry.createPage({ spaceId: fixture.spaceId, actorId: fixture.actorId,
    kind: 'content', title: 'Existing external destination', bodyKind: 'prose', mediaType: 'text/plain', text: 'Existing' })
  const meta = fixture.registry.snapshot(fixture.spaceId).taskMeta.find(item => item.pageId === fixture.taskId)
  if (meta === undefined) throw new Error('task agreement is missing')
  await fixture.registry.saveTask(fixture.taskId, meta.revision, { outputPageId: output.page.id })
  let permitted = false
  const agency = await fixture.capabilities(fixture.actorId, { assertWrite: (pageId) => {
    if (pageId === output.page.id && !permitted) throw new SpaceStateError('page/forbidden', 'the output destination is outside this delegation')
    fixture.registry.assertPageAction(pageId, fixture.actorId, 'write')
  } })
  await expect(agency.agentDispatch(fixture.dispatch, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(fixture.registry.snapshot(fixture.spaceId).runs).toEqual([])
  permitted = true
  expect(object(await agency.agentDispatch(fixture.dispatch, signal))['phase']).toBe('running')
})

it('writes declared preexisting destinations and refuses to submit a same-name substitute or an incomplete output set', async () => {
  const fixture = await boot(false)
  const { registry, taskId, actorId, spaceId } = fixture
  const targets = await Promise.all(['Numeric result', 'Report'].map(title => registry.createPage({ spaceId, actorId,
    kind: 'content', title, bodyKind: 'prose', mediaType: 'text/plain',
    blocks: [{ id: 'template', type: 'paragraph', text: 'Template' }] })))
  const primary = targets[0]
  if (primary === undefined) throw new Error('The primary destination is required')
  const agency = await fixture.capabilities()
  const parent = registry.getSessionWorkSet(`conversation:${actorId}`)
  const page = registry.getPage(taskId)
  if (parent === undefined || page === undefined) throw new Error('The current task and delegation are required')
  const work = createNativeWorkExecution({ registry, spaceId, actorId, workSetId: parent.id, executingAgentId: null,
    reviewAuthority: 'none', assertDestination: () => {} })
  await work.taskApply({ spaceId, action: 'relate', taskId, expectedRevision: nativeTaskRevision(page, registry.snapshot(spaceId, actorId)),
    requestId: 'declare-destinations', task: { outputPageId: primary.page.id },
    relations: { outputRefs: targets.map(target => ({ spaceId, nodeId: target.page.id })) } }, signal)
  const dispatched = object(await agency.agentDispatch({ ...fixture.dispatch, projectBindingId: fixture.projectId }, signal))
  const attemptId = text(dispatched['attemptId'])
  const scoped = registry.getRunWorkSet(attemptId)
  const content = createContentCapabilities(registry, { spaceId, actorId, assertSpace: () => {},
    assertRead: (pageId) => { registry.assertWorkSetPage(scoped.id, pageId, 'read') },
    assertWrite: (pageId) => { registry.assertWorkSetPage(scoped.id, pageId, 'write') }, assertDestination: () => {},
    readRevision: (pageId, revisionId) => {
      const revision = registry.resolveWorkSetRevision(scoped.id, pageId, revisionId)
      if (revision === undefined) throw new Error('The delegated revision is unavailable')
      return revision
    } })
  const substitute = await registry.createPage({ spaceId, actorId, parentId: taskId, title: primary.page.title,
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Same-name replacement' })
  await registry.registerRunArtifacts(attemptId, actorId, [{ kind: 'page', pageId: substitute.page.id,
    revisionId: substitute.revision.id, version: 'wrong-page', evidence: 'A separate page with the same name' }])
  await expect(registry.submitRun(attemptId)).rejects.toThrow('another page cannot replace it')
  for (const [index, target] of targets.entries()) {
    const read = object(await content.contentRead({ refs: [{ spaceId, nodeId: target.page.id }], view: 'metadata' }, signal))
    const items = read['items']
    if (!Array.isArray(items) || items[0] === undefined) throw new Error('The target metadata is required')
    const edited = object(await content.contentEdit({ action: 'patch', spaceId, nodeId: target.page.id,
      expectedRevision: text(object(items[0])['expectedRevision']), patches: [{ operation: 'replace', blockId: 'template',
        block: { id: 'template', type: 'paragraph', text: `Actual result ${index}` } }], requestId: `write-target-${index}` }, signal))
    const revisionId = text(edited['revisionId'])
    expect(registry.getPage(target.page.id)?.headRevisionId).toBe(revisionId)
    await registry.registerRunArtifacts(attemptId, actorId, [{ kind: 'page', pageId: target.page.id,
      revisionId, version: revisionId, evidence: 'The declared destination was actually updated' }])
    if (index === 0) await expect(registry.submitRun(attemptId)).rejects.toThrow('another page cannot replace it')
  }
  expect((await registry.submitRun(attemptId)).phase).toBe('submitted')
  expect(registry.snapshot(spaceId, actorId).taskMeta.find(meta => meta.pageId === taskId)?.outputPageId).toBe(primary.page.id)
  expect(registry.grantsFor(primary.page.id)).toEqual([])
})

it('delegates only the explicitly selected revisions when one input page contains before and after evidence', async () => {
  const fixture = await boot()
  const { registry, source } = fixture
  const current = registry.getPage(source.page.id)
  if (current === undefined) throw new Error('source page missing')
  const agency = await fixture.capabilities()
  const result = object(await agency.agentDispatch({ ...fixture.dispatch, inputRefs: [
    { spaceId: fixture.spaceId, nodeId: source.page.id, revision: current.headRevisionId },
    { spaceId: fixture.spaceId, nodeId: source.page.id, revision: source.revision.id },
    { spaceId: fixture.spaceId, nodeId: source.page.id, revision: source.revision.id },
  ] }, signal))
  const run = registry.getRun(text(result['attemptId']))
  expect(run.inputPins.filter(pin => pin.pageId === source.page.id)).toEqual([
    { pageId: source.page.id, revisionId: current.headRevisionId, anchor: null },
    { pageId: source.page.id, revisionId: source.revision.id, anchor: null },
  ])
  const scope = registry.getRunWorkSet(run.id)
  expect(registry.resolveWorkSetRevision(scope.id, source.page.id)?.id).toBe(current.headRevisionId)
  expect(registry.resolveWorkSetRevision(scope.id, source.page.id, source.revision.id)?.text).toBe('Old evidence')
  const later = await registry.appendRevision(source.page.id, current.headRevisionId, { text: 'Later undelegated evidence' })
  expect(registry.resolveWorkSetRevision(scope.id, source.page.id, later.id)).toBeUndefined()
  const canceled = object(await agency.agentControl({ attemptId: run.id, action: 'cancel', expectedRevision: run.revision,
    requestId: 'cancel-multiple-inputs' }, signal))
  const retried = object(await agency.agentControl({ attemptId: run.id, action: 'retry', expectedRevision: number(canceled['revision']),
    requestId: 'retry-multiple-inputs' }, signal))
  expect(registry.getRun(text(retried['attemptId'])).inputPins.filter(pin => pin.pageId === source.page.id))
    .toEqual(run.inputPins.filter(pin => pin.pageId === source.page.id))
})

it('retains accepted producer bindings through retry from a fresh agency context', async () => {
  const fixture = await boot()
  const { registry, actorId, reviewerId, spaceId, source, agentId, taskId } = fixture
  const producer = await registry.createPage({ spaceId, actorId, kind: 'task', title: 'Accepted source producer',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await registry.saveTask(producer.page.id, 1, { objective: 'Retain independently checked source evidence',
    acceptanceCriteria: 'The original source is retained', expectedOutputs: ['Source'] })
  await registry.updatePage(producer.page.id, { assigneeAgentId: agentId })
  await registry.transitionTask(producer.page.id, 'queued', actorId)
  const original = await registry.startRun({ taskPageId: producer.page.id, actorId, ownerPrincipalId: agentId,
    readablePageIds: [producer.page.id], toolPreset: 'workspace' })
  await registry.registerRunArtifacts(original.run.id, actorId, [{ kind: 'page', pageId: source.page.id,
    revisionId: source.revision.id, version: 'accepted-source', evidence: 'Independently checked exact original source.' }])
  await registry.submitRun(original.run.id)
  await registry.acceptRun(original.run.id, reviewerId, 'Independently verified the source.')
  const relations = registry.taskRelations(taskId, actorId)
  await registry.relateTask({ taskPageId: taskId, actorId, requestId: 'bind-accepted-producer', expectedRevision: relations.revision,
    dependencies: [{ taskId: producer.page.id, requires: 'accepted' }] })
  const binding = { kind: 'task-output' as const, producerTaskId: producer.page.id, pageId: source.page.id,
    revisionId: source.revision.id, digest: createHash('sha256').update('Old evidence').digest('hex'), mediaType: 'text/plain' }
  const initial = await fixture.capabilities(actorId, { inputBindings: [binding] })
  const launched = object(await initial.agentDispatch(fixture.dispatch, signal))
  const run = registry.getRun(text(launched['attemptId']))
  expect(run.inputBindings).toEqual([binding])
  const canceled = object(await initial.agentControl({ attemptId: run.id, action: 'cancel', expectedRevision: run.revision,
    requestId: 'cancel-bound-source' }, signal))
  const fresh = await fixture.capabilities()
  const retried = object(await fresh.agentControl({ attemptId: run.id, action: 'retry', expectedRevision: number(canceled['revision']),
    requestId: 'retry-bound-source' }, signal))
  const next = registry.getRun(text(retried['attemptId']))
  expect(next.inputBindings).toEqual([binding])
  expect(JSON.parse(registry.getRunWorkSet(next.id).instruction ?? '{}')).toMatchObject({ inputBindings: [binding] })
})

it('rejects conflicting selected blocks of one input revision before dispatch', async () => {
  const fixture = await boot()
  const source = await fixture.registry.createPage({ spaceId: fixture.spaceId, actorId: fixture.actorId,
    kind: 'content', title: 'Two blocks', bodyKind: 'prose', mediaType: 'text/plain', blocks: [
      { id: 'first', type: 'paragraph', text: 'First evidence' }, { id: 'second', type: 'paragraph', text: 'Second evidence' },
    ] })
  const agency = await fixture.capabilities()
  await expect(agency.agentDispatch({ ...fixture.dispatch, inputRefs: ['first', 'second'].map(blockId => ({
    spaceId: fixture.spaceId, nodeId: source.page.id, revision: source.revision.id, blockId,
  })) }, signal)).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(fixture.launches).toEqual([])
})

it('verifies exact dispatch evidence through the unified resolver before creating an attempt', async () => {
  const fixture = await boot()
  const selected: object[] = []
  const agency = await fixture.capabilities(fixture.actorId, { verifyDataEvidence: async (reference) => { selected.push(reference) } })
  await agency.agentDispatch(fixture.dispatch, signal)
  expect(selected).toEqual([{ target: { sourceKind: 'space', scopeId: fixture.spaceId, objectId: fixture.source.page.id },
    selection: { mode: 'pinned', versionId: fixture.source.revision.id } }])
  expect(fixture.launches).toHaveLength(1)
  const deniedFixture = await boot()
  const denied = await deniedFixture.capabilities(deniedFixture.actorId, { verifyDataEvidence: async () => {
    throw new SpaceStateError('page/forbidden', 'the fixed Data Tree evidence is no longer authorized')
  } })
  await expect(denied.agentDispatch(deniedFixture.dispatch, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(deniedFixture.launches).toEqual([])
  expect(deniedFixture.registry.snapshot(deniedFixture.spaceId, deniedFixture.actorId).runs).toEqual([])
})


it('observes the selected acceptance version separately from historical execution candidates and current applicability', async () => {
  const fixture = await boot(false)
  const { registry, actorId, taskId } = fixture
  const agency = await fixture.capabilities()
  const launched = object(await agency.agentDispatch({ ...fixture.dispatch, projectBindingId: fixture.projectId }, signal))
  const runId = text(launched['attemptId'])
  const output = await registry.createPage({ spaceId: fixture.spaceId, actorId, title: 'Verified output',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Original independently verified result.' })
  await registry.registerRunArtifacts(runId, actorId, [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'original', evidence: 'Original calculation checked.' }])
  await registry.submitRun(runId)
  const pins = registry.getRun(runId).inputPins.map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId }))
  const first = await registry.acceptRun(runId, fixture.reviewerId, 'Checked original calculation.', null, { reviewInputPins: pins })
  const original = registry.getRun(runId)
  const changed = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Revised independently verified result.' })
  const meta = registry.snapshot(fixture.spaceId, actorId).taskMeta.find(item => item.pageId === taskId)!
  await registry.saveTask(taskId, meta.revision, { acceptanceRuleId: 'review:current-output' })
  const artifacts = original.artifacts.map(item => ({ ...item, revisionId: changed.id, version: changed.id,
    digest: createHash('sha256').update(changed.text!).digest('hex') }))
  const candidate = await registry.selectTaskEvidenceCandidate(runId, actorId, {
    expectedCandidateId: registry.getTaskEvidenceCandidate(taskId, actorId)?.id ?? null, artifacts, inputPins: pins })
  const selected = await registry.revalidateRunAcceptance(runId, fixture.reviewerId, 'Checked revised calculation.', 'review:current-output',
    { expectedRevision: original.revision, expectedAcceptanceDecisionId: first.id, artifacts,
      reviewInputPins: pins, candidateId: candidate.id })
  const result = object(await agency.agentObserve({ attemptId: runId, view: 'results' }, signal))
  // This embedding has no independent-review provider to validate a rule's current evidence.
  expect(result['items']).toMatchObject([{ acceptance: { id: selected.id, previousAcceptanceId: first.id,
    artifacts: [{ revisionId: changed.id }], artifactCount: 1 }, artifacts: [{ revisionId: output.revision.id }],
  taskAcceptance: { selectedRunId: runId, selectedCandidateId: candidate.id, workingCopy: { changed: true },
    historical: { accepted: true, decisionId: selected.id }, current: { current: false, reason: 'recheck_required' } } }])
  const latest = await registry.appendRevision(output.page.id, changed.id, { text: 'A later candidate still requires independent verification.' })
  const drifted = object(await agency.agentObserve({ attemptId: runId, view: 'summary' }, signal))
  expect(drifted['items']).toMatchObject([{ acceptance: { artifacts: [{ revisionId: changed.id }] },
    taskAcceptance: { selectedCandidateId: candidate.id, historical: { accepted: true },
      current: { current: false, reason: 'recheck_required' }, workingCopy: { changed: true, outputPageIds: [output.page.id] } } }])
  expect(registry.getRun(runId)).toEqual(original)
  const displayed = object((drifted['items'] as JsonValue[])[0]!)
  const normalized = JSON.stringify(displayed['taskAcceptance'], null, 2).replaceAll(runId, 'run')
    .replaceAll(candidate.id, 'candidate').replaceAll(selected.id, 'acceptance').replaceAll(selected.acceptedAt, '<accepted-at>')
    .replaceAll(fixture.reviewerId, 'reviewer').replaceAll(output.page.id, 'output').replaceAll(fixture.source.page.id, 'source')
  await expect(`${normalized}\n`).toMatchFileSnapshot('./expected/agency-evidence-versions.expected.json')
  const bounded = vi.spyOn(registry, 'getAcceptanceDecision').mockReturnValue({ ...selected,
    artifacts: Array.from({ length: 101 }, () => artifacts[0]!), reviewedInputs: Array.from({ length: 101 }, () => pins[0]!) })
  try {
    const observation = object(await agency.agentObserve({ attemptId: runId, view: 'results' }, signal))
    const row = object((observation['items'] as JsonValue[])[0]!)
    const receipt = object(row['acceptance']!)
    expect(receipt['artifacts']).toHaveLength(100)
    expect(receipt['reviewedInputs']).toHaveLength(100)
    expect(receipt['artifactCount']).toBe(101)
    expect(receipt['inputCount']).toBe(101)
    const restricted = await fixture.capabilities(actorId, { assertRead: (pageId, revisionId) => {
      if (pageId === output.page.id) throw new SpaceStateError('page/forbidden', 'Output access revoked')
      registry.assertPageAction(pageId, actorId, 'read', revisionId)
    } })
    const filtered = object(await restricted.agentObserve({ attemptId: runId, view: 'results' }, signal))
    expect(filtered['items']).toMatchObject([{ artifacts: [], acceptance: { artifacts: [] } }])
  } finally { bounded.mockRestore() }
  expect(latest.id).not.toBe(changed.id)
})
