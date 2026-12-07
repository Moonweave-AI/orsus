import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { SpaceStateError } from '../src/index.ts'
import { contentReferenceLink } from '../src/references.ts'

async function boot() {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  return { ctx, space: ctx.spaceRegistry }
}

describe('Registry page lifecycle scenarios', () => {
  const contexts: Context[] = []

  afterEach(async () => {
    for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  })

  async function bootSpace() {
    const { ctx, space } = await boot()
    contexts.push(ctx)
    const created = await space.createSpace('Lifecycle')
    return { space, spaceId: created.id }
  }

  it('keeps a purged page purged when it is trashed, restored, edited, or restored from a revision', async () => {
    const { space, spaceId } = await bootSpace()
    const { page, revision } = await space.createPage({
      spaceId, title: 'Draft', kind: 'content', bodyKind: 'prose', mediaType: 'text/html', text: 'body',
    })
    const purged = await space.purgePage(page.id)
    expect(purged.lifecycle).toBe('purged')
    const head = space.getPage(page.id)!.headRevisionId

    await expect(space.trashPage(page.id)).rejects.toMatchObject({ code: 'page/not-found', message: 'a purged page cannot be restored' })
    await expect(space.untrashPage(page.id)).rejects.toThrow('a purged page cannot be restored')
    await expect(space.appendRevision(page.id, head, { text: 'new' }))
      .rejects.toThrow('a purged page cannot be edited or restored')
    await expect(space.restoreRevision(page.id, revision.id))
      .rejects.toBeInstanceOf(SpaceStateError)

    const after = space.getPage(page.id)!
    expect(after.lifecycle).toBe('purged')
    expect(after.headRevisionId).toBe(head)
    expect(space.listRevisions(page.id).every(row => row.text === null)).toBe(true)
  })

  it('freezes a resolved discussion against reply-state changes and refuses edits to deleted comments', async () => {
    const { space, spaceId } = await bootSpace()
    const { page, revision } = await space.createPage({
      spaceId, title: 'Review', kind: 'content', bodyKind: 'prose', mediaType: 'text/html', text: 'text',
    })
    const root = await space.addComment({ pageId: page.id, revisionId: revision.id, anchor: 'page', body: 'root', authorId: 'owner' })
    const child = await space.addComment({
      pageId: page.id, revisionId: revision.id, anchor: 'page', body: 'child', authorId: 'owner', parentId: root.comment.id,
    })

    const marked = await space.markReply(child.comment.id, 'pending', null, 'session-a')
    expect(marked).toMatchObject({ replyState: 'pending', sessionId: 'session-a' })

    await space.resolveComment(child.comment.id, true, 'owner')
    const frozen = await space.markReply(child.comment.id, 'failed', 'late failure', 'session-b')
    expect(frozen.replyState).toBe('pending')
    expect(frozen.sessionId).toBe('session-a')
    expect(space.listComments(page.id).find(row => row.id === child.comment.id)).toMatchObject({ replyState: 'pending', replyError: null })

    await space.resolveComment(root.comment.id, false, 'owner')
    const removed = await space.deleteComment(child.comment.id, 'owner')
    expect(removed).toMatchObject({ body: '', replyState: 'none' })
    await expect(space.editComment(child.comment.id, 'again', 'owner', '')).rejects.toThrow('the comment has been deleted')
    await expect(space.deleteComment(child.comment.id, 'owner')).rejects.toThrow('the comment has been deleted')
    await expect(space.resolveComment(child.comment.id, true, 'owner')).resolves.toMatchObject({ id: root.comment.id, resolvedBy: 'owner' })

    await space.deleteComment(root.comment.id, 'owner')
    await expect(space.resolveComment(root.comment.id, false, 'owner')).rejects.toThrow('the comment has been deleted')
  })

  async function bootDatabase() {
    const { space, spaceId } = await bootSpace()
    const database = await space.createPage({
      spaceId, title: 'Table', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '', organizationRole: 'database',
    })
    const defined = await space.defineDatabase(database.page.id, [{ name: 'Status', type: 'select' }], 'owner')
    return { space, spaceId, database: database.page, defined }
  }

  it('refuses a second database definition and a view that leaves its database or space', async () => {
    const { space, spaceId, database, defined } = await bootDatabase()
    await expect(space.defineDatabase(database.id, [{ name: 'Other', type: 'select' }], 'owner'))
      .rejects.toMatchObject({ code: 'page/revision-conflict', message: 'database already exists' })
    expect(space.snapshot(spaceId).databases.find(row => row.pageId === database.id)?.properties).toHaveLength(1)

    const elsewhere = await space.createSpace('Elsewhere')
    const base = {
      name: 'Board', kind: 'board' as const, filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
    }
    await expect(space.saveView({ ...base, spaceId: elsewhere.id, databasePageId: database.id }))
      .rejects.toThrow('database does not exist in this space')
    await expect(space.saveView({ ...base, spaceId, databasePageId: 'missing-page' }))
      .rejects.toThrow('database does not exist in this space')
    const other = await space.createPage({
      spaceId, title: 'Second', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '', organizationRole: 'database',
    })
    await space.defineDatabase(other.page.id, [{ name: 'Phase', type: 'select' }], 'owner')
    await expect(space.saveView({ ...base, spaceId, databasePageId: other.page.id }, defined.view.id))
      .rejects.toThrow('a view cannot change its database')
  })

  it('runs automations only for their own property and refuses new automation on a trashed database', async () => {
    const { space, spaceId, database, defined } = await bootDatabase()
    const second = await space.addProperty(database.id, 'Notes', 'text', 'owner', defined.database.revision)
    if (second.database === null) throw new Error('column unexpectedly requires confirmation')
    const [status, notes] = second.database.properties
    const agent = await space.upsertAgent({
      spaceId, name: 'Scribe', duty: '', instructions: '', modelId: 'cantilune/default',
      toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' }, shareLevel: 'interact',
    })
    await space.addTrigger(spaceId, database.id, status!.id, agent.id)
    const row = await space.submitForm(database.id, 'Row', [{ propertyId: notes!.id, text: 'quiet' }], null)
    expect(space.listComments(row.id)).toEqual([])
    await space.submitForm(database.id, 'Loud', [{ propertyId: status!.id, text: 'go' }], null)
    expect(space.snapshot(spaceId).comments.map(comment => comment.body)).toEqual(['@Scribe go'])

    await expect(space.submitForm(database.id, 'Bad', [{ propertyId: 'gone', text: 'x' }], null))
      .rejects.toThrow('form property no longer exists')

    await space.trashPage(database.id)
    await expect(space.addTrigger(spaceId, database.id, notes!.id, agent.id))
      .rejects.toThrow('automation requires an active schema owner')
  })

  it('marks shared notices read, then archives them without losing the first read time', async () => {
    const { space, spaceId } = await bootSpace()
    const { page, revision } = await space.createPage({
      spaceId, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/html', text: 'text',
    })
    const member = await space.inviteMember(spaceId, null, 'Reader', 'member', 'secret')
    await space.addComment({ pageId: page.id, revisionId: revision.id, anchor: 'page', body: 'for all', authorId: 'owner' })
    await space.addComment({
      pageId: page.id, revisionId: revision.id, anchor: 'page', body: 'for reader', authorId: 'owner',
      mentionedPrincipalIds: [member.principalId],
    })
    const open = (viewer: string) => space.snapshot(spaceId, viewer).notices.filter(notice => notice.archivedAt === null)
    expect(open('owner')).toHaveLength(2)
    expect(open(member.principalId)).toHaveLength(3)

    expect(await space.markNotices(spaceId, false, 'owner')).toBe(2)
    const readAt = space.snapshot(spaceId).notices.find(notice => notice.recipientPrincipalId === null)!.readAt
    expect(readAt).not.toBeNull()
    const targeted = space.snapshot(spaceId, member.principalId).notices
      .find(notice => notice.recipientPrincipalId === member.principalId)
    expect(targeted!.readAt).toBeNull()

    expect(await space.markNotices(spaceId, true, 'owner')).toBe(2)
    const shared = space.snapshot(spaceId).notices.filter(notice => notice.recipientPrincipalId === null)
    expect(shared.every(notice => notice.archivedAt !== null && notice.readAt === readAt)).toBe(true)
    expect(await space.markNotices(spaceId, true, 'owner')).toBe(0)

    expect(await space.markNotices(spaceId, true, member.principalId)).toBe(1)
    expect(open(member.principalId)).toEqual([])
  })

  it('hides an AI member conversation binding while its space is archived and restores it on reopen', async () => {
    const { space, spaceId } = await bootSpace()
    const agent = await space.upsertAgent({
      spaceId, name: 'Scribe', duty: '', instructions: '', modelId: 'cantilune/default',
      toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' },
    })
    await space.attachAgentSession(agent.id, 'session-archive')
    expect(space.sessionBindings('owner').map(binding => binding.sessionId)).toEqual(['session-archive'])

    await space.setArchived(spaceId, true)
    expect(space.sessionBindings('owner')).toEqual([])

    await space.setArchived(spaceId, false)
    expect(space.sessionBindings('owner').map(binding => binding.sessionId)).toEqual(['session-archive'])
  })

  it('narrows search by author, parent and age, and searches a member only through text they may read', async () => {
    const { space, spaceId } = await bootSpace()
    const folder = await space.createPage({
      spaceId, title: 'Folder', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'needle at root',
    })
    const child = await space.createPage({
      spaceId, title: 'Child', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'needle in child', parentId: folder.page.id,
    })
    const member = await space.inviteMember(spaceId, null, 'Reader', 'member', 'secret')
    const memberPage = await space.createPage({
      spaceId, title: 'Mine', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'needle by member',
      actorId: member.principalId,
    })

    const all = space.search(spaceId, 'needle').map(hit => hit.pageId).sort()
    expect(all).toEqual([folder.page.id, child.page.id, memberPage.page.id].sort())
    expect(space.search(spaceId, 'needle', null, { parentId: folder.page.id }).map(hit => hit.pageId)).toEqual([child.page.id])
    expect(space.search(spaceId, 'needle', null, { createdBy: member.principalId }).map(hit => hit.pageId)).toEqual([memberPage.page.id])
    expect(space.search(spaceId, 'needle', null, { since: '9999-01-01T00:00:00.000Z' })).toEqual([])
    expect(space.search(spaceId, '   ')).toEqual([])

    expect(space.search(spaceId, 'needle', member.principalId).map(hit => hit.pageId).sort()).toEqual(all)
    await space.purgePage(child.page.id)
    expect(space.search(spaceId, 'needle', member.principalId).map(hit => hit.pageId).sort())
      .toEqual([folder.page.id, memberPage.page.id].sort())
    expect(space.search(spaceId, 'child', member.principalId).map(hit => hit.pageId)).toEqual([child.page.id])
  })

  it('pages revision history newest first and rejects a malformed cursor', async () => {
    const { space, spaceId } = await bootSpace()
    const { page, revision } = await space.createPage({
      spaceId, title: 'History', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'one',
    })
    const second = await space.appendRevision(page.id, revision.id, { text: 'two' })
    await space.appendRevision(page.id, second.id, { text: 'three' })

    const first = space.pageRevisions(page.id, 'owner', 2, null)
    expect(first.items.map(item => item.sequence)).toEqual([3, 2])
    expect(first.nextBeforeSequence).toBe(2)
    expect(first.items.every(item => !('text' in item) && !('blocks' in item))).toBe(true)
    const rest = space.pageRevisions(page.id, 'owner', 2, first.nextBeforeSequence)
    expect(rest.items.map(item => item.sequence)).toEqual([1])
    expect(rest.nextBeforeSequence).toBeNull()
    for (const cursor of [0, -1, 1.5]) {
      expect(() => space.pageRevisions(page.id, 'owner', 2, cursor)).toThrow('the revision cursor must be a positive integer')
    }
  })

  it('pages team activity newest first, filters by member, and requires membership', async () => {
    const { space, spaceId } = await bootSpace()
    const outsider = await space.inviteMember(spaceId, null, 'Out', 'member', 'secret')
    await space.removeMember(spaceId, 'owner', outsider.principalId)
    await space.recordTeamActivity(spaceId, 'owner', 'first', null, 'one')
    await space.recordTeamActivity(spaceId, 'owner', 'second', null, 'two')
    await space.recordTeamActivity(spaceId, 'other-actor', 'third', null, 'three')

    const page1 = space.teamActivity({ spaceId, actorId: 'owner', limit: 2, cursor: null })
    expect(page1.items).toHaveLength(2)
    expect(page1.nextCursor).toBe(page1.items[1]!.id)
    const page2 = space.teamActivity({ spaceId, actorId: 'owner', limit: 2, cursor: page1.nextCursor })
    expect(page2.nextCursor).toBeNull()
    const seen = [...page1.items, ...page2.items].map(item => item.id)
    expect(new Set(seen).size).toBe(seen.length)
    expect(space.teamActivity({ spaceId, actorId: 'owner', memberId: 'other-actor', limit: 5, cursor: null }).items
      .map(item => item.action)).toEqual(['third'])
    expect(() => space.teamActivity({ spaceId, actorId: outsider.principalId, limit: 5, cursor: null }))
      .toThrow('activity requires current space membership')
  })

  it('refuses activity for a page in another space and a mention of an inactive member', async () => {
    const { space, spaceId } = await bootSpace()
    const elsewhere = await space.createSpace('Elsewhere')
    const foreign = await space.createPage({
      spaceId: elsewhere.id, title: 'Foreign', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'x',
    })
    await expect(space.recordTeamActivity(spaceId, 'owner', 'noted', foreign.page.id, 'detail'))
      .rejects.toThrow('activity target belongs to another space')
    expect(space.teamActivity({ spaceId, actorId: 'owner', limit: 5, cursor: null }).items).toEqual([])

    const { page, revision } = await space.createPage({
      spaceId, title: 'Local', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'x',
    })
    const gone = await space.inviteMember(spaceId, null, 'Gone', 'member', 'secret')
    await space.removeMember(spaceId, 'owner', gone.principalId)
    await expect(space.addComment({
      pageId: page.id, revisionId: revision.id, anchor: 'page', body: 'hello', authorId: 'owner', mentionedPrincipalIds: [gone.principalId],
    })).rejects.toThrow('a mention must identify an active space member')
    expect(space.listComments(page.id)).toEqual([])
  })

  it('refuses collaboration with an archived AI member', async () => {
    const { space, spaceId } = await bootSpace()
    const settings = {
      spaceId, duty: '', instructions: '', modelId: 'provider/model', toolPreset: 'read' as const, mayOwnTasks: true,
      avatar: { kind: 'monogram' as const },
    }
    const a = await space.upsertAgent({ ...settings, name: 'First' })
    const b = await space.upsertAgent({ ...settings, name: 'Second', collaboratorIds: [a.id] })
    space.assertCollaborator(a.id, b.id, 'owner')
    await space.setAgentStatus(b.id, 'archived')
    expect(() => { space.assertCollaborator(a.id, b.id, 'owner') }).toThrow('the collaborating AI member is unavailable')
  })

  it('copies a database with its views onto remapped columns when the page is duplicated', async () => {
    const { space, spaceId, database, defined } = await bootDatabase()
    const [status] = defined.database.properties
    const configured = await space.saveView({
      spaceId, databasePageId: database.id, name: 'Chart', kind: 'chart', filterPropertyId: status!.id, filterEquals: 'open',
      sortPropertyId: status!.id, groupPropertyId: status!.id, chartPropertyId: status!.id,
    })
    const copy = await space.duplicatePage(database.id)
    const copied = space.snapshot(spaceId).databases.find(row => row.pageId === copy.page.id)!
    expect(copied.properties).toHaveLength(1)
    const [copiedStatus] = copied.properties
    expect(copiedStatus!.id).not.toBe(status!.id)
    expect(copiedStatus!.name).toBe('Status')
    const copiedViews = space.snapshot(spaceId).views.filter(view => view.databasePageId === copy.page.id)
    const chart = copiedViews.find(view => view.name === configured.name)!
    expect([chart.filterPropertyId, chart.sortPropertyId, chart.groupPropertyId, chart.chartPropertyId])
      .toEqual([copiedStatus!.id, copiedStatus!.id, copiedStatus!.id, copiedStatus!.id])
    expect(chart.filterEquals).toBe('open')
  })

  it('rejects column edits on a page that is not a database and automation checks on non-task pages', async () => {
    const { space, spaceId } = await bootSpace()
    const note = await space.createPage({
      spaceId, title: 'Plain', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'x',
    })
    await expect(space.addProperty(note.page.id, 'Col', 'text', 'owner', 0)).rejects.toThrow('page is not a database')
    expect(() => space.taskOutputPageIds(note.page.id, 'owner')).toThrow('output destinations require a task')
    expect(space.isTaskDependencySatisfied({ taskId: note.page.id, requires: 'accepted' }, 'owner')).toBe(false)
  })

  it('expires a sign-in token after its twelve hour lifetime', async () => {
    const { space, spaceId } = await bootSpace()
    const member = await space.inviteMember(spaceId, null, 'Reader', 'member', 'secret')
    const login = await space.login(spaceId, 'Reader', 'secret')
    expect(login.principalId).toBe(member.principalId)
    expect(space.whoami(login.token)).toMatchObject({ principalId: member.principalId, spaceId })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 13 * 60 * 60 * 1000 })
    try {
      expect(space.whoami(login.token)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
    expect(space.whoami(login.token)).toMatchObject({ principalId: member.principalId })
  })

  it('lets a member edit only their own comment and keeps names consistent across spaces', async () => {
    const { space, spaceId } = await bootSpace()
    const { page, revision } = await space.createPage({
      spaceId, title: 'Thread', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'x',
    })
    const author = await space.inviteMember(spaceId, null, 'Author', 'member', 'secret')
    const peer = await space.inviteMember(spaceId, null, 'Peer', 'member', 'secret')
    const written = await space.addComment({
      pageId: page.id, revisionId: revision.id, anchor: 'page', body: 'mine', authorId: author.principalId,
    })
    await expect(space.editComment(written.comment.id, 'hijack', peer.principalId, 'mine'))
      .rejects.toThrow('only the author or an administrator may edit this comment')
    await expect(space.editComment(written.comment.id, 'by admin', 'owner', 'mine')).resolves.toMatchObject({ body: 'by admin' })
    await expect(space.editComment(written.comment.id, 'by author', author.principalId, 'by admin'))
      .resolves.toMatchObject({ body: 'by author' })

    await expect(space.setDisplayName(spaceId, 'unknown-principal', 'Name')).rejects.toThrow("principal 'unknown-principal' does not exist")
    const elsewhere = await space.createSpace('Elsewhere')
    await space.setDisplayName(elsewhere.id, author.principalId, 'Renamed')
    expect(space.getPrincipal(author.principalId)?.displayName).toBe('Renamed')
    expect(space.listMembers(spaceId).find(member => member.principalId === author.principalId)).toBeDefined()
    await expect(space.login(spaceId, 'Author', 'secret')).resolves.toMatchObject({ name: 'Author' })
  })

  it('refuses writes once the Registry is closing', async () => {
    const { ctx, space } = await boot()
    await space.createSpace('Before close')
    await ctx.fiber.dispose()
    await expect(space.createSpace('After close')).rejects.toMatchObject({ code: 'forbidden', message: 'space registry is closing' })
  })

  it('refuses project access for an unknown mount and external sync on a non-external page', async () => {
    const { space, spaceId } = await bootSpace()
    expect(() => space.authorizeMount('missing-mount', 'owner')).toThrow('the linked project is unavailable')
    const note = await space.createPage({
      spaceId, title: 'Plain', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'x',
    })
    await expect(space.syncExternal(note.page.id, note.revision.id, 'https://example.test/a', null, 'digest', 'owner', 'body'))
      .rejects.toThrow('page is not an external resource')
    expect(space.listRevisions(note.page.id)).toHaveLength(1)
  })

  async function startHeldRun(space: SpaceRegistry, spaceId: string, ownerPrincipalId: string) {
    const task = await space.createPage({ spaceId, title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    await space.transitionTask(task.page.id, 'queued', 'owner')
    const started = await space.startRun({
      taskPageId: task.page.id, ownerPrincipalId, readablePageIds: [task.page.id], toolPreset: 'read', hold: true,
    })
    return { taskId: task.page.id, runId: started.run.id }
  }

  it('activates a held run once and leaves a task that already left the queue untouched', async () => {
    const { space, spaceId } = await bootSpace()
    const queued = await startHeldRun(space, spaceId, 'owner')
    await space.attachRunSession(queued.runId, 'session-queued')
    const running = await space.activateRun(queued.runId)
    expect(running.phase).toBe('running')
    expect(space.getPage(queued.taskId)?.status).toBe('running')
    await expect(space.activateRun(queued.runId)).rejects.toThrow('only a starting run can activate')

    const moved = await startHeldRun(space, spaceId, 'owner')
    await space.transitionTask(moved.taskId, 'running', 'owner')
    await space.attachRunSession(moved.runId, 'session-moved')
    expect((await space.activateRun(moved.runId)).phase).toBe('running')
    expect(space.getPage(moved.taskId)?.status).toBe('running')
  })

  it('refuses to reuse a conversation that belongs to someone else or still has an active task', async () => {
    const { space, spaceId } = await bootSpace()
    const agent = await space.upsertAgent({
      spaceId, name: 'Scribe', duty: '', instructions: '', modelId: 'cantilune/default',
      toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' },
    })
    expect(() => { space.assertTaskSession('session-x', agent.id, 'owner') })
      .toThrow('the conversation belongs to another person or AI member')

    const held = await startHeldRun(space, spaceId, agent.id)
    await space.attachRunSession(held.runId, 'session-x')
    await space.activateRun(held.runId)
    expect(space.taskSessions(agent.id, 'owner')).toEqual([{ sessionId: 'session-x', activeRunId: held.runId }])
    expect(() => { space.assertTaskSession('session-x', agent.id, 'owner') })
      .toThrow('finish the current conversation task before starting another')

    await space.setRunPhase(held.runId, 'failed', 'stopped', { code: 'stop', message: 'stopped' })
    expect(space.taskSessions(agent.id, 'owner')).toEqual([{ sessionId: 'session-x', activeRunId: null }])
    expect(() => { space.assertTaskSession('session-x', agent.id, 'owner') }).not.toThrow()
  })

  it('records body links only for targets whose space and pinned revision really belong to them', async () => {
    const { space, spaceId } = await bootSpace()
    const target = await space.createPage({
      spaceId, title: 'Target', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'target',
    })
    const other = await space.createPage({
      spaceId, title: 'Other', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'other',
    })
    const good = contentReferenceLink({ type: 'page', spaceId, pageId: target.page.id, revisionId: target.revision.id })
    const wrongSpace = contentReferenceLink({ type: 'page', spaceId: 'another-space', pageId: target.page.id })
    const foreignPin = contentReferenceLink({ type: 'page', spaceId, pageId: target.page.id, revisionId: other.revision.id })
    const source = await space.createPage({
      spaceId, title: 'Source', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
      text: `[good](${good}) [space](${wrongSpace}) [pin](${foreignPin})`,
    })
    const views = space.listReferences(spaceId, 'owner', { fromPageId: source.page.id })
    expect(views.map(view => ({ to: view.toPageId, pin: view.pin }))).toEqual([{ to: target.page.id, pin: target.revision.id }])
  })

  it('lists run conversations as managed so ordinary conversation grouping skips them', async () => {
    const { space, spaceId } = await bootSpace()
    const held = await startHeldRun(space, spaceId, 'owner')
    await space.attachRunSession(held.runId, 'session-managed')
    expect(space.sessionCatalog('owner').managedSessionIds).toContain('session-managed')
    expect(space.sessionCatalog('owner').managedSessionIds).not.toContain('session-ordinary')
  })

  it('admits an existing person from another space with the requested role', async () => {
    const { space, spaceId } = await bootSpace()
    const elsewhere = await space.createSpace('Elsewhere')
    const visitor = await space.inviteMember(elsewhere.id, null, 'Visitor', 'member', 'secret')
    expect(space.listMembers(spaceId).some(member => member.principalId === visitor.principalId)).toBe(false)

    const saved = await space.setRole(spaceId, 'owner', visitor.principalId, 'guest')
    expect(saved).toMatchObject({ principalId: visitor.principalId, role: 'guest', status: 'active' })
    expect(space.snapshot(spaceId).audits.some(audit => audit.action === 'set-role' && audit.actorId === 'owner')).toBe(true)
    expect(space.listMembers(spaceId).find(member => member.principalId === visitor.principalId)?.role).toBe('guest')
  })

  it('clears an AI member instructions when its definition page is purged', async () => {
    const { space, spaceId } = await bootSpace()
    const agent = await space.upsertAgent({
      spaceId, name: 'Scribe', duty: '', instructions: 'Write carefully', modelId: 'cantilune/default',
      toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' },
    })
    expect(space.getAgent(agent.id)?.instructions).toBe('Write carefully')
    await space.purgePage(agent.pageId)
    expect(space.getAgent(agent.id)).toMatchObject({ instructions: '', instructionsRevision: 2 })
  })
})
