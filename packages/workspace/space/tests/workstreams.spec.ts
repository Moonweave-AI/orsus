import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'
import { ProjectObjectiveId, ProjectTeamId, projectRecord, structuredPlan, taskRelationsRecord } from '../src/workstreams.ts'
import type { ProjectFields } from '../src/workstreams.ts'
import { acceptanceRecord, runRecord, taskMetaRecord, workSetRecord } from '../src/spec.ts'
import { teamTaskPage, teamTasks } from '../src/teams.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

async function boot(pool = new MemoryMediaPool()) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return { ctx, registry: ctx.spaceRegistry, pool }
}

async function task(registry: SpaceRegistry, spaceId: string, title = 'Task') {
  return (await registry.createPage({ spaceId, title, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', actorId: 'owner' })).page.id
}

it('files captures in one reserved project across concurrent members, request retries, and restarts', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Capture')
  const alex = await registry.inviteMember(space.id, null, 'Alex', 'member', 'alex-secret')
  const sam = await registry.inviteMember(space.id, null, 'Sam', 'member', 'sam-secret')
  const guest = await registry.inviteMember(space.id, null, 'Guest', 'guest', 'guest-secret')
  const first = { spaceId: space.id, actorId: alex.principalId, requestId: 'alex-1', title: 'First task', inboxProjectTitle: 'Inbox' }
  await expect(registry.captureTask({ ...first, actorId: guest.principalId })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.listProjects(space.id, 'owner')).toEqual([])
  const second = { ...first, actorId: sam.principalId, requestId: 'sam-1', title: 'Second task' }
  const [one, two] = await Promise.all([registry.captureTask(first), registry.captureTask(second)])
  expect(one.projectId).toBe(two.projectId)
  expect(one.id).not.toBe(two.id)
  expect(registry.getPage(one.id)).toMatchObject({ status: 'queued', assigneeAgentId: null, createdBy: alex.principalId })
  expect(registry.taskRelations(one.id, alex.principalId)).toMatchObject({ primaryProjectId: one.projectId, projectIds: [one.projectId] })
  expect(registry.listProjects(space.id, 'owner')).toMatchObject([{ projectId: one.projectId, purpose: 'inbox' }])
  const project = registry.projectOverview(one.projectId, 'owner')
  await registry.applyProject({ spaceId: space.id, action: 'update', actorId: 'owner', requestId: 'rename',
    projectId: one.projectId, expectedRevision: project.revision, project: { title: 'Captured Work' } })
  await ctx.fiber.dispose()
  const restored = (await boot(pool)).registry
  await expect(restored.captureTask(first)).resolves.toEqual(one)
  await expect(restored.captureTask({ ...first, title: 'Different task' })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(restored.projectOverview(one.projectId, 'owner')).toMatchObject({
    title: 'Captured Work', taskIds: expect.arrayContaining([one.id, two.id]) as object,
  })
})

it('returns one task for concurrent and repeated captures with the same request id', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Capture retry')
  const request = { spaceId: space.id, actorId: 'owner', requestId: 'retry-1', title: 'Only once', inboxProjectTitle: 'Inbox' }
  const results = await Promise.all([registry.captureTask(request), registry.captureTask(request), registry.captureTask(request)])
  const again = await registry.captureTask(request)
  expect(new Set([...results, again].map(item => item.id)).size).toBe(1)
  const tasks = registry.snapshot(space.id, 'owner').pages.filter(page => page.kind === 'task' && page.title === 'Only once')
  expect(tasks).toHaveLength(1)
})

it('retains distinct versions and anchors of one read-only input across restoration without exposing unpinned revisions', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Version comparison')
  const taskId = await task(registry, space.id)
  const original = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Before', actorId: 'owner' })
  const candidate = await registry.appendRevision(original.page.id, original.revision.id, { text: 'After' })
  const unselected = await registry.appendRevision(original.page.id, candidate.id, { text: 'Not selected' })
  await registry.transitionTask(taskId, 'queued', 'owner')
  const started = await registry.startRun({ taskPageId: taskId, ownerPrincipalId: 'worker',
    readablePageIds: [original.page.id, original.page.id], toolPreset: 'read', inputRevisionIds: [
      { pageId: original.page.id, revisionId: original.revision.id }, { pageId: original.page.id, revisionId: candidate.id },
      { pageId: original.page.id, revisionId: original.revision.id },
    ], pinRanges: [
      { pageId: original.page.id, expectedRevisionId: candidate.id, start: 2, end: 4, unit: 'block', blockId: 'after' },
      { pageId: original.page.id, expectedRevisionId: original.revision.id, start: 0, end: 1, unit: 'block', blockId: 'before' },
    ] })
  expect(started.run.inputPins).toEqual([
    { pageId: original.page.id, revisionId: original.revision.id, anchor: { start: 0, end: 1, unit: 'block', blockId: 'before' } },
    { pageId: original.page.id, revisionId: candidate.id, anchor: { start: 2, end: 4, unit: 'block', blockId: 'after' } },
  ])
  expect(started.workSet.readablePageIds).toEqual([original.page.id])
  await ctx.fiber.dispose()
  const restored = (await boot(pool)).registry
  const work = restored.getRunWorkSet(started.run.id)
  expect(restored.getRun(started.run.id).inputPins).toEqual(started.run.inputPins)
  expect(restored.resolveWorkSetRevision(work.id, original.page.id)?.id).toBe(original.revision.id)
  expect(restored.resolveWorkSetRevision(work.id, original.page.id, candidate.id)?.id).toBe(candidate.id)
  expect(restored.resolveWorkSetRevision(work.id, original.page.id, unselected.id)).toBeUndefined()
  expect(() => { restored.assertWorkSetPage(work.id, original.page.id, 'write') }).toThrow('scope')
})

it('rejects additional input revisions outside current grants or their delegated pages', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Pinned source permission')
  const human = await registry.inviteMember(space.id, null, 'Authorizer', 'member', 'secret')
  const taskId = (await registry.createPage({ spaceId: space.id, title: 'Review', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', actorId: human.principalId })).page.id
  const original = await registry.createPage({ spaceId: space.id, title: 'Private source', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Shared version', actorId: 'owner' })
  await registry.setAudience(original.page.id, 'private', 'owner')
  const successor = await registry.appendRevision(original.page.id, original.revision.id, { text: 'Private successor' })
  const request = { pageId: original.page.id, actorId: 'owner', granteePrincipalId: human.principalId,
    actions: ['read'] as const, pinRevisionId: original.revision.id, expiresAt: null, previewId: null }
  const previewId = await registry.share(request)
  await registry.share({ ...request, previewId })
  await registry.transitionTask(taskId, 'queued', human.principalId)
  const input = { taskPageId: taskId, ownerPrincipalId: 'worker', actorId: human.principalId, toolPreset: 'read',
    readablePageIds: [original.page.id], inputRevisionIds: [
      { pageId: original.page.id, revisionId: original.revision.id }, { pageId: original.page.id, revisionId: successor.id },
    ] }
  await expect(registry.startRun(input)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.startRun({ ...input, readablePageIds: [] })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.startRun({ ...input, inputRevisionIds: [{ pageId: original.page.id, revisionId: original.revision.id }],
    pinRanges: [{ pageId: original.page.id, start: 0, end: 1, unit: 'char', expectedRevisionId: successor.id }] }))
    .rejects.toMatchObject({ name: 'SpaceRevisionConflictError', expected: successor.id, actual: original.revision.id })
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === taskId && run.endedAt === null)).toEqual([])
})

it('requires candidates on declared output pages and rejects acceptance after a destination is changed outside the attempt', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Exact output identity')
  const taskId = await task(registry, space.id)
  const target = await registry.createPage({ spaceId: space.id, title: 'Final report', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Original destination' })
  const substitute = await registry.createPage({ spaceId: space.id, title: target.page.title, kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Same name at a different identity' })
  await registry.saveTask(taskId, 1, { outputPageId: target.page.id })
  await registry.transitionTask(taskId, 'queued', 'owner')
  const started = await registry.startRun({ taskPageId: taskId, ownerPrincipalId: 'worker', readablePageIds: [], toolPreset: 'write' })
  await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: substitute.page.id,
    revisionId: substitute.revision.id, version: 'wrong-page', evidence: 'Different page identity' }])
  await expect(registry.submitRun(started.run.id)).rejects.toThrow('another page cannot replace it')
  expect(registry.getRun(started.run.id).phase).toBe('running')
  await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: target.page.id,
    revisionId: target.revision.id, version: 'actual-target', evidence: 'The declared target is retained' }])
  await registry.submitRun(started.run.id)
  const agreement = registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)
  if (agreement === undefined) throw new Error('The task agreement is required')
  const redirected = await registry.createPage({ spaceId: space.id, title: target.page.title, kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'A destination outside the original attempt' })
  await registry.saveTask(taskId, agreement.revision, { outputPageId: redirected.page.id })
  await expect(registry.acceptRun(started.run.id, 'owner', 'Cannot accept redirected work')).rejects.toThrow('outside the authorized attempt')
  expect(registry.snapshot(space.id).acceptances).toEqual([])
})

it('preserves submission and acceptance of legacy unowned work sets when no output destinations are declared', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Legacy no-target submission')
  const taskId = await task(registry, space.id)
  await registry.transitionTask(taskId, 'queued', 'owner')
  const started = await registry.startRun({ taskPageId: taskId, ownerPrincipalId: 'worker', readablePageIds: [], toolPreset: 'write' })
  await ctx.fiber.dispose()
  const table = pool.media.get('space')?.tables.get('work_sets')
  if (table === undefined) throw new Error('The retained work-set table is required')
  const legacy = workSetRecord.parse(table.get(started.workSet.id))
  table.set(started.workSet.id, { ...legacy, authorizedBy: null })
  const restored = (await boot(pool)).registry
  expect((await restored.submitRun(started.run.id)).phase).toBe('submitted')
  await restored.acceptRun(started.run.id, 'owner', 'Independent legacy completion')
  expect(restored.getPage(taskId)?.status).toBe('done')
})

function plan(goal = 'Verified result') {
  return structuredPlan.parse({ goal, phases: [{ id: 'prepare', title: 'Prepare', acceptance: ['Inputs checked'] },
    { id: 'verify', title: 'Verify', dependsOn: ['prepare'], acceptance: ['Evidence attached'] }],
  milestones: [{ id: 'result', title: 'Result accepted', phaseId: 'verify', acceptance: ['Evidence reviewed'] }] })
}

