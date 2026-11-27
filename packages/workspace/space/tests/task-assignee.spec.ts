/** Task assignee changes move the page assignee and agreement owner together, under membership checks. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { type SpaceAgentDirectory, type SpaceDirectoryAgent } from '../src/index.ts'
import { teamMembers, teamTasks } from '../src/teams.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

async function boot() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return ctx.spaceRegistry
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
