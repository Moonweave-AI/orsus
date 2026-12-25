/** Task assignee changes move the page assignee and agreement owner together, under membership checks. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { type SpaceAgentDirectory, type SpaceDirectoryAgent } from '../src/index.ts'
import { teamMembers, teamTasks } from '../src/teams.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

async function boot() {
  return (await bootWithContext()).registry
}

async function bootWithContext() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return { ctx, registry: ctx.spaceRegistry }
}

it('assigns a task to a person or AI member, notifies the new person and records who changed it', async () => {
  const registry = await boot()
  const space = await registry.createSpace('Assignees')
  const owner = await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')
  const person = await registry.inviteMember(space.id, owner.id, 'Grace', 'member', 'password-grace')
  const guest = await registry.inviteMember(space.id, owner.id, 'Linus', 'guest', 'password-linus')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Builder', duty: '', instructions: 'Build.',
    modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const { page } = await registry.createPage({ spaceId: space.id, title: 'Check totals', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', actorId: owner.principalId })
  const meta = () => registry.snapshot(space.id, owner.principalId).taskMeta.find(item => item.pageId === page.id)

  await expect(registry.assignTask(page.id, 1, guest.principalId, owner.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.assignTask(page.id, 1, 'stranger', owner.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.assignTask(page.id, 9, person.principalId, owner.principalId))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })

  const human = await registry.assignTask(page.id, meta()?.revision ?? 1, person.principalId, owner.principalId)
  expect(human.ownerPrincipalId).toBe(person.principalId)
  expect(registry.getPage(page.id)).toMatchObject({ assigneeAgentId: null, status: 'queued' })
  const notices = () => registry.snapshot(space.id, person.principalId).notices
    .filter(notice => notice.kind === 'assignment' && notice.recipientPrincipalId === person.principalId && notice.archivedAt === null)
  expect(notices()).toHaveLength(1)

  const machine = await registry.assignTask(page.id, human.revision, agent.id, owner.principalId)
  expect(machine.ownerPrincipalId).toBe(agent.id)
  expect(registry.getPage(page.id)?.assigneeAgentId).toBe(agent.id)
  expect(notices()).toHaveLength(0)

  const cleared = await registry.assignTask(page.id, machine.revision, null, owner.principalId)
  expect(cleared.ownerPrincipalId).toBeNull()
  expect(registry.getPage(page.id)?.assigneeAgentId).toBeNull()
  expect(registry.teamActivity({ spaceId: space.id, actorId: owner.principalId, limit: 50, cursor: null }).items
    .filter(item => item.action === 'task-assigned').map(item => item.actorId))
    .toEqual([owner.principalId, owner.principalId, owner.principalId])
})

/** A directory over mutable rows, standing where the organization's agent registry registers. */
function directoryOf(rows: Map<string, SpaceDirectoryAgent[]>): SpaceAgentDirectory {
  return { list: spaceId => rows.get(spaceId) ?? [] }
}

async function directorySetup() {
  const registry = await boot()
  const space = await registry.createSpace('Directory')
  const owner = await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')
  const anchor = async (spaceId: string, actorId: string) => (await registry.createPage({ spaceId, title: 'Scout',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId })).page.id
  const pageId = await anchor(space.id, owner.principalId)
  const rows = new Map<string, SpaceDirectoryAgent[]>()
  const set = (status: SpaceDirectoryAgent['status'], spaceId: string = space.id, id = 'scout', page = pageId) => {
    rows.set(spaceId, [{ id, name: 'Scout', pageId: page, status }])
  }
  set('active')
  const dispose = registry.registerAgentDirectory(directoryOf(rows))
  const task = async (title: string) => (await registry.createPage({ spaceId: space.id, title, kind: 'task',
    bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner.principalId })).page.id
  const revision = (id: string) => registry.snapshot(space.id, owner.principalId).taskMeta
    .find(item => item.pageId === id)?.revision ?? 1
  return { registry, space, owner, rows, set, dispose, task, revision, anchor, pageId }
}