describe('logical project and formal plan ledger', () => {
  it('restores actor-owned plan receipts without exposing other actors or bypassing revoked access', async () => {
    const { ctx, registry, pool } = await boot()
    const space = await registry.createSpace('Receipt recovery')
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
      action: 'create', project: { title: 'Project' } })
    await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'owner-plan',
      expectedRevision: 0, action: 'create_draft', plan: plan() })
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Planner', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    await registry.grant(project.projectId, agent.id, 'edit')
    await registry.applyPlan({ ownerPageId: project.projectId, actorId: agent.id, requestId: 'agent-plan',
      expectedRevision: 1, action: 'revise_draft', plan: plan('Changed goal') })
    expect(registry.structuredPlan(project.projectId, agent.id)).not.toHaveProperty('requests')
    expect(registry.structuredPlanRequestReceipt(project.projectId, agent.id, 'owner-plan')).toBeUndefined()
    expect(registry.structuredPlanRequestReceipt(project.projectId, 'owner', 'agent-plan')).toBeUndefined()
    expect(registry.structuredPlanRequestReceipt(project.projectId, 'owner', 'absent')).toBeUndefined()
    await ctx.fiber.dispose()
    const restored = (await boot(pool)).registry
    const receipt = restored.structuredPlanRequestReceipt(project.projectId, agent.id, 'agent-plan')
    expect(receipt).toMatchObject({ requestId: 'agent-plan', actorId: agent.id, revision: 2 })
    expect(receipt?.digest).toMatch(/^[a-f0-9]{64}$/u)
    if (receipt === undefined) throw new Error('The committed plan receipt is required')
    Object.assign(receipt, { revision: 99 })
    expect(restored.structuredPlanRequestReceipt(project.projectId, agent.id, 'agent-plan')?.revision).toBe(2)
    await restored.revoke(project.projectId, agent.id)
    expect(() => restored.structuredPlanRequestReceipt(project.projectId, agent.id, 'agent-plan'))
      .toThrow(expect.objectContaining({ code: 'page/forbidden' }))
  })

  it.each(['project', 'task'] as const)('retains unchanged %s draft versions and durable retry identities', async (level) => {
    const { ctx, registry, pool } = await boot()
    const space = await registry.createSpace('Planning')
    const ownerPageId = level === 'task' ? await task(registry, space.id)
      : (await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project', action: 'create',
        project: { title: 'Project' } })).projectId
    const base = { ownerPageId, actorId: 'owner', plan: plan() }
    const draft = await registry.applyPlan({ ...base, requestId: 'first', expectedRevision: 0, action: 'create_draft' })
    const changed = vi.fn()
    ctx.on('space/changed', changed)
    const revise = { ...base, requestId: 'unchanged', expectedRevision: draft.revision, action: 'revise_draft' as const }
    expect(await registry.applyPlan(revise)).toEqual(draft)
    expect(await registry.applyPlan({ ...base, requestId: 'same-draft', expectedRevision: draft.revision,
      action: 'create_draft' })).toEqual(draft)
    expect(changed).not.toHaveBeenCalled()
    await expect(registry.applyPlan({ ...base, requestId: 'stale', expectedRevision: 0, action: 'revise_draft' }))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
    await expect(registry.applyPlan({ ...base, plan: plan('Different'), requestId: 'different-draft',
      expectedRevision: draft.revision, action: 'create_draft' })).rejects.toMatchObject({ code: 'page/revision-conflict' })
    const next = await registry.applyPlan({ ...revise, requestId: 'changed', plan: plan('Changed') })
    expect(next).toMatchObject({ revision: 2, draftVersion: 2 })
    expect(next.versions).toHaveLength(2)
    await ctx.fiber.dispose()
    const restored = (await boot(pool)).registry
    expect(await restored.applyPlan(revise)).toEqual(next)
    await expect(restored.applyPlan({ ...revise, plan: plan('Different arguments') }))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
  })

  it('retains active versions, activation facts and acceptances when the submitted plan is unchanged', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Planning')
    const ownerPageId = (await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
      action: 'create', project: { title: 'Project' } })).projectId
    const base = { ownerPageId, actorId: 'owner' }
    await registry.applyPlan({ ...base, requestId: 'draft', expectedRevision: 0, action: 'create_draft', plan: plan() })
    await registry.applyPlan({ ...base, requestId: 'activate', expectedRevision: 1, action: 'activate' })
    const accepted = await registry.applyPlan({ ...base, requestId: 'accept', expectedRevision: 2,
      action: 'accept_milestone', milestoneId: 'result', basis: 'Reviewed evidence' })
    const unchanged = { ...base, expectedRevision: accepted.revision }
    expect(await registry.applyPlan({ ...unchanged, requestId: 'unchanged', action: 'create_draft', plan: plan() })).toEqual(accepted)
    expect(await registry.applyPlan({ ...unchanged, requestId: 'reactivate', action: 'activate' })).toEqual(accepted)
    expect(registry.projectOverview(ownerPageId, 'owner').progress.ratio).toBe(1)
    const next = await registry.applyPlan({ ...unchanged, requestId: 'changed', action: 'create_draft', plan: plan('Next goal') })
    expect(next).toMatchObject({ revision: 4, activeVersion: 1, draftVersion: 2,
      activations: accepted.activations, milestoneAcceptances: accepted.milestoneAcceptances })
    expect(next.versions.map(version => version.status)).toEqual(['active', 'draft'])
    const activated = await registry.applyPlan({ ...base, requestId: 'activate-next', expectedRevision: next.revision, action: 'activate' })
    expect(activated).toMatchObject({ revision: 5, activeVersion: 2, draftVersion: null })
    expect(activated.activations).toHaveLength(2)
    expect(registry.projectOverview(ownerPageId, 'owner').progress.ratio).toBe(0)
  })

  it('ignores prerequisite and task mapping order while retaining ordered plan content changes', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Planning')
    const ownerPageId = (await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
      action: 'create', project: { title: 'Project' } })).projectId
    const tasks = await Promise.all(['First', 'Second'].map(title => task(registry, space.id, title)))
    for (const taskPageId of tasks) await registry.relateTask({ taskPageId, actorId: 'owner', requestId: `link-${taskPageId}`,
      expectedRevision: 0, projectIds: [ownerPageId] })
    const contents = structuredPlan.parse({ goal: 'Deliver', phases: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' },
      { id: 'c', title: 'C', dependsOn: ['a', 'b'], taskIds: tasks }],
    milestones: [{ id: 'done', title: 'Done', phaseId: 'c', taskIds: tasks }],
    taskBlueprints: [{ id: 'draft', title: 'Draft', objective: 'Retain evidence', acceptance: ['Review evidence'] }] })
    const base = { ownerPageId, actorId: 'owner' }
    const draft = await registry.applyPlan({ ...base, requestId: 'draft', expectedRevision: 0, action: 'create_draft', plan: contents })
    const reordered = { ...contents, phases: contents.phases.map(phase => ({ ...phase,
      dependsOn: [...phase.dependsOn].reverse(), taskIds: [...phase.taskIds].reverse() })),
    milestones: contents.milestones.map(milestone => ({ ...milestone, taskIds: [...milestone.taskIds].reverse() })) }
    const unchanged = { ...base, requestId: 'unordered', expectedRevision: draft.revision, action: 'revise_draft' as const, plan: reordered }
    expect(await registry.applyPlan(unchanged)).toEqual(draft)
    await expect(registry.applyPlan({ ...unchanged, plan: contents })).rejects.toMatchObject({ code: 'page/revision-conflict' })
    const ordered = await registry.applyPlan({ ...unchanged, requestId: 'phase-order', plan: { ...contents, phases: [...contents.phases].reverse() } })
    expect(ordered).toMatchObject({ revision: 2, draftVersion: 2 })
    const blueprint = await registry.applyPlan({ ...unchanged, requestId: 'blueprint', expectedRevision: ordered.revision,
      plan: { ...contents, phases: [...contents.phases].reverse(), taskBlueprints: [...contents.taskBlueprints,
        { id: 'review', title: 'Review', objective: 'Independently check', acceptance: [] }] } })
    expect(blueprint).toMatchObject({ revision: 3, draftVersion: 3 })
    expect(blueprint.versions).toHaveLength(3)
  })

  it('derives current human and AI participation from task assignments, collaborators and runs without creating bindings', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Participation')
    const human = await registry.inviteMember(space.id, null, 'Researcher', 'member', 'secret')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Worker', duty: '', instructions: '', modelId: 'provider/model',
      toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const other = await registry.upsertAgent({ spaceId: space.id, name: 'Collaborator', duty: '', instructions: '', modelId: 'provider/model',
      toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project', action: 'create',
      project: { title: 'Research', leadPersonId: human.principalId, memberPersonIds: [human.principalId] } })
    const taskId = await task(registry, space.id)
    await registry.relateTask({ taskPageId: taskId, actorId: 'owner', requestId: 'link', expectedRevision: 0, projectIds: [project.projectId] })
    await registry.updatePage(taskId, { assigneeAgentId: agent.id })
    await registry.saveTask(taskId, 1, { collaboratorIds: [human.principalId, other.id] })
    await registry.transitionTask(taskId, 'queued', 'owner')
    const run = (await registry.startRun({ taskPageId: taskId, ownerPrincipalId: agent.id, readablePageIds: [], toolPreset: 'write' })).run
    await registry.submitRun(run.id)
    const view = registry.projectOverview(project.projectId, 'owner')
    expect(view).toMatchObject({ agentBindings: [], attentionTaskIds: [taskId],
      taskCounts: { total: 1, needsAttention: 1, inProgress: 0, completed: 0 },
      participantCounts: { total: 3, human: 1, ai: 2 } })
    expect(view.participants).toEqual(expect.arrayContaining([
      { principalId: human.principalId, kind: 'human', roles: ['lead', 'member', 'collaborator'], taskIds: [taskId], projectRole: null },
      { principalId: agent.id, kind: 'ai', roles: ['assignee', 'executor'], taskIds: [taskId], projectRole: null },
    ]))
    const hiddenTask = registry.projectOverview(project.projectId, 'owner', id => id !== taskId)
    expect(hiddenTask).toMatchObject({ attentionTaskIds: [], taskCounts: { total: 0 }, participantCounts: { total: 1, human: 1, ai: 0 } })
    const hiddenAgent = registry.projectOverview(project.projectId, 'owner', id => id !== agent.pageId)
    expect(hiddenAgent.participants.some(person => person.principalId === agent.id)).toBe(false)
    await registry.setAgentStatus(other.id, 'paused')
    expect(registry.projectOverview(project.projectId, 'owner').participantCounts.total).toBe(3)
    await registry.setAgentStatus(other.id, 'archived')
    expect(registry.projectOverview(project.projectId, 'owner').participantCounts.total).toBe(2)
    await registry.setAgentStatus(other.id, 'active')
    await registry.removeMember(space.id, 'owner', agent.id)
    await registry.removeMember(space.id, 'owner', human.principalId)
    expect(registry.projectOverview(project.projectId, 'owner')).toMatchObject({ participantCounts: { total: 1, human: 0, ai: 1 } })
    expect(registry.projectOverview(project.projectId, 'owner').memberPersonIds).toEqual([human.principalId])
  })

  it('does not infer current participants or task status from access to an older pinned task revision', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Pinned access')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Viewer', duty: '', instructions: '', modelId: 'provider/model',
      toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project', action: 'create',
      project: { title: 'Research' } })
    const created = await registry.createPage({ spaceId: space.id, title: 'Assigned task', kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', assigneeAgentId: agent.id, text: 'Earlier instructions' })
    await registry.relateTask({ taskPageId: created.page.id, actorId: 'owner', requestId: 'link', expectedRevision: 0,
      projectIds: [project.projectId] })
    await registry.grant(project.projectId, agent.id, 'view')
    const request = { pageId: created.page.id, actorId: 'owner', granteePrincipalId: agent.id, actions: ['read'] as const,
      expiresAt: null, pinRevisionId: created.revision.id, previewId: null }
    const previewId = await registry.share(request)
    await registry.share({ ...request, previewId })
    expect(registry.projectOverview(project.projectId, agent.id).taskCounts.total).toBe(1)
    await registry.appendRevision(created.page.id, created.revision.id, { text: 'Current private instructions' })
    const snapshot = registry.snapshot(space.id, agent.id)
    expect(snapshot.pages.find(page => page.id === created.page.id)?.headRevisionId).toBe(created.revision.id)
    expect(registry.projectOverview(project.projectId, agent.id)).toMatchObject({ taskIds: [], taskCounts: { total: 0 },
      participantCounts: { total: 0, human: 0, ai: 0 }, participants: [] })
  })

  it('validates explicit plan task associations and derives stages from current accepted evidence', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Stages')
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project', action: 'create',
      project: { title: 'Research' } })
    const taskId = await task(registry, space.id)
    const output = await registry.createPage({ spaceId: space.id, title: 'Evidence', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', text: 'Checked evidence' })
    const mappedPlan = structuredPlan.parse({ goal: 'Verified', phases: [{ id: 'research', title: 'Research', taskIds: [taskId] }],
      milestones: [{ id: 'verified', title: 'Verified', phaseId: 'research' }] })
    const draft = { ownerPageId: project.projectId, actorId: 'owner', requestId: 'draft', expectedRevision: 0,
      action: 'create_draft' as const, plan: mappedPlan }
    await expect(registry.applyPlan(draft)).rejects.toMatchObject({ code: 'page/forbidden' })
    await registry.relateTask({ taskPageId: taskId, actorId: 'owner', requestId: 'link', expectedRevision: 0, projectIds: [project.projectId] })
    await registry.applyPlan(draft)
    await registry.relateTask({ taskPageId: taskId, actorId: 'owner', requestId: 'unlink', expectedRevision: 1, projectIds: [] })
    await expect(registry.applyPlan({ ...draft, requestId: 'activate', expectedRevision: 1, action: 'activate' }))
      .rejects.toMatchObject({ code: 'page/forbidden' })
    await registry.relateTask({ taskPageId: taskId, actorId: 'owner', requestId: 'relink', expectedRevision: 2, projectIds: [project.projectId] })
    await registry.applyPlan({ ...draft, requestId: 'activate', expectedRevision: 1, action: 'activate' })
    expect(registry.projectOverview(project.projectId, 'owner').phases[0]?.state).toBe('not_started')
    for (const status of ['queued', 'running', 'review', 'done'] as const) await registry.transitionTask(taskId, status, 'owner')
    expect(registry.projectOverview(project.projectId, 'owner')).toMatchObject({ attentionTaskIds: [taskId],
      taskCounts: { completed: 0, needsAttention: 1 },
      phases: [{ state: 'needs_attention' }] })
    await registry.reopenTask(taskId, 'Require actual candidate acceptance')
    const agreement = registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)
    if (agreement === undefined) throw new Error('the reopened task agreement is unavailable')
    await registry.saveTask(taskId, agreement.revision, { outputPageId: output.page.id })
    const run = (await registry.startRun({ taskPageId: taskId, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' })).run
    await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
      revisionId: output.revision.id, version: 'v1', evidence: 'Candidate retained' }])
    await registry.submitRun(run.id)
    expect(registry.projectOverview(project.projectId, 'owner').phases[0]?.state).toBe('needs_attention')
    await registry.acceptRun(run.id, 'owner', 'Independently checked')
    expect(registry.projectOverview(project.projectId, 'owner')).toMatchObject({ phases: [{ state: 'completed' }],
      milestones: [{ state: 'awaiting_acceptance', taskIds: [taskId], acceptedAt: null }], attentionTaskIds: [] })
    await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'accept-milestone', expectedRevision: 2,
      action: 'accept_milestone', milestoneId: 'verified', basis: 'All mapped work checked' })
    expect(registry.projectOverview(project.projectId, 'owner').progress.accepted).toBe(1)
    await registry.trashPage(output.page.id)
    expect(registry.projectOverview(project.projectId, 'owner')).toMatchObject({ phases: [{ state: 'needs_attention' }],
      milestones: [{ state: 'needs_attention' }], progress: { accepted: 0 } })
    await registry.untrashPage(output.page.id)
    expect(registry.projectOverview(project.projectId, 'owner').progress.accepted).toBe(1)
    const working = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Changed after acceptance' })
    expect(registry.projectOverview(project.projectId, 'owner')).toMatchObject({ phases: [{ state: 'completed' }],
      milestones: [{ state: 'accepted' }], progress: { accepted: 1 } })
    const selected = registry.getTaskEvidenceCandidate(taskId, 'owner')
    if (selected === undefined) throw new Error('The accepted candidate is required')
    await registry.selectTaskEvidenceCandidate(run.id, 'owner', { expectedCandidateId: selected.id,
      artifacts: selected.artifacts.map(artifact => ({ ...artifact, revisionId: working.id, version: working.id,
        digest: working.digest ?? createHash('sha256').update(working.text ?? '').digest('hex'), mediaType: working.mediaType })) })
    expect(registry.projectOverview(project.projectId, 'owner')).toMatchObject({ phases: [{ state: 'needs_attention' }],
      milestones: [{ state: 'needs_attention' }], progress: { accepted: 0 } })
    expect(typeof registry.projectOverview(project.projectId, 'owner').milestones[0]?.acceptedAt).toBe('string')
    await registry.reopenTask(taskId, 'Check updated evidence')
    expect(registry.projectOverview(project.projectId, 'owner').milestones[0]?.state).toBe('needs_attention')
  })

  it('creates a project without a mount, commits renames with metadata, and replays requests after reopen', async () => {
    const { ctx, registry, pool } = await boot()
    const space = await registry.createSpace('Research')
    const create = { spaceId: space.id, actorId: 'owner', requestId: 'project-create', action: 'create' as const,
      project: { title: 'Memory benchmark', description: 'Reproduce the baseline' } }
    const project = await registry.applyProject(create)
    expect(project).toMatchObject({ projectId: project.pageId, revision: 1, title: 'Memory benchmark', resourceRefs: [], taskIds: [] })
    expect(registry.getPage(project.projectId)).toMatchObject({ kind: 'organization', organizationRole: 'project' })
    expect(registry.snapshot(space.id).mounts).toEqual([])
    expect((await registry.applyProject(create)).projectId).toBe(project.projectId)
    await expect(registry.applyProject({ ...create, project: { title: 'Different' } })).rejects.toMatchObject({ code: 'page/revision-conflict' })
    const update = { spaceId: space.id, actorId: 'owner', requestId: 'project-update', action: 'update' as const,
      projectId: project.projectId, expectedRevision: 1, project: { title: 'Verified benchmark', health: 'at_risk' as const } }
    const renamed = await registry.applyProject(update)
    expect(renamed).toMatchObject({ title: 'Verified benchmark', health: 'at_risk', revision: 2 })
    expect(registry.getPage(project.projectId)?.title).toBe('Verified benchmark')
    await ctx.fiber.dispose()
    const reopened = (await boot(pool)).registry
    expect(await reopened.applyProject(create)).toMatchObject({ projectId: project.projectId, revision: 2 })
    expect(await reopened.applyProject(update)).toMatchObject({ revision: 2, health: 'at_risk' })
    expect(reopened.snapshot(space.id).projects).toHaveLength(1)
  })

  it('rejects concurrent stale changes and leaves both title and metadata unchanged after failed durability', async () => {
    const { ctx, registry, pool } = await boot()
    const space = await registry.createSpace('Research')
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'create',
      action: 'create', project: { title: 'Initial' } })
    const mutate = (requestId: string, title: string) => registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId,
      action: 'update', projectId: project.projectId, expectedRevision: 1, project: { title } })
    const outcomes = await Promise.allSettled([mutate('one', 'First'), mutate('two', 'Second')])
    expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter(item => item.status === 'rejected')).toHaveLength(1)
    const before = registry.projectOverview(project.projectId, 'owner')
    // Disposal drains background indexing; the reopened ledger has no pending writer consuming the injected failure.
    await ctx.fiber.dispose()
    const reopened = (await boot(pool)).registry
    pool.failNextWrites = 1
    const failed = { spaceId: space.id, actorId: 'owner', requestId: 'retry-failed', action: 'update' as const,
      projectId: project.projectId, expectedRevision: 2, project: { title: 'Durable', description: 'New' } }
    await expect(reopened.applyProject(failed)).rejects.toThrow('injected write failure')
    expect(reopened.projectOverview(project.projectId, 'owner')).toEqual(before)
    expect(await reopened.applyProject(failed)).toMatchObject({ title: 'Durable', description: 'New', revision: 3 })
  })

  it('advances the project revision when the ordinary page editor renames its page', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Research')
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'create',
      action: 'create', project: { title: 'Initial' } })
    await registry.updatePage(project.projectId, { title: 'Page editor title' }, undefined, 'Initial')
    expect(registry.projectOverview(project.projectId, 'owner')).toMatchObject({ revision: 2, title: 'Page editor title' })
    await expect(registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'stale', action: 'update',
      projectId: project.projectId, expectedRevision: 1, project: { title: 'Stale title' } }))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
  })

  it('validates project roles and derives participants from current member and agent access after reopen', async () => {
    const { ctx, registry, pool } = await boot()
    const space = await registry.createSpace('Research')
    const other = await registry.createSpace('Other Space')
    const editor = await registry.inviteMember(space.id, null, 'Editor', 'member', 'fixture-password')
    const human = await registry.inviteMember(space.id, null, 'Researcher', 'member', 'fixture-password')
    const removed = await registry.inviteMember(space.id, null, 'Departed researcher', 'member', 'fixture-password')
    const external = await registry.inviteMember(other.id, null, 'External viewer', 'member', 'fixture-password')
    await registry.bindAccount(human.principalId, 'Researcher', 'researcher-account')
    await registry.removeMember(space.id, 'owner', removed.principalId)
    await registry.setMember(other.id, editor.principalId, 'member')
    const agent = (spaceId: string, name: string) => registry.upsertAgent({ spaceId, name, duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const local = await agent(space.id, 'Local analyst')
    const archived = await agent(space.id, 'Archived analyst')
    const foreign = await agent(other.id, 'Foreign analyst')
    const deleted = await agent(space.id, 'Removed analyst')
    await registry.setAgentStatus(archived.id, 'archived')
    await registry.deletePage(deleted.pageId)
    await registry.setAudience(local.pageId, 'private', 'owner')
    const shareRead = async (pageId: string, granteePrincipalId: string) => {
      const input = { pageId, granteePrincipalId, actorId: 'owner', actions: ['read'] as const, expiresAt: null, previewId: null }
      await registry.share({ ...input, previewId: await registry.share(input) })
    }
    await shareRead(foreign.pageId, editor.principalId)

    const created = await registry.applyProject({ spaceId: space.id, actorId: editor.principalId, requestId: 'create-project',
      action: 'create', project: { title: 'Measurements' } })
    const update = { spaceId: space.id, actorId: editor.principalId, requestId: 'update-roster', action: 'update' as const,
      projectId: created.projectId, expectedRevision: created.revision }
    const before = registry.getPage(created.projectId)
    for (const project of [{ leadPersonId: removed.principalId }, { memberPersonIds: [local.id] }]) {
      await expect(registry.applyProject({ ...update, project })).rejects.toMatchObject({
        code: 'page/forbidden', message: 'project people must be active human members of this space',
      })
    }
    for (const unavailable of [archived, foreign]) {
      await expect(registry.applyProject({ ...update, project: { agentBindings: [{ agentId: unavailable.id, role: 'Analyst' }] } }))
        .rejects.toMatchObject({ code: 'page/forbidden', message: 'the project agent is unavailable' })
    }
    await expect(registry.applyProject({ ...update, project: { agentBindings: [{ agentId: deleted.id, role: 'Analyst' }] } }))
      .rejects.toMatchObject({ code: 'page/not-found' })
    const roster = { leadPersonId: human.principalId, memberPersonIds: [human.principalId],
      agentBindings: [{ agentId: local.id, role: 'Analyst' }] }
    await expect(registry.applyProject({ ...update, project: roster }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'the page grant does not allow that' })
    expect(registry.getPage(created.projectId)).toEqual(before)
    await shareRead(local.pageId, editor.principalId)
    const updated = await registry.applyProject({ ...update, project: roster })
    expect(updated).toMatchObject({ ...roster, revision: created.revision + 1, participantCounts: { total: 2, human: 1, ai: 1 } })
    await shareRead(created.projectId, external.principalId)
    await shareRead(local.pageId, external.principalId)
    expect(registry.resolveReadableRevision(local.pageId, external.principalId)?.id).toBeDefined()
    expect(registry.projectOverview(created.projectId, external.principalId).participants).toEqual([])

    await registry.trashPage(local.pageId)
    await ctx.fiber.dispose()
    const { registry: restored } = await boot(pool)
    expect(restored.getPage(local.pageId)?.lifecycle).toBe('trashed')
    expect(restored.projectOverview(created.projectId, 'owner')).toMatchObject({ ...roster, revision: updated.revision,
      participants: [{ principalId: human.principalId, kind: 'human', roles: ['lead', 'member'] }],
      participantCounts: { total: 1, human: 1, ai: 0 } })
  })

  it('binds readable local pages and active local mounts without committing denied resources', async () => {
    const { ctx, registry, pool } = await boot()
    const space = await registry.createSpace('Local Resources')
    const other = await registry.createSpace('Other Space')
    const editor = await registry.inviteMember(space.id, null, 'Editor', 'member', 'fixture-password')
    const guest = await registry.inviteMember(space.id, null, 'Guest', 'guest', 'fixture-password')
    const project = await registry.applyProject({ spaceId: space.id, actorId: editor.principalId, requestId: 'create-project',
      action: 'create', project: { title: 'Measurements' } })
    const evidence = await task(registry, space.id, 'Private evidence')
    const deleted = await task(registry, space.id, 'Removed evidence')
    const foreign = await task(registry, other.id, 'Foreign evidence')
    await registry.setMember(other.id, editor.principalId, 'member')
    await registry.setAudience(evidence, 'private', 'owner')
    await registry.deletePage(deleted)
    const active = await registry.attachMount(space.id, 'local-workspace', 'Active mount', null)
    const detached = await registry.attachMount(space.id, 'old-workspace', 'Detached mount', null)
    const otherMount = await registry.attachMount(other.id, 'other-workspace', 'Foreign mount', null)
    await registry.detachMount(detached.id)
    const share = async (pageId: string, granteePrincipalId: string, actions: readonly ('read' | 'write')[]) => {
      const input = { pageId, granteePrincipalId, actorId: 'owner', actions, expiresAt: null, previewId: null }
      await registry.share({ ...input, previewId: await registry.share(input) })
    }
    await share(project.projectId, guest.principalId, ['read', 'write'])
    const bind = { spaceId: space.id, projectId: project.projectId, actorId: editor.principalId,
      expectedRevision: project.revision, action: 'bind_resource' as const }
    const pageRef = { id: 'source', type: 'page' as const, objectId: evidence, label: 'Evidence', version: null }
    const mountRef = { id: 'workspace', type: 'mount' as const, objectId: active.id, label: 'Active mount', version: null }
    const before = registry.getPage(project.projectId)
    await expect(registry.applyProject({ ...bind, requestId: 'bind-evidence', resource: pageRef }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'the page grant does not allow that' })
    await expect(registry.applyProject({ ...bind, requestId: 'bind-deleted', resource: { ...pageRef, objectId: deleted } }))
      .rejects.toMatchObject({ code: 'page/not-found', message: 'the project resource is unavailable' })
    await expect(registry.applyProject({ ...bind, requestId: 'bind-foreign', resource: { ...pageRef, objectId: foreign } }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'project resources must belong to this space' })
    for (const unavailable of [detached, otherMount]) {
      const resource = { ...mountRef, objectId: unavailable.id }
      await expect(registry.applyProject({ ...bind, requestId: `bind-${unavailable.id}`, resource }))
        .rejects.toMatchObject({ code: 'page/forbidden', message: 'the project mount is unavailable' })
    }
    await expect(registry.applyProject({ ...bind, actorId: guest.principalId, requestId: 'guest-mount', resource: mountRef }))
      .rejects.toMatchObject({ code: 'forbidden', message: 'a guest cannot change this space' })
    expect(registry.getPage(project.projectId)).toEqual(before)

    await share(evidence, editor.principalId, ['read'])
    const bound = await registry.applyProject({ ...bind, requestId: 'bind-evidence', resource: pageRef })
    const withMount = await registry.applyProject({ ...bind, expectedRevision: bound.revision,
      requestId: 'bind-mount', resource: mountRef })
    expect(withMount.resourceRefs).toEqual([pageRef, mountRef])
    await registry.revoke(evidence, editor.principalId)
    await ctx.fiber.dispose()
    const { registry: restored } = await boot(pool)
    expect(restored.projectOverview(project.projectId, 'owner')).toMatchObject({
      revision: project.revision + 2, resourceRefs: [pageRef, mountRef],
    })
    expect(restored.projectOverview(project.projectId, editor.principalId).resourceRefs).toEqual([mountRef])
  })

  it('binds and unlinks existing resources while archive and restore retain page and task identities', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Research')
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'create',
      action: 'create', project: { title: 'Project' } })
    const resource = await task(registry, space.id, 'Evidence')
    const apply = { spaceId: space.id, actorId: 'owner', projectId: project.projectId }
    await registry.applyProject({ ...apply, requestId: 'bind', expectedRevision: 1, action: 'bind_resource',
      resource: { id: 'evidence', type: 'page', objectId: resource, label: 'Evidence', version: null } })
    expect(registry.projectOverview(project.projectId, 'owner').resourceRefs).toHaveLength(1)
    expect(await registry.applyProject({ ...apply, requestId: 'archive', expectedRevision: 2, action: 'archive' }))
      .toMatchObject({ status: 'archived', revision: 3 })
    expect(registry.getPage(project.projectId)?.lifecycle).toBe('active')
    expect(await registry.applyProject({ ...apply, requestId: 'restore', expectedRevision: 3, action: 'restore' }))
      .toMatchObject({ status: 'active', revision: 4 })
    await registry.applyProject({ ...apply, requestId: 'unbind', expectedRevision: 4, action: 'unbind_resource', resourceId: 'evidence' })
    expect(registry.projectOverview(project.projectId, 'owner').resourceRefs).toEqual([])
    expect(registry.getPage(resource)?.title).toBe('Evidence')
    expect(registry.snapshot(space.id).mounts).toEqual([])
  })

  it('keeps immutable draft history and counts only accepted milestones in the active plan', async () => {
    const { ctx, registry, pool } = await boot()
    const space = await registry.createSpace('Research')
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'create',
      action: 'create', project: { title: 'Project' } })
    const ownerPageId = project.projectId
    const draft = await registry.applyPlan({ ownerPageId, actorId: 'owner', requestId: 'draft', expectedRevision: 0,
      action: 'create_draft', plan: plan() })
    expect(draft.versions[0]?.status).toBe('draft')
    expect(registry.projectOverview(ownerPageId, 'owner').progress.ratio).toBeNull()
    const activate = { ownerPageId, actorId: 'owner', requestId: 'activate', expectedRevision: 1, action: 'activate' as const }
    await registry.applyPlan(activate)
    expect(registry.projectOverview(ownerPageId, 'owner').progress).toEqual({ accepted: 0, planned: 1, ratio: 0 })
    await registry.applyPlan({ ownerPageId, actorId: 'owner', requestId: 'accept', expectedRevision: 2,
      action: 'accept_milestone', milestoneId: 'result', basis: 'Reviewed the linked evidence' })
    expect(registry.projectOverview(ownerPageId, 'owner').progress.ratio).toBe(1)
    await registry.applyPlan({ ownerPageId, actorId: 'owner', requestId: 'draft-next', expectedRevision: 3,
      action: 'create_draft', plan: plan('Next goal') })
    const next = await registry.applyPlan({ ownerPageId, actorId: 'owner', requestId: 'revise', expectedRevision: 4,
      action: 'revise_draft', plan: plan('Reviewed next goal') })
    expect(next.versions.map(item => item.status)).toEqual(['active', 'superseded', 'draft'])
    expect(next.versions[0]?.plan.goal).toBe('Verified result')
    expect(registry.snapshot(space.id).pages.filter(page => page.kind === 'task')).toEqual([])
    await ctx.fiber.dispose()
    const reopened = (await boot(pool)).registry
    const restored = await reopened.applyPlan(activate)
    expect(restored.revision).toBe(5)
    expect(restored.milestoneAcceptances).toHaveLength(1)
    expect(restored.versions).toHaveLength(3)
  })

  it('rejects missing phase references and cyclic plan drafts without storing them', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Research')
    const ownerPageId = await task(registry, space.id)
    const base = { ownerPageId, actorId: 'owner', requestId: 'invalid', expectedRevision: 0, action: 'create_draft' as const }
    await expect(registry.applyPlan({ ...base, plan: { ...plan(), phases: [{ id: 'a', title: 'A', dependsOn: ['missing'], acceptance: [], taskIds: [] }] } }))
      .rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(registry.applyPlan({ ...base, plan: { ...plan(), milestones: [], phases: [
      { id: 'a', title: 'A', dependsOn: ['b'], acceptance: [], taskIds: [] },
      { id: 'b', title: 'B', dependsOn: ['a'], acceptance: [], taskIds: [] }] } }))
      .rejects.toMatchObject({ code: 'page/cycle' })
    expect(registry.structuredPlan(ownerPageId, 'owner')).toMatchObject({ revision: 0, versions: [] })
  })

  it('links one task to multiple projects and rejects a transitive dependency cycle', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Research')
    const projects = await Promise.all(['one', 'two'].map(requestId => registry.applyProject({ spaceId: space.id, actorId: 'owner',
      requestId, action: 'create', project: { title: requestId } })))
    const ids = await Promise.all(['A', 'B', 'C'].map(title => task(registry, space.id, title)))
    const [a, b, c] = ids
    if (a === undefined || b === undefined || c === undefined) throw new Error('task fixture is incomplete')
    const projectIds = projects.map(project => project.projectId)
    const input = { taskPageId: a, actorId: 'owner', requestId: 'link-a', expectedRevision: 0, projectIds,
      primaryProjectId: projectIds[0] ?? null, dependencyTaskIds: [b] }
    const links = await registry.relateTask(input)
    expect(links.projectIds).toEqual(projectIds)
    expect(await registry.relateTask(input)).toEqual(links)
    await registry.relateTask({ taskPageId: b, actorId: 'owner', requestId: 'link-b', expectedRevision: 0, dependencyTaskIds: [c] })
    await expect(registry.relateTask({ taskPageId: c, actorId: 'owner', requestId: 'cycle', expectedRevision: 0, dependencyTaskIds: [a] }))
      .rejects.toMatchObject({ code: 'page/cycle' })
    expect(registry.taskRelations(c, 'owner').revision).toBe(0)
    expect(registry.snapshot(space.id).pages.filter(page => page.id === a)).toHaveLength(1)
    expect(projects.every(project => registry.projectOverview(project.projectId, 'owner').taskIds.includes(a))).toBe(true)
    const removed = await registry.relateTask({ taskPageId: a, actorId: 'owner', requestId: 'unlink', expectedRevision: 1,
      projectIds: [], primaryProjectId: null, dependencyTaskIds: [] })
    expect(removed).toMatchObject({ projectIds: [], dependencyTaskIds: [] })
    expect(registry.snapshot(space.id).dependencies).toHaveLength(1)
  })

  it('checks current grants before replay and filters hidden related IDs from project and task views', async () => {
    const { registry } = await boot()
    const space = await registry.createSpace('Research')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Planner', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'create',
      action: 'create', project: { title: 'Project' } })
    const taskPageId = await task(registry, space.id)
    await registry.relateTask({ taskPageId, actorId: 'owner', requestId: 'link', expectedRevision: 0,
      projectIds: [project.projectId], primaryProjectId: project.projectId })
    await registry.grant(project.projectId, agent.id, 'edit')
    const input = { ownerPageId: project.projectId, actorId: agent.id, requestId: 'agent-plan', expectedRevision: 0,
      action: 'create_draft' as const, plan: plan() }
    await registry.applyPlan(input)
    expect(registry.projectOverview(project.projectId, agent.id).taskIds).toEqual([])
    await registry.grant(taskPageId, agent.id, 'view')
    await registry.revoke(project.projectId, agent.id)
    await expect(registry.applyPlan(input)).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.taskRelations(taskPageId, agent.id)).toMatchObject({ projectIds: [], primaryProjectId: null })
    await registry.grant(taskPageId, agent.id, 'edit')
    await expect(registry.relateTask({ taskPageId, actorId: agent.id, requestId: 'remove-hidden', expectedRevision: 1,
      projectIds: [], primaryProjectId: null })).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.taskRelations(taskPageId, 'owner').projectIds).toEqual([project.projectId])
  })
})


