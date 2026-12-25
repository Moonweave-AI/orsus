/** Docs lifecycle: new block types, trash retention, Space names, templates, block authors and access requests. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { DEFAULT_TRASH_RETENTION_DAYS, DocsStateError, blockAuthors, normalizeSpaceName } from '../src/index.ts'
import { proseBlock } from '../src/public-types.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(context => context.fiber.dispose())) })

async function boot() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  const space = ctx.spaceRegistry
  const created = await space.createSpace('Docs')
  for (const [id, role] of [['alice', 'owner'], ['bob', 'member'], ['carol', 'admin'], ['dave', 'guest']] as const) {
    await space.setMember(created.id, id, role)
  }
  return { space, spaceId: created.id }
}

const prose = { kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' } as const

describe('quote and database view blocks', () => {
  it('parses both block types and requires read access to the embedded database', async () => {
    expect(proseBlock.parse({ id: 'q', type: 'quote', text: 'Ship small.' })).toMatchObject({ type: 'quote' })
    expect(proseBlock.parse({ id: 'v', type: 'databaseView', databasePageId: 'p' })).toEqual({ id: 'v', type: 'databaseView', databasePageId: 'p', viewId: null })
    const { space, spaceId } = await boot()
    const database = await space.createPage({ spaceId, title: 'DB', ...prose, organizationRole: 'database', kind: 'organization', actorId: 'alice' })
    const secret = await space.createPage({ spaceId, title: 'Secret', ...prose, actorId: 'alice' })
    await space.updatePage(database.page.id, { aclMode: 'restrict' })
    const note = await space.createPage({ spaceId, title: 'Note', ...prose, actorId: 'bob' })
    await expect(space.editBlocks(note.page.id, note.revision.id, [
      { id: 'v', type: 'databaseView', databasePageId: database.page.id, viewId: null }], 'bob')).rejects.toMatchObject({ code: 'page/forbidden' })
    const edited = await space.editBlocks(note.page.id, note.revision.id, [
      { id: 'q', type: 'quote', text: 'Ship small.' },
      { id: 'v', type: 'databaseView', databasePageId: secret.page.id, viewId: null },
    ], 'bob')
    expect(edited.text).toBe('Ship small.\n')
  })
})

describe('trash retention', () => {
  it('purges after the supplied number of days', async () => {
    const { space, spaceId } = await boot()
    const page = await space.createPage({ spaceId, title: 'Old', ...prose, actorId: 'alice' })
    await space.trashPage(page.page.id)
    const trashedAt = new Date(space.getPage(page.page.id)!.trashedAt!).getTime()
    const day = 24 * 60 * 60 * 1000
    expect(DEFAULT_TRASH_RETENTION_DAYS).toBe(30)
    expect(await space.sweepTrash(spaceId, new Date(trashedAt + 8 * day).toISOString(), undefined, 7)).toBe(1)
    const kept = await space.createPage({ spaceId, title: 'Kept', ...prose, actorId: 'alice' })
    await space.trashPage(kept.page.id)
    const keptAt = new Date(space.getPage(kept.page.id)!.trashedAt!).getTime()
    expect(await space.sweepTrash(spaceId, new Date(keptAt + 8 * day).toISOString(), undefined, 14)).toBe(0)
  })
})

describe('Space names and member count', () => {
  it('refuses a duplicate manual title and counts active members', async () => {
    const { space, spaceId } = await boot()
    expect(normalizeSpaceName('  Docs ')).toBe('docs')
    await expect(space.createSpace(' docs ')).rejects.toMatchObject({ code: 'space/duplicate-name' })
    await expect(space.createSpace('DOCS')).rejects.toBeInstanceOf(DocsStateError)
    expect(space.spaceNameTaken('Docs')).toBe(true)
    expect(space.spaceNameTaken('Docs', spaceId)).toBe(false)
    expect(space.spaceNameTaken('Fresh')).toBe(false)
    await space.createSpace('Docs', null, null, 'automatic')
    expect(space.memberCount(spaceId)).toBe(4)
    await space.removeMember(spaceId, 'alice', 'dave')
    expect(space.memberCount(spaceId)).toBe(3)
  })
})

describe('templates', () => {
  it('marks prose content pages and lists readable ones', async () => {
    const { space, spaceId } = await boot()
    const page = await space.createPage({ spaceId, title: 'Weekly', ...prose, actorId: 'alice' })
    const task = await space.createPage({ spaceId, title: 'Task', ...prose, kind: 'task', actorId: 'alice' })
    await expect(space.updatePage(task.page.id, { template: true })).rejects.toMatchObject({ code: 'template/not-content' })
    expect(space.listTemplates(spaceId, 'bob')).toEqual([])
    await space.updatePage(page.page.id, { template: true })
    expect(space.listTemplates(spaceId, 'bob').map(row => row.title)).toEqual(['Weekly'])
    const copy = await space.duplicatePage(page.page.id)
    expect(copy.page.template).toBe(false)
    await space.updatePage(page.page.id, { aclMode: 'restrict' })
    expect(space.listTemplates(spaceId, 'bob')).toEqual([])
    await space.trashPage(page.page.id)
    expect(space.listTemplates(spaceId, 'alice')).toEqual([])
    expect(space.listTemplates('other', 'alice')).toEqual([])
  })

  it('lists several templates newest first', async () => {
    const { space, spaceId } = await boot()
    const older = await space.createPage({ spaceId, title: 'Older', ...prose, actorId: 'alice' })
    await space.updatePage(older.page.id, { template: true })
    await new Promise(resolve => setTimeout(resolve, 5))
    const newer = await space.createPage({ spaceId, title: 'Newer', ...prose, actorId: 'alice' })
    await space.updatePage(newer.page.id, { template: true })
    expect(space.listTemplates(spaceId, 'bob').map(row => row.title)).toEqual(['Newer', 'Older'])
  })
})

describe('block authors', () => {
  it('attributes each block to the revision that last changed it', async () => {
    const { space, spaceId } = await boot()
    const page = await space.createPage({ spaceId, title: 'Doc', ...prose, actorId: 'alice' })
    const first = await space.editBlocks(page.page.id, page.revision.id, [
      { id: 'a', type: 'paragraph', text: 'one' }, { id: 'b', type: 'paragraph', text: 'two' },
      { id: 'c', type: 'callout', tone: 'info', text: 'note', children: [{ id: 'n', type: 'paragraph', text: 'inner' }] },
    ], 'alice')
    const second = await space.editBlocks(page.page.id, first.id, [
      { id: 'a', type: 'paragraph', text: 'one' }, { id: 'b', type: 'paragraph', text: 'two!' },
      { id: 'c', type: 'callout', tone: 'info', text: 'note', children: [{ id: 'n', type: 'paragraph', text: 'inner' }] },
      { id: 'd', type: 'paragraph', text: 'four' },
    ], 'carol')
    const authors = space.pageBlockAuthors(page.page.id, 'alice')
    expect(Object.fromEntries(authors.map(row => [row.blockId, row.authorId]))).toEqual({ a: 'alice', b: 'carol', c: 'alice', n: 'alice', d: 'carol' })
    expect(authors.find(row => row.blockId === 'd')?.revisionId).toBe(second.id)
    expect(() => space.pageBlockAuthors(page.page.id, 'nobody')).toThrow()
  })

  it('drops blocks that no longer exist and tolerates revisions without an author', () => {
    const revisions = [
      { id: 'r1', authorPrincipalId: null, blocks: [{ id: 'x', type: 'divider' as const }, { id: 'y', type: 'divider' as const }] },
      { id: 'r2', authorPrincipalId: 'p', blocks: [{ id: 'y', type: 'divider' as const }] },
    ]
    expect(blockAuthors(revisions)).toEqual([{ blockId: 'y', authorId: null, revisionId: 'r1' }])
    expect(blockAuthors([])).toEqual([])
  })
})

describe('access requests', () => {
  async function restricted() {
    const booted = await boot()
    const page = await booted.space.createPage({ spaceId: booted.spaceId, title: 'Private plan', ...prose, actorId: 'alice' })
    await booted.space.updatePage(page.page.id, { aclMode: 'restrict' })
    return { ...booted, pageId: page.page.id }
  }

  it('lets a member ask, deciders see the title, and approval stores the grant', async () => {
    const { space, spaceId, pageId } = await restricted()
    const request = await space.requestPageAccess({ spaceId, pageId, requesterId: 'bob', level: 'comment', note: 'for review' })
    expect(JSON.stringify(request)).not.toContain('Private plan')
    expect((await space.requestPageAccess({ spaceId, pageId, requesterId: 'bob', level: 'comment' })).id).toBe(request.id)
    expect(space.listAccessRequests(spaceId, 'bob')).toEqual([])
    expect(space.listAccessRequests(spaceId, 'alice').map(row => row.pageTitle)).toEqual(['Private plan'])
    await expect(space.decideAccessRequest({ requestId: request.id, actorId: 'bob', decision: 'approved' })).rejects.toMatchObject({ code: 'access-request/forbidden' })
    await expect(space.decideAccessRequest({ requestId: request.id, actorId: 'alice', decision: 'approved', level: 'write' })).rejects.toMatchObject({ code: 'access-request/forbidden' })
    const decided = await space.decideAccessRequest({ requestId: request.id, actorId: 'alice', decision: 'approved', level: 'read' })
    expect(decided).toMatchObject({ state: 'approved', decidedBy: 'alice', grantedLevel: 'read' })
    expect(space.resolveReadableRevision(pageId, 'bob')).toBeDefined()
    expect(() => { space.assertPageAction(pageId, 'bob', 'comment') }).toThrow()
    await expect(space.decideAccessRequest({ requestId: request.id, actorId: 'alice', decision: 'denied' })).rejects.toMatchObject({ code: 'access-request/closed' })
    await expect(space.withdrawAccessRequest(request.id, 'bob')).rejects.toMatchObject({ code: 'access-request/closed' })
    await expect(space.requestPageAccess({ spaceId, pageId, requesterId: 'bob', level: 'read' })).rejects.toMatchObject({ code: 'access-request/already-readable' })
    expect(space.listAccessRequests(spaceId, 'alice')).toEqual([])
  })

  it('denies, withdraws and refuses unavailable pages', async () => {
    const { space, spaceId, pageId } = await restricted()
    const denied = await space.requestPageAccess({ spaceId, pageId, requesterId: 'bob', level: 'read' })
    expect(await space.decideAccessRequest({ requestId: denied.id, actorId: 'carol', decision: 'denied' })).toMatchObject({ state: 'denied', grantedLevel: null })
    expect(space.resolveReadableRevision(pageId, 'bob')).toBeUndefined()
    const again = await space.requestPageAccess({ spaceId, pageId, requesterId: 'bob', level: 'read' })
    expect(again.id).not.toBe(denied.id)
    await expect(space.withdrawAccessRequest(again.id, 'carol')).rejects.toMatchObject({ code: 'access-request/not-found' })
    expect(await space.withdrawAccessRequest(again.id, 'bob')).toMatchObject({ state: 'withdrawn' })
    await expect(space.decideAccessRequest({ requestId: 'missing', actorId: 'alice', decision: 'denied' })).rejects.toMatchObject({ code: 'access-request/not-found' })
    await expect(space.requestPageAccess({ spaceId, pageId: 'missing', requesterId: 'bob', level: 'read' })).rejects.toMatchObject({ code: 'access-request/not-found' })
    await expect(space.requestPageAccess({ spaceId, pageId, requesterId: 'stranger', level: 'read' })).rejects.toMatchObject({ code: 'space/not-member' })
    const own = await space.requestPageAccess({ spaceId, pageId, requesterId: 'dave', level: 'read' })
    await expect(space.decideAccessRequest({ requestId: own.id, actorId: 'dave', decision: 'approved' })).rejects.toMatchObject({ code: 'access-request/forbidden' })
  })

  it('lists several open requests oldest first and grants the requested level when the decision names none', async () => {
    const { space, spaceId, pageId } = await restricted()
    const first = await space.requestPageAccess({ spaceId, pageId, requesterId: 'bob', level: 'read' })
    await new Promise(resolve => setTimeout(resolve, 5))
    const second = await space.requestPageAccess({ spaceId, pageId, requesterId: 'dave', level: 'comment' })
    expect(space.listAccessRequests(spaceId, 'alice').map(row => row.id)).toEqual([first.id, second.id])
    expect(await space.decideAccessRequest({ requestId: second.id, actorId: 'alice', decision: 'approved' }))
      .toMatchObject({ state: 'approved', grantedLevel: 'comment' })
  })

  it('keeps another person\'s private draft out of an admin\'s reach but not the owner\'s', async () => {
    const { space, spaceId } = await boot()
    const draft = await space.createPage({ spaceId, title: 'Bob draft', ...prose, actorId: 'bob', audience: 'private' })
    await space.updatePage(draft.page.id, { aclMode: 'restrict' })
    const request = await space.requestPageAccess({ spaceId, pageId: draft.page.id, requesterId: 'dave', level: 'read' })
    await expect(space.decideAccessRequest({ requestId: request.id, actorId: 'carol', decision: 'approved' }))
      .rejects.toMatchObject({ code: 'access-request/forbidden' })
    expect(await space.decideAccessRequest({ requestId: request.id, actorId: 'alice', decision: 'approved' }))
      .toMatchObject({ state: 'approved' })
  })

  it('never lets an agent decide and hides requests for trashed pages', async () => {
    const { space, spaceId, pageId } = await restricted()
    const agent = await space.upsertAgent({ spaceId, name: 'Atlas', duty: '', instructions: 'x', modelId: 'm', toolPreset: 'workspace-read',
      mayOwnTasks: false, access: 'user', avatar: { kind: 'monogram' } })
    await space.setMember(spaceId, agent.id, 'admin')
    const request = await space.requestPageAccess({ spaceId, pageId, requesterId: 'bob', level: 'read' })
    await expect(space.decideAccessRequest({ requestId: request.id, actorId: agent.id, decision: 'approved' })).rejects.toMatchObject({ code: 'access-request/forbidden' })
    expect(space.listAccessRequests(spaceId, agent.id)).toEqual([])
    await space.trashPage(pageId)
    expect(space.listAccessRequests(spaceId, 'alice')).toEqual([])
    await expect(space.requestPageAccess({ spaceId, pageId, requesterId: 'dave', level: 'read' })).rejects.toMatchObject({ code: 'access-request/not-found' })
  })
})

describe('mounted path rename', () => {
  it('re-points mount-file pages of a renamed file or directory only', async () => {
    const { space, spaceId } = await boot()
    const mount = await space.attachMount(spaceId, 'workspace-a', 'A', null)
    const other = await space.attachMount(spaceId, 'workspace-b', 'B', null)
    const make = (path: string, mountId: string) => space.createPage({ spaceId, title: path, kind: 'content', bodyKind: 'mount-file',
      mediaType: 'text/plain', text: '', mountId, mountRelativePath: path, actorId: 'alice' })
    const file = await make('guides/a.md', mount.id)
    const inner = await make('guides/sub/b.md', mount.id)
    const sibling = await make('docs-other/c.md', mount.id)
    const foreign = await make('guides/a.md', other.id)
    const prose = await space.createPage({ spaceId, title: 'p', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    expect(await space.renameMountedPaths(spaceId, mount.id, 'guides/a.md', 'guides/z.md')).toBe(1)
    expect(await space.renameMountedPaths(spaceId, mount.id, 'guides', 'notes')).toBe(2)
    expect(space.getPage(file.page.id)?.mountRelativePath).toBe('notes/z.md')
    expect(space.getPage(inner.page.id)?.mountRelativePath).toBe('notes/sub/b.md')
    expect(space.getPage(sibling.page.id)?.mountRelativePath).toBe('docs-other/c.md')
    expect(space.getPage(foreign.page.id)?.mountRelativePath).toBe('guides/a.md')
    expect(space.getPage(prose.page.id)?.mountRelativePath).toBeNull()
    expect(await space.renameMountedPaths('other', mount.id, 'notes', 'x')).toBe(0)
  })
})

describe('Session and file access requests', () => {
  it('asks, grants exactly the one target, takes it back, and refuses members and unknown targets', async () => {
    const { space, spaceId } = await boot()
    const dispose = space.registerAccessTarget('file', (space_, id) => space_ === spaceId && id !== 'gone' ? `${id}.md` : undefined)
    vi.spyOn(space, 'sessionBindings').mockImplementation(() => [{ sessionId: 's1', spaceId, name: 'Atlas' } as never])
    for (const [kind, id, title] of [['file', 'notes', 'notes.md'], ['session', 's1', 'Atlas']] as const) {
      const request = await space.requestPageAccess({ spaceId, kind, pageId: id, requesterId: 'dave', level: 'write' })
      expect((await space.requestPageAccess({ spaceId, kind, pageId: id, requesterId: 'dave', level: 'write' })).id).toBe(request.id)
      expect(space.accessState(spaceId, kind, id, 'dave')).toEqual({ viewOnly: true, pending: true })
      expect(space.listAccessRequests(spaceId, 'bob')).toEqual([])
      expect(space.listAccessRequests(spaceId, 'carol')).toMatchObject([{ kind, pageTitle: title, state: 'open' }])
      await expect(space.decideAccessRequest({ requestId: request.id, actorId: 'dave', decision: 'approved' }))
        .rejects.toMatchObject({ code: 'access-request/forbidden' })
      await expect(space.decideAccessRequest({ requestId: request.id, actorId: 'alice', decision: 'approved', level: 'read' }))
        .rejects.toMatchObject({ code: 'access-request/forbidden' })
      await space.decideAccessRequest({ requestId: request.id, actorId: 'alice', decision: 'approved' })
      expect(space.hasAccessGrant(spaceId, kind, id, 'dave')).toBe(true)
      expect(space.hasAccessGrant(spaceId, kind, 'other', 'dave')).toBe(false)
      expect(space.accessState(spaceId, kind, id, 'dave')).toEqual({ viewOnly: false, pending: false })
      await expect(space.requestPageAccess({ spaceId, kind, pageId: id, requesterId: 'dave', level: 'write' }))
        .rejects.toMatchObject({ code: 'access-request/already-readable' })
      expect(space.listAccessRequests(spaceId, 'alice')).toMatchObject([{ state: 'approved' }])
      expect(await space.decideAccessRequest({ requestId: request.id, actorId: 'alice', decision: 'denied' }))
        .toMatchObject({ state: 'withdrawn', grantedLevel: null })
      expect(space.hasAccessGrant(spaceId, kind, id, 'dave')).toBe(false)
    }
    await expect(space.requestPageAccess({ spaceId, kind: 'file', pageId: 'gone', requesterId: 'dave', level: 'write' }))
      .rejects.toMatchObject({ code: 'access-request/not-found' })
    await expect(space.requestPageAccess({ spaceId, kind: 'file', pageId: 'notes', requesterId: 'bob', level: 'write' }))
      .rejects.toMatchObject({ code: 'access-request/already-readable' })
    await expect(space.requestPageAccess({ spaceId, kind: 'file', pageId: 'notes', requesterId: 'dave', level: 'read' }))
      .rejects.toMatchObject({ code: 'access-request/forbidden' })
    dispose()
    await expect(space.requestPageAccess({ spaceId, kind: 'file', pageId: 'notes', requesterId: 'dave', level: 'write' }))
      .rejects.toMatchObject({ code: 'access-request/not-found' })
  })
})