it('assigns a directory agent without making it a member, principal, agent record or grant holder', async () => {
  const { registry, space, owner, task, revision } = await directorySetup()
  const pageId = await task('Survey the market')
  const before = registry.snapshot(space.id, owner.principalId)
  const saved = await registry.assignTask(pageId, revision(pageId), 'scout', owner.principalId)
  expect(saved.ownerPrincipalId).toBe('scout')
  expect(registry.getPage(pageId)).toMatchObject({ assigneeAgentId: 'scout', status: 'draft' })
  const after = registry.snapshot(space.id, owner.principalId)
  expect([after.agents, after.members, after.principals, after.grants])
    .toEqual([before.agents, before.members, before.principals, before.grants])
  expect(after.directoryAgents).toEqual([expect.objectContaining({ id: 'scout', name: 'Scout', status: 'active' })])
  expect(teamMembers(after).find(member => member.id === 'scout')).toMatchObject({ kind: 'ai', name: 'Scout', directory: true })
  expect(teamTasks(after, new Date().toISOString()).find(row => row.id === pageId))
    .toMatchObject({ assigneeId: 'scout', human: false, humanActions: [] })
  expect(after.notices.filter(notice => notice.kind === 'assignment' && notice.pageId === pageId)).toHaveLength(1)
  const created = await registry.createPage({ spaceId: space.id, title: 'New work', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', actorId: owner.principalId, requestId: 'directory-create', assigneeAgentId: 'scout',
    taskAgreement: { requestId: 'directory-create', objective: 'New work', acceptanceCriteria: '' } })
  expect(registry.getPage(created.page.id)?.assigneeAgentId).toBe('scout')
})