it('pins validated execution bindings and atomically retains candidate artifacts with monotonic run revisions', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Research')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
    action: 'create', project: { title: 'Project' } })
  const mount = await registry.attachMount(space.id, 'directory', 'Directory', null)
  await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'bind', action: 'bind_resource',
    projectId: project.projectId, expectedRevision: 1,
    resource: { id: 'execution', type: 'mount', objectId: mount.id, label: 'Execution', version: null } })
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Worker', duty: '', instructions: '', modelId: 'provider/model',
    toolPreset: 'read', mayOwnTasks: true, readableScope: 'selected', writableScope: 'selected', avatar: { kind: 'monogram' } })
  const taskPageId = await task(registry, space.id)
  await registry.relateTask({ taskPageId, actorId: 'owner', requestId: 'task-project', expectedRevision: 0,
    projectIds: [project.projectId] })
  await registry.updatePage(taskPageId, { assigneeAgentId: agent.id })
  await registry.transitionTask(taskPageId, 'queued', 'owner')
  const executionResource = { bindingId: 'execution', projectId: project.projectId, mountId: mount.id, workspaceId: 'directory' }
  const input = { taskPageId, ownerPrincipalId: agent.id, readablePageIds: [taskPageId], writablePageIds: [taskPageId],
    toolPreset: 'read', executionResource, maxTokens: 123 }
  await expect(registry.startRun({ ...input, executionResource: { ...executionResource, workspaceId: 'wrong' } }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.startRun({ ...input, spaceReadable: true })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.startRun({ ...input, executionResource: { ...executionResource,
    resourceRef: { type: 'mount', objectId: 'replaced-mount', version: null } } }))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(registry.snapshot(space.id).runs).toEqual([])
  const started = await registry.startRun(input)
  expect(started.run).toMatchObject({ revision: 1, executionResource, artifacts: [] })
  expect(started.workSet.maxTokens).toBe(123)
  const output = await registry.createPage({ spaceId: space.id, title: 'Result', kind: 'content', bodyKind: 'file',
    mediaType: 'text/plain', text: 'Retained result' })
  const foreignSpace = await registry.createSpace('Other')
  const foreign = await registry.createPage({ spaceId: foreignSpace.id, title: 'Foreign', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Foreign result' })
  const candidate = { kind: 'file' as const, pageId: output.page.id, revisionId: output.revision.id,
    version: output.revision.id, evidence: 'Checks retained', sourceRef: null }
  await expect(registry.registerRunArtifacts(started.run.id, 'owner', [candidate, { ...candidate,
    pageId: foreign.page.id, revisionId: foreign.revision.id }])).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.getRun(started.run.id).artifacts).toEqual([])
  const recorded = await registry.registerRunArtifacts(started.run.id, 'owner', [candidate])
  expect(recorded).toMatchObject({ revision: 2, artifacts: [{ status: 'candidate', pageId: output.page.id,
    revisionId: output.revision.id }] })
  expect(recorded.artifacts[0]?.digest).toMatch(/^[a-f\d]{64}$/u)
  expect(recorded.outputRevisionIds).toEqual([output.revision.id])
  expect((await registry.registerRunArtifacts(started.run.id, 'owner', [candidate])).revision).toBe(2)
  const supplemented = await registry.registerRunArtifacts(started.run.id, 'owner', [{ ...candidate, evidence: 'Additional check' }])
  expect(supplemented.artifacts[0]?.evidence).toBe(candidate.evidence)
  expect(supplemented.artifacts[0]?.evidenceHistory).toEqual([expect.objectContaining({ evidence: 'Additional check', submittedBy: 'owner' })])
  expect((await registry.registerRunArtifacts(started.run.id, 'owner', [{ ...candidate, evidence: 'Additional check' }])).revision).toBe(3)
  await expect(registry.registerRunArtifacts(started.run.id, 'owner', [{ ...candidate,
    sourceRef: { provider: 'filesystem', locator: 'different-source' } }])).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(registry.snapshot(space.id).acceptances).toEqual([])
  expect((await registry.submitRun(started.run.id)).revision).toBe(4)
  await registry.acceptRun(started.run.id, 'owner', 'Independently checked')
  expect(registry.getRun(started.run.id).revision).toBe(5)
})

