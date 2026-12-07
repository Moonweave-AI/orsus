/** Space work surface on the registry: task keys, label options, activity, outcome facts, attempt stop, bulk, and project role. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'
import type { PageRecord } from '../src/spec.ts'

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

async function fixture(title = 'Cantilune Core') {
  const registry = await boot()
  const space = await registry.createSpace(title)
  const owner = await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')
  const member = await registry.inviteMember(space.id, owner.principalId, 'Grace', 'member', 'password-grace')
  const guest = await registry.inviteMember(space.id, owner.principalId, 'Linus', 'guest', 'password-linus')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Builder', duty: '', instructions: 'Build.',
    modelId: 'provider/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = async (title: string, parentId?: string) => (await registry.createPage({ spaceId: space.id, title, kind: 'task',
    bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner.principalId,
    ...parentId === undefined ? {} : { parentId } })).page
  return { registry, space, owner: owner.principalId, member: member.principalId, guest: guest.principalId, agent, task }
}

it('issues monotonic per-Space task keys and never reissues one', async () => {
  const { registry, space, owner, member, guest, task } = await fixture()
  const first = await task('First')
  const second = await task('Second')
  const note = await registry.createPage({ spaceId: space.id, title: 'Note', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '' })
  expect([registry.getPage(first.id)?.taskKey, registry.getPage(second.id)?.taskKey]).toEqual(['CAN-1', 'CAN-2'])
  expect(registry.getPage(note.page.id)?.taskKey).toBeUndefined()
  await registry.trashPage(second.id)
  await registry.purgePage(second.id)
  expect(registry.getPage((await task('Third')).id)?.taskKey).toBe('CAN-3')
  expect(registry.findTaskByKey(space.id, 'CAN-1', owner)).toBe(first.id)
  expect(registry.findTaskByKey(space.id, 'CAN-99', owner)).toBeUndefined()

  await expect(registry.setTaskKeyPrefix(space.id, 'ENG', member)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(registry.setTaskKeyPrefix(space.id, 'eng', owner)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect((await registry.setTaskKeyPrefix(space.id, 'ENG', owner)).taskKeyPrefix).toBe('ENG')
  expect(registry.getPage((await task('Fourth')).id)?.taskKey).toBe('ENG-4')
  expect(registry.getPage(first.id)?.taskKey).toBe('CAN-1')
  expect(registry.teamActivity({ spaceId: space.id, actorId: owner, limit: 10, cursor: null }).items
    .filter(item => item.action === 'task-key-prefix').map(item => item.detail)).toEqual(['ENG'])
  expect(guest).toBeTruthy()
})

it('backfills keys of tasks created before keys existed, oldest first', async () => {
  const { registry, space, owner, member, task } = await fixture('x')
  const old = await task('Old')
  const newer = await task('Newer')
  const withoutKey = ({ taskKey: _key, ...page }: PageRecord): PageRecord => page
  await registry['requirePages']().update(old.id, (page: PageRecord) => ({ ...withoutKey(page), createdAt: '2020-01-01T00:00:00.000Z' }))
  await registry['requirePages']().update(newer.id, withoutKey)
  await expect(registry.assignMissingTaskKeys(space.id, member)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await registry.assignMissingTaskKeys(space.id, owner)).toBe(2)
  expect(registry.getPage(old.id)?.taskKey).toBe('TSK-3')
  expect(registry.getPage(newer.id)?.taskKey).toBe('TSK-4')
  expect(await registry.assignMissingTaskKeys(space.id, owner)).toBe(0)
})

async function labelDatabase() {
  const base = await fixture()
  const { registry, space, owner } = base
  const database = await registry.createPage({ spaceId: space.id, actorId: owner, title: 'Tasks', kind: 'organization', bodyKind: 'prose',
    mediaType: 'text/plain', databaseDefinition: { requestId: 'tasks-db', properties: [{ name: 'Labels', type: 'multi-select' },
      { name: 'Kind', type: 'select' }, { name: 'Note', type: 'text' }], viewName: 'Table' } })
  const schema = () => registry.snapshot(space.id, owner).databases.find(row => row.pageId === database.page.id)!
  const [labels, kind, note] = schema().properties
  const row = async (title: string) => (await registry.createPage({ spaceId: space.id, actorId: owner, title, kind: 'content',
    parentId: database.page.id, bodyKind: 'prose', mediaType: 'text/plain', text: '' })).page
  return { ...base, database: database.page, schema, labels: labels!, kind: kind!, note: note!, row }
}

it('edits label options with color and rewrites rows and saved views in one transaction', async () => {
  const { registry, space, owner, member, database, schema, labels, kind, note, row } = await labelDatabase()
  const edit = (request: Partial<Parameters<typeof registry.savePropertyOption>[0]> & { name: string; color: string }) =>
    registry.savePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
      propertyId: labels.id, ...request })
  const bug = await edit({ name: 'Bug', color: 'red' })
  const ui = await edit({ name: 'UI', color: 'blue' })
  const spare = await edit({ name: 'Spare', color: 'gray' })
  expect(schema().properties[0]?.options).toEqual([{ id: bug.optionId, name: 'Bug', color: 'red' },
    { id: ui.optionId, name: 'UI', color: 'blue' }, { id: spare.optionId, name: 'Spare', color: 'gray' }])
  await expect(edit({ name: 'bug', color: 'red' })).rejects.toMatchObject({ code: 'property/invalid-value' })
  await expect(edit({ name: 'Ghost', color: 'red', optionId: 'missing' })).rejects.toMatchObject({ code: 'page/not-found' })
  await expect(registry.savePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: 0, propertyId: labels.id,
    name: 'Late', color: 'red' })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  await expect(registry.savePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: 'missing', name: 'Late', color: 'red' })).rejects.toMatchObject({ code: 'page/not-found' })
  await expect(registry.savePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: note.id, name: 'Late', color: 'red' })).rejects.toMatchObject({ code: 'property/invalid-value' })
  const recolored = await edit({ name: 'Bug', color: 'orange', optionId: bug.optionId! })
  expect(schema().properties[0]?.options?.[0]).toEqual({ id: bug.optionId, name: 'Bug', color: 'orange' })
  expect(recolored.revision).toBe(schema().revision)

  const first = await row('First')
  const second = await row('Second')
  const third = await row('Third')
  const other = await registry.createPage({ spaceId: space.id, actorId: owner, title: 'Other db', kind: 'organization', bodyKind: 'prose',
    mediaType: 'text/plain', databaseDefinition: { requestId: 'other-db', properties: [{ name: 'Labels',
      type: 'multi-select' }], viewName: 'Other' } })
  await registry.setPropertyOptions(third.id, kind.id, [], owner, null)
  await registry.setProperty(first.id, note.id, 'plain', owner, null)
  await expect(registry.savePropertyOption({ pageId: first.id, actorId: owner, expectedRevision: 0, propertyId: labels.id,
    name: 'X', color: 'red' }))
    .rejects.toMatchObject({ code: 'page/not-found' })
  expect(other.page.id).toBeTruthy()
  await registry.setPropertyOptions(first.id, labels.id, [bug.optionId!, ui.optionId!], owner, null)
  await registry.setPropertyOptions(second.id, labels.id, [spare.optionId!], owner, null)
  await expect(registry.setPropertyOptions(third.id, labels.id, ['missing'], owner,
    null)).rejects.toMatchObject({ code: 'property/invalid-value' })
  await expect(registry.setPropertyOptions(third.id, note.id, [], owner, null)).rejects.toMatchObject({ code: 'property/invalid-value' })
  await expect(registry.setPropertyOptions(third.id, 'missing', [], owner, null)).rejects.toMatchObject({ code: 'property/invalid-value' })
  const saved = await registry.saveView({ spaceId: space.id, databasePageId: database.id, name: 'Bugs', kind: 'table',
    filterPropertyId: labels.id, filterEquals: bug.optionId!, sortPropertyId: null, groupPropertyId: null,
    config: { columns: [], sort: [], filter: [{ property: labels.id, in: [bug.optionId!, spare.optionId!] }] } })
  const text = (id: string) => registry.snapshot(space.id,
    owner).propertyValues.find(value => value.pageId === id && value.propertyId === labels.id)?.text

  const merged = await registry.mergePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: labels.id, fromOptionId: bug.optionId!, intoOptionId: ui.optionId! })
  expect(merged).toMatchObject({ optionId: null, rewrittenValues: 1, rewrittenViews: 1 })
  expect(text(first.id)).toBe(JSON.stringify([ui.optionId]))
  expect(schema().properties[0]?.options?.map(option => option.name)).toEqual(['UI', 'Spare'])
  expect(registry.snapshot(space.id, owner).views.find(view => view.id === saved.id)).toMatchObject({
    filterEquals: ui.optionId, config: { filter: [{ property: labels.id, in: [ui.optionId, spare.optionId] }] } })
  await expect(registry.mergePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: labels.id,
    fromOptionId: ui.optionId!, intoOptionId: ui.optionId! })).rejects.toMatchObject({ code: 'property/invalid-value' })
  await expect(registry.mergePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: labels.id,
    fromOptionId: ui.optionId!, intoOptionId: 'missing' })).rejects.toMatchObject({ code: 'page/not-found' })

  const removed = await registry.removePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: labels.id, optionId: spare.optionId! })
  expect(removed).toMatchObject({ rewrittenValues: 1, rewrittenViews: 1 })
  expect(text(second.id)).toBeUndefined()
  expect(registry.snapshot(space.id,
    owner).views.find(view => view.id === saved.id)?.config).toMatchObject({ filter: [{ property: labels.id, in: [ui.optionId] }] })
  await expect(registry.removePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: labels.id,
    optionId: 'missing' })).rejects.toMatchObject({ code: 'page/not-found' })
  const untouched = await registry.removePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: labels.id, optionId: ui.optionId! })
  expect(untouched.rewrittenValues).toBe(1)

  await expect(registry.savePropertyOption({ pageId: database.id, actorId: 'stranger', expectedRevision: schema().revision,
    propertyId: kind.id,
    name: 'A', color: 'red' })).rejects.toBeTruthy()
  expect(member).toBeTruthy()
  await registry.savePropertyDefinition({ pageId: database.id, scope: 'database', actorId: owner, expectedRevision: schema().revision,
    propertyId: labels.id, name: 'Labels renamed', type: 'multi-select' })
  const kept = await registry.savePropertyOption({ pageId: database.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: labels.id,
    name: 'Fresh', color: 'green' })
  expect(schema().properties[0]).toMatchObject({ name: 'Labels renamed', options: [{ id: kept.optionId, name: 'Fresh' }] })
  await registry.savePropertyDefinition({ pageId: database.id, scope: 'database', actorId: owner, expectedRevision: schema().revision,
    propertyId: labels.id, name: 'Labels', type: 'text' })
  expect(schema().properties[0]?.options).toBeUndefined()
})

it('filters and groups by project and priority system fields and links non-blocking related tasks', async () => {
  const { registry, space, owner, task } = await fixture()
  const project = await registry.applyProject({ spaceId: space.id, actorId: owner, requestId: 'p', action: 'create',
    project: { title: 'Launch' } })
  const first = await task('First')
  const second = await task('Second')
  const third = await task('Third')
  await registry.relateTask({ taskPageId: first.id, actorId: owner, requestId: 'r1', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId, relatedTaskIds: [second.id, second.id] })
  expect(registry['propertyText'](first.id, '$projectId')).toBe(project.projectId)
  expect(registry['propertyText'](second.id, '$projectId')).toBe('')
  await registry.saveTask(first.id, 1, { priority: 2 })
  expect(registry['propertyText'](first.id, '$priority')).toBe('2')
  expect(registry['propertyText'](second.id, '$priority')).toBe('')
  const related = await registry.relateTask({ taskPageId: second.id, actorId: owner, requestId: 'r2', expectedRevision: 0,
    relatedTaskIds: [first.id] })
  expect(related).toMatchObject({ relatedTaskIds: [first.id], dependencies: [] })
  expect((await registry.relateTask({ taskPageId: first.id, actorId: owner, requestId: 'r3',
    expectedRevision: 1 })).relatedTaskIds).toEqual([second.id])
  await expect(registry.relateTask({ taskPageId: first.id, actorId: owner, requestId: 'r4', expectedRevision: 2,
    relatedTaskIds: [first.id] })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.relateTask({ taskPageId: first.id, actorId: owner, requestId: 'r5', expectedRevision: 2,
    relatedTaskIds: [project.projectId] })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect((await registry.relateTask({ taskPageId: third.id, actorId: owner, requestId: 'r6',
    expectedRevision: 0 })).relatedTaskIds).toEqual([])
  await registry.transitionTask(first.id, 'queued', owner)
  expect(registry.snapshot(space.id, owner).pages.find(page => page.id === first.id)?.status).toBe('queued')
})

it('records outcome, authority, source, undo command, and tool-call origin on activity rows', async () => {
  const { registry, space, owner, member, task } = await fixture()
  const work = await task('Work')
  await registry.recordActivity({ spaceId: space.id, actorId: member, action: 'task-edit', pageId: work.id, detail: 'edit',
    origin: { kind: 'session-tool-call', sessionId: 's1', toolCallId: 'c1' }, result: 'applied', kind: 'sensitive',
    allowedBy: owner, source: 'agent',
    inverse: { operation: 'task.edit', input: { taskId: work.id }, expectedRevision: 2 } })
  await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'task-note', pageId: work.id, detail: 'note',
    origin: { kind: 'session-tool-call', sessionId: 's2', toolCallId: 'c2' }, result: 'undone', inverse: { operation: 'x', input: null } })
  await expect(registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'x', pageId: 'missing',
    detail: '' })).rejects.toBeTruthy()
  const other = await registry.createSpace('Other')
  await expect(registry.recordActivity({ spaceId: other.id, actorId: owner, action: 'x', pageId: work.id,
    detail: '' })).rejects.toMatchObject({ code: 'page/forbidden' })
  const read = (actorId: string) => registry.teamActivity({ spaceId: space.id, actorId, limit: 50, cursor: null }).items
  const forMember = read(member).find(item => item.action === 'task-edit')
  expect(forMember).toMatchObject({ result: 'applied', kind: 'sensitive', allowedBy: owner, source: 'agent', undoable: true,
    toolCall: { sessionId: 's1', toolCallId: 'c1' } })
  expect(read(owner).find(item => item.action === 'task-edit')?.toolCall).toEqual({ sessionId: 's1', toolCallId: 'c1' })
  const guestView = await registry.inviteMember(space.id, owner, 'Third', 'member', 'password-third')
  expect(read(guestView.principalId).find(item => item.action === 'task-edit')?.toolCall).toBeUndefined()
  expect(read(guestView.principalId).find(item => item.action === 'task-note')).toMatchObject({ result: 'undone', undoable: false })
  expect(read('owner').find(item => item.action === 'task-note')?.toolCall).toEqual({ sessionId: 's2', toolCallId: 'c2' })
  expect(read(owner).find(item => item.action === 'task-key-prefix')).toBeUndefined()
  await registry.recordTeamActivity(space.id, owner, 'legacy', null, 'plain')
  expect(read(owner).find(item => item.action === 'legacy')).toMatchObject({ result: 'applied', undoable: false })
})

async function runningTask() {
  const base = await fixture()
  const { registry, space, owner, agent, task } = base
  const work = await task('Work')
  await registry.saveTask(work.id, 1, { objective: 'Do it', acceptanceCriteria: 'Done' })
  await registry.updatePage(work.id, { assigneeAgentId: agent.id })
  await registry.transitionTask(work.id, 'queued', owner)
  const started = await registry.startRun({ taskPageId: work.id, actorId: owner, ownerPrincipalId: agent.id, toolPreset: 'write',
    readablePageIds: [work.id] })
  return { ...base, work, run: started.run, space }
}

it('merges audit rows, attempts, and comments into one task activity and summarizes outcome facts', async () => {
  const { registry, space, owner, work, run, task } = await runningTask()
  const output = await registry.createPage({ spaceId: space.id, title: 'Report', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain',
    text: 'a\nb\n', actorId: owner })
  const next = await registry.appendRevision(output.page.id, output.revision.id, { text: 'a\nc\nd\n' })
  const binary = await registry.createPage({ spaceId: space.id, title: 'Data', kind: 'content', bodyKind: 'file', mediaType: 'image/png',
    text: null, digest: 'abc', fileName: 'x.png', byteSize: 3, actorId: owner })
  expect(registry.taskOutcomeFacts(work.id, owner)).toMatchObject({ runId: run.id, outputs: [], checks: { total: 0 } })
  await registry.registerRunArtifacts(run.id, owner, [
    { kind: 'page', pageId: output.page.id, revisionId: next.id, version: 'v1', evidence: 'ok' },
    { kind: 'file', pageId: binary.page.id, revisionId: binary.revision.id, version: 'v1', evidence: 'ok' }])
  const facts = registry.taskOutcomeFacts(work.id, owner)
  expect(facts.outputs).toEqual([
    { pageId: output.page.id, revisionId: next.id, title: 'Report', added: 2, removed: 1, binary: false },
    { pageId: binary.page.id, revisionId: binary.revision.id, title: 'Data', added: 0, removed: 0, binary: true }])
  expect(registry.taskOutcomeFacts(work.id, owner).runId).toBe(run.id)
  expect(registry.taskOutcomeFacts((await task('Idle')).id, owner)).toEqual({ taskId: expect.any(String) as string, runId: null, outputs: [],
    checks: { total: 0, byCode: [], latest: null } })

  await registry.addComment({ pageId: work.id, revisionId: registry.getPage(work.id)!.headRevisionId, authorId: owner,
    body: 'x'.repeat(400) } as never)
  const page = registry.taskActivity({ taskId: work.id, actorId: owner, limit: 2, cursor: null })
  expect(page.items).toHaveLength(2)
  const all = registry.taskActivity({ taskId: work.id, actorId: owner, limit: 50, cursor: null })
  expect(new Set(all.items.map(item => item.kind))).toEqual(new Set(['audit', 'run', 'comment']))
  expect(all.items.find(item => item.kind === 'comment')).toMatchObject({ body: 'x'.repeat(280), resolved: false })
  expect(all.items.some(item => item.kind === 'audit' && item.action.startsWith('run-'))).toBe(false)
  expect(registry.taskActivity({ taskId: work.id, actorId: owner, limit: 1, cursor: page.nextCursor }).items).toHaveLength(1)
  expect(() => registry.taskActivity({ taskId: output.page.id, actorId: owner, limit: 5, cursor: null })).toThrow('not a task')
  await registry.stopAttempt({ taskId: work.id, actorId: owner, rework: { note: 'again' } })
  await registry.transitionTask(work.id, 'queued', owner)
  const second = await registry.startRun({ taskPageId: work.id, actorId: owner,
    ownerPrincipalId: registry.getPage(work.id)!.assigneeAgentId!,
    toolPreset: 'write', readablePageIds: [work.id] })
  expect(registry.taskOutcomeFacts(work.id, owner)).toMatchObject({ runId: second.run.id, outputs: [] })
})

it('stops an attempt without cancelling the task and carries a rework note to the next attempt', async () => {
  const { registry, owner, member, guest, work, run, space } = await runningTask()
  await expect(registry.stopAttempt({ taskId: work.id, actorId: guest })).rejects.toMatchObject({ code: 'page/forbidden' })
  const stopped = await registry.stopAttempt({ taskId: work.id, actorId: owner })
  expect(stopped.run).toMatchObject({ id: run.id, phase: 'failed', failure: { code: 'stopped' } })
  expect(stopped.page.status).toBe('failed')
  expect(registry.taskOutcomeFacts(work.id, owner).checks.total).toBe(0)
  await expect(registry.stopAttempt({ taskId: work.id, actorId: owner })).rejects.toMatchObject({ code: 'illegal-transition' })
  const rework = await registry.reworkTask(work.id, owner, undefined, 'Use the new template')
  expect(rework.status).toBe('rework')
  expect(registry.snapshot(space.id, owner).taskMeta.find(meta => meta.pageId === work.id)?.reworkNote).toBe('Use the new template')
  await registry.transitionTask(work.id, 'queued', owner)
  const again = await registry.startRun({ taskPageId: work.id, actorId: owner,
    ownerPrincipalId: registry.getPage(work.id)!.assigneeAgentId!,
    toolPreset: 'write', readablePageIds: [work.id] })
  const second = await registry.stopAttempt({ taskId: work.id, actorId: owner, rework: { note: 'Second note' } }, () => {})
  expect(second.run.id).toBe(again.run.id)
  expect(second.page.status).toBe('rework')
  const note = () => registry.snapshot(space.id, owner).taskMeta.find(meta => meta.pageId === work.id)?.reworkNote
  expect(note()).toBe('Second note')
  await registry.transitionTask(work.id, 'queued', owner)
  await registry.startRun({ taskPageId: work.id, actorId: owner, ownerPrincipalId: registry.getPage(work.id)!.assigneeAgentId!,
    toolPreset: 'write', readablePageIds: [work.id] })
  await registry.stopAttempt({ taskId: work.id, actorId: owner, rework: { note: 'x' } })
  await registry.transitionTask(work.id, 'queued', owner)
  await registry.startRun({ taskPageId: work.id, actorId: owner, ownerPrincipalId: registry.getPage(work.id)!.assigneeAgentId!,
    toolPreset: 'write', readablePageIds: [work.id] })
  await registry.setRunPhase(registry['openRun'](work.id)!.id, 'failed', null, { code: 'manual', message: 'm' })
  await registry.reworkTask(work.id, owner)
  expect(note()).toBeUndefined()
  expect(member).toBeTruthy()
})

it('stops an attempt of a task that has no agreement record and keeps its rework note', async () => {
  const { registry, space, owner, agent, task } = await fixture()
  const bare = await task('Bare')
  await registry.updatePage(bare.id, { assigneeAgentId: agent.id })
  await registry.transitionTask(bare.id, 'queued', owner)
  await registry.startRun({ taskPageId: bare.id, actorId: owner, ownerPrincipalId: agent.id, toolPreset: 'write',
    readablePageIds: [bare.id] })
  await registry['requireTaskMeta']().delete(bare.id)
  await registry.stopAttempt({ taskId: bare.id, actorId: owner, rework: { note: 'Start over' } })
  expect(registry.snapshot(space.id, owner).taskMeta.find(meta => meta.pageId === bare.id)?.reworkNote).toBe('Start over')
})

it('applies bulk operations with one result and one receipt per task', async () => {
  const { registry, space, owner, member, guest, agent, task } = await fixture()
  const draft = await task('Draft')
  const queued = await task('Queued')
  await registry.assignTask(queued.id, 1, member, owner)
  const busy = await task('Busy')
  await registry.saveTask(busy.id, 1, { objective: 'Do it' })
  await registry.updatePage(busy.id, { assigneeAgentId: agent.id })
  await registry.transitionTask(busy.id, 'queued', owner)
  await registry.startRun({ taskPageId: busy.id, actorId: owner, ownerPrincipalId: agent.id, toolPreset: 'write',
    readablePageIds: [busy.id] })
  const note = (await registry.createPage({ spaceId: space.id, title: 'Note', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: '' })).page
  const elsewhere = await registry.createSpace('Other')
  const foreign = (await registry.createPage({ spaceId: elsewhere.id, title: 'Foreign', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '' })).page

  await expect(registry.bulkTasks({ spaceId: space.id, actorId: guest, requestId: 'g', operation: { kind: 'queue' }, taskIds: [draft.id] }))
    .rejects.toMatchObject({ code: 'forbidden' })
  const queue = await registry.bulkTasks({ spaceId: space.id, actorId: owner, requestId: 'q', operation: { kind: 'queue' },
    taskIds: [draft.id, queued.id, note.id, 'missing', foreign.id, draft.id] })
  expect(queue.items.map(item => item.ok)).toEqual([true, false, false, false, false])
  expect(queue.items[0]).toEqual({ taskId: draft.id, ok: true, status: 'queued' })
  expect(queue.items[1]).toMatchObject({ code: 'illegal-transition' })
  expect(queue.items[2]).toMatchObject({ code: 'not-a-task' })
  expect(queue.items[3]).toMatchObject({ code: 'page/not-found' })
  expect(queue.items[4]).toMatchObject({ code: 'page/forbidden' })
  const replay = await registry.bulkTasks({ spaceId: space.id, actorId: owner, requestId: 'q', operation: { kind: 'queue' },
    taskIds: [draft.id] })
  expect(replay.items).toEqual([{ taskId: draft.id, ok: true, status: 'queued' }])

  const assign = await registry.bulkTasks({ spaceId: space.id, actorId: owner, requestId: 'a', operation: { kind: 'assign',
    assignee: member },
  taskIds: [draft.id, busy.id] })
  expect(assign.items[0]).toMatchObject({ ok: true })
  expect(assign.items[1]).toMatchObject({ ok: false, code: 'task/active-run' })
  expect(registry.snapshot(space.id, owner).taskMeta.find(meta => meta.pageId === draft.id)?.ownerPrincipalId).toBe(member)

  const cancel = await registry.bulkTasks({ spaceId: space.id, actorId: owner, requestId: 'c', operation: { kind: 'cancel',
    reason: 'Obsolete' },
  taskIds: [queued.id, busy.id] })
  expect(cancel.items.map(item => item.ok)).toEqual([true, false])
  expect(cancel.items[1]).toMatchObject({ code: 'task/active-run' })
  expect(registry.getPage(queued.id)?.status).toBe('cancelled')
  const closed = await registry.bulkTasks({ spaceId: space.id, actorId: owner, requestId: 'a2', operation: { kind: 'assign',
    assignee: null },
  taskIds: [queued.id, draft.id] })
  expect(closed.items[0]).toMatchObject({ ok: false, code: 'illegal-transition' })
  expect(closed.items[1]).toMatchObject({ ok: true })
  const trusted = await registry.bulkTasks({ spaceId: space.id, actorId: 'owner', requestId: 'f',
    operation: { kind: 'queue' }, taskIds: [foreign.id] })
  expect(trusted.items[0]).toMatchObject({ ok: false, code: 'page/forbidden' })
  const failing = vi.spyOn(registry, 'assertPageAction').mockImplementationOnce(() => { throw new TypeError('storage offline') })
  await expect(registry.bulkTasks({ spaceId: space.id, actorId: owner, requestId: 'x', operation: { kind: 'queue' }, taskIds: [draft.id] }))
    .rejects.toThrow('storage offline')
  failing.mockRestore()
  const again = await registry.bulkTasks({ spaceId: space.id, actorId: owner, requestId: 'c2', operation: { kind: 'cancel',
    reason: 'Late' }, taskIds: [queued.id] })
  expect(again.items[0]).toMatchObject({ ok: false, code: 'illegal-transition' })
  const blank = await registry.bulkTasks({ spaceId: space.id, actorId: owner, requestId: 'c3', operation: { kind: 'cancel',
    reason: ' ' }, taskIds: [draft.id] })
  expect(blank.items[0]).toMatchObject({ ok: false, code: 'forbidden' })
  const audit = registry.teamActivity({ spaceId: space.id, actorId: owner, limit: 100, cursor: null }).items.map(item => item.action)
  expect(audit.filter(action => action === 'task-bulk-queue')).toHaveLength(1)
  expect(audit.filter(action => action === 'task-bulk-cancel')).toHaveLength(1)
})

it('requires the Space project role to author projects and keeps guests out', async () => {
  const { registry, space, owner, member, guest } = await fixture()
  registry.assertMayAuthorProjects(space.id, member)
  registry.assertMayAuthorProjects(space.id, owner)
  expect(() => { registry.assertMayAuthorProjects(space.id, guest) }).toThrow('member role')
  expect(() => { registry.assertMayAuthorProjects(space.id, 'stranger') }).toThrow('not a member')
  await registry.updateSettings(space.id, registry.getSpace(space.id)!.settings.revision, { projectMinRole: 'admin' })
  expect(() => { registry.assertMayAuthorProjects(space.id, member) }).toThrow('admin role')
  registry.assertMayAuthorProjects(space.id, owner)
})

it('requests rework with a note for a task whose agreement record is missing', async () => {
  const { registry, owner, agent, task } = await fixture()
  const bare = await task('Bare rework')
  await registry.updatePage(bare.id, { assigneeAgentId: agent.id })
  await registry.transitionTask(bare.id, 'queued', owner)
  await registry.startRun({ taskPageId: bare.id, actorId: owner, ownerPrincipalId: agent.id, toolPreset: 'write',
    readablePageIds: [bare.id] })
  await registry.stopAttempt({ taskId: bare.id, actorId: owner })
  await registry['requireTaskMeta']().delete(bare.id)
  await registry.reworkTask(bare.id, owner, undefined, 'Redo it')
  expect(registry['requireTaskMeta']().get(bare.id)?.reworkNote).toBe('Redo it')
})

it('shows no line changes against a binary baseline revision', async () => {
  const { registry, space, owner, work, run } = await runningTask()
  const binary = await registry.createPage({ spaceId: space.id, title: 'Data', kind: 'content', bodyKind: 'file', mediaType: 'image/png',
    text: null, digest: 'abc', fileName: 'x.png', byteSize: 3, actorId: owner })
  const next = await registry.appendRevision(binary.page.id, binary.revision.id, { text: 'now text\n' })
  await registry.registerRunArtifacts(run.id, owner, [
    { kind: 'page', pageId: binary.page.id, revisionId: next.id, version: 'v1', evidence: 'ok' }])
  expect(registry.taskOutcomeFacts(work.id, owner).outputs).toEqual([
    { pageId: binary.page.id, revisionId: next.id, title: 'Data', added: 1, removed: 0, binary: false }])
})