it('refuses an archived or paused directory agent and keeps its earlier assignment readable', async () => {
  const { registry, space, owner, set, task, revision } = await directorySetup()
  const held = await task('Earlier work')
  await registry.assignTask(held, revision(held), 'scout', owner.principalId)
  const next = await task('Later work')
  for (const status of ['paused', 'archived'] as const) {
    set(status)
    await expect(registry.assignTask(next, revision(next), 'scout', owner.principalId))
      .rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(registry.updatePage(next, { assigneeAgentId: 'scout' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(registry.createPage({ spaceId: space.id, title: `Refused ${status}`, kind: 'task', bodyKind: 'prose',
      mediaType: 'text/markdown', text: '', actorId: owner.principalId, assigneeAgentId: 'scout' }))
      .rejects.toMatchObject({ code: 'page/forbidden' })
  }
  const snapshot = registry.snapshot(space.id, owner.principalId)
  expect(registry.getPage(held)?.assigneeAgentId).toBe('scout')
  expect(teamMembers(snapshot).find(member => member.id === 'scout')).toMatchObject({ name: 'Scout', status: 'archived' })
  await expect(registry.assignTask(held, revision(held), null, owner.principalId)).resolves.toMatchObject({ ownerPrincipalId: null })
  expect(teamMembers(registry.snapshot(space.id, owner.principalId)).some(member => member.id === 'scout')).toBe(false)
})

it('refuses a directory agent of another Space, even when its directory lists it under this Space', async () => {
  const { registry, owner, rows, space, set, task, revision, anchor } = await directorySetup()
  const other = await registry.createSpace('Elsewhere')
  const otherOwner = await registry.inviteMember(other.id, null, 'Olive', 'owner', 'password-olive')
  const foreignPage = await anchor(other.id, otherOwner.principalId)
  const pageId = await task('Local work')
  rows.delete(space.id)
  set('active', other.id, 'outsider', foreignPage)
  await expect(registry.assignTask(pageId, revision(pageId), 'outsider', owner.principalId))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  set('active', space.id, 'outsider', foreignPage)
  await expect(registry.assignTask(pageId, revision(pageId), 'outsider', owner.principalId))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.snapshot(space.id, owner.principalId).directoryAgents).toEqual([])
})

it('gives an active directory agent the standing of a member, and none once it is paused', async () => {
  const { registry, space, set } = await directorySetup()
  const ask = () => registry.requestPageAccess(
    { spaceId: space.id, kind: 'session', pageId: 'talk', requesterId: 'scout', level: 'write' })
  await expect(ask()).rejects.toMatchObject({ code: 'access-request/already-readable' })
  set('paused')
  await expect(ask()).rejects.toMatchObject({ code: 'space/not-member' })
})

it('hides and refuses a directory agent whose anchor page the actor cannot read', async () => {
  const { registry, space, owner, task, revision, pageId: anchorId } = await directorySetup()
  const person = await registry.inviteMember(space.id, owner.principalId, 'Grace', 'member', 'password-grace')
  const pageId = await task('Shared work')
  await registry.setAudience(anchorId, 'private', owner.principalId)
  expect(registry.snapshot(space.id, person.principalId).directoryAgents).toEqual([])
  await expect(registry.assignTask(pageId, revision(pageId), 'scout', person.principalId))
    .rejects.toMatchObject({ code: 'page/forbidden' })
})

it('refuses a run for a directory agent and for its stored assignment after the directory is removed', async () => {
  const { registry, space, owner, dispose, task, revision } = await directorySetup()
  const pageId = await task('Unrunnable work')
  await registry.assignTask(pageId, revision(pageId), 'scout', owner.principalId)
  await registry.saveTask(pageId, revision(pageId), { objective: 'Survey' })
  await registry.transitionTask(pageId, 'queued', owner.principalId)
  const start = () => registry.startRun({ taskPageId: pageId, ownerPrincipalId: 'scout', actorId: owner.principalId,
    readablePageIds: [pageId], toolPreset: 'read' })
  await expect(start()).rejects.toThrow('task runs are not available for this assignee')
  dispose()
  await expect(start()).rejects.toThrow('task runs are not available for this assignee')
  await expect(registry.assignTask(await task('After removal'), 1, 'scout', owner.principalId))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.snapshot(space.id, owner.principalId).workSets).toEqual([])
})

it('keeps the assignee of anything but an open, active, unreviewed task unchanged', async () => {
  const { registry, ctx } = await bootWithContext()
  const space = await registry.createSpace('Refusals')
  const owner = await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')
  const person = await registry.inviteMember(space.id, owner.principalId, 'Grace', 'member', 'password-grace')
  const agent = (spaceId: string, name: string, mayOwnTasks = true) => registry.upsertAgent({ spaceId, name, duty: '',
    instructions: 'Build.', modelId: 'provider/model', toolPreset: 'read', mayOwnTasks, avatar: { kind: 'monogram' } })
  const builder = await agent(space.id, 'Builder')
  const observer = await agent(space.id, 'Observer', false)
  const elsewhere = await registry.createSpace('Other')
  const outsider = await agent(elsewhere.id, 'Outsider')
  const create = async (title: string, kind: 'task' | 'content' = 'task') => (await registry.createPage({ spaceId: space.id,
    title, kind, bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner.principalId })).page.id
  const revision = (id: string) => registry.snapshot(space.id, owner.principalId).taskMeta
    .find(item => item.pageId === id)?.revision ?? 1
  const assign = (id: string, assignee: string | null) => registry.assignTask(id, revision(id), assignee, owner.principalId)

  const note = await create('Note', 'content')
  await expect(assign(note, person.principalId)).rejects.toMatchObject({ code: 'not-a-task' })
  const work = await create('Work')
  for (const ineligible of [observer.id, outsider.id]) {
    await expect(assign(work, ineligible)).rejects.toThrow('this AI member cannot own the task')
  }
  const held = await assign(work, person.principalId)
  await expect(assign(work, person.principalId)).resolves.toEqual(held)
  await registry.transitionTask(work, 'running', owner.principalId)
  await expect(assign(work, builder.id)).rejects.toThrow('work started by a person cannot move to an AI member')
  for (const status of ['review', 'cancelled', 'done'] as const) {
    await ctx.storageDomain.get('space')?.table('pages').update(work, page => ({ ...(page as object), status }))
    await expect(assign(work, null)).rejects.toMatchObject({ code: 'illegal-transition' })
  }
  await ctx.storageDomain.get('space')?.table('pages').update(work, page => ({ ...(page as object), status: 'queued' }))
  await registry.startRun({ taskPageId: work, ownerPrincipalId: 'worker', readablePageIds: [], toolPreset: 'read' })
  await expect(assign(work, null)).rejects.toMatchObject({ code: 'task/active-run' })

  const trashed = await create('Trashed')
  await registry.trashPage(trashed)
  await expect(assign(trashed, person.principalId)).rejects.toThrow('restore the task before changing its assignee')

  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project', action: 'create',
    project: { title: 'Verified' } })
  const check = await create('Check')
  await registry.relateTask({ taskPageId: check, actorId: 'owner', requestId: 'relate', expectedRevision: 0,
    projectIds: [project.projectId], dependencies: [] })
  await registry.markVerificationTask(check, { projectRunId: 'project-run', projectId: project.projectId,
    kind: 'delivery', milestoneId: null })
  await expect(assign(check, person.principalId)).rejects.toThrow('a verification task keeps the assignee')
})