it('refuses native admission after an execution binding, project, or task becomes unavailable', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Research')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
    action: 'create', project: { title: 'Project' } })
  const source = await registry.createPage({ spaceId: space.id, title: 'Bound input', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Retained source.' })
  const bound = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'bind',
    action: 'bind_resource', projectId: project.projectId, expectedRevision: 1,
    resource: { id: 'input', type: 'page', objectId: source.page.id, label: 'Bound input', version: source.revision.id } })
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Worker', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, readableScope: 'space', writableScope: 'selected',
    avatar: { kind: 'monogram' } })
  const taskPageId = await task(registry, space.id)
  await registry.relateTask({ taskPageId, actorId: 'owner', requestId: 'associate', expectedRevision: 0,
    projectIds: [project.projectId] })
  await registry.updatePage(taskPageId, { assigneeAgentId: agent.id })
  await registry.transitionTask(taskPageId, 'queued', 'owner')
  const resource = { projectId: project.projectId, bindingId: 'input', mountId: null, workspaceId: null }
  const input = { taskPageId, ownerPrincipalId: agent.id, readablePageIds: [taskPageId],
    toolPreset: 'read', executionResource: resource }

  await expect(registry.startRun({ ...input, executionResource: { ...resource, bindingId: 'removed' } }))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'the selected execution binding is unavailable' })
  await expect(registry.startRun({ ...input, spaceReadable: true, spaceWritable: true }))
    .rejects.toMatchObject({ code: 'page/forbidden',
      message: 'the requested execution scope exceeds the selected agent scope' })
  await registry.trashPage(source.page.id)
  await expect(registry.startRun(input))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'the bound page is unavailable' })
  await registry.applyProject({ spaceId: space.id, actorId: 'owner', projectId: project.projectId,
    requestId: 'archive', expectedRevision: bound.revision, action: 'archive' })
  await expect(registry.startRun(input))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'the execution project is unavailable' })
  await registry.trashPage(taskPageId)
  await expect(registry.startRun(input))
    .rejects.toMatchObject({ code: 'forbidden', message: 'a task must be active before starting a run' })
  expect(registry.snapshot(space.id).runs).toEqual([])
})

it('rejects extra workspace identities for logical execution and requires the task project association', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Research')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'logical', action: 'create',
    project: { title: 'Logical research' } })
  const alternative = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'other-project', action: 'create',
    project: { title: 'Another associated project' } })
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Worker', duty: '', instructions: '', modelId: 'provider/model',
    toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const taskPageId = await task(registry, space.id)
  await registry.updatePage(taskPageId, { assigneeAgentId: agent.id })
  await registry.transitionTask(taskPageId, 'queued', 'owner')
  const executionResource = { projectId: project.projectId, bindingId: project.projectId, mountId: null,
    workspaceId: null, resourceRef: null }
  const input = { taskPageId, ownerPrincipalId: agent.id, readablePageIds: [taskPageId], toolPreset: 'read', executionResource }
  await expect(registry.startRun(input)).rejects.toMatchObject({ code: 'page/forbidden' })
  await registry.relateTask({ taskPageId, actorId: 'owner', requestId: 'associate', expectedRevision: 0,
    projectIds: [project.projectId, alternative.projectId] })
  await expect(registry.startRun({ ...input, executionResource: { ...executionResource, workspaceId: 'ungranted-directory' } }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.startRun({ ...input, readablePageIds: [alternative.projectId], projectContextPageId: alternative.projectId }))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'the execution context must match the bound project' })
  expect(registry.snapshot(space.id).runs).toEqual([])
  const started = await registry.startRun({ ...input, readablePageIds: [project.projectId], projectContextPageId: project.projectId })
  expect(started.run.executionResource).toEqual(executionResource)
  expect(started.run.inputPins).toMatchObject([{ pageId: project.projectId, role: 'project-context', anchor: null }])
  expect(registry.snapshot(space.id).mounts).toEqual([])
})