it('reports a lost activity record without failing the stored assignee change', async () => {
  const { registry, ctx } = await bootWithContext()
  const space = await registry.createSpace('Activity')
  const owner = await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')
  const task = (await registry.createPage({ spaceId: space.id, title: 'Work', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', actorId: owner.principalId })).page.id
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const failure = new Error('activity storage is full')
  vi.spyOn(registry, 'recordTeamActivity').mockRejectedValue(failure)
  await expect(registry.assignTask(task, 1, owner.principalId, owner.principalId))
    .resolves.toMatchObject({ ownerPrincipalId: owner.principalId })
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('the task change remains saved'), failure)
})

it('lets a directory agent own tasks and content only, and shows it as a participant while it is usable', async () => {
  const { registry, space, owner, set, task, revision, pageId } = await directorySetup()
  const create = (kind: 'content' | 'organization') => registry.createPage({ spaceId: space.id, title: `Owned ${kind}`, kind,
    bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner.principalId, assigneeAgentId: 'scout' })
  await expect(create('organization')).rejects.toThrow('the selected member cannot own this record')
  await expect(create('content')).resolves.toBeDefined()
  await expect(registry.createPage({ spaceId: space.id, title: 'No actor', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', assigneeAgentId: 'scout' })).resolves.toBeDefined()

  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project', action: 'create',
    project: { title: 'Survey' } })
  const work = await task('Survey')
  await registry.assignTask(work, revision(work), 'scout', owner.principalId)
  await registry.relateTask({ taskPageId: work, actorId: 'owner', requestId: 'relate', expectedRevision: 0,
    projectIds: [project.projectId], dependencies: [] })
  const participant = () => registry.projectOverview(project.projectId, owner.principalId).participants
    .find(item => item.principalId === 'scout')
  expect(participant()).toMatchObject({ kind: 'ai' })
  set('archived')
  expect(participant()).toBeUndefined()
  set('active')
  await registry.trashPage(pageId)
  expect(participant()).toBeUndefined()
})

it('announces directory changes only for a Space that exists', async () => {
  const { registry, ctx } = await bootWithContext()
  const space = await registry.createSpace('Announced')
  const changed: string[] = []
  ctx.on('space/changed', (event) => { changed.push(`${event.spaceId} ${event.reason}`) })
  registry.refreshAgentDirectory('missing')
  registry.refreshAgentDirectory(space.id)
  expect(changed).toEqual([`${space.id} agent-directory`])
})

it('lists team members from a snapshot that carries no directory', async () => {
  const { registry, space, owner } = await directorySetup()
  const { directoryAgents: _directoryAgents, ...snapshot } = registry.snapshot(space.id, owner.principalId)
  expect(teamMembers(snapshot).map(member => member.id)).not.toContain('scout')
})

it('names the directory agents that wrote comments, with or without an anchor page, only to who may see them', async () => {
  const { registry, space, owner, rows, pageId: anchorId } = await directorySetup()
  const person = await registry.inviteMember(space.id, owner.principalId, 'Grace', 'member', 'password-grace')
  rows.set(space.id, [
    { id: 'scout', name: 'Scout', pageId: anchorId, status: 'active' },
    { id: 'rover', name: 'Rover', pageId: 'persona-outside-the-ledger', status: 'archived' },
    { id: 'silent', name: 'Silent', pageId: 'persona-silent', status: 'active' },
  ])
  const { page } = await registry.createPage({ spaceId: space.id, title: 'Notes', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', actorId: owner.principalId })
  for (const authorId of ['scout', 'rover']) {
    await registry.addComment({ pageId: page.id, revisionId: page.headRevisionId, anchor: 'page', anchorUnit: 'page',
      body: 'Checked.', authorId }, owner.principalId)
  }
  const names = (viewer: string) => registry.snapshot(space.id, viewer).commentAuthors
  expect(names(owner.principalId)).toEqual([{ id: 'scout', name: 'Scout' }, { id: 'rover', name: 'Rover' }])
  await registry.setAudience(anchorId, 'private', owner.principalId)
  expect(names(person.principalId)).toEqual([{ id: 'rover', name: 'Rover' }])
})