it('checks native run owners, acting agents, and exact input and output authority before admission', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Controlled execution')
  const profile = { duty: 'Check measurements', instructions: '', modelId: 'provider/model', toolPreset: 'read',
    avatar: { kind: 'monogram' as const } }
  const worker = await registry.upsertAgent({ ...profile, spaceId: space.id, name: 'Worker', mayOwnTasks: true })
  const observer = await registry.upsertAgent({ ...profile, spaceId: space.id, name: 'Observer', mayOwnTasks: false })
  const other = await registry.createSpace('Other Space')
  const foreign = await registry.upsertAgent({ ...profile, spaceId: other.id, name: 'Other worker', mayOwnTasks: true })
  const taskPageId = await task(registry, space.id, 'Analyze current evidence')
  const source = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Original evidence' })
  const current = await registry.appendRevision(source.page.id, source.revision.id, { text: 'New evidence' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.transitionTask(taskPageId, 'queued', 'owner')
  const input = { taskPageId, ownerPrincipalId: worker.id, readablePageIds: [source.page.id], toolPreset: 'read' }

  for (const deniedOwner of [observer.id, foreign.id]) {
    await expect(registry.startRun({ ...input, ownerPrincipalId: deniedOwner }))
      .rejects.toMatchObject({ code: 'forbidden', message: 'this agent cannot own a task in this space' })
  }
  await expect(registry.startRun({ ...input, actorId: worker.id }))
    .rejects.toMatchObject({ code: 'forbidden', message: 'agents cannot start runs in this space' })
  await expect(registry.startRun({ ...input, ownerPrincipalId: 'owner', sessionId: 'ordinary-session' }))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'only an AI member can continue an agent conversation' })
  const pin = { pageId: source.page.id, start: 0, end: 3, unit: 'char' }
  await expect(registry.startRun({ ...input, pinRanges: [{ ...pin, expectedRevisionId: source.revision.id }] }))
    .rejects.toMatchObject({ name: 'SpaceRevisionConflictError', pageId: source.page.id,
      expected: source.revision.id, actual: current.id })

  const agreement = await registry.saveTask(taskPageId, 1, { outputPageId: output.page.id })
  await registry.trashPage(output.page.id)
  await expect(registry.startRun(input)).rejects.toMatchObject({
    code: 'page/forbidden', message: 'a declared output destination is unavailable in this space',
  })
  expect(registry.getPage(taskPageId)).toMatchObject({ status: 'queued' })
  expect(registry.snapshot(space.id)).toMatchObject({ runs: [], workSets: [] })

  await registry.saveTask(taskPageId, agreement.revision, { outputPageId: null })
  const started = await registry.startRun({ ...input, pinRanges: [pin] })
  expect(started.run.inputPins).toEqual([{
    pageId: source.page.id, revisionId: current.id, anchor: { start: 0, end: 3, unit: 'char' },
  }])
  expect(started.run.attempt).toBe(1)
  expect(started.workSet.writablePageIds).toEqual([taskPageId])
})

it('starts review dependencies from current retained candidates and clears obsolete dependency blockers', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Review')
  const source = await task(registry, space.id, 'Author')
  const review = await task(registry, space.id, 'Reviewer')
  const output = await registry.createPage({ spaceId: space.id, title: 'Candidate', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Candidate result' })
  const launch = (taskPageId: string) => registry.startRun({ taskPageId, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' })
  await registry.transitionTask(source, 'queued', 'owner')
  const sourceRun = (await launch(source)).run
  await registry.submitRun(sourceRun.id)
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(false)
  await registry.relateTask({ taskPageId: review, actorId: 'owner', requestId: 'accepted-only', expectedRevision: 0, dependencyTaskIds: [source] })
  await registry.transitionTask(review, 'queued', 'owner')
  await expect(launch(review)).rejects.toMatchObject({ code: 'dependency' })
  await registry.registerRunArtifacts(sourceRun.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'v1', evidence: 'Review this retained draft' }])
  await registry.selectTaskEvidenceCandidate(sourceRun.id, 'owner', {
    expectedCandidateId: registry.getTaskEvidenceCandidate(source, 'owner')?.id ?? null,
  })
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(true)
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'accepted' }, 'owner')).toBe(false)
  await registry.relateTask({ taskPageId: review, actorId: 'owner', requestId: 'review-draft', expectedRevision: 1,
    dependencies: [{ taskId: source, requires: 'submitted' }] })
  expect(registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === review)?.blockedReason).toBeNull()
  expect(registry.snapshot(space.id).dependencies).toEqual([expect.objectContaining({ fromTaskPageId: review, toTaskPageId: source, requires: 'submitted' })])
  expect((await launch(review)).run.phase).toBe('running')
  await registry.reworkTask(source, 'owner')
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(false)
  await registry.transitionTask(source, 'queued', 'owner')
  const next = (await launch(source)).run
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(false)
  await registry.submitRun(next.id)
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(false)
  await registry.registerRunArtifacts(next.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'v1', evidence: 'Explicitly resubmitted candidate' }])
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'Newer unreviewed output' })
  const agreement = registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === source)
  if (agreement === undefined) throw new Error('The submitted task agreement is required')
  await registry.saveTask(source, agreement.revision, { outputPageId: output.page.id })
  await registry.selectTaskEvidenceCandidate(next.id, 'owner', { expectedCandidateId: agreement.candidateId ?? null })
  await registry.acceptRun(next.id, 'owner', 'Independent host acceptance')
  expect(registry.snapshot(space.id).references).toContainEqual(expect.objectContaining({ fromPageId: source,
    toPageId: output.page.id, kind: 'output', pin: output.revision.id }))
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(true)
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'accepted' }, 'owner')).toBe(true)
  await registry.reopenTask(source, 'New revision requested', 'owner')
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(false)
})

it('does not treat a review label without a submitted attempt as a candidate submission', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Review')
  const source = await task(registry, space.id)
  await registry.transitionTask(source, 'queued', 'owner')
  await registry.transitionTask(source, 'running', 'owner')
  await registry.transitionTask(source, 'review', 'owner')
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(false)
})

it('reads legacy prerequisite rows as accepted-only after reopen and persists explicit requirements without losing DAG checks', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Compatibility')
  const source = await task(registry, space.id, 'Source')
  const target = await task(registry, space.id, 'Target')
  await registry.relateTask({ taskPageId: target, actorId: 'owner', requestId: 'legacy', expectedRevision: 0, dependencyTaskIds: [source] })
  await ctx.fiber.dispose()
  const table = pool.media.get('space')?.tables.get('task_relations')
  if (table === undefined) throw new Error('task relations medium is missing')
  const { dependencies: _newField, ...legacy } = taskRelationsRecord.parse(table.get(target))
  table.set(target, legacy)
  const restored = await boot(pool)
  expect(restored.registry.taskRelations(target, 'owner').dependencies).toEqual([{ taskId: source, requires: 'accepted' }])
  await expect(restored.registry.relateTask({ taskPageId: source, actorId: 'owner', requestId: 'cycle', expectedRevision: 0,
    dependencies: [{ taskId: target, requires: 'submitted' }] })).rejects.toMatchObject({ code: 'page/cycle' })
  await expect(restored.registry.relateTask({ taskPageId: target, actorId: 'owner', requestId: 'mixed', expectedRevision: 1,
    dependencyTaskIds: [source], dependencies: [] })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(restored.registry.relateTask({ taskPageId: target, actorId: 'owner', requestId: 'duplicate', expectedRevision: 1,
    dependencies: [{ taskId: source, requires: 'submitted' }, { taskId: source, requires: 'accepted' }] })).rejects.toMatchObject({ code: 'page/forbidden' })
  await restored.registry.relateTask({ taskPageId: target, actorId: 'owner', requestId: 'explicit', expectedRevision: 1,
    dependencies: [{ taskId: source, requires: 'submitted' }] })
  await restored.ctx.fiber.dispose()
  const reopened = await boot(pool)
  expect(reopened.registry.taskRelations(target, 'owner').dependencies).toEqual([{ taskId: source, requires: 'submitted' }])
  expect(reopened.registry.snapshot(space.id).dependencies[0]?.requires).toBe('submitted')
  expect(taskRelationsRecord.safeParse({ ...legacy, dependencies: [{ taskId: source, requires: 'invalid' }] }).success).toBe(false)
  expect(taskRelationsRecord.safeParse({ ...legacy, dependencies: [] }).success).toBe(false)
})


it('reopens legacy candidate evidence and retains supplements without replacing its original evidence', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Evidence history')
  const taskPageId = await task(registry, space.id)
  const source = await registry.createPage({ spaceId: space.id, title: 'Candidate', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Retained candidate' })
  await registry.transitionTask(taskPageId, 'queued', 'owner')
  const { run } = await registry.startRun({ taskPageId, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' })
  const candidate = { kind: 'page' as const, pageId: source.page.id, revisionId: source.revision.id, version: 'v1', evidence: 'Original evidence' }
  await registry.registerRunArtifacts(run.id, 'owner', [candidate])
  await ctx.fiber.dispose()
  const table = pool.media.get('space')?.tables.get('runs')
  if (table === undefined) throw new Error('run medium is missing')
  const record = runRecord.parse(table.get(run.id))
  table.set(run.id, { ...record, artifacts: record.artifacts.map(({ evidenceHistory: _newField, ...legacy }) => legacy) })
  const restored = await boot(pool)
  expect(restored.registry.getRun(run.id).artifacts[0]?.evidenceHistory).toEqual([])
  await restored.registry.registerRunArtifacts(run.id, 'owner', [{ ...candidate, evidence: 'Independent additional check' }])
  await restored.ctx.fiber.dispose()
  const reopened = await boot(pool)
  const artifact = reopened.registry.getRun(run.id).artifacts[0]
  expect(artifact?.evidence).toBe('Original evidence')
  expect(artifact?.evidenceHistory).toEqual([expect.objectContaining({ evidence: 'Independent additional check', submittedBy: 'owner' })])
})

it('keeps acceptance unpublished until its complete backend batch is durable', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Committed dependency acceptance')
  const source = await task(registry, space.id, 'Producer'), target = await task(registry, space.id, 'Consumer')
  const output = await registry.createPage({ spaceId: space.id, title: 'Retained output', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Independently checked result' })
  await registry.transitionTask(source, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: source, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' })).run
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'result', evidence: 'Actual candidate verification evidence.' }])
  await registry.submitRun(run.id)
  await registry.relateTask({ taskPageId: target, actorId: 'owner', requestId: 'accepted-dependency', expectedRevision: 0,
    dependencies: [{ taskId: source, requires: 'accepted' }] })
  await registry.transitionTask(target, 'queued', 'owner')
  const entered = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>()
  pool.beforeBatch = async (mutations) => {
    expect(new Set(mutations.filter(mutation => mutation.operation !== 'global').map(mutation => mutation.table)))
      .toEqual(new Set(['acceptances', 'acceptance_events', 'runs', 'pages', 'task_meta', 'reference_claims', 'receipts', 'audits']))
    entered.resolve(true)
    await release.promise
  }
  const observations: boolean[] = []
  const off = ctx.on('space/changed', () => {
    observations.push(registry.isTaskDependencySatisfied({ taskId: source, requires: 'accepted' }, 'owner'))
  })
  const before = registry.snapshot(space.id)
  const accepting = registry.acceptRun(run.id, 'owner', 'Independently checked retained candidate')
  try {
    await entered.promise
    expect(registry.snapshot(space.id)).toEqual(before)
    expect(registry.getPage(source)?.status).toBe('review')
    expect(registry.getRun(run.id).endedAt).toBeNull()
    expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'accepted' }, 'owner')).toBe(false)
    expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(true)
    expect(observations).toEqual([])
  } finally {
    release.resolve(true)
    delete pool.beforeBatch
    await accepting
    off()
  }
  expect(observations).toEqual([true])
  expect(registry.getPage(source)?.status).toBe('done')
  expect(registry.snapshot(space.id).references).toContainEqual(expect.objectContaining({ fromPageId: source,
    toPageId: output.page.id, kind: 'output', pin: output.revision.id }))
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'accepted' }, 'owner')).toBe(true)
  expect((await registry.startRun({ taskPageId: target, ownerPrincipalId: 'owner', readablePageIds: [source, output.page.id],
    toolPreset: 'write' })).run.phase).toBe('running')
})

it('restores the complete pre-acceptance state after batch durability fails and permits a retry', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Interrupted acceptance')
  const source = await task(registry, space.id), target = await task(registry, space.id)
  await registry.transitionTask(source, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: source, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' })).run
  const candidate = registry.getPage(source)
  if (candidate === undefined) throw new Error('The source task is unavailable')
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: source,
    revisionId: candidate.headRevisionId, version: 'candidate', evidence: 'Candidate evidence retained.' }])
  await registry.submitRun(run.id)
  await registry.relateTask({ taskPageId: target, actorId: 'owner', requestId: 'interrupted-dependency', expectedRevision: 0,
    dependencies: [{ taskId: source, requires: 'accepted' }] })
  await registry.transitionTask(target, 'queued', 'owner')
  const before = registry.snapshot(space.id)
  pool.beforeBatch = async (mutations) => {
    if (!mutations.some(row => row.operation === 'put' && row.table === 'acceptances')) return
    delete pool.beforeBatch
    throw new Error('injected write failure')
  }
  await expect(registry.acceptRun(run.id, 'owner', 'Attempted independent acceptance')).rejects.toThrow('injected write failure')
  expect(registry.snapshot(space.id)).toEqual(before)
  await ctx.fiber.dispose()
  const restored = (await boot(pool)).registry
  expect(restored.snapshot(space.id)).toEqual(before)
  expect(restored.getPage(source)?.status).toBe('review')
  expect(restored.getRun(run.id).endedAt).toBeNull()
  expect(restored.isTaskDependencySatisfied({ taskId: source, requires: 'accepted' }, 'owner')).toBe(false)
  await expect(restored.startRun({ taskPageId: target, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' }))
    .rejects.toMatchObject({ code: 'dependency' })
  await restored.acceptRun(run.id, 'owner', 'Successful independent retry')
  expect(restored.isTaskDependencySatisfied({ taskId: source, requires: 'accepted' }, 'owner')).toBe(true)
  expect((await restored.startRun({ taskPageId: target, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' })).run.phase)
    .toBe('running')
})

it('preserves manual completion without native history and rejects an unrelated accepted-run placeholder', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Manual acceptance compatibility')
  const manual = await task(registry, space.id, 'Manual result'), native = await task(registry, space.id, 'Native result')
  await registry.saveTask(manual, 1, { objective: 'Manual result', acceptanceCriteria: 'Independent manual completion' })
  for (const status of ['queued', 'running', 'review', 'done'] as const) await registry.transitionTask(manual, status, 'owner')
  expect(registry.isTaskDependencySatisfied({ taskId: manual, requires: 'accepted' }, 'owner')).toBe(true)
  await registry.transitionTask(native, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: native, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' })).run
  const page = registry.getPage(native)
  if (page === undefined) throw new Error('The native task is unavailable')
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: native,
    revisionId: page.headRevisionId, version: 'native-result', evidence: 'Independently checked native candidate.' }])
  await registry.submitRun(run.id)
  const acceptance = await registry.acceptRun(run.id, 'owner', 'Actual native acceptance')
  expect(registry.isTaskDependencySatisfied({ taskId: native, requires: 'accepted' }, 'owner')).toBe(true)
  await ctx.fiber.dispose()
  const table = pool.media.get('space')?.tables.get('task_meta')
  if (table === undefined) throw new Error('The task metadata medium is missing')
  const meta = taskMetaRecord.parse(table.get(manual))
  table.set(manual, { ...meta, acceptedRunId: run.id, acceptedAt: acceptance.acceptedAt, acceptedBy: acceptance.acceptedBy })
  const restored = (await boot(pool)).registry
  expect(restored.isTaskDependencySatisfied({ taskId: manual, requires: 'accepted' }, 'owner')).toBe(false)
})

it('rejects a persisted accepted candidate whose digest does not match its retained revision', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Candidate identity')
  const source = await task(registry, space.id)
  await registry.transitionTask(source, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: source, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'write' })).run
  const page = registry.getPage(source)
  if (page === undefined) throw new Error('The task page is unavailable')
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: source,
    revisionId: page.headRevisionId, version: 'candidate', evidence: 'Retained independent candidate evidence.' }])
  await registry.submitRun(run.id)
  const acceptance = await registry.acceptRun(run.id, 'owner', 'Independently checked candidate identity')
  expect(registry.isTaskDependencySatisfied({ taskId: source, requires: 'accepted' }, 'owner')).toBe(true)
  await ctx.fiber.dispose()
  const table = pool.media.get('space')?.tables.get('acceptances')
  if (table === undefined) throw new Error('The acceptance medium is missing')
  const stored = acceptanceRecord.parse(table.get(acceptance.id))
  if (stored.artifacts === undefined) throw new Error('The selected acceptance must retain its reviewed artifacts')
  table.set(acceptance.id, { ...stored, artifacts: stored.artifacts.map(artifact => ({ ...artifact, digest: '0'.repeat(64) })) })
  const restored = (await boot(pool)).registry
  expect(restored.isTaskDependencySatisfied({ taskId: source, requires: 'accepted' }, 'owner')).toBe(false)
  expect(restored.isTaskDependencySatisfied({ taskId: source, requires: 'submitted' }, 'owner')).toBe(false)
})

it('counts five business tasks and four milestone tasks independently of six generated verification histories', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Business and verification')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project', action: 'create',
    project: { title: 'Retained project' } })
  const business: string[] = [], verification: string[] = []
  for (let index = 0; index < 11; index++) {
    const id = await task(registry, space.id, index === 4 ? 'Independent milestone verification' : 'Project task')
    await registry.relateTask({ taskPageId: id, actorId: 'owner', requestId: `associate-${index}`, expectedRevision: 0,
      projectIds: [project.projectId], dependencies: index > 4 ? [{ taskId: business[0]!, requires: 'accepted' }] : [] })
    if (index < 5) business.push(id)
    else {
      verification.push(id)
      await registry.markVerificationTask(id, { projectRunId: `historical-project-run-${index}`, projectId: project.projectId,
        kind: index % 2 === 0 ? 'delivery' : 'milestone', milestoneId: index % 2 === 0 ? null : 'milestone' })
      await registry.transitionTask(id, 'cancelled', 'owner')
    }
  }
  const mapped = [...business.slice(0, 4), ...verification]
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'draft', expectedRevision: 0,
    action: 'create_draft', plan: structuredPlan.parse({ goal: 'Count business evidence',
      phases: [{ id: 'phase', title: 'Business phase', taskIds: mapped }],
      milestones: [{ id: 'milestone', title: 'Business milestone', phaseId: 'phase', taskIds: mapped }] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'activate', expectedRevision: 1, action: 'activate' })
  const assertCounts = (current: SpaceRegistry) => {
    const overview = current.projectOverview(project.projectId, 'owner')
    expect(overview.taskIds).toEqual(business)
    expect(overview.taskCounts).toMatchObject({ total: 5, cancelled: 0 })
    expect(overview.phases[0]).toMatchObject({ taskIds: business.slice(0, 4), taskCounts: { total: 4 }, state: 'not_started' })
    expect(overview.milestones[0]).toMatchObject({ taskIds: business.slice(0, 4), taskCounts: { total: 4 }, state: 'not_started' })
    const snapshot = current.snapshot(space.id)
    expect(snapshot.pages.filter(page => page.kind === 'task')).toHaveLength(11)
    expect(snapshot.taskRelations.filter(relation => relation.projectIds.includes(project.projectId))).toHaveLength(11)
    expect(teamTasks(snapshot, new Date().toISOString()).map(row => row.id)).toEqual(business)
    const history = teamTaskPage(teamTasks(snapshot, new Date().toISOString(), true), 'history', 100, null)
    expect(new Set(history.items.map(row => row.id))).toEqual(new Set(verification))
    expect(history.items.every(row => row.verificationFor !== undefined)).toBe(true)
    expect(snapshot.taskRelations.filter(relation => verification.includes(relation.taskPageId))
      .every(relation => relation.dependencies[0]?.taskId === business[0])).toBe(true)
  }
  assertCounts(registry)
  await ctx.fiber.dispose()
  assertCounts((await boot(pool)).registry)
})

it('adopts selected milestones and task proposals exactly once across reloads', async () => {
  const { registry, ctx, pool } = await boot()
  const space = await registry.createSpace('Planning')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
    action: 'create', project: { title: 'Launch' } })
  const plan = structuredPlan.parse({ goal: 'Launch', phases: [], milestones: [{ id: 'm', title: 'Review' }],
    taskBlueprints: [{ id: 'a', title: 'Draft', objective: 'Write the draft', acceptance: ['Reviewable'], milestoneId: 'm' },
      { id: 'b', title: 'Standalone', objective: '', acceptance: [] }, { id: 'c', title: 'Excluded', objective: '', acceptance: [] }] })
  const identity = { ownerPageId: project.projectId, actorId: 'owner' }
  const draft = await registry.applyPlan({ ...identity, expectedRevision: 0, requestId: 'draft', action: 'create_draft', plan })
  const request = { ...identity, requestId: 'adopt', expectedRevision: draft.revision, action: 'adopt_draft' as const,
    selection: { draftVersion: 1, milestoneIds: ['m'], taskBlueprintIds: ['a', 'b'] } }
  await expect(registry.applyPlan({ ...request, selection: { ...request.selection, taskBlueprintIds: ['missing'] } })).rejects.toThrow()
  await expect(registry.applyPlan({ ...request, selection: { ...request.selection, milestoneIds: [] } }))
    .rejects.toThrow('Select the milestone of each linked task.')
  expect(registry.projectOverview(project.projectId, 'owner').taskIds).toHaveLength(0)
  const adopted = await registry.applyPlan(request)
  expect(adopted.draftVersion).toBeNull()
  expect(adopted.versions.at(-1)?.plan.taskBlueprints.map(item => item.id)).toEqual(['a', 'b'])
  const taskIds = registry.projectOverview(project.projectId, 'owner').taskIds
  expect(taskIds.map(id => registry.getPage(id)?.title).sort()).toEqual(['Draft', 'Standalone'])
  const linkedId = taskIds.find(id => registry.getPage(id)?.title === 'Draft')
  expect(adopted.versions.at(-1)?.plan.milestones[0]?.taskIds).toEqual([linkedId])
  expect(registry.snapshot(space.id, 'owner').taskMeta).toContainEqual(expect.objectContaining({
    pageId: linkedId, objective: 'Write the draft', acceptanceCriteria: 'Reviewable',
  }))
  await ctx.fiber.dispose()
  const restored = (await boot(pool)).registry
  expect((await restored.applyPlan(request)).activeVersion).toEqual(adopted.activeVersion)
  expect(restored.projectOverview(project.projectId, 'owner').taskIds).toEqual(taskIds)
})

it('persists a project team and objective links across restarts, deduplicating and clearing them on request', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Links')
  const link = (requestId: string, project: ProjectFields) => ({ spaceId: space.id, actorId: 'owner', action: 'create' as const,
    requestId, project: { title: 'Unverified', ...project } })
  await expect(registry.applyProject(link('no-team-owner', { teamId: ProjectTeamId('circle:research') })))
    .rejects.toMatchObject({ code: 'project/link-unverifiable', link: 'team', linkId: 'circle:research' })
  await expect(registry.applyProject(link('no-objective-owner', { objectiveIds: [ProjectObjectiveId('objective:a')] })))
    .rejects.toMatchObject({ code: 'project/link-unverifiable', link: 'objective' })
  expect(registry.snapshot(space.id).projects).toEqual([])
  const dropTeams = ctx.provide('org', { circle: (id: string) => id === 'circle:research' ? {} : undefined } as never)
  const dropObjectives = ctx.provide('objectives', { objective: (id: string) => id === 'objective:a' ? {} : undefined } as never)
  await expect(registry.applyProject(link('unknown-team', { teamId: ProjectTeamId('circle:gone') })))
    .rejects.toMatchObject({ code: 'project/link-unknown', link: 'team', linkId: 'circle:gone' })
  await expect(registry.applyProject(link('unknown-objective', { objectiveIds: [ProjectObjectiveId('objective:gone')] })))
    .rejects.toMatchObject({ code: 'project/link-unknown', link: 'objective' })
  const created = await registry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'create', requestId: 'create',
    project: { title: 'Linked', teamId: ProjectTeamId('circle:research'),
      objectiveIds: [ProjectObjectiveId('objective:a'), ProjectObjectiveId('objective:a')] } })
  expect(created).toMatchObject({ teamId: 'circle:research', objectiveIds: ['objective:a'] })
  // The owners go away: the stored links must not block other edits.
  dropTeams()
  dropObjectives()
  const renamed = await registry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'update', requestId: 'rename',
    projectId: created.projectId, expectedRevision: created.revision,
    project: { title: 'Renamed', teamId: ProjectTeamId('circle:research'), objectiveIds: [ProjectObjectiveId('objective:a')] } })
  expect(renamed).toMatchObject({ teamId: 'circle:research', objectiveIds: ['objective:a'] })
  await ctx.fiber.dispose()
  const restored = (await boot(pool)).registry
  const current = restored.projectOverview(created.projectId, 'owner')
  expect(current).toMatchObject({ teamId: 'circle:research', objectiveIds: ['objective:a'] })
  const cleared = await restored.applyProject({ spaceId: space.id, actorId: 'owner', action: 'update', requestId: 'clear',
    projectId: created.projectId, expectedRevision: current.revision, project: { teamId: null, objectiveIds: [] } })
  expect(cleared).toMatchObject({ teamId: null, objectiveIds: [] })
  await expect(restored.applyProject({ spaceId: space.id, actorId: 'owner', action: 'update', requestId: 'oversized',
    projectId: created.projectId, expectedRevision: cleared.revision,
    project: { objectiveIds: Array.from({ length: 51 }, (_, index) => ProjectObjectiveId(`objective:${index}`)) } })).rejects.toThrow()
  expect(restored.projectOverview(created.projectId, 'owner').revision).toBe(cleared.revision)
})

it('loads project metadata stored before team and objective links existed', () => {
  const stored = { spaceId: 's', pageId: 'p', revision: 1, description: '', health: 'unknown', leadPersonId: null,
    memberPersonIds: [], agentBindings: [], resourceRefs: [], status: 'active', createdAt: 'a', updatedAt: 'a', requests: [] }
  const parsed = projectRecord.parse(stored)
  expect(parsed.teamId).toBeUndefined()
  expect(parsed.objectiveIds).toBeUndefined()
})

it('binds an edit confirmation to the project fields the person saw', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Confirmed projects')
  await registry.updateSettings(space.id, space.settings.revision, { confirm: { ...space.settings.confirm, edit: 'confirm' } })
  const previewOf = async (pageId: string, previewId: string | null) => registry.previewOperation({ pageId, op: 'edit',
    actorId: 'owner', expectedHeadId: registry.getPage(pageId)?.headRevisionId ?? '', payload: { title: 'Next' }, previewId })
  // A capture creates the reserved project, which records a purpose and no links.
  const captured = await registry.captureTask({ spaceId: space.id, actorId: 'owner', requestId: 'capture', title: 'First',
    inboxProjectTitle: 'Inbox' })
  const inbox = captured.projectId
  await expect(previewOf(inbox, await previewOf(inbox, null))).resolves.toBeNull()
  const dropTeams = contexts.at(-1)?.provide('org', { circle: () => ({}) } as never)
  const dropObjectives = contexts.at(-1)?.provide('objectives', { objective: () => ({}) } as never)
  const linked = await registry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'create', requestId: 'linked',
    project: { title: 'Linked', teamId: ProjectTeamId('circle:research'), objectiveIds: [ProjectObjectiveId('objective:a')] } })
  const seen = await previewOf(linked.projectId, null)
  await registry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'update', requestId: 'unlink',
    projectId: linked.projectId, expectedRevision: linked.revision, project: { teamId: null, objectiveIds: [] } })
  await expect(previewOf(linked.projectId, seen)).rejects.toMatchObject({ code: 'confirm/required' })
  dropTeams?.()
  dropObjectives?.()
})
