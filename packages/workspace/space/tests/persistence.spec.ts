import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility, descriptorOf } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import { Config, SqliteStorageBackend } from '@moonweaveai/cantilune-storage-sqlite'
import SpaceRegistry, { pageMutationRevision, resolvePeerLogin, setAuthorizedSpaceProperty } from '../src/index.ts'
import { spaceDomainSpec } from '../src/spec.ts'
import { spaceBlobPath } from '../src/blob-file.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function boot(storageKind: 'sqlite' | 'json' = 'sqlite') {
  const directory = await mkdtemp(join(tmpdir(), 'space-persistence-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = directory
  cleanups.push(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  })
  const backend = storageKind === 'json' ? new JsonStorageBackend(directory)
    : new SqliteStorageBackend(new Config({ path: join(directory, 'space.db') }))
  cleanups.push(() => backend.close())
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register(storageKind, backend)
  const facility = new DomainFacility(ctx, { backend: storageKind, routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Research')
  return { ctx, registry, space, directory, backend, reopen: async (
    beforeOpen?: () => Promise<void> | Promise<typeof backend>,
    register?: (next: Context) => void,
  ) => {
    await ctx.fiber.dispose()
    const restoredBackend = await beforeOpen?.() ?? backend
    const next = new Context()
    cleanups.push(() => next.fiber.dispose())
    await next.plugin(Storage)
    next.storage.backend.register(storageKind, restoredBackend)
    const reopened = new DomainFacility(next, { backend: storageKind, routes: {} })
    next.storage.mount('domain', reopened)
    next.provide('storageDomain', reopened)
    await next.plugin(SpaceRegistry)
    register?.(next)
    return next.spaceRegistry
  } }
}

async function saveProperty(registry: SpaceRegistry, input: Parameters<SpaceRegistry['savePropertyDefinition']>[0]) {
  const result = await registry.savePropertyDefinition(input)
  if (result.previewId !== null) throw new Error('this operation unexpectedly requires confirmation')
  return result
}

it.each(['json', 'sqlite'] as const)('reopens %s spaces containing an agent product icon', async (storageKind) => {
  const { registry, space, reopen } = await boot(storageKind)
  const avatar = { kind: 'emoji' as const, value: 'icon:IconAgentPresetOutlineRegular' }
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: 'Review', instructions: '',
    modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar })
  const restored = await reopen()
  expect(restored.listSpaces().map(item => item.id)).toContain(space.id)
  expect(restored.getAgent(agent.id)?.avatar).toEqual(avatar)
})

it('keeps the active host lease across reopen and admits a new holder after expiry', async () => {
  const { registry, space, reopen } = await boot()
  let now = Date.parse('2026-06-01T12:00:00.000Z')
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    await expect(registry.acquireLease('missing-space', 'host-a', 5_000)).rejects.toThrow()
    expect(await registry.acquireLease(space.id, 'host-a', 5_000)).toBe('2026-06-01T12:00:05.000Z')
    now += 2_000
    expect(await registry.acquireLease(space.id, 'host-a', 5_000)).toBe('2026-06-01T12:00:07.000Z')
    const restored = await reopen()
    now += 3_000
    await expect(restored.acquireLease(space.id, 'host-b', 5_000)).rejects.toMatchObject({ code: 'forbidden' })
    now += 2_000
    expect(await restored.acquireLease(space.id, 'host-b', 5_000)).toBe('2026-06-01T12:00:12.000Z')
    await expect(restored.acquireLease(space.id, 'host-a', 5_000)).rejects.toMatchObject({ code: 'forbidden' })
  } finally {
    clock.mockRestore()
  }
})

describe('space comment persistence', () => {
  it('persists authorized attachment discussions, private mentions, edits, and resolved tombstones', async () => {
    const { registry, space, reopen } = await boot()
    const owner = await registry.inviteMember(space.id, null, 'Owner', 'owner', 'secret')
    const author = await registry.inviteMember(space.id, owner.principalId, 'Author', 'member', 'secret')
    const reader = await registry.inviteMember(space.id, owner.principalId, 'Reader', 'member', 'secret')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    const page = await registry.createPage({ spaceId: space.id, title: 'Discussion', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', blocks: [{ id: 'passage', type: 'paragraph', text: 'Selected source' }] })
    const attached = await registry.uploadCommentAttachment(page.page.id, author.principalId, { fileName: 'evidence.txt',
      mediaType: 'text/plain', data: Buffer.from('First attachment').toString('base64') })
    const fields = { pageId: page.page.id, revisionId: page.revision.id, anchor: 'passage', anchorUnit: 'block' as const,
      authorId: author.principalId }
    await expect(registry.addComment({ ...fields, authorId: 'outsider', body: 'Denied' })).rejects.toMatchObject({ code: 'page/forbidden' })
    const root = (await registry.addComment({ ...fields, body: '',
      attachments: [{ pageId: attached.page.id, revisionId: attached.revision.id }],
      selection: { quote: 'Selected', ranges: [{ blockId: 'passage', start: 0, end: 8 }] },
      mentionedPrincipalIds: [reader.principalId],
    })).comment
    expect(root.mentionAgentId).toBeNull()
    expect(registry.snapshot(space.id, reader.principalId).notices
      .some(notice => notice.recipientPrincipalId === reader.principalId)).toBe(true)
    expect(registry.snapshot(space.id, author.principalId).notices
      .every(notice => notice.recipientPrincipalId !== reader.principalId)).toBe(true)
    await registry.markNotices(space.id, false, author.principalId)
    expect(registry.snapshot(space.id, reader.principalId).notices
      .find(notice => notice.recipientPrincipalId === reader.principalId)?.readAt).toBeNull()
    const child = (await registry.addComment({ ...fields, parentId: root.id, authorId: reader.principalId, body: 'A reply' })).comment
    expect(child.selection).toEqual(root.selection)
    const elsewhere = await registry.createPage({ spaceId: space.id, title: 'Other', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    await expect(registry.addComment({ ...fields, pageId: elsewhere.page.id, revisionId: elsewhere.revision.id,
      parentId: root.id, body: 'Wrong page' })).rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(registry.editComment(root.id, 'Overwrite', reader.principalId, '')).rejects.toMatchObject({ code: 'page/forbidden' })
    const edited = await registry.editComment(root.id, `@${agent.name} retained text`, author.principalId, '')
    expect(edited.mentionAgentId).toBeNull()
    expect(edited.replyState).toBe('none')
    await expect(registry.editComment(root.id, 'Stale', author.principalId, '')).rejects.toMatchObject({ code: 'page/revision-conflict' })
    expect((await registry.resolveComment(child.id, true, reader.principalId)).id).toBe(root.id)
    await expect(registry.addComment({ ...fields, parentId: root.id, body: 'Closed' })).rejects.toMatchObject({ code: 'page/forbidden' })
    await registry.resolveComment(root.id, false, author.principalId)
    await registry.appendRevision(attached.page.id, attached.revision.id, { text: 'A later attachment revision' })
    expect(registry.snapshot(space.id).comments.find(comment => comment.id === root.id)?.attachments[0]?.revisionId)
      .toBe(attached.revision.id)
    await registry.setAudience(attached.page.id, 'private', 'owner')
    expect(registry.snapshot(space.id, reader.principalId).comments.find(comment => comment.id === root.id)?.attachments).toEqual([])
    await registry.deleteComment(root.id, author.principalId)
    await expect(registry.addReply(child.id, 'Late nested reply', 'session')).rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(registry.addComment({ ...fields, parentId: child.id, body: 'Nested under deleted root' }))
      .rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(registry.addReply(root.id, 'Late AI reply', 'session')).rejects.toMatchObject({ code: 'page/forbidden' })
    const restored = await reopen()
    const comments = restored.snapshot(space.id).comments
    expect(comments.find(comment => comment.id === root.id)).toMatchObject({ body: '', attachments: [] })
    expect(comments.find(comment => comment.id === root.id)?.deletedAt).toEqual(expect.any(String))
    expect(comments.find(comment => comment.id === child.id)).toMatchObject({ body: 'A reply', parentId: root.id, revisionId: page.revision.id })
  })

  it('accepts only readable exact attachment revisions on active pages in the discussion Space', async () => {
    const { registry, space, reopen } = await boot()
    const other = await registry.createSpace('Other Space')
    const author = await registry.inviteMember(space.id, null, 'Author', 'member', 'fixture-password')
    await registry.setMember(other.id, author.principalId, 'member')
    const page = await registry.createPage({ spaceId: space.id, title: 'Discussion', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Original discussion' })
    const request = { pageId: page.page.id, revisionId: page.revision.id, anchor: 'page', authorId: author.principalId,
      body: 'See the original attachment.' }
    const upload = (spaceId: string, fileName: string) => registry.upload({ spaceId, fileName, parentId: null,
      mediaType: 'text/plain', data: Buffer.from(fileName).toString('base64'), authorId: 'owner' })
    const local = await upload(space.id, 'review.txt')
    const discarded = await upload(space.id, 'discarded.txt')
    const foreign = await upload(other.id, 'foreign.txt')
    const later = await registry.appendRevision(local.page.id, local.revision.id, { text: 'Later private revision' })
    await registry.trashPage(discarded.page.id)
    await registry.setAudience(local.page.id, 'private', 'owner')
    const attach = (pageId: string, revisionId: string) => registry.addComment({ ...request, attachments: [{ pageId, revisionId }] })
    const unavailable = { code: 'page/forbidden', message: 'a comment attachment must be available in this space' }
    expect(registry.resolveReadableRevision(foreign.page.id, author.principalId)?.id).toBe(foreign.revision.id)
    await expect(attach(foreign.page.id, foreign.revision.id)).rejects.toMatchObject(unavailable)
    await expect(attach(discarded.page.id, discarded.revision.id)).rejects.toMatchObject(unavailable)
    await expect(attach(local.page.id, discarded.revision.id)).rejects.toThrow('is not on page')
    await expect(attach(local.page.id, local.revision.id)).rejects.toMatchObject({ code: 'page/forbidden' })
    const grant = { pageId: local.page.id, actorId: 'owner', granteePrincipalId: author.principalId,
      actions: ['read'] as const, pinRevisionId: local.revision.id, expiresAt: null, previewId: null }
    await registry.share({ ...grant, previewId: await registry.share(grant) })
    await expect(attach(local.page.id, later.id)).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.listComments(page.page.id)).toEqual([])
    expect(registry.snapshot(space.id).notices.filter(notice => notice.pageId === page.page.id)).toEqual([])
    const { comment } = await attach(local.page.id, local.revision.id)

    const restored = await reopen()
    expect(restored.snapshot(space.id, author.principalId).comments).toMatchObject([{
      id: comment.id, revisionId: page.revision.id, attachments: [{ pageId: local.page.id, revisionId: local.revision.id }],
    }])
    expect(restored.resolveReadableRevision(local.page.id, author.principalId, later.id)).toBeUndefined()
    await restored.trashPage(page.page.id)
    await expect(restored.addComment(request))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'the discussion page is not active' })
    const beforeUpload = restored.snapshot(space.id)
    await expect(restored.uploadCommentAttachment(page.page.id, author.principalId, {
      fileName: 'too-late.txt', mediaType: 'text/plain', data: Buffer.from('Late attachment').toString('base64'),
    })).rejects.toMatchObject({ code: 'page/forbidden', message: 'a discussion upload must be a file under its comment page' })
    expect(restored.snapshot(space.id)).toMatchObject({
      pages: beforeUpload.pages, revisions: beforeUpload.revisions, comments: beforeUpload.comments,
    })
    expect(restored.listComments(page.page.id)).toHaveLength(1)
  })

  it('checks nested fixed-revision ranges and publishes one explicit AI mention with active directory mentions', async () => {
    const { ctx, registry, space, reopen } = await boot()
    const author = await registry.inviteMember(space.id, null, 'Author', 'member', 'fixture-password')
    const reader = await registry.inviteMember(space.id, null, 'Reader', 'member', 'fixture-password')
    const removed = await registry.inviteMember(space.id, null, 'Former reader', 'member', 'fixture-password')
    await registry.removeMember(space.id, 'owner', removed.principalId)
    const agent = (name: string) => registry.upsertAgent({ spaceId: space.id, name, duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const chosen = await agent('Reviewer')
    const second = await agent('Analyst')
    const page = await registry.createPage({ spaceId: space.id, title: 'Source discussion', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', blocks: [{ id: 'notes', type: 'toggle', text: 'Notes',
        children: [{ id: 'excerpt', type: 'paragraph', text: 'Retained excerpt' }, { id: 'line', type: 'divider' }] }] })
    const head = await registry.appendRevision(page.page.id, page.revision.id, { text: 'New working text' })
    const request = { pageId: page.page.id, revisionId: page.revision.id, anchor: 'excerpt', anchorUnit: 'block' as const,
      authorId: author.principalId, body: `@${second.name} Please review the fixed source.` }
    const valid = { blockId: 'excerpt', start: 0, end: 8 }
    const mentions: string[] = []
    ctx.on('space/comment-mentioned', (event) => { mentions.push(event.agent.id) })
    for (const ranges of [[], [{ ...valid, start: -1 }], [{ ...valid, start: 0.5 }], [{ ...valid, end: 0 }],
      [{ ...valid, end: 2.5 }], [{ ...valid, blockId: 'line' }]]) {
      await expect(registry.addComment({ ...request, selection: { quote: 'Retained', ranges } }))
        .rejects.toMatchObject({ code: 'page/forbidden', message: 'a comment selection must refer to text in its fixed revision' })
    }
    await expect(registry.addComment({ ...request, revisionId: head.id, selection: { quote: 'Retained', ranges: [valid] } }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'a comment selection must refer to text in its fixed revision' })
    await expect(registry.addComment({ ...request, mentionedPrincipalIds: [removed.principalId] }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'a mention must identify an active space member' })
    await expect(registry.addComment({ ...request, mentionedPrincipalIds: [chosen.id, second.id] }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'a comment may request one AI reply at a time' })
    await registry.setAudience(chosen.pageId, 'private', 'owner')
    await expect(registry.addComment({ ...request, mentionedPrincipalIds: [chosen.id] }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'the page grant does not allow that' })
    expect(mentions).toEqual([])
    expect(registry.listComments(page.page.id)).toEqual([])
    const grant = { pageId: chosen.pageId, actorId: 'owner', granteePrincipalId: author.principalId,
      actions: ['read', 'comment'] as const, expiresAt: null, previewId: null }
    await registry.share({ ...grant, previewId: await registry.share(grant) })
    const selection = { quote: 'Retained', ranges: [valid] }
    const result = await registry.addComment({ ...request, selection, mentionedPrincipalIds: [chosen.id, chosen.id, reader.principalId] })
    expect(result).toMatchObject({ mentioned: true, comment: { selection, mentionAgentId: chosen.id, replyState: 'pending',
      mentionedPrincipalIds: [chosen.id, reader.principalId] } })
    expect(mentions).toEqual([chosen.id])
    await expect(registry.addComment({ ...request, parentId: result.comment.id, revisionId: head.id }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'a reply must retain its parent page and revision' })
    await registry.addReply(result.comment.id, 'Reviewed the retained excerpt.', 'discussion-reply')

    const restored = await reopen()
    expect(restored.listComments(page.page.id)).toMatchObject([
      { id: result.comment.id, selection, revisionId: page.revision.id, mentionAgentId: chosen.id, replyState: 'answered' },
      { parentId: result.comment.id, selection, revisionId: page.revision.id, authorId: chosen.id },
    ])
    expect(restored.snapshot(space.id, reader.principalId).notices.filter(notice => notice.recipientPrincipalId === reader.principalId))
      .toMatchObject([{ kind: 'mention', pageId: page.page.id, summary: request.body }])
  })

  it('marks an interrupted mention failed on restart without emitting another model request', async () => {
    const { registry, space, directory, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: 'Review', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const page = await registry.createPage({ spaceId: space.id, title: 'Review', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Text' })
    const request = { pageId: page.page.id, revisionId: page.revision.id, anchor: '', authorId: 'owner',
      body: 'Review this', mentionedPrincipalIds: [agent.id] }
    const pending = (await registry.addComment(request)).comment
    await registry.markReply(pending.id, 'pending', null, 'interrupted-session')
    const answered = (await registry.addComment(request)).comment
    await registry.addReply(answered.id, 'Saved reply', 'finished-session')
    const secondBackend = new SqliteStorageBackend(new Config({ path: join(directory, 'space.db') }))
    cleanups.push(() => secondBackend.close())
    const second = new Context()
    cleanups.push(() => second.fiber.dispose())
    await second.plugin(Storage)
    second.storage.backend.register('sqlite', secondBackend)
    const facility = new DomainFacility(second, { backend: 'sqlite', routes: {} })
    second.storage.mount('domain', facility)
    second.provide('storageDomain', facility)
    await second.plugin(SpaceRegistry)
    expect(second.spaceRegistry.snapshot(space.id).comments.find(comment => comment.id === pending.id)?.replyState).toBe('pending')
    await second.fiber.dispose()
    const restored = await reopen()
    expect(restored.snapshot(space.id).comments.find(comment => comment.id === pending.id))
      .toMatchObject({ replyState: 'failed', sessionId: 'interrupted-session' })
    expect(restored.snapshot(space.id).comments.find(comment => comment.id === pending.id)?.replyError).toContain('interrupted')
    expect(restored.snapshot(space.id).comments.find(comment => comment.id === answered.id))
      .toMatchObject({ replyState: 'answered', sessionId: 'finished-session' })
    expect(restored.snapshot(space.id).comments.filter(comment => comment.parentId === pending.id)).toHaveLength(0)
    expect(restored.snapshot(space.id).comments.filter(comment => comment.parentId === answered.id)).toHaveLength(1)
  })

  it('reconciles interrupted replies only when their recorded local process has stopped', async () => {
    const { registry, space, directory, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: 'Review', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const page = await registry.createPage({ spaceId: space.id, title: 'Discussion',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const request = { pageId: page.page.id, revisionId: page.revision.id, anchor: 'page', authorId: 'owner',
      body: 'Review this', mentionedPrincipalIds: [agent.id] }
    const missing = (await registry.addComment(request)).comment
    const saved = (await registry.addComment(request)).comment
    const live = (await registry.addComment(request)).comment
    const denied = (await registry.addComment(request)).comment
    await registry.addReply(saved.id, 'Persisted reply', 'saved-session')
    const stoppedPid = process.pid + 1, livePid = process.pid + 2, deniedPid = process.pid + 3
    const fixturePids = [stoppedPid, livePid, deniedPid]
    const kill = process.kill.bind(process)
    const probe = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (!fixturePids.includes(pid)) return kill(pid, signal)
      if (signal !== 0) throw new Error('Reply recovery must only probe the recorded process')
      if (pid === stoppedPid) throw Object.assign(new Error('Process missing'), { code: 'ESRCH' })
      if (pid === deniedPid) throw Object.assign(new Error('Probe denied'), { code: 'EPERM' })
      return true
    })
    try {
      const restored = await reopen(async () => {
        using database = new DatabaseSync(join(directory, 'space.db'))
        const interrupted = database.prepare(`UPDATE u_space_comments
          SET value = json_set(value, '$.replyState', 'pending', '$.replyOwner.pid', ?) WHERE key = ?`)
        interrupted.run(stoppedPid, missing.id)
        interrupted.run(stoppedPid, saved.id)
        interrupted.run(livePid, live.id)
        interrupted.run(deniedPid, denied.id)
      })
      const comments = restored.listComments(page.page.id)
      expect(comments.find(comment => comment.id === missing.id)).toMatchObject({
        replyState: 'failed', replyError: expect.stringContaining('interrupted') as string,
      })
      expect(comments.find(comment => comment.id === saved.id)).toMatchObject({
        replyState: 'answered', replyError: null, sessionId: 'saved-session',
      })
      expect(comments.find(comment => comment.id === live.id)?.replyState).toBe('pending')
      expect(comments.find(comment => comment.id === denied.id)?.replyState).toBe('pending')
      expect(comments.filter(comment => comment.parentId === saved.id)).toHaveLength(1)
      expect(probe.mock.calls.filter(([pid]) => fixturePids.includes(pid)).sort(([left], [right]) => left - right))
        .toEqual([[stoppedPid, 0], [stoppedPid, 0], [livePid, 0], [deniedPid, 0]])
    } finally {
      probe.mockRestore()
    }
  })

  it('rejects late AI replies after comment access or the mentioned member is revoked', async () => {
    const { registry, space } = await boot()
    const author = await registry.inviteMember(space.id, 'owner', 'Author', 'member', 'secret')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: 'Review', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const page = await registry.createPage({ spaceId: space.id, title: 'Review', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Text' })
    const comment = (await registry.addComment({ pageId: page.page.id, revisionId: page.revision.id,
      anchor: 'page', body: 'Review this', authorId: author.principalId, mentionedPrincipalIds: [agent.id] })).comment
    await registry.setAgentStatus(agent.id, 'archived')
    await expect(registry.addReply(comment.id, 'Too late', 'session')).rejects.toMatchObject({ code: 'page/forbidden' })
    await registry.setAgentStatus(agent.id, 'active')
    await registry.setAudience(page.page.id, 'private', 'owner')
    const grant = { pageId: page.page.id, actorId: 'owner', granteePrincipalId: author.principalId,
      actions: ['read'] as const, expiresAt: null }
    const previewId = await registry.share({ ...grant, previewId: null })
    await registry.share({ ...grant, previewId })
    expect(registry.resolveReadableRevision(page.page.id, author.principalId, page.revision.id)).toBeDefined()
    await expect(registry.addReply(comment.id, 'Still too late', 'session')).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.snapshot(space.id).comments.filter(reply => reply.parentId === comment.id)).toHaveLength(0)
  })

  it('checks mention admission and reply publication after an already queued membership removal', async () => {
    const { registry, space, backend, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    await registry.upsertAgent({ ...agent, name: 'Review' })
    const page = await registry.createPage({ spaceId: space.id, title: 'Review', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const fields = { pageId: page.page.id, revisionId: page.revision.id, anchor: 'page', authorId: 'owner' }
    const selected = { ...fields, body: 'Check the retained evidence.', mentionedPrincipalIds: [agent.id] }
    const existing = (await registry.addComment(selected)).comment
    const release = Promise.withResolvers<undefined>()
    let entered = false
    const memberKey = `${space.id}\0${agent.id}`
    const open = backend.kv.open.bind(backend.kv)
    const holdRemoval = vi.spyOn(backend.kv, 'open').mockImplementationOnce(async (descriptor) => {
      const unit = await open(descriptor)
      if (unit.batch === undefined) throw new Error('fixture requires atomic Space storage')
      const batch = unit.batch.bind(unit)
      vi.spyOn(unit as typeof unit & { batch: typeof batch }, 'batch').mockImplementation(async (mutations) => {
        if (mutations.some(item => item.operation === 'put' && item.table === 'members' && item.key === memberKey)) {
          entered = true
          await release.promise
        }
        await batch(mutations)
      })
      return unit
    })
    const pending: Promise<unknown>[] = []
    try {
      const restored = await reopen()
      const removing = restored.removeMember(space.id, 'owner', agent.id)
      pending.push(removing)
      await expect.poll(() => entered).toBe(true)
      expect(restored.listMembers(space.id)).toContainEqual(expect.objectContaining({ principalId: agent.id }))
      const reply = restored.addReply(existing.id, 'Late automated text', 'old-reply')
      const comment = restored.addComment(selected)
      const outcomes = Promise.allSettled([removing, reply, comment])
      pending.push(outcomes)
      release.resolve(undefined)
      expect(await outcomes).toMatchObject([
        { status: 'fulfilled', value: { status: 'removed' } },
        { status: 'rejected', reason: { code: 'page/forbidden' } },
        { status: 'rejected', reason: { code: 'page/forbidden' } },
      ])
      expect(restored.getAgent(agent.id)?.status).toBe('active')
      const body = '@Reviewer Check this again.'
      const textual = await restored.addComment({ ...fields, body })
      expect(textual).toMatchObject({ mentioned: false,
        comment: { body, mentionAgentId: null, mentionedPrincipalIds: [], replyState: 'none' } })
      const ordinary = await restored.addReply(textual.comment.id, 'A human reply remains available.', 'ordinary-reply')
      expect(ordinary).toMatchObject({ authorId: 'owner', parentId: textual.comment.id })
      expect(restored.listComments(page.page.id).filter(item => item.parentId === existing.id)).toEqual([])
    } finally {
      release.resolve(undefined)
      await Promise.allSettled(pending)
      holdRemoval.mockRestore()
    }
  })

  it('retains mention replies for a legacy active AI without a membership row', async () => {
    const { registry, space, backend, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Legacy reviewer', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const page = await registry.createPage({ spaceId: space.id, title: 'Discussion', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const restored = await reopen(async () => {
      const unit = await backend.kv.open(descriptorOf(spaceDomainSpec))
      try { await unit.deleteRecord('members', `${space.id}\0${agent.id}`) } finally { await unit.close() }
    })
    expect(restored.listMembers(space.id).map(item => item.principalId)).not.toContain(agent.id)
    const selected = await restored.addComment({ pageId: page.page.id, revisionId: page.revision.id, anchor: 'page',
      authorId: 'owner', body: 'Check the retained evidence.', mentionedPrincipalIds: [agent.id] })
    expect(selected).toMatchObject({ mentioned: true, comment: { replyState: 'pending', mentionAgentId: agent.id } })
    expect(await restored.addReply(selected.comment.id, 'Checked the retained evidence.', 'legacy-reply'))
      .toMatchObject({ authorId: agent.id, parentId: selected.comment.id })
  })

  it.each(['json', 'sqlite'] as const)('preserves legacy empty comments through %s restart while rejecting blank mutations', async (kind) => {
    const { registry, space, backend, reopen } = await boot(kind)
    const page = await registry.createPage({ spaceId: space.id, title: 'Discussion', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', text: 'Original page' })
    const fields = { pageId: page.page.id, revisionId: page.revision.id, anchor: 'page', authorId: 'owner' }
    const saved = await registry.addComment({ ...fields, body: 'Existing comment' })
    const { id, ...record } = saved.comment
    const restored = await reopen(async () => {
      const unit = await backend.kv.open(descriptorOf(spaceDomainSpec))
      try { await unit.putRecord('comments', id, { ...record, body: '' }) } finally { await unit.close() }
    })
    expect(restored.listSpaces().map(item => item.id)).toContain(space.id)
    expect(restored.snapshot(space.id).comments.find(item => item.id === id)?.body).toBe('')
    const before = restored.snapshot(space.id)
    for (const body of ['', ' \n\t ']) {
      const failure = { name: 'SpaceStateError', code: 'page/forbidden', message: 'a comment needs text' }
      await expect(restored.addComment({ ...fields, body })).rejects.toMatchObject(failure)
      await expect(restored.addReply(id, body, 'existing-session')).rejects.toMatchObject(failure)
      await expect(restored.editComment(id, body, 'owner', '')).rejects.toMatchObject(failure)
    }
    expect(restored.snapshot(space.id).comments).toEqual(before.comments)
    expect(restored.snapshot(space.id).notices).toEqual(before.notices)
    const updated = await restored.editComment(id, '  Preserved spacing  ', 'owner', '')
    expect(updated.body).toBe('  Preserved spacing  ')
    expect((await restored.addReply(id, 'A real reply', 'existing-session')).body).toBe('A real reply')
  })
})

describe('space writes on SQLite', () => {
  it('updates a block foreground while preserving its saved background across reopen', async () => {
    const { registry, space, reopen } = await boot()
    const page = await registry.createPage({ spaceId: space.id, title: 'Styled text', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', blocks: [
        { id: 'excerpt', type: 'paragraph', text: 'Evidence' }, { id: 'footer', type: 'paragraph', text: 'Notes' },
      ] })
    await registry.setBlockColor(page.page.id, 'excerpt', '#102030', '#fff0d0')
    await registry.setBlockColor(page.page.id, 'footer', '#345678')
    expect(registry.snapshot(space.id).blockStyles).toEqual(expect.arrayContaining([
      expect.objectContaining({ pageId: page.page.id, blockId: 'excerpt', color: '#102030', backgroundColor: '#fff0d0' }),
    ]))
    await registry.setBlockColor(page.page.id, 'excerpt', '#203040')
    const restored = await reopen()
    const styles = restored.snapshot(space.id).blockStyles
    expect(styles).toHaveLength(2)
    expect(styles.find(style => style.blockId === 'excerpt')).toMatchObject({
      pageId: page.page.id, color: '#203040', backgroundColor: '#fff0d0',
    })
    expect(styles.find(style => style.blockId === 'footer')).toMatchObject({ pageId: page.page.id, color: '#345678' })
    expect(restored.getPage(page.page.id)?.headRevisionId).toBe(page.revision.id)
  })

  it('projects conversation locations from live page ancestry and explicit project mounts after reopening', async () => {
    const { registry, space, reopen } = await boot()
    const primary = await registry.attachMount(space.id, 'project-first', 'First project', null)
    const secondary = await registry.attachMount(space.id, 'project-second', 'Second project', null)
    const member = await registry.upsertAgent({ spaceId: space.id, name: 'Writer', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const root = await registry.createPage({ spaceId: space.id, title: 'Same title', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', text: '' })
    const destination = await registry.createPage({ spaceId: space.id, title: 'Same title', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', text: '' })
    const source = await registry.createPage({ spaceId: space.id, parentId: root.page.id, title: 'Evidence', kind: 'content',
      bodyKind: 'mount-file', mediaType: 'text/plain', text: '', mountRelativePath: 'src/evidence.txt', mountId: secondary.id })
    const scope = { spaceId: space.id, aiMemberId: member.id, authorizedBy: 'owner', runId: null,
      readablePageIds: [source.page.id], writablePageIds: [], searchRootIds: [root.page.id], executionRootPageId: source.page.id,
      includeChildren: false,
      followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null, purpose: 'conversation' as const }
    await registry.bindWorkSet({ ...scope, sessionId: 'first-topic' })
    await registry.bindWorkSet({ ...scope, sessionId: 'second-topic' })
    const location = registry.sessionBindings('owner')[0]!.location
    expect(location).toEqual({ spaceTitle: 'Research', incomplete: false,
      project: { id: secondary.id, title: 'Second project', directoryWorkspaceId: 'project-second' },
      pages: [{ id: root.page.id, title: 'Same title' }, { id: source.page.id, title: 'Evidence' }] })
    expect(registry.sessionBindings('owner')[1]!.location).toEqual(location)
    await registry.movePage(source.page.id, destination.page.id, null, 'owner')
    await registry.updatePage(destination.page.id, { title: 'Moved location' })
    await registry.renameSpace(space.id, 'Renamed space')
    const restored = await reopen()
    expect(restored.sessionBindings('owner')[0]!.location).toEqual({ ...location, spaceTitle: 'Renamed space',
      pages: [{ id: destination.page.id, title: 'Moved location' }, { id: source.page.id, title: 'Evidence' }] })
    await restored.detachMount(secondary.id)
    expect(restored.sessionBindings('owner')[0]!.location.project).toBeNull()
    expect(restored.snapshot(space.id).mounts.find(mount => mount.id === primary.id)?.status).toBe('active')
  })

  it('redacts inaccessible ancestors and excludes revoked conversations from ordinary sidebar groups', async () => {
    const { registry, space } = await boot()
    await registry.attachMount(space.id, 'private-project', 'Private project name', null)
    const member = await registry.upsertAgent({ spaceId: space.id, name: 'Writer', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const root = await registry.createPage({ spaceId: space.id, title: 'Secret parent', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', text: '' })
    const source = await registry.createPage({ spaceId: space.id, parentId: root.page.id, title: 'Shared leaf', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    const guest = await registry.inviteMember(space.id, 'owner', 'Guest', 'guest', 'test-password')
    for (const pageId of [member.pageId, source.page.id]) {
      const grant = { pageId, granteePrincipalId: guest.principalId, actions: ['read', 'comment'] as const,
        expiresAt: null, actorId: 'owner' }
      const previewId = await registry.share({ ...grant, previewId: null })
      if (previewId !== null) await registry.share({ ...grant, previewId })
    }
    await registry.bindWorkSet({ spaceId: space.id, aiMemberId: member.id, authorizedBy: guest.principalId, runId: null,
      readablePageIds: [source.page.id], writablePageIds: [], searchRootIds: [source.page.id], includeChildren: false,
      followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null, purpose: 'mention', sessionId: 'guest-topic' })
    const catalog = registry.sessionCatalog(guest.principalId)
    expect(catalog.bindings[0]!.location).toEqual({ spaceTitle: 'Research', project: null,
      pages: [{ id: source.page.id, title: 'Shared leaf' }], incomplete: true })
    expect(JSON.stringify(catalog)).not.toContain('Secret parent')
    expect(JSON.stringify(catalog)).not.toContain('Private project name')
    await registry.revoke(member.pageId, guest.principalId)
    expect(registry.sessionCatalog(guest.principalId)).toEqual({ bindings: [], managedSessionIds: ['guest-topic'] })
    await registry.stampAssignment('former-topic', member.id, 0)
    await registry.deleteAgent(member.id)
    expect(registry.sessionCatalog('owner')).toEqual({ bindings: [], managedSessionIds: ['guest-topic', 'former-topic'] })
  })

  it('resolves each mention work set to its own discussion revision after the page advances', async () => {
    const { registry, space, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    const { page, revision: first } = await registry.createPage({ spaceId: space.id, title: 'Discussion',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Original observation' })
    const bindMention = async (sessionId: string, revisionId: string) => {
      const { comment } = await registry.addComment({ pageId: page.id, revisionId, anchor: 'page', authorId: 'owner',
        body: 'Review this observation', mentionedPrincipalIds: [agent.id] })
      const work = await registry.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy: 'owner', runId: null,
        sessionId, purpose: 'mention', readablePageIds: [page.id], writablePageIds: [], searchRootIds: [page.id],
        includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
      await registry.markReply(comment.id, 'pending', null, sessionId)
      await registry.addReply(comment.id, 'Observation reviewed', sessionId)
      return work
    }
    const firstWork = await bindMention('first-discussion', first.id)
    const second = await registry.appendRevision(page.id, first.id, { text: 'Revised observation' })
    const secondWork = await bindMention('second-discussion', second.id)
    const head = await registry.appendRevision(page.id, second.id, { text: 'Current observation' })

    const restored = await reopen()
    expect(restored.getPage(page.id)?.headRevisionId).toBe(head.id)
    expect(restored.resolveWorkSetRevision(firstWork.id, page.id)?.id).toBe(first.id)
    expect(restored.resolveWorkSetRevision(secondWork.id, page.id, second.id)?.id).toBe(second.id)
    expect(restored.resolveWorkSetRevision(secondWork.id, page.id)?.id).toBe(second.id)
    expect(restored.resolveWorkSetRevision(secondWork.id, page.id, first.id)).toBeUndefined()
    expect(restored.resolveWorkSetRevision(firstWork.id, page.id, head.id)).toBeUndefined()
  })

  it('keeps ordinary owner conversation work sets outside managed IDs while retaining every delegated identity', async () => {
    const { registry, space, reopen } = await boot()
    const member = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    await registry.attachAgentSession(member.id, 'legacy-member')
    const scope = { spaceId: space.id, authorizedBy: 'owner', runId: null, readablePageIds: [], writablePageIds: [],
      searchRootIds: [], includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null }
    await registry.bindWorkSet({ ...scope, aiMemberId: null, sessionId: 'ordinary-root', purpose: 'conversation' })
    await registry.bindWorkSet({ ...scope, aiMemberId: member.id, sessionId: 'member-conversation', purpose: 'conversation' })
    await registry.bindWorkSet({ ...scope, aiMemberId: member.id, sessionId: 'mentioned-member', purpose: 'mention' })
    await registry.bindWorkSet({ ...scope, aiMemberId: null, sessionId: 'unassigned-mention', purpose: 'mention' })
    await registry.stampAssignment('assigned-member', member.id, 0)
    const guest = await registry.inviteMember(space.id, 'owner', 'Guest', 'guest', 'test-password')
    await registry.bindWorkSet({ ...scope, authorizedBy: guest.principalId, aiMemberId: null,
      sessionId: 'guest-conversation', purpose: 'conversation' })
    const task = await registry.createPage({ spaceId: space.id, title: 'Analyze', kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', text: '' })
    await registry.transitionTask(task.page.id, 'queued', 'owner')
    const { run } = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id, toolPreset: 'read',
      readablePageIds: [], hold: true, actorId: 'owner' })
    await registry.attachRunSession(run.id, 'task-attempt')
    const expected = ['assigned-member', 'guest-conversation', 'legacy-member', 'member-conversation', 'mentioned-member',
      'task-attempt', 'unassigned-mention']
    expect(registry.sessionCatalog('owner').managedSessionIds.sort()).toEqual(expected)
    expect(registry.getSessionWorkSet('ordinary-root')).toMatchObject({ aiMemberId: null, runId: null, purpose: 'conversation' })
    const restored = await reopen()
    expect(restored.sessionCatalog('owner').managedSessionIds.sort()).toEqual(expected)
    expect(restored.getSessionWorkSet('ordinary-root')).toBeDefined()
  })

  it('restores one actor-scoped conversation catalog for manual, discussion, task, and continued sessions', async () => {
    const { registry, space, reopen } = await boot()
    const member = await registry.upsertAgent({ spaceId: space.id, name: 'Collaborator', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'emoji', value: '🔬' } })
    const guest = await registry.inviteMember(space.id, 'owner', 'Guest', 'guest', 'test-password')
    const grant = { pageId: member.pageId, granteePrincipalId: guest.principalId, actions: ['read', 'comment'] as const,
      expiresAt: null, actorId: 'owner' }
    const previewId = await registry.share({ ...grant, previewId: null })
    if (previewId !== null) await registry.share({ ...grant, previewId })
    const scope = { spaceId: space.id, aiMemberId: member.id, authorizedBy: 'owner', runId: null,
      readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
      toolPreset: 'read', maxTokens: null, instruction: null }
    await registry.bindWorkSet({ ...scope, sessionId: 'manual', purpose: 'conversation' })
    await registry.bindWorkSet({ ...scope, sessionId: 'discussion', purpose: 'mention' })
    await registry.bindWorkSet({ ...scope, sessionId: 'guest-discussion', purpose: 'mention', authorizedBy: guest.principalId })
    const task = await registry.createPage({ spaceId: space.id, title: 'Assigned work', kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', text: '' })
    await registry.transitionTask(task.page.id, 'queued', 'owner')
    const running = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id, toolPreset: 'read',
      readablePageIds: [], hold: true, actorId: 'owner' })
    await registry.attachRunSession(running.run.id, 'task-session')
    await registry.activateRun(running.run.id, 4)
    const ownerIds = () => registry.sessionBindings('owner').map(binding => binding.sessionId).sort()
    expect(ownerIds()).toEqual(['discussion', 'manual', 'task-session'])
    expect(registry.taskSessions(member.id, 'owner')).toContainEqual({ sessionId: 'discussion', activeRunId: null })
    expect(registry.sessionBindings(guest.principalId).map(binding => binding.sessionId)).toEqual(['guest-discussion'])
    await registry.setRunPhase(running.run.id, 'failed', null, { code: 'retry', message: 'Finish attempt' })
    await registry.reworkTask(task.page.id, 'owner')
    await registry.transitionTask(task.page.id, 'queued', 'owner')
    await expect(registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id, toolPreset: 'read',
      readablePageIds: [], actorId: 'owner', sessionId: 'guest-discussion' })).rejects.toMatchObject({ code: 'page/forbidden' })
    const continued = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id, toolPreset: 'read',
      readablePageIds: [], actorId: 'owner', sessionId: 'discussion' })
    expect(ownerIds()).toEqual(['discussion', 'manual', 'task-session'])
    expect(registry.taskSessions(member.id, 'owner')).toContainEqual({ sessionId: 'discussion', activeRunId: continued.run.id })
    await registry.updatePage(member.pageId, { title: 'Renamed collaborator' })
    const expectedIds = ownerIds()
    const restored = await reopen()
    const bindings = restored.sessionBindings('owner')
    expect(bindings.map(binding => binding.sessionId).sort()).toEqual(expectedIds)
    expect(bindings.every(binding => binding.name === 'Renamed collaborator' && binding.avatar.kind === 'emoji'
      && binding.avatar.value === '🔬' && binding.spaceId === space.id)).toBe(true)
    expect(restored.taskSessions(member.id, 'owner').map(item => item.sessionId).sort()).toEqual(expectedIds)
    expect(restored.sessionBindings(guest.principalId).map(binding => binding.sessionId)).toEqual(['guest-discussion'])
    await restored.setAudience(member.pageId, 'private', 'owner')
    await restored.revoke(member.pageId, guest.principalId)
    expect(restored.sessionBindings(guest.principalId)).toEqual([])
  })

  it('retains the earliest execution prefix of each viewer’s continued Session across tasks', async () => {
    const { registry, space, reopen } = await boot()
    const author = await registry.inviteMember(space.id, null, 'Author', 'member', 'fixture-password')
    const peer = await registry.inviteMember(space.id, null, 'Other author', 'member', 'fixture-password')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const authorSession = 'continued-review'
    const peerSession = 'separate-review'
    for (const [authorizedBy, sessionId] of [[author.principalId, authorSession], [peer.principalId, peerSession]] as const) {
      await registry.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy, runId: null, sessionId,
        purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false,
        followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
    }
    const start = async (actorId: string, sessionId: string, title: string, from: number, to: number) => {
      const task = await registry.createPage({ spaceId: space.id, title, kind: 'task', bodyKind: 'prose',
        mediaType: 'text/plain', actorId, assigneeAgentId: agent.id })
      await registry.transitionTask(task.page.id, 'queued', actorId)
      const { run } = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: agent.id,
        actorId, readablePageIds: [], toolPreset: 'read', hold: true })
      await registry.attachRunSession(run.id, sessionId)
      await registry.activateRun(run.id)
      return registry.pinSessionRange(run.id, from, to)
    }
    const first = await start(author.principalId, authorSession, 'First review', 4, 10)
    await registry.setRunPhase(first.id, 'failed', null, { code: 'retry', message: 'First review ended' })
    const second = await start(author.principalId, authorSession, 'Second review', 20, 26)
    const separate = await start(peer.principalId, peerSession, 'Separate review', 8, 12)
    const restored = await reopen()
    expect(restored.getRun(first.id)).toMatchObject({ sessionId: authorSession, sessionSeqFrom: 4, sessionSeqTo: 10 })
    expect(restored.getRun(second.id)).toMatchObject({ sessionId: authorSession, sessionSeqFrom: 20, sessionSeqTo: 26 })
    expect(restored.getRun(separate.id)).toMatchObject({ sessionId: peerSession, sessionSeqFrom: 8, sessionSeqTo: 12 })
    expect(restored.getSessionRun(authorSession)?.id).toBe(second.id)
    expect(restored.resolveReadableRevision(second.taskPageId, peer.principalId)).toBeDefined()
    expect(restored.sessionExecutionOrigins(author.principalId)).toEqual([{ sessionId: authorSession, seqFrom: 4 }])
    expect(restored.sessionExecutionOrigins(peer.principalId)).toEqual([{ sessionId: peerSession, seqFrom: 8 }])
  })

  it('uses authored instructions and selected revision inputs while reusing a private conversation across attempts', async () => {
    const { registry, space, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Editor', duty: '', instructions: 'Edit precisely',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const source = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', blocks: [{ id: 'outer', type: 'callout', tone: 'info', text: 'Note', children: [
        { id: 'selected', type: 'paragraph', text: 'Original selected sentence' },
      ] }] })
    expect(source.revision.text).toBe('Note\nOriginal selected sentence')
    const task = await registry.createPage({ spaceId: space.id, title: 'Unrelated title', kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', text: 'This body must never become the objective.', actorId: 'owner', assigneeAgentId: agent.id,
      taskAgreement: { requestId: 'edit-source', objective: 'Initial brief', acceptanceCriteria: '', outputPageId: source.page.id } })
    await registry.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy: 'owner', runId: null,
      sessionId: 'existing-history', purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
      includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
    const request = { pageId: task.page.id, actorId: 'owner', expectedHeadId: task.revision.id, toolPreset: 'read',
      instruction: 'Polish only the selected sentence.', inputPageIds: [source.page.id], sessionId: 'existing-history', previewId: null,
      pinRanges: [{ pageId: source.page.id, start: 0, end: 8, unit: 'block', blockId: 'selected' }] }
    await expect(registry.prepareRecordRun({ ...request, instruction: ' ' })).rejects.toThrow('explicit task instructions')
    await expect(registry.prepareRecordRun({ ...request, inputPageIds: [] })).rejects.toThrow('explicit task inputs')
    const preview = await registry.prepareRecordRun(request)
    const revised = await registry.appendRevision(source.page.id, source.revision.id, {}, { blocks: source.revision.blocks })
    await expect(registry.prepareRecordRun({ ...request, pinRanges: request.pinRanges.map(range => ({ ...range,
      expectedRevisionId: source.revision.id })) })).rejects.toMatchObject({ name: 'SpaceRevisionConflictError',
      pageId: source.page.id, expected: source.revision.id, actual: revised.id })
    await expect(registry.prepareRecordRun({ ...request, previewId: preview.previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    const fresh = await registry.prepareRecordRun(request)
    const prepared = await registry.prepareRecordRun({ ...request, previewId: fresh.previewId })
    if (prepared.previewId !== null) throw new Error('confirmation did not prepare an attempt')
    expect(prepared.execution).toMatchObject({ objective: request.instruction, body: '', properties: [],
      inputs: [{ pageId: source.page.id, revisionId: revised.id }], sessionId: 'existing-history' })
    expect(prepared.workSet.writablePageIds).toContain(source.page.id)
    expect(prepared.run.inputPins[0]?.anchor).toEqual({ start: 0, end: 8, unit: 'block', blockId: 'selected' })
    await registry.attachRunSession(prepared.run.id, 'existing-history')
    await registry.activateRun(prepared.run.id, 15)
    await registry.setRunPhase(prepared.run.id, 'failed', null, { code: 'test', message: 'Retry requested' })
    await registry.reworkTask(task.page.id, 'owner')
    const secondPreview = await registry.prepareRecordRun(request)
    const second = await registry.prepareRecordRun({ ...request, previewId: secondPreview.previewId })
    if (second.previewId !== null) throw new Error('second attempt was not prepared')
    await registry.attachRunSession(second.run.id, 'existing-history')
    await registry.activateRun(second.run.id, 30)
    expect(registry.getSessionRun('existing-history')?.id).toBe(second.run.id)
    expect(registry.getPage(source.page.id)?.kind).toBe('content')
    const restored = await reopen()
    expect(restored.getSessionRun('existing-history')?.id).toBe(second.run.id)
    expect(restored.getRecordRunExecution(second.run.id)?.inputs[0]?.revisionId).toBe(revised.id)
  })

  it('drafts into one page: the attempt may write only its own task and the chosen page', async () => {
    const { registry, space } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Drafter', duty: '', instructions: 'Draft',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const target = await registry.createPage({ spaceId: space.id, title: 'Draft here', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    const neighbour = await registry.createPage({ spaceId: space.id, title: 'Neighbour', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'keep' })
    const task = await registry.createPage({ spaceId: space.id, title: 'Draft here', kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', text: '', actorId: 'owner', assigneeAgentId: agent.id,
      taskAgreement: { requestId: 'draft-into', objective: 'Write the first draft', acceptanceCriteria: '', outputPageId: target.page.id } })
    const request = { pageId: task.page.id, actorId: 'owner', expectedHeadId: task.revision.id, toolPreset: 'read',
      instruction: 'Write the first draft', inputPageIds: [target.page.id], sessionId: null, previewId: null,
      pinRanges: [{ pageId: target.page.id, start: 0, end: 0, unit: 'char' }] }
    const preview = await registry.prepareRecordRun(request)
    const prepared = await registry.prepareRecordRun({ ...request, previewId: preview.previewId })
    if (prepared.previewId !== null) throw new Error('confirmation did not prepare an attempt')
    expect([...prepared.workSet.writablePageIds].sort()).toEqual([task.page.id, target.page.id].sort())
    expect(prepared.workSet.writablePageIds).not.toContain(neighbour.page.id)
  })

  it('confirms title-only records with properties once and retains their identity in every database view', async () => {
    const { registry, space, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: 'Read carefully',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const database = await registry.createPage({ spaceId: space.id, actorId: 'owner', title: 'Research', kind: 'organization', bodyKind: 'prose',
      mediaType: 'text/plain', databaseDefinition: { requestId: 'records', properties: [{ name: 'Amount', type: 'number' }], viewName: 'Table' } })
    const schema = registry.snapshot(space.id).databases.find(row => row.pageId === database.page.id)!
    const record = await registry.createPage({ spaceId: space.id, actorId: 'owner', title: 'Compare quarterly revenue', kind: 'content',
      parentId: database.page.id, bodyKind: 'prose', mediaType: 'text/plain', text: '', assigneeAgentId: agent.id })
    const property = schema.properties[0]!
    await registry.setProperty(record.page.id, property.id, '42', 'owner', null)
    const request = { pageId: record.page.id, actorId: 'owner', expectedHeadId: record.revision.id, toolPreset: 'read', previewId: null,
      instruction: 'Compare the supplied measurements.', inputPageIds: [record.page.id], sessionId: null }
    const preview = await registry.prepareRecordRun(request)
    expect(preview.review).toEqual({ executionRoot: null, title: 'Compare quarterly revenue', agentId: agent.id, agentName: 'Analyst',
      command: null, instruction: 'Compare the supplied measurements.', inputs: [{ pageId: record.page.id, revisionId: record.revision.id,
        title: record.page.title, mediaType: 'text/plain' }], sessionId: null })
    expect(registry.getPage(record.page.id)?.kind).toBe('content')
    expect(registry.snapshot(space.id).runs).toHaveLength(0)
    await registry.setProperty(record.page.id, property.id, '43', 'owner', '42')
    await expect(registry.prepareRecordRun({ ...request, previewId: preview.previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    const fresh = await registry.prepareRecordRun(request)
    const attempts = await Promise.allSettled([
      registry.prepareRecordRun({ ...request, previewId: fresh.previewId }),
      registry.prepareRecordRun({ ...request, previewId: fresh.previewId }),
    ])
    expect(attempts.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    const result = attempts[0]
    if (result.status !== 'fulfilled' || result.value.previewId !== null) throw new Error('confirmation did not create a run')
    expect(result.value.execution).toMatchObject({ objective: 'Compare the supplied measurements.', body: '', properties: [{ text: '43' }] })
    expect(result.value.run.inputPins).toEqual([{ pageId: record.page.id, revisionId: record.revision.id, anchor: null }])
    expect(registry.getPage(record.page.id)).toMatchObject({ kind: 'task', parentId: database.page.id, headRevisionId: record.revision.id, status: 'queued' })
    const table = registry.snapshot(space.id).views.find(view => view.databasePageId === database.page.id)!
    const board = await registry.saveView({ spaceId: space.id, databasePageId: database.page.id, name: 'Assigned', kind: 'board',
      filterPropertyId: '$assigneeAgentId', filterEquals: agent.id, sortPropertyId: '$status', groupPropertyId: '$status' })
    expect(registry.databaseRows(table.id).map(row => row.id)).toEqual([record.page.id])
    expect(registry.databaseRows(board.id).map(row => row.id)).toEqual([record.page.id])
    expect(registry.databaseCounts(board.id, '$status')).toEqual([{ text: 'queued', count: 1 }])
    const restored = await reopen()
    expect(restored.getRecordRunExecution(result.value.run.id)).toEqual(result.value.execution)
    expect(restored.getRunWorkSet(result.value.run.id)?.instruction).toBe(JSON.stringify(result.value.execution))
  })

  it.each(['work_sets', 'runs', 'stage_events', 'receipts'])('restores the unstarted record after a %s storage failure and requires fresh confirmation', async (table) => {
    const { registry, space, directory, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const record = await registry.createPage({ spaceId: space.id, actorId: 'owner', title: 'Analyze', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Read the source', assigneeAgentId: agent.id })
    const request = { pageId: record.page.id, actorId: 'owner', expectedHeadId: record.revision.id, toolPreset: 'read', previewId: null,
      instruction: 'Compare the supplied measurements.', inputPageIds: [record.page.id], sessionId: null }
    const preview = await registry.prepareRecordRun(request)
    const database = new DatabaseSync(join(directory, 'space.db'))
    cleanups.push(async () => { database.close() })
    database.exec(`CREATE TRIGGER reject_execution BEFORE INSERT ON u_space_${table}
      ${table === 'receipts' ? "WHEN json_extract(NEW.value, '$.operation') = 'work-set'" : ''}
      BEGIN SELECT RAISE(ABORT, 'execution storage unavailable'); END`)
    await expect(registry.prepareRecordRun({ ...request, previewId: preview.previewId })).rejects.toThrow('execution storage unavailable')
    expect(registry.getPage(record.page.id)).toEqual(record.page)
    expect(registry.snapshot(space.id).runs).toHaveLength(0)
    expect(registry.snapshot(space.id).workSets).toHaveLength(0)
    expect(registry.snapshot(space.id).taskMeta.filter(meta => meta.pageId === record.page.id)).toHaveLength(0)
    expect(registry.listReceipts(space.id).at(-1)).toMatchObject({ operation: 'run', status: 'partial' })
    database.exec('DROP TRIGGER reject_execution')
    const restored = await reopen()
    await expect(restored.prepareRecordRun({ ...request, previewId: preview.previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    const next = await restored.prepareRecordRun(request)
    const started = await restored.prepareRecordRun({ ...request, previewId: next.previewId })
    expect(started.previewId).toBeNull()
    expect(restored.snapshot(space.id).runs).toHaveLength(1)
  })

  it.each([
    {
      rollback: 'page restoration',
      startFault: 'BEFORE INSERT ON u_space_runs',
      rollbackFault: "BEFORE INSERT ON u_space_pages WHEN json_extract(NEW.value, '$.kind') = 'content'",
      message: 'record execution failed and its preparation could not be restored',
      retainedRuns: 0,
      retryCode: 'confirm/required',
    },
    {
      rollback: 'held run removal',
      startFault: "BEFORE INSERT ON u_space_receipts WHEN json_extract(NEW.value, '$.operation') = 'start-run'",
      rollbackFault: 'BEFORE DELETE ON u_space_stage_events',
      message: 'record execution failed and the held run could not be removed',
      retainedRuns: 1,
      retryCode: 'active-run',
    },
  ])('retains the partial execution state when $rollback fails', async ({ startFault, rollbackFault, message, retainedRuns, retryCode }) => {
    const { registry, space, directory, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const { page, revision } = await registry.createPage({ spaceId: space.id, actorId: 'owner', title: 'Analyze',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Read the source', assigneeAgentId: agent.id })
    const request = { pageId: page.id, actorId: 'owner', expectedHeadId: revision.id, toolPreset: 'read', previewId: null,
      instruction: 'Compare the supplied measurements.', inputPageIds: [page.id], sessionId: null }
    const { previewId } = await registry.prepareRecordRun(request)
    if (previewId === null) throw new Error('Execution must require confirmation')
    const database = new DatabaseSync(join(directory, 'space.db'))
    cleanups.push(async () => { database.close() })
    database.exec(`CREATE TRIGGER fail_start ${startFault}
      BEGIN SELECT RAISE(ABORT, 'execution storage unavailable'); END;
      CREATE TRIGGER fail_rollback ${rollbackFault}
      BEGIN SELECT RAISE(ABORT, 'rollback storage unavailable'); END;`)

    const confirmed = { ...request, previewId }
    const failed = registry.prepareRecordRun(confirmed)
    await expect(failed).rejects.toBeInstanceOf(AggregateError)
    await expect(failed).rejects.toMatchObject({ message,
      errors: [{ message: 'execution storage unavailable' }, { message: 'rollback storage unavailable' }] })
    const partialPage = registry.getPage(page.id)
    expect(partialPage).toMatchObject({ kind: 'task', status: 'queued', headRevisionId: revision.id })
    const { runs, workSets } = registry.snapshot(space.id)
    expect(runs).toHaveLength(retainedRuns)
    expect(workSets).toHaveLength(retainedRuns)
    for (const run of runs) {
      expect(run).toMatchObject({ phase: 'starting', endedAt: null, taskPageId: page.id, sessionId: null })
      expect(registry.getRunWorkSet(run.id)).toMatchObject({ runId: run.id, authorizedBy: 'owner' })
    }
    const receipt = registry.listReceipts(space.id).find(item => item.previewId === previewId && item.status === 'partial')
    if (receipt === undefined) throw new Error('The partial execution receipt is required')
    expect(receipt).toMatchObject({ operation: 'run', status: 'partial', writtenRevisionIds: [], items: [
      { targetId: page.id, result: 'written', status: 'succeeded', message: 'record prepared for execution' },
      { targetId: page.id, result: 'conflict', status: 'failed', errorCode: 'operation/failed', message },
    ] })
    database.exec('DROP TRIGGER fail_start; DROP TRIGGER fail_rollback;')
    const restored = await reopen()
    expect(restored.getPage(page.id)).toEqual(partialPage)
    expect(restored.snapshot(space.id)).toMatchObject({ runs, workSets })
    expect(restored.listReceipts(space.id).find(item => item.id === receipt.id)).toEqual(receipt)
    await expect(restored.prepareRecordRun(confirmed)).rejects.toMatchObject({ code: retryCode })
    expect(restored.snapshot(space.id)).toMatchObject({ runs, workSets })
  })

  it('leaves a record unmodified when execution preparation no longer matches its page, member, or inputs', async () => {
    const { registry, space } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Review', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const record = await registry.createPage({ spaceId: space.id, title: 'Analysis', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Original brief', assigneeAgentId: agent.id })
    const input = await registry.createPage({ spaceId: space.id, title: 'Evidence', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Review this source.' })
    const request = { pageId: record.page.id, actorId: 'owner', expectedHeadId: record.revision.id,
      toolPreset: 'read', instruction: 'Review the supplied evidence.', inputPageIds: [input.page.id],
      sessionId: null, previewId: null }

    await expect(registry.prepareRecordRun({ ...request, toolPreset: 'write' }))
      .rejects.toMatchObject({ code: 'page/revision-conflict', message: 'the member permissions changed' })
    await expect(registry.prepareRecordRun({ ...request, command: { mountId: 'missing-mount', command: 'check' } }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'select an active project and an explicit command' })
    await expect(registry.prepareRecordRun({ ...request, pinRanges: [
      { pageId: input.page.id, start: 0, end: 1, unit: 'block', blockId: 'absent' },
    ] })).rejects.toMatchObject({ code: 'page/forbidden',
      message: 'the selected block is absent from the confirmed input' })
    await registry.trashPage(input.page.id)
    await expect(registry.prepareRecordRun(request))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'a selected task input is unavailable' })
    await registry.setAgentStatus(agent.id, 'paused')
    await expect(registry.prepareRecordRun(request))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'the responsible AI member cannot execute this record' })
    const updated = await registry.appendRevision(record.page.id, record.revision.id, { text: 'Updated brief' })
    await expect(registry.prepareRecordRun(request)).rejects.toMatchObject({ name: 'SpaceRevisionConflictError',
      pageId: record.page.id, expected: record.revision.id, actual: updated.id })
    expect(registry.getPage(record.page.id)).toMatchObject({ kind: 'content', headRevisionId: updated.id })
    expect(registry.snapshot(space.id).runs).toEqual([])
  })

  it('keeps command preparation tied to an active local mount and an assigned prose record', async () => {
    const { registry, space } = await boot()
    const analyst = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Review', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const record = await registry.createPage({ spaceId: space.id, title: 'Command brief', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Compare reports' })
    const file = await registry.createPage({ spaceId: space.id, title: 'Unstructured file', kind: 'content',
      bodyKind: 'file', mediaType: 'text/plain', text: 'File bytes', assigneeAgentId: analyst.id })
    const active = await registry.attachMount(space.id, 'active-directory', 'Local source', null)
    const detached = await registry.attachMount(space.id, 'old-directory', 'Detached source', null)
    await registry.detachMount(detached.id)
    const other = await registry.createSpace('Other Space')
    const foreign = await registry.attachMount(other.id, 'other-directory', 'Other source', null)
    const request = { pageId: record.page.id, actorId: 'owner', expectedHeadId: record.revision.id, toolPreset: 'read',
      instruction: 'Review the source', inputPageIds: [record.page.id], sessionId: null, previewId: null }
    await expect(registry.prepareRecordRun({ ...request, pageId: file.page.id, expectedHeadId: file.revision.id }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'only an active prose record can be executed' })
    await expect(registry.prepareRecordRun(request))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'select a responsible AI member before execution' })
    await registry.updatePage(record.page.id, { assigneeAgentId: analyst.id })

    for (const command of [{ mountId: foreign.id, command: 'compare' }, { mountId: detached.id, command: 'compare' },
      { mountId: active.id, command: '  ' }]) {
      await expect(registry.prepareRecordRun({ ...request, command })).rejects.toMatchObject({
        code: 'page/forbidden', message: 'select an active project and an explicit command',
      })
    }
    expect(registry.getPage(record.page.id)).toMatchObject({ kind: 'content', headRevisionId: record.revision.id })
    expect(registry.snapshot(space.id)).toMatchObject({ runs: [], workSets: [] })

    const command = { mountId: active.id, command: 'compare' }
    const preview = await registry.prepareRecordRun({ ...request, command })
    expect(preview).toMatchObject({ run: null, workSet: null, review: { command } })
    expect(preview.previewId).toEqual(expect.any(String))
    const prepared = await registry.prepareRecordRun({ ...request, command, previewId: preview.previewId })
    expect(prepared).toMatchObject({ previewId: null, run: { phase: 'starting' }, execution: { command } })
    expect(registry.getPage(record.page.id)).toMatchObject({ kind: 'task', headRevisionId: record.revision.id })
  })

  it('rejects an execution confirmation after its authorizer is removed', async () => {
    const { registry, space } = await boot()
    await registry.setMember(space.id, 'operator', 'admin')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const record = await registry.createPage({ spaceId: space.id, title: 'Analyze', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Source', assigneeAgentId: agent.id })
    const request = { pageId: record.page.id, actorId: 'operator', expectedHeadId: record.revision.id, toolPreset: 'read', previewId: null,
      instruction: 'Compare the supplied measurements.', inputPageIds: [record.page.id], sessionId: null }
    const preview = await registry.prepareRecordRun(request)
    await registry.removeMember(space.id, 'owner', 'operator')
    await expect(registry.prepareRecordRun({ ...request, previewId: preview.previewId })).rejects.toMatchObject({ code: 'space/not-member' })
    expect(registry.getPage(record.page.id)?.kind).toBe('content')
    expect(registry.snapshot(space.id).runs).toHaveLength(0)
  })

  it('rechecks pinned input grants before confirming a member’s retained conversation run', async () => {
    const { registry, space, reopen } = await boot()
    const member = await registry.inviteMember(space.id, null, 'Operator', 'member', 'fixture-password')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Compare', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const prose = { spaceId: space.id, bodyKind: 'prose', mediaType: 'text/plain' } as const
    const record = await registry.createPage({ ...prose, title: 'Review measurements', kind: 'task',
      actorId: member.principalId, assigneeAgentId: agent.id })
    const check = await registry.createPage({ ...prose, title: 'Previous review', kind: 'task' })
    const checks = [{ code: 'review', message: 'Check the latest measurements', sourceTaskId: check.page.id }]
    const agreement = await registry.saveTask(record.page.id, 1, { acceptanceCriteria: 'Independent comparison', failedChecks: checks })
    const column = await saveProperty(registry, { pageId: record.page.id, scope: 'page', name: 'Reviewer note',
      type: 'text', actorId: member.principalId, expectedRevision: 0 })
    const source = await registry.createPage({ ...prose, title: 'Private measurements', kind: 'content', text: 'First measurement' })
    const latest = await registry.appendRevision(source.page.id, source.revision.id, { text: 'Latest measurement' })
    await registry.setAudience(source.page.id, 'private', 'owner')
    const grant = async (pinRevisionId: string) => {
      const input = { pageId: source.page.id, actorId: 'owner', granteePrincipalId: member.principalId, pinRevisionId,
        actions: ['read'] as const, expiresAt: null, previewId: null }
      await registry.share({ ...input, previewId: await registry.share(input) })
    }
    await grant(source.revision.id)
    const sessionId = 'member-owned-history'
    const retained = await registry.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy: member.principalId,
      runId: null, sessionId, purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
      includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
    const request = { pageId: record.page.id, actorId: member.principalId, expectedHeadId: record.revision.id, toolPreset: 'read',
      instruction: 'Compare the supplied measurement.', inputPageIds: [record.page.id, source.page.id], sessionId, previewId: null }
    const first = await registry.prepareRecordRun(request)
    expect(first).toMatchObject({ previewId: expect.any(String) as string, run: null, review: { sessionId,
      inputs: [{ pageId: record.page.id, revisionId: record.revision.id }, { pageId: source.page.id, revisionId: source.revision.id }] } })

    await registry.revoke(source.page.id, member.principalId)
    await expect(registry.prepareRecordRun({ ...request, previewId: first.previewId }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'a selected task input is unavailable' })
    await grant(latest.id)
    await expect(registry.prepareRecordRun({ ...request, previewId: first.previewId }))
      .rejects.toMatchObject({ code: 'confirm/required' })
    expect(registry.getPage(record.page.id)).toEqual(record.page)
    expect(registry.snapshot(space.id).runs).toEqual([])
    expect(registry.getSessionWorkSet(sessionId)).toEqual(retained)
    expect(registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === record.page.id)).toMatchObject({
      revision: agreement.revision, failedChecks: checks,
    })

    const review = await registry.prepareRecordRun(request)
    const prepared = await registry.prepareRecordRun({ ...request, previewId: review.previewId })
    if (prepared.previewId !== null) throw new Error('The current preview must prepare the run')
    expect(prepared.run).toMatchObject({ phase: 'starting', inputPins: [
      { pageId: record.page.id, revisionId: record.revision.id, anchor: null },
      { pageId: source.page.id, revisionId: latest.id, anchor: null },
    ] })
    expect(prepared.execution).toMatchObject({ sessionId, acceptanceCriteria: agreement.acceptanceCriteria,
      properties: [{ id: column.propertyId, text: null }] })
    await registry.attachRunSession(prepared.run.id, sessionId)
    await registry.activateRun(prepared.run.id)
    const restored = await reopen()
    expect(restored.getSessionRun(sessionId)?.id).toBe(prepared.run.id)
    expect(restored.getRunWorkSet(prepared.run.id)).toMatchObject({ authorizedBy: member.principalId, aiMemberId: agent.id })
    expect(restored.resolveWorkSetRevision(prepared.workSet.id, source.page.id)?.id).toBe(latest.id)
    expect(restored.resolveWorkSetRevision(prepared.workSet.id, source.page.id, source.revision.id)).toBeUndefined()
  })

  it('restores an existing task agreement after the held run cannot record its start receipt', async () => {
    const { registry, space, directory, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Compare', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const task = await registry.createPage({ spaceId: space.id, title: 'Review measurements', kind: 'task',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Original brief', assigneeAgentId: agent.id })
    await registry.saveTask(task.page.id, 1, { objective: 'Existing objective', acceptanceCriteria: 'Prior agreement', priority: 2 })
    await registry.transitionTask(task.page.id, 'queued', 'owner')
    const page = registry.getPage(task.page.id)
    const agreement = registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === task.page.id)
    expect(agreement?.objective).toBe('Existing objective')
    const request = { pageId: task.page.id, actorId: 'owner', expectedHeadId: task.revision.id, toolPreset: 'read',
      instruction: 'New objective after confirmation', inputPageIds: [task.page.id], sessionId: null, previewId: null }
    const preview = await registry.prepareRecordRun(request)
    if (preview.previewId === null) throw new Error('The run must require confirmation')
    using database = new DatabaseSync(join(directory, 'space.db'))
    database.exec(`CREATE TRIGGER reject_start_receipt BEFORE INSERT ON u_space_receipts
      WHEN json_extract(NEW.value, '$.operation') = 'start-run'
      BEGIN SELECT RAISE(ABORT, 'start receipt unavailable'); END`)
    await expect(registry.prepareRecordRun({ ...request, previewId: preview.previewId })).rejects.toThrow('start receipt unavailable')
    const restored = await reopen()
    expect(restored.getPage(task.page.id)).toEqual(page)
    expect(restored.snapshot(space.id)).toMatchObject({ runs: [], workSets: [], taskMeta: [agreement] })
    expect(database.prepare('SELECT COUNT(*) AS stages FROM u_space_stage_events').get()).toEqual({ stages: 0 })
    const partialReceipts = restored.listReceipts(space.id).filter(receipt => receipt.operation === 'run'
      && receipt.status === 'partial' && receipt.previewId === preview.previewId
      && receipt.items.some(item => item.targetId === task.page.id))
    expect(partialReceipts).toHaveLength(1)
    database.exec('DROP TRIGGER reject_start_receipt')
    await expect(restored.prepareRecordRun({ ...request, previewId: preview.previewId }))
      .rejects.toMatchObject({ code: 'confirm/required' })
    const current = await restored.prepareRecordRun(request)
    const prepared = await restored.prepareRecordRun({ ...request, previewId: current.previewId })
    expect(prepared).toMatchObject({ previewId: null, run: { phase: 'starting', attempt: 1 },
      execution: { objective: request.instruction, acceptanceCriteria: 'Prior agreement' } })
    if (prepared.previewId !== null) throw new Error('The renewed preview must prepare the run')
    await restored.activateRun(prepared.run.id)
    await restored.setRunPhase(prepared.run.id, 'failed', null, { code: 'review', message: 'A new review is required' })
    await expect(restored.prepareRecordRun(request))
      .rejects.toMatchObject({ code: 'illegal-transition', message: 'the task must be prepared for another attempt before execution' })
    expect(restored.getPage(task.page.id)?.status).toBe('failed')
  })

  it('preserves task state on repeated stage labels and enforces run transitions across reopen', async () => {
    const { registry, space, directory, reopen } = await boot()
    const member = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const task = await registry.createPage({ spaceId: space.id, title: 'Review measurements', kind: 'task',
      bodyKind: 'prose', mediaType: 'text/plain', assigneeAgentId: member.id })
    await registry.transitionTask(task.page.id, 'queued', 'owner')
    const { run } = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id, actorId: 'owner',
      readablePageIds: [], toolPreset: 'read', hold: true })
    const queued = registry.getPage(task.page.id)
    expect(queued?.status).toBe('queued')
    await expect(registry.setRunPhase(run.id, 'waiting', 'Too early', null))
      .rejects.toMatchObject({ code: 'illegal-transition', message: 'cannot move a run from starting to waiting' })
    const labeled = await registry.setRunPhase(run.id, 'starting', 'Preparing', null, { expectedRevision: run.revision })
    expect(labeled).toEqual({ ...run, revision: run.revision + 1, stageLabel: 'Preparing' })
    expect(await registry.setRunPhase(run.id, 'starting', 'Preparing', null, { expectedRevision: labeled.revision })).toEqual(labeled)
    expect(registry.getPage(task.page.id)).toEqual(queued)
    await expect(registry.setRunPhase(run.id, 'running', null, null, { expectedRevision: run.revision }))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
    const running = await registry.setRunPhase(run.id, 'running', 'Reviewing', null, { expectedRevision: labeled.revision })
    const paused = await registry.setRunPhase(run.id, 'paused', 'Paused', null, { expectedRevision: running.revision })
    expect(paused).toMatchObject({ phase: 'paused', endedAt: null })
    expect(registry.getPage(task.page.id)?.status).toBe('paused')
    const resumed = await registry.setRunPhase(run.id, 'running', 'Resumed', null, { expectedRevision: paused.revision })
    const submitted = await registry.submitRun(run.id, null, null, { expectedRevision: resumed.revision })
    await expect(registry.setRunPhase(run.id, 'waiting', null, null, { expectedRevision: submitted.revision }))
      .rejects.toMatchObject({ code: 'illegal-transition' })
    expect(registry.getRun(run.id)).toEqual(submitted)
    const cancelled = await registry.setRunPhase(run.id, 'cancelled', null, null, { expectedRevision: submitted.revision })
    expect(cancelled.endedAt).not.toBeNull()
    await expect(registry.setRunPhase(run.id, 'running', null, null))
      .rejects.toMatchObject({ code: 'illegal-transition' })

    const restored = await reopen()
    expect(restored.getRun(run.id)).toEqual(cancelled)
    expect(restored.getPage(task.page.id)?.status).toBe('cancelled')
    expect(restored.listChecks(run.id)).toEqual([])
    using database = new DatabaseSync(join(directory, 'space.db'))
    const stages = database.prepare(`SELECT json_extract(value, '$.phase') AS phase FROM u_space_stage_events
      WHERE json_extract(value, '$.runId') = ? ORDER BY phase`).all(run.id)
    expect(stages.map(stage => stage.phase)).toEqual(['cancelled', 'paused', 'running', 'running', 'starting', 'submitted'])
  })

  it('publishes a database only after its columns and first view are durable and resumes the same creation', async () => {
    const { registry, space, directory, reopen } = await boot()
    const input = { spaceId: space.id, actorId: 'owner', title: 'Measurements', kind: 'organization' as const,
      bodyKind: 'prose' as const, mediaType: 'text/plain', databaseDefinition: { requestId: 'database-request',
        properties: [{ name: 'Reading', type: 'number' as const }], viewName: 'Measurements table' } }
    const database = new DatabaseSync(join(directory, 'space.db'))
    cleanups.push(async () => { database.close() })
    database.exec(`CREATE TRIGGER reject_initial_view BEFORE INSERT ON u_space_views
      BEGIN SELECT RAISE(ABORT, 'view storage unavailable'); END`)
    await expect(registry.createPage(input)).rejects.toThrow('view storage unavailable')
    expect(registry.snapshot(space.id).pages).toHaveLength(0)
    expect(registry.snapshot(space.id).databases).toHaveLength(0)
    expect(registry.snapshot(space.id).views).toHaveLength(0)
    const prepared = database.prepare("SELECT key, json_extract(value, '$.properties[0].id') AS propertyId FROM u_space_databases").get()
    if (typeof prepared?.key !== 'string' || typeof prepared.propertyId !== 'string') {
      throw new Error('The original database and column must be retained')
    }
    database.exec('DROP TRIGGER reject_initial_view')
    database.exec(`CREATE TRIGGER reject_database_publication BEFORE INSERT ON u_space_pages
      BEGIN SELECT RAISE(ABORT, 'page storage unavailable'); END`)
    await expect(registry.createPage(input)).rejects.toThrow('page storage unavailable')
    expect(registry.snapshot(space.id)).toMatchObject({ pages: [], databases: [], views: [] })
    const firstView = database.prepare("SELECT key FROM u_space_views WHERE json_extract(value, '$.databasePageId') = ?").get(prepared.key)
    const firstRevision = database.prepare("SELECT key FROM u_space_revisions WHERE json_extract(value, '$.pageId') = ?").get(prepared.key)
    expect(firstView?.key).toEqual(expect.any(String))
    expect(firstRevision?.key).toEqual(expect.any(String))
    database.exec('DROP TRIGGER reject_database_publication')
    const restored = await reopen()
    const [created, repeated] = await Promise.all([restored.createPage(input), restored.createPage(input)])
    expect(created.page.id).toBe(prepared.key)
    expect(repeated.page.id).toBe(created.page.id)
    expect(created.revision.id).toBe(firstRevision?.key)
    expect(repeated.revision).toEqual(created.revision)
    expect(created.page.organizationRole).toBe('database')
    const snapshot = restored.snapshot(space.id)
    expect(snapshot.pages).toHaveLength(1)
    expect(snapshot.databases).toEqual([expect.objectContaining({ pageId: created.page.id, revision: 0,
      properties: [{ id: prepared.propertyId, name: 'Reading', type: 'number' }] })])
    expect(snapshot.views).toEqual([expect.objectContaining({
      id: firstView?.key, databasePageId: created.page.id, name: 'Measurements table', kind: 'table',
    })])
    await expect(restored.createPage({ ...input, databaseDefinition: { ...input.databaseDefinition, viewName: 'Other table' } }))
      .rejects.toThrow('different content')
  })

  it('reuses a plain child page request after restart and rejects a changed parent or content', async () => {
    const { registry, space, reopen } = await boot()
    const parent = await registry.createPage({ spaceId: space.id, title: 'Parent', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const input = { requestId: 'child-request', spaceId: space.id, actorId: 'owner', parentId: parent.page.id,
      title: 'Child', kind: 'content' as const, bodyKind: 'prose' as const, mediaType: 'text/plain', text: 'Initial content' }
    const created = await registry.createPage(input)
    const restored = await reopen()
    const repeated = await restored.createPage(input)
    expect(repeated.page.id).toBe(created.page.id)
    expect(restored.snapshot(space.id).pages.filter(page => page.parentId === parent.page.id)).toHaveLength(1)
    await expect(restored.createPage({ ...input, parentId: null })).rejects.toThrow('different content')
    await expect(restored.createPage({ ...input, text: 'Changed content' })).rejects.toThrow('different content')
  })

  it('refuses ambiguous creation identities, incomplete definitions, and output outside the Space', async () => {
    const { registry, space, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Review', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const foreignSpace = await registry.createSpace('Other Space')
    const output = await registry.createPage({ spaceId: foreignSpace.id, title: 'Foreign output', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Retained output' })
    const content = { spaceId: space.id, title: 'Proposed record', kind: 'content' as const,
      bodyKind: 'prose' as const, mediaType: 'text/plain', text: 'Proposed content' }
    const task = { ...content, kind: 'task' as const, actorId: 'owner', assigneeAgentId: agent.id }
    const agreement = { requestId: 'assignment', objective: 'Compare results', acceptanceCriteria: 'Retain both sources' }
    const before = registry.snapshot(space.id)

    await expect(registry.createPage({ ...content, requestId: 'retry-without-actor' }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'page creation retry requires an actor and request id' })
    await expect(registry.createPage({ ...task, requestId: 'different-id', taskAgreement: agreement }))
      .rejects.toMatchObject({ code: 'page/revision-conflict', message: 'a page creation has one request identity and one page kind' })
    await expect(registry.createPage({ ...task, taskAgreement: { ...agreement, requestId: 'blank-objective', objective: '  ' } }))
      .rejects.toMatchObject({ code: 'page/forbidden',
        message: 'initial task agreement requires an actor, request id, and a valid assignee selection' })
    await expect(registry.createPage({ ...task, taskAgreement: {
      ...agreement, requestId: 'foreign-output', outputPageId: output.page.id,
    } })).rejects.toMatchObject({ code: 'page/forbidden', message: 'task output must belong to the same space' })
    await expect(registry.createPage({ ...content, kind: 'organization', actorId: 'owner', databaseDefinition: {
      requestId: 'unnamed-view', viewName: ' ', properties: [{ name: 'Stage', type: 'status' }],
    } })).rejects.toMatchObject({ code: 'page/forbidden',
      message: 'database creation requires an organization page, actor, and named view' })
    await expect(registry.createPage({ ...content, bodyKind: 'file', blobId: 'missing-file' }))
      .rejects.toMatchObject({ code: 'page/not-found', message: 'page file bytes are unavailable' })

    const restored = await reopen()
    expect(restored.snapshot(space.id)).toMatchObject({
      pages: before.pages, revisions: before.revisions, taskMeta: [], databases: [], views: [],
    })
    expect(restored.getPage(output.page.id)?.headRevisionId).toBe(output.revision.id)
    const created = await restored.createPage({ ...task, taskAgreement: agreement })
    expect(created.page).toMatchObject({ kind: 'task', status: 'draft', assigneeAgentId: agent.id })
    expect(restored.snapshot(space.id).taskMeta).toEqual([
      expect.objectContaining({ pageId: created.page.id, objective: agreement.objective, outputPageId: null }),
    ])
  })

  it('publishes assigned tasks only after their agreement and recovers a failed publication without duplicates', async () => {
    const { registry, space, directory, reopen } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const input = { spaceId: space.id, actorId: 'owner', title: 'Compare measurements', kind: 'task' as const,
      bodyKind: 'prose' as const, mediaType: 'text/plain', text: 'Compare the measurements', assigneeAgentId: agent.id,
      taskAgreement: { requestId: 'assignment-request', objective: 'Compare the measurements', acceptanceCriteria: 'Cite each input' } }
    const database = new DatabaseSync(join(directory, 'space.db'))
    cleanups.push(async () => { database.close() })
    database.exec(`CREATE TRIGGER reject_task_publication BEFORE INSERT ON u_space_pages
      WHEN json_extract(NEW.value, '$.kind') = 'task' BEGIN SELECT RAISE(ABORT, 'task publication unavailable'); END`)
    await expect(registry.createPage(input)).rejects.toThrow('task publication unavailable')
    expect(registry.snapshot(space.id).pages.filter(page => page.kind === 'task')).toHaveLength(0)
    expect(registry.snapshot(space.id).taskMeta).toHaveLength(0)
    const preparation = database.prepare("SELECT key FROM u_space_page_meta WHERE json_extract(value, '$.creationRequest.requestId') = ?")
      .get('assignment-request')
    expect(preparation?.key).toBeTypeOf('string')
    database.exec('DROP TRIGGER reject_task_publication')
    const restored = await reopen()
    const [first, retry] = await Promise.all([restored.createPage(input), restored.createPage(input)])
    expect(first.page.id).toBe(preparation?.key)
    expect(retry.page.id).toBe(first.page.id)
    expect(retry.revision.id).toBe(first.revision.id)
    const snapshot = restored.snapshot(space.id)
    expect(snapshot.pages.filter(page => page.kind === 'task')).toHaveLength(1)
    expect(snapshot.revisions.filter(revision => revision.pageId === first.page.id)).toHaveLength(1)
    expect(first.page.assigneeAgentId).toBe(agent.id)
    expect(snapshot.notices.filter(notice => notice.pageId === first.page.id && notice.kind === 'assignment')).toHaveLength(1)
    expect(snapshot.taskMeta).toEqual([expect.objectContaining({ pageId: first.page.id, revision: 1,
      objective: 'Compare the measurements', acceptanceCriteria: 'Cite each input', ownerPrincipalId: 'owner' })])
    await expect(restored.createPage({ ...input, title: 'Different task' })).rejects.toThrow('different content')
    expect(restored.snapshot(space.id).pages.filter(page => page.kind === 'task')).toHaveLength(1)
  })

  it('reuses a committed assignment after a receipt write fails and rejects unauthorized or inactive assignees', async () => {
    const { registry, space, directory } = await boot()
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const input = { spaceId: space.id, actorId: 'owner', title: 'Review', kind: 'task' as const,
      bodyKind: 'prose' as const, mediaType: 'text/plain', assigneeAgentId: agent.id,
      taskAgreement: { requestId: 'receipt-retry', objective: 'Review the inputs', acceptanceCriteria: 'Cite inputs' } }
    const database = new DatabaseSync(join(directory, 'space.db'))
    cleanups.push(async () => { database.close() })
    database.exec(`CREATE TRIGGER reject_creation_receipt BEFORE INSERT ON u_space_receipts
      WHEN json_extract(NEW.value, '$.operation') = 'create-page' BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`)
    await expect(registry.createPage(input)).rejects.toThrow('receipt unavailable')
    database.exec('DROP TRIGGER reject_creation_receipt')
    const committed = registry.snapshot(space.id).pages.find(page => page.kind === 'task')!
    expect(registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === committed.id)?.objective).toBe('Review the inputs')
    const retry = await registry.createPage(input)
    expect(retry.page.id).toBe(committed.id)
    expect(registry.snapshot(space.id).receipts).toContainEqual(expect.objectContaining({ operation: 'create-page', status: 'succeeded' }))
    await registry.setMember(space.id, 'guest', 'guest')
    await expect(registry.createPage({ ...input, actorId: 'guest' })).rejects.toThrow('does not allow page creation')
    await registry.setAgentStatus(agent.id, 'paused')
    await expect(registry.createPage({ ...input, taskAgreement: { ...input.taskAgreement, requestId: 'paused-agent' } }))
      .rejects.toThrow('cannot own a task')
    expect(registry.snapshot(space.id).pages.filter(page => page.kind === 'task')).toHaveLength(1)
  })

  it('dispatches an inherited button from its parent database only on an eligible row', async () => {
    const { registry, space, reopen } = await boot()
    const { page: database } = await registry.createPage({ spaceId: space.id, title: 'Measurements',
      kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
    const { database: schema } = await registry.defineDatabase(database.id, [
      { name: 'Review', type: 'button' }, { name: 'Count', type: 'number' },
    ], 'owner')
    const [button, count] = schema.properties
    if (button === undefined || count === undefined) throw new Error('Expected both database columns')
    const content = { spaceId: space.id, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const row = await registry.createPage({ ...content, title: 'Measured values', parentId: database.id })
    const unrelated = await registry.createPage({ ...content, title: 'Unrelated values' })
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })

    await expect(registry.executePropertyButton(row.page.id, button.id, 'owner')).rejects.toThrow('no authorized operation')
    await registry.addTrigger(space.id, database.id, button.id, agent.id)
    await expect(registry.executePropertyButton(row.page.id, count.id, 'owner')).rejects.toThrow('property is not a button')
    await expect(registry.executePropertyButton(unrelated.page.id, button.id, 'owner')).rejects.toThrow('property is not a button')
    await registry.executePropertyButton(row.page.id, button.id, 'owner')
    await registry.trashPage(row.page.id)
    await expect(registry.executePropertyButton(row.page.id, button.id, 'owner')).rejects.toMatchObject({ code: 'page/forbidden' })

    const restored = await reopen()
    expect(restored.listComments(unrelated.page.id)).toEqual([])
    expect(restored.listComments(row.page.id)).toMatchObject([{ revisionId: row.revision.id, anchor: button.id, anchorUnit: 'cell',
      mentionAgentId: agent.id, body: '@Reviewer Execute button "Review" on row "Measured values".' }])
    expect(restored.listReceipts(space.id).filter(receipt => receipt.operation === 'property-button')).toMatchObject([
      { status: 'succeeded', items: [{ targetId: row.page.id, result: 'written' }] },
    ])
  })

  it('persists page-local button authorization and rechecks it for each activation', async () => {
    const { registry, space, reopen } = await boot()
    const page = await registry.createPage({ spaceId: space.id, title: 'Research note', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const property = await saveProperty(registry, { pageId: page.page.id, scope: 'page', name: 'Review', type: 'button', actorId: 'owner', expectedRevision: 0 })
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: 'Review notes', instructions: 'Read the note.', modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    await expect(registry.executePropertyButton(page.page.id, property.propertyId, 'owner')).rejects.toThrow('no authorized operation')
    await registry.setMember(space.id, 'editor', 'admin')
    const [first, duplicate] = await Promise.all([
      registry.addTrigger(space.id, page.page.id, property.propertyId, agent.id, 'editor'),
      registry.addTrigger(space.id, page.page.id, property.propertyId, agent.id, 'editor'),
    ])
    expect(duplicate).toBe(first)
    await registry.executePropertyButton(page.page.id, property.propertyId, 'owner')
    await registry.executePropertyButton(page.page.id, property.propertyId, 'owner')
    expect(registry.snapshot(space.id).comments.filter(comment => comment.pageId === page.page.id)).toHaveLength(2)
    await registry.removeMember(space.id, 'owner', 'editor')
    await expect(registry.executePropertyButton(page.page.id, property.propertyId, 'owner')).rejects.toThrow('failed to dispatch')
    expect(registry.snapshot(space.id).comments.filter(comment => comment.pageId === page.page.id)).toHaveLength(2)
    const restored = await reopen()
    expect(restored.snapshot(space.id).triggers).toEqual([expect.objectContaining({ id: first, databasePageId: page.page.id, authorizedBy: 'editor' })])
    expect(restored.snapshot(space.id).receipts).toContainEqual(expect.objectContaining({ operation: 'property-button', status: 'partial' }))
  })

  it.each(['peer', 'membership'] as const)('rechecks %s authorization after property confirmation', async (revocation) => {
    const { ctx, registry, space, reopen } = await boot()
    const owner = await registry.inviteMember(space.id, null, 'Owner', 'owner', 'secret')
    const member = await registry.inviteMember(space.id, owner.principalId, 'Editor', 'member', 'secret')
    const page = await registry.createPage({ spaceId: space.id, actorId: member.principalId, title: 'Scheduled task',
      kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    const field = await saveProperty(registry, { pageId: page.page.id, scope: 'page', name: 'Start', type: 'date',
      actorId: member.principalId, expectedRevision: 0 })
    await registry.updateSettings(space.id, space.settings.revision, { confirm: { ...space.settings.confirm, edit: 'confirm' } })
    const start = '2026-11-14T10:00:00.000Z'
    let activePeer = true
    const peerDenied = new Error('The authenticated peer was revoked')
    const authorize = () => {
      if (!activePeer) throw peerDenied
    }
    const preview = await registry[setAuthorizedSpaceProperty](page.page.id, field.propertyId, start, member.principalId,
      null, null, authorize)
    expect(preview).toMatchObject({ stored: false, previewId: expect.any(String) as string })
    let removal: ReturnType<SpaceRegistry['removeMember']> | undefined
    const stop = ctx.on('domain/changed', (change) => {
      if (change.domain !== 'space' || change.table !== 'previews' || change.key !== preview.previewId
        || change.operation !== 'put') return
      if (revocation === 'peer') activePeer = false
      else removal = registry.removeMember(space.id, owner.principalId, member.principalId)
    })
    try {
      const placement = registry[setAuthorizedSpaceProperty](page.page.id, field.propertyId, start, member.principalId,
        null, preview.previewId, authorize)
      if (revocation === 'peer') await expect(placement).rejects.toBe(peerDenied)
      else await expect(placement).rejects.toMatchObject({ code: 'page/forbidden' })
    } finally {
      stop()
      await removal
    }
    const restored = await reopen()
    expect(restored.snapshot(space.id).propertyValues).toEqual([])
    const ownerPreview = await restored[setAuthorizedSpaceProperty](page.page.id, field.propertyId, start, owner.principalId,
      null, null, () => {})
    await expect(restored[setAuthorizedSpaceProperty](page.page.id, field.propertyId, start, owner.principalId,
      null, ownerPreview.previewId, () => {})).resolves.toEqual({ stored: true, previewId: null })
    expect(restored.snapshot(space.id).propertyValues).toMatchObject([{ pageId: page.page.id, propertyId: field.propertyId, text: start }])
  })

  it.each(['sqlite', 'json'] as const)('finishes an admitted %s property write while later peer revocation denies new writes', async (backendKind) => {
    const { registry, space, backend, reopen } = await boot(backendKind)
    const page = await registry.createPage({ spaceId: space.id, title: 'Scheduled task',
      kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    const field = await saveProperty(registry, { pageId: page.page.id, scope: 'page', name: 'Start', type: 'date',
      actorId: 'owner', expectedRevision: 0 })
    const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
    const open = backend.kv.open.bind(backend.kv)
    const holdPublication = vi.spyOn(backend.kv, 'open').mockImplementationOnce(async (descriptor) => {
      const unit = await open(descriptor)
      const batch = unit.batch?.bind(unit)
      if (batch === undefined) throw new Error('The Space provider must support transactions')
      vi.spyOn(unit, 'batch').mockImplementation(async (mutations) => {
        if (mutations.some(mutation => mutation.operation === 'put' && mutation.table === 'property_values')) {
          entered.resolve(undefined)
          await release.promise
        }
        await batch(mutations)
      })
      return unit
    })
    let activePeer = true
    const peerDenied = new Error('The authenticated peer was revoked')
    const authorize = () => {
      if (!activePeer) throw peerDenied
    }
    const restored = await reopen()
    const first = '2026-11-14T10:00:00.000Z'
    const pending = restored[setAuthorizedSpaceProperty](page.page.id, field.propertyId, first, 'owner', null, null, authorize)
    try {
      await Promise.race([entered.promise, pending.then(() => {
        throw new Error('Placement did not reach the held provider commit')
      })])
      expect(restored.snapshot(space.id).propertyValues).toEqual([])
      activePeer = false
    } finally {
      release.resolve(undefined)
      await pending
      holdPublication.mockRestore()
    }
    await expect(pending).resolves.toEqual({ stored: true, previewId: null })
    await expect(restored[setAuthorizedSpaceProperty](page.page.id, field.propertyId,
      '2026-11-14T12:00:00.000Z', 'owner', first, null, authorize)).rejects.toBe(peerDenied)
    expect(restored.snapshot(space.id).propertyValues).toMatchObject([{ pageId: page.page.id, propertyId: field.propertyId, text: first }])
  })

  it('confirms property changes once and rejects changed payloads, stale previews, and revoked authors', async () => {
    const { registry, space } = await boot()
    const page = await registry.createPage({ spaceId: space.id, title: 'Reviewed metadata', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const field = await saveProperty(registry, { pageId: page.page.id, scope: 'page', name: 'Status', type: 'text',
      actorId: 'owner', expectedRevision: 0 })
    await registry.setProperty(page.page.id, field.propertyId, 'Draft', 'owner', null)
    await registry.setMember(space.id, 'editor', 'admin')
    await registry.updateSettings(space.id, space.settings.revision, { confirm: { ...space.settings.confirm, edit: 'confirm' } })
    const request = { pageId: page.page.id, scope: 'page' as const, name: 'Priority', type: 'number' as const,
      actorId: 'editor', expectedRevision: field.revision }
    const preview = await registry.savePropertyDefinition(request)
    expect(preview.previewId).not.toBeNull()
    expect(registry.snapshot(space.id).pageMeta.find(meta => meta.pageId === page.page.id)?.properties).toHaveLength(1)
    await expect(registry.savePropertyDefinition({ ...request, name: 'Unreviewed', previewId: preview.previewId }))
      .rejects.toMatchObject({ code: 'confirm/required' })
    const approved = await registry.savePropertyDefinition({ ...request, previewId: preview.previewId })
    if (approved.previewId !== null) throw new Error('reviewed definition did not commit')
    await expect(registry.savePropertyDefinition({ ...request, previewId: preview.previewId })).rejects.toMatchObject({ code: 'page/revision-conflict' })
    const valuePreview = await registry.setProperty(page.page.id, field.propertyId, 'Ready', 'editor', 'Draft')
    expect(valuePreview).toMatchObject({ stored: false })
    expect(registry.snapshot(space.id).propertyValues.find(value => value.propertyId === field.propertyId)?.text).toBe('Draft')
    const confirmations = await Promise.allSettled([
      registry.setProperty(page.page.id, field.propertyId, 'Ready', 'editor', 'Draft', valuePreview.previewId),
      registry.setProperty(page.page.id, field.propertyId, 'Ready', 'editor', 'Draft', valuePreview.previewId),
    ])
    expect(confirmations.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(confirmations.filter(result => result.status === 'rejected')).toHaveLength(1)
    const removal = { pageId: page.page.id, scope: 'page' as const, propertyId: approved.propertyId,
      actorId: 'editor', expectedRevision: approved.revision }
    const stale = await registry.removePropertyDefinition(removal)
    expect(registry.snapshot(space.id).pageMeta.find(meta => meta.pageId === page.page.id)?.properties).toHaveLength(2)
    await registry.appendRevision(page.page.id, page.revision.id, { text: 'Changed body' })
    await expect(registry.removePropertyDefinition({ ...removal, previewId: stale.previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    const revoked = await registry.removePropertyDefinition(removal)
    await registry.removeMember(space.id, 'owner', 'editor')
    await expect(registry.removePropertyDefinition({ ...removal, previewId: revoked.previewId })).rejects.toMatchObject({ code: 'page/forbidden' })
    const ownerRequest = { ...removal, actorId: 'owner' }
    await expect(registry.removePropertyDefinition({ ...ownerRequest, previewId: revoked.previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    const removalPreview = await registry.removePropertyDefinition(ownerRequest)
    const removed = await registry.removePropertyDefinition({ ...ownerRequest, previewId: removalPreview.previewId })
    expect(removed.previewId).toBeNull()
    expect(registry.snapshot(space.id).pageMeta.find(meta => meta.pageId === page.page.id)?.properties
      .map(property => property.id)).toEqual([field.propertyId])
    const database = await registry.createPage({ spaceId: space.id, title: 'Database', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.defineDatabase(database.page.id, [{ name: 'Title', type: 'text' }], 'owner')
    const columnPreview = await registry.addProperty(database.page.id, 'Extra', 'text', 'owner', 0)
    expect(columnPreview.database).toBeNull()
    const column = await registry.addProperty(database.page.id, 'Extra', 'text', 'owner', 0, columnPreview.previewId)
    expect(column.database?.properties).toHaveLength(2)
    const row = await registry.submitForm(database.page.id, 'New row', [{ propertyId: column.database!.properties[0]!.id, text: 'Initial' }], 'owner')
    expect(registry.snapshot(space.id).propertyValues.find(value => value.pageId === row.id)?.text).toBe('Initial')
  })

  it('persists page-owned definitions and values without changing page kind or body', async () => {
    const { registry, space, reopen } = await boot()
    const note = await registry.createPage({ spaceId: space.id, title: 'Research note', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Original body' })
    expect(registry.snapshot(space.id).pageMeta.find(meta => meta.pageId === note.page.id)).toMatchObject({
      properties: [], propertyRevision: 0,
    })
    const field = await saveProperty(registry, { pageId: note.page.id, scope: 'page', name: 'Budget', type: 'text',
      actorId: 'owner', expectedRevision: 0 })
    await registry.setProperty(note.page.id, field.propertyId, '12.5', 'owner', null)
    const second = await saveProperty(registry, { pageId: note.page.id, scope: 'page', name: 'Owner', type: 'text',
      actorId: 'owner', expectedRevision: field.revision })
    const renamed = await saveProperty(registry, { pageId: note.page.id, scope: 'page', propertyId: field.propertyId,
      name: 'Amount', type: 'number', actorId: 'owner', expectedRevision: second.revision })
    await registry.setPageMeta(note.page.id, true, 'owner')
    await registry.setAudience(note.page.id, 'private', 'owner')
    const reopened = await reopen()
    const snapshot = reopened.snapshot(space.id)
    expect(snapshot.databases).toEqual([])
    expect(snapshot.pages.find(page => page.id === note.page.id)).toMatchObject({ kind: 'content', bodyKind: 'prose', headRevisionId: note.revision.id })
    expect(snapshot.pageMeta.find(meta => meta.pageId === note.page.id)).toMatchObject({ verified: true, audience: 'private',
      propertyRevision: renamed.revision, properties: [
        { id: field.propertyId, name: 'Amount', type: 'number' }, { id: second.propertyId, name: 'Owner', type: 'text' },
      ] })
    expect(snapshot.propertyValues).toContainEqual(expect.objectContaining({ propertyId: field.propertyId, text: '12.5' }))
    const copy = await reopened.duplicatePage(note.page.id)
    const copiedField = reopened.snapshot(space.id).pageMeta.find(meta => meta.pageId === copy.page.id)!.properties[0]!
    expect(copiedField).toMatchObject({ name: 'Amount', type: 'number' })
    expect(copiedField.id).not.toBe(field.propertyId)
    expect(reopened.snapshot(space.id).propertyValues.find(value => value.pageId === copy.page.id)?.text).toBe('12.5')
    await reopened.removePropertyDefinition({ pageId: note.page.id, scope: 'page', propertyId: field.propertyId,
      actorId: 'owner', expectedRevision: renamed.revision })
    expect(reopened.snapshot(space.id).propertyValues.filter(value => value.pageId === note.page.id)).toEqual([])
    expect(reopened.snapshot(space.id).propertyValues.find(value => value.pageId === copy.page.id)?.text).toBe('12.5')
    expect(reopened.snapshot(space.id).pageMeta.find(meta => meta.pageId === note.page.id)?.properties
      .map(property => property.id)).toEqual([second.propertyId])
  })

  it('keeps inherited row properties and remaps copied database views only after authorization', async () => {
    const { registry, space, reopen } = await boot()
    const database = await registry.createPage({ spaceId: space.id, title: 'Results', kind: 'organization',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const { database: schema, view } = await registry.defineDatabase(database.page.id, [
      { name: 'Stage', type: 'status' }, { name: 'Count', type: 'number' },
    ], 'owner')
    const [stage, count] = schema.properties
    if (stage === undefined || count === undefined) throw new Error('Expected both database columns')
    const row = await registry.createPage({ spaceId: space.id, parentId: database.page.id, title: 'Measured values',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'First measurement' })
    const own = await saveProperty(registry, { pageId: row.page.id, scope: 'page', name: 'Source',
      type: 'text', actorId: 'owner', expectedRevision: 0 })
    await registry.setProperty(row.page.id, stage.id, 'Ready', 'owner', null)
    await registry.setProperty(row.page.id, own.propertyId, 'Lab record', 'owner', null)
    const structured = await registry.saveView({ ...view, kind: 'board', name: 'Ready measurements',
      config: { columnBy: stage.id, wipLimits: {}, filter: [] },
      filterPropertyId: stage.id, filterEquals: 'Ready', sortPropertyId: count.id, groupPropertyId: stage.id })
    const chart = await registry.saveView({ ...view, kind: 'chart', name: 'Counts', chartPropertyId: count.id })
    const unrelated = await registry.createPage({ spaceId: space.id, title: 'Unrelated', kind: 'organization',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const otherView = await registry.defineDatabase(unrelated.page.id, [{ name: 'Code', type: 'text' }], 'owner')
    await registry.saveView({ ...otherView.view, name: 'Unrelated view' }, otherView.view.id)

    const copiedRow = await registry.duplicatePage(row.page.id)
    const copiedOwn = registry.snapshot(space.id).pageMeta.find(meta => meta.pageId === copiedRow.page.id)?.properties[0]
    expect(copiedOwn).toMatchObject({ name: 'Source', type: 'text' })
    expect(copiedOwn?.id).not.toBe(own.propertyId)
    expect(copiedRow.page.parentId).toBe(database.page.id)
    expect(registry.snapshot(space.id).propertyValues.filter(value => value.pageId === copiedRow.page.id))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ propertyId: stage.id, text: 'Ready' }),
        expect.objectContaining({ propertyId: copiedOwn?.id, text: 'Lab record' }),
      ]))

    const destination = await registry.createSpace('Archive')
    const reader = await registry.inviteMember(space.id, null, 'Reader', 'member', 'fixture-reader')
    await registry.setMember(destination.id, reader.principalId, 'member')
    await registry.setAudience(database.page.id, 'private', 'owner')
    const copy = { pageId: database.page.id, targetSpaceId: destination.id, parentId: null, previewId: null }
    await expect(registry.crossSpaceCopy({ ...copy, actorId: reader.principalId })).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.snapshot(destination.id)).toMatchObject({ pages: [], databases: [], views: [] })
    const request = { ...copy, actorId: 'owner' }
    const preview = await registry.crossSpaceCopy(request)
    expect(preview).toMatchObject({ previewId: expect.any(String) as string, page: null })
    const accepted = await registry.crossSpaceCopy({ ...request, previewId: preview.previewId })
    const restored = await reopen()
    const target = restored.snapshot(destination.id)
    expect(target.pages).toEqual([expect.objectContaining({ id: accepted.page?.id, organizationRole: 'database' })])
    const [copiedSchema] = target.databases
    const [newStage, newCount] = copiedSchema?.properties ?? []
    expect(newStage).toMatchObject({ name: 'Stage', type: 'status' })
    expect(newCount).toMatchObject({ name: 'Count', type: 'number' })
    expect(newStage?.id).not.toBe(stage.id)
    expect(newCount?.id).not.toBe(count.id)
    expect(target.views.map(item => item.name).sort()).toEqual([view.name, structured.name, chart.name].sort())
    expect(target.views.find(item => item.name === structured.name)).toMatchObject({
      databasePageId: accepted.page?.id, filterPropertyId: newStage?.id, filterEquals: 'Ready',
      sortPropertyId: newCount?.id, groupPropertyId: newStage?.id, config: { columnBy: newStage?.id },
    })
    expect(target.views.find(item => item.name === chart.name)).toMatchObject({ chartPropertyId: newCount?.id })
    expect(restored.snapshot(space.id).views.find(item => item.id === structured.id)).toEqual(structured)
  })

  it('keeps task and agent own properties distinct from inherited database columns', async () => {
    const { registry, space } = await boot()
    const database = await registry.createPage({ spaceId: space.id, title: 'Tasks', kind: 'organization',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const defined = await registry.defineDatabase(database.page.id, [{ name: 'Stage', type: 'status' }], 'owner')
    const inherited = defined.database.properties[0]!
    const task = await registry.createPage({ spaceId: space.id, parentId: database.page.id, title: 'Collect results', kind: 'task',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const own = await saveProperty(registry, { pageId: task.page.id, scope: 'page', name: 'Estimate', type: 'number', actorId: 'owner', expectedRevision: 0 })
    await registry.setProperty(task.page.id, own.propertyId, '3', 'owner', null)
    await registry.setProperty(task.page.id, inherited.id, 'Ready', 'owner', null)
    const destination = await registry.createSpace('Archive')
    const copyRequest = { pageId: task.page.id, targetSpaceId: destination.id, parentId: null, actorId: 'owner', previewId: null }
    const preview = await registry.crossSpaceCopy(copyRequest)
    const copied = await registry.crossSpaceCopy({ ...copyRequest, previewId: preview.previewId })
    expect(copied.page).not.toBeNull()
    const copiedSnapshot = registry.snapshot(destination.id)
    expect(copiedSnapshot.databases).toEqual([])
    expect(copiedSnapshot.pageMeta.find(meta => meta.pageId === copied.page!.id)?.properties.map(property => property.name))
      .toEqual(['Estimate', 'Stage', 'Estimate', 'Start'])
    expect(copiedSnapshot.propertyValues.map(value => value.text)).toEqual(['3', 'Ready'])
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const agentField = await saveProperty(registry, { pageId: agent.pageId, scope: 'page', name: 'Focus', type: 'text', actorId: 'owner', expectedRevision: 0 })
    await registry.setProperty(agent.pageId, agentField.propertyId, 'Statistics', 'owner', null)
    const databaseField = await saveProperty(registry, { pageId: database.page.id, scope: 'page', name: 'Topic', type: 'text', actorId: 'owner', expectedRevision: 0 })
    await registry.setProperty(database.page.id, databaseField.propertyId, 'Research', 'owner', null)
    await registry.saveView({ ...defined.view, filterPropertyId: inherited.id, filterEquals: 'Ready', sortPropertyId: inherited.id,
      groupPropertyId: inherited.id }, defined.view.id)
    await registry.addTrigger(space.id, database.page.id, inherited.id, agent.id, 'owner')
    await registry.removePropertyDefinition({ pageId: database.page.id, scope: 'database', propertyId: inherited.id, actorId: 'owner', expectedRevision: 1 })
    const snapshot = registry.snapshot(space.id)
    expect(snapshot.propertyValues.map(value => value.propertyId)).toEqual(expect.arrayContaining([
      own.propertyId, agentField.propertyId, databaseField.propertyId,
    ]))
    expect(snapshot.propertyValues.some(value => value.propertyId === inherited.id)).toBe(false)
    expect(snapshot.triggers).toEqual([])
    expect(snapshot.views.find(view => view.id === defined.view.id)).toMatchObject({ filterPropertyId: null, filterEquals: null,
      sortPropertyId: null, groupPropertyId: null })
    expect(registry.getPage(task.page.id)?.kind).toBe('task')
    expect(registry.getPage(agent.pageId)?.kind).toBe('agent')
    await expect(registry.setProperty(agent.pageId, own.propertyId, 'wrong page', 'owner', null)).rejects.toMatchObject({ code: 'page/not-found' })
  })

  it('removes only the confirmed database column and its dependent values, triggers, and view fields', async () => {
    const { registry, space, reopen } = await boot()
    const prose = { spaceId: space.id, bodyKind: 'prose', mediaType: 'text/plain' } as const
    const database = await registry.createPage({ ...prose, title: 'Measurements', kind: 'organization' })
    const initial = await registry.defineDatabase(database.page.id, [{ name: 'Old total', type: 'number' }], 'owner')
    const [removed] = initial.database.properties
    if (removed === undefined) throw new Error('The first column is required')
    const keep = await saveProperty(registry, { pageId: database.page.id, scope: 'database', name: 'Latest total',
      type: 'number', actorId: 'owner', expectedRevision: initial.database.revision })
    const first = await registry.createPage({ ...prose, parentId: database.page.id, title: 'First result', kind: 'content' })
    const second = await registry.createPage({ ...prose, parentId: database.page.id, title: 'Second result', kind: 'content' })
    await registry.setProperty(first.page.id, removed.id, '4', 'owner', null)
    await registry.setProperty(second.page.id, removed.id, '8', 'owner', null)
    await registry.setProperty(first.page.id, keep.propertyId, '12', 'owner', null)

    const member = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    const removedTrigger = await registry.addTrigger(space.id, database.page.id, removed.id, member.id)
    const keptTrigger = await registry.addTrigger(space.id, database.page.id, keep.propertyId, member.id)
    const board = await registry.saveView({ ...initial.view, kind: 'board', name: 'Old totals',
      filterPropertyId: removed.id, filterEquals: '4', sortPropertyId: removed.id, groupPropertyId: keep.propertyId })
    const chart = await registry.saveView({ ...initial.view, kind: 'chart', name: 'Old chart', chartPropertyId: removed.id })
    const keepView = await registry.saveView({ ...initial.view, kind: 'board', name: 'Latest totals',
      filterPropertyId: keep.propertyId, filterEquals: '12', sortPropertyId: keep.propertyId, groupPropertyId: keep.propertyId })
    const other = await registry.createPage({ ...prose, title: 'Forecast', kind: 'organization' })
    const otherDatabase = await registry.defineDatabase(other.page.id, [{ name: 'Old total', type: 'number' }], 'owner')
    await registry.updateSettings(space.id, space.settings.revision, { confirm: { ...space.settings.confirm, edit: 'confirm' } })
    const request = { pageId: database.page.id, scope: 'database' as const, propertyId: removed.id,
      actorId: 'owner', expectedRevision: keep.revision }
    await expect(registry.removePropertyDefinition({ ...request, expectedRevision: initial.database.revision }))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
    const preview = await registry.removePropertyDefinition(request)
    expect(preview).toMatchObject({ previewId: expect.any(String) as string, revision: null })
    const before = registry.snapshot(space.id)
    expect(before.propertyValues.filter(value => value.propertyId === removed.id)).toHaveLength(2)
    expect(before.triggers.map(trigger => trigger.id)).toEqual(expect.arrayContaining([removedTrigger, keptTrigger]))
    expect(before.views.find(view => view.id === board.id)).toEqual(board)
    expect(before.views.find(view => view.id === chart.id)).toEqual(chart)
    expect(await registry.removePropertyDefinition({ ...request, previewId: preview.previewId }))
      .toEqual({ revision: keep.revision + 1, previewId: null })
    await expect(registry.removePropertyDefinition({ ...request, expectedRevision: keep.revision + 1 }))
      .rejects.toMatchObject({ code: 'page/not-found' })

    const restored = await reopen()
    const after = restored.snapshot(space.id)
    expect(after.databases.find(schema => schema.pageId === database.page.id))
      .toMatchObject({ revision: keep.revision + 1, properties: [{ id: keep.propertyId }] })
    expect(after.propertyValues).toMatchObject([{ pageId: first.page.id, propertyId: keep.propertyId, text: '12' }])
    expect(after.triggers.map(trigger => trigger.id)).toEqual([keptTrigger])
    expect(after.views.find(view => view.id === board.id))
      .toEqual({ ...board, filterPropertyId: null, filterEquals: null, sortPropertyId: null })
    expect(after.views.find(view => view.id === chart.id)).toEqual({ ...chart, chartPropertyId: null })
    expect(after.views.find(view => view.id === keepView.id)).toEqual(keepView)
    expect(after.views.find(view => view.id === otherDatabase.view.id)).toEqual(otherDatabase.view)
  })

  it('edits file and external page metadata without replacing their bodies', async () => {
    const { registry, space } = await boot()
    const file = await registry.upload({ spaceId: space.id, parentId: null, mediaType: 'text/plain', fileName: 'notes.txt',
      data: Buffer.from('File bytes').toString('base64'), authorId: 'owner' })
    const external = await registry.createPage({ spaceId: space.id, title: 'External document', kind: 'content', bodyKind: 'external',
      mediaType: 'text/plain', text: 'Fetched text', externalUri: 'https://example.com/document' })
    const fileField = await saveProperty(registry, { pageId: file.page.id, scope: 'page', name: 'Category', type: 'text',
      actorId: 'owner', expectedRevision: 0 })
    const externalField = await saveProperty(registry, { pageId: external.page.id, scope: 'page', name: 'Source', type: 'url',
      actorId: 'owner', expectedRevision: 0 })
    await registry.setProperty(file.page.id, fileField.propertyId, 'Notes', 'owner', null)
    await registry.setProperty(external.page.id, externalField.propertyId, 'https://example.com', 'owner', null)
    expect(registry.getPage(file.page.id)).toMatchObject({ bodyKind: 'file', headRevisionId: file.revision.id })
    expect(registry.getPage(external.page.id)).toMatchObject({ bodyKind: 'external', headRevisionId: external.revision.id })
    await registry.updatePage(file.page.id, { locked: true })
    await expect(registry.setProperty(file.page.id, fileField.propertyId, 'Changed', 'owner', 'Notes'))
      .rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.snapshot(space.id).propertyValues.find(value => value.pageId === file.page.id)?.text).toBe('Notes')
  })

  it('rejects stale property definitions, stale values, and revoked editors without overwriting stored data', async () => {
    const { registry, space } = await boot()
    const created = await registry.createPage({ spaceId: space.id, title: 'Concurrent edits', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.setMember(space.id, 'editor', 'admin')
    const request = { pageId: created.page.id, scope: 'page' as const, name: 'Note', type: 'text' as const,
      actorId: 'editor', expectedRevision: 0 }
    const definitions = await Promise.allSettled([saveProperty(registry, request), saveProperty(registry, { ...request, name: 'Other' })])
    expect(definitions.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(definitions.filter(result => result.status === 'rejected')).toHaveLength(1)
    const property = registry.snapshot(space.id).pageMeta.find(meta => meta.pageId === created.page.id)!.properties[0]!
    const values = await Promise.allSettled([
      registry.setProperty(created.page.id, property.id, 'first', 'editor', null),
      registry.setProperty(created.page.id, property.id, 'second', 'editor', null),
    ])
    expect(values.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(values.filter(result => result.status === 'rejected')).toHaveLength(1)
    expect(registry.snapshot(space.id).propertyValues[0]?.text).toBe('first')
    await registry.removeMember(space.id, 'owner', 'editor')
    await expect(registry.setProperty(created.page.id, property.id, 'revoked', 'editor', 'first')).rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(saveProperty(registry, { ...request, propertyId: property.id, name: 'Renamed', expectedRevision: 1 })).rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(registry.removePropertyDefinition({ pageId: created.page.id, scope: 'page', propertyId: property.id, actorId: 'editor', expectedRevision: 1 })).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.snapshot(space.id).propertyValues[0]?.text).toBe('first')
    expect(registry.listReceipts(space.id).at(-1)).toMatchObject({ operation: 'remove-property-definition', status: 'denied' })
  })

  it('rechecks work-set authorization and serializes revisions for the same conversation', async () => {
    const { registry, space } = await boot()
    const created = await registry.createPage({ spaceId: space.id, title: 'Working document', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.setMember(space.id, 'operator', 'admin')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Editor', duty: 'Edit the document', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    const request = { spaceId: space.id, authorizedBy: 'operator', aiMemberId: agent.id, runId: null,
      readablePageIds: [created.page.id], writablePageIds: [created.page.id], searchRootIds: [created.page.id],
      includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null }
    const revisions = await Promise.all([registry.bindWorkSet(request), registry.bindWorkSet(request)])
    expect(revisions.map(row => row.revision)).toEqual([1, 2])
    expect(registry.latestWorkSet(agent.id)).toMatchObject({ authorizedBy: 'operator', revision: 2 })
    await registry.removeMember(space.id, 'owner', 'operator')
    await expect(registry.bindWorkSet(request)).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.latestWorkSet(agent.id)?.revision).toBe(2)
  })

  it('retains nested list identities and indentation in the stored revision', async () => {
    const { registry, space } = await boot()
    const created = await registry.createPage({ spaceId: space.id, title: 'Outline', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const blocks = [
      { id: 'parent', type: 'list' as const, ordered: false, text: 'Parent' },
      { id: 'child', type: 'list' as const, ordered: false, text: 'Child', indent: 1 },
      { id: 'task', type: 'todo' as const, checked: true, text: 'Nested task', indent: 2 },
    ]
    const revision = await registry.appendRevision(created.page.id, created.revision.id, { text: 'Parent\nChild\nNested task' }, { blocks })
    expect(registry.listRevisions(created.page.id).find(row => row.id === revision.id)?.blocks).toEqual(blocks)
  })

  it('rejects concurrent stale revisions and settings without losing the successful write', async () => {
    const { registry, space } = await boot()
    const { page, revision } = await registry.createPage({ spaceId: space.id, title: 'Draft', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'original' })
    const revisions = await Promise.allSettled([
      registry.appendRevision(page.id, revision.id, { text: 'first' }),
      registry.appendRevision(page.id, revision.id, { text: 'second' }),
    ])
    expect(revisions.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(registry.listRevisions(page.id)).toHaveLength(2)
    expect(registry.readFor(page.id, null, null).text).toBe('first')
    const settings = await Promise.allSettled([
      registry.updateSettings(space.id, space.settings.revision, { memberCanReadInherited: false }),
      registry.updateSettings(space.id, space.settings.revision, { memberCanWriteOwn: false }),
    ])
    expect(settings.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(registry.getSpace(space.id)?.settings.memberCanReadInherited).toBe(false)
    expect(registry.getSpace(space.id)?.settings.memberCanWriteOwn).toBe(space.settings.memberCanWriteOwn)
  })

  it('requires the current Space revision and an active local page to change its home', async () => {
    const { registry, space, reopen } = await boot()
    const other = await registry.createSpace('Other Space')
    const prose = { kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const home = await registry.createPage({ ...prose, spaceId: space.id, title: 'Active home' })
    const discarded = await registry.createPage({ ...prose, spaceId: space.id, title: 'Discarded home' })
    const foreign = await registry.createPage({ ...prose, spaceId: other.id, title: 'Foreign home' })
    await registry.trashPage(discarded.page.id)
    const renamed = await registry.renameSpace(space.id, 'Measurement Space', { expectedRevision: space.revision })
    await expect(registry.renameSpace(space.id, 'Stale title', { expectedRevision: space.revision }))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
    await expect(registry.setArchived(space.id, true, { expectedRevision: space.revision }))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
    await expect(registry.setSpaceHome(space.id, home.page.id, 'owner', { expectedRevision: space.revision }))
      .rejects.toMatchObject({ code: 'page/revision-conflict', message: 'space revision changed; refresh before saving its home' })
    for (const invalid of [discarded, foreign]) {
      await expect(registry.setSpaceHome(space.id, invalid.page.id, 'owner', { expectedRevision: renamed.revision }))
        .rejects.toMatchObject({ code: 'page/forbidden', message: 'the home page must be active in this logical space' })
    }
    expect(registry.getSpace(space.id)).toEqual(renamed)
    const assigned = await registry.setSpaceHome(space.id, home.page.id, 'owner', { expectedRevision: renamed.revision })
    const archived = await registry.setArchived(space.id, true, { expectedRevision: assigned.revision })

    const restored = await reopen()
    expect(restored.getSpace(space.id)).toEqual(archived)
    expect(archived).toMatchObject({ title: renamed.title, homeNodeId: home.page.id, lifecycle: 'archived', revision: space.revision + 3 })
    expect(restored.getPage(home.page.id)).toEqual(home.page)
    expect(restored.listRevisions(home.page.id)).toEqual([home.revision])
  })

  it('keeps page history intact when stale trash and purge requests are refused', async () => {
    const { registry, space, reopen } = await boot()
    const created = await registry.createPage({ spaceId: space.id, title: 'Measurements', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'First measurement' })
    const { id } = created.page
    const last = await registry.appendRevision(id, created.revision.id, { text: 'Current measurement' })
    const page = registry.getPage(id)
    if (page === undefined) throw new Error('The current page must exist')
    await expect(registry.trashPage(id, { expectedStateRevision: pageMutationRevision(created.page) }))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
    await expect(registry.purgePage(id, created.revision.id))
      .rejects.toMatchObject({ name: 'SpaceRevisionConflictError', pageId: id, expected: created.revision.id, actual: last.id })
    expect(() => registry.pageRevisions(id, 'owner', 1, 0)).toThrow('the revision cursor must be a positive integer')

    const restored = await reopen()
    expect(restored.getPage(id)).toEqual(page)
    expect(restored.listRevisions(id)).toEqual([created.revision, last])
    const receipts = restored.listReceipts(space.id).filter(receipt => ['page-trashed', 'purge'].includes(receipt.operation))
    expect(receipts).toHaveLength(2)
    expect(receipts).toEqual(expect.arrayContaining(['page-trashed', 'purge'].map(operation => expect.objectContaining({
      operation, status: 'failed', items: [expect.objectContaining({ targetId: id, errorCode: 'page/revision-conflict' })],
      writtenRevisionIds: [],
    }) as object)))
    await restored.trashPage(id, { expectedStateRevision: pageMutationRevision(page) })
    expect(restored.getPage(id)).toMatchObject({ lifecycle: 'trashed', headRevisionId: last.id })
    await restored.untrashPage(id)
    expect(restored.getPage(id)).toMatchObject({ lifecycle: 'active', headRevisionId: last.id })
    expect(restored.listRevisions(id)).toEqual([created.revision, last])
  })

  it('refuses to adopt a detached mount or write directory bytes through a prose page', async () => {
    const { registry, space, directory, reopen } = await boot()
    const mount = await registry.attachMount(space.id, 'fixture-workspace', null, null, 'host-a')
    const page = await registry.createPage({ spaceId: space.id, title: 'Prose', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Stored prose' })
    const file = join(directory, 'source.txt')
    await writeFile(file, 'Original mounted bytes')
    await registry.detachMount(mount.id)
    const writeMountedFile = vi.fn(async () => {
      await writeFile(file, 'Unconfirmed bytes')
      return { digest: createHash('sha256').update('Unconfirmed bytes').digest('hex'), byteSize: Buffer.byteLength('Unconfirmed bytes') }
    })
    await expect(registry.appendRevision(page.page.id, page.revision.id, { text: 'Unconfirmed prose' }, { writeMountedFile }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'only a mounted page can write directory bytes' })
    await expect(registry.createPage({ spaceId: space.id, title: 'Detached file', kind: 'content',
      bodyKind: 'mount-file', mediaType: 'text/plain', mountRelativePath: 'source.txt', mountId: mount.id }))
      .rejects.toMatchObject({ code: 'page/not-found', message: 'mount is not active in this space' })
    expect(writeMountedFile).not.toHaveBeenCalled()
    const restored = await reopen()
    expect(restored.listPages(space.id)).toEqual([page.page])
    expect(restored.listRevisions(page.page.id)).toEqual([page.revision])
    expect(await readFile(file, 'utf8')).toBe('Original mounted bytes')
  })

  it('binds confirmations to their actor, parameters and head, and consumes them once', async () => {
    const { registry, space } = await boot()
    const { page, revision } = await registry.createPage({ spaceId: space.id, title: 'Decision', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'approved' })
    await registry.setMember(space.id, 'administrator', 'admin')
    const request = { pageId: page.id, actorId: 'owner', granteePrincipalId: 'reader', actions: ['read'] as const, expiresAt: null, previewId: null }
    const previewId = await registry.share(request)
    expect(previewId).not.toBeNull()
    await expect(registry.share({ ...request, actorId: 'administrator', previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    await expect(registry.share({ ...request, actions: ['write'], previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    await registry.appendRevision(page.id, revision.id, { text: 'changed after approval' })
    await expect(registry.share({ ...request, previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    const fresh = await registry.share(request)
    const attempts = await Promise.allSettled([
      registry.share({ ...request, previewId: fresh }),
      registry.share({ ...request, previewId: fresh }),
    ])
    expect(attempts.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
  })

  it('returns only a granted revision and excludes private related records', async () => {
    const { registry, space } = await boot()
    const visible = await registry.createPage({ spaceId: space.id, title: 'Published', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'published text' })
    const hidden = await registry.createPage({ spaceId: space.id, title: 'Private', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: 'secret task' })
    await registry.setMember(space.id, 'guest', 'guest')
    const grant = { pageId: visible.page.id, actorId: 'owner', granteePrincipalId: 'guest', actions: ['read'] as const, expiresAt: null, pinRevisionId: visible.revision.id, previewId: null }
    const previewId = await registry.share(grant)
    await registry.share({ ...grant, previewId })
    await registry.appendRevision(visible.page.id, visible.revision.id, { text: 'unpublished secret' })
    await registry.addComment({ pageId: hidden.page.id, revisionId: hidden.revision.id, anchor: 'page', body: 'secret comment', authorId: 'owner' })
    await registry.saveTask(hidden.page.id, 1, { objective: 'secret agreement' })
    await registry.addReference({ fromPageId: visible.page.id, fromSpaceId: space.id, toPageId: hidden.page.id, toSpaceId: space.id, kind: 'cite', pin: 'head', anchor: null, createdBy: 'owner' })
    const snapshot = registry.snapshot(space.id, 'guest')
    expect(snapshot.pages.map(page => page.id)).toEqual([visible.page.id])
    expect(snapshot.pages[0]?.headRevisionId).toBe(visible.revision.id)
    expect(snapshot.revisions.map(revision => revision.text)).toEqual(['published text'])
    expect(snapshot.comments).toEqual([])
    expect(snapshot.taskMeta).toEqual([])
    expect(snapshot.references).toEqual([])
    expect(snapshot.previews).toEqual([])
    expect(snapshot.receipts).toEqual([])
    expect(snapshot.notices).toEqual([])
    expect(JSON.stringify(snapshot)).not.toContain('secret')
    expect(registry.readFor(visible.page.id, 'guest', null).text).toBe('published text')
    expect(() =>{  registry.assertPageAction(visible.page.id, 'guest', 'write') }).toThrow()
  })

  it('copies real blob bytes and metadata independently of purging the source', async () => {
    const { registry, space, directory } = await boot()
    const destination = await registry.createSpace('Destination')
    const bytes = Buffer.from('文件正文\n')
    const original = await registry.upload({ spaceId: space.id, parentId: null, fileName: 'note.txt', mediaType: 'text/plain', data: bytes.toString('base64'), authorId: 'owner' })
    const digest = createHash('sha256').update(bytes).digest('hex')
    expect(original.revision).toMatchObject({ digest, byteSize: bytes.length, fileName: 'note.txt' })
    expect(await readFile(join(directory, 'spaces', space.id, 'blobs', digest))).toEqual(bytes)
    const request = { pageId: original.page.id, targetSpaceId: destination.id, parentId: null, actorId: 'owner', previewId: null }
    const preview = await registry.crossSpaceCopy(request)
    const copied = await registry.crossSpaceCopy({ ...request, previewId: preview.previewId })
    expect(copied.page).not.toBeNull()
    const copy = registry.listRevisions(copied.page!.id)[0]!
    expect(copy).toMatchObject({ digest, byteSize: bytes.length, fileName: 'note.txt' })
    expect(copy.blobId).not.toBe(original.revision.blobId)
    await registry.purgePage(original.page.id)
    expect(registry.getBlob(copy.blobId!)?.data).toBe(bytes.toString('base64'))
    expect(await readFile(join(directory, 'spaces', destination.id, 'blobs', digest))).toEqual(bytes)
  })

  it('does not publish a blob or page after a filesystem write failure', async () => {
    const { registry, space, directory } = await boot()
    await writeFile(join(directory, 'spaces'), 'blocks blob directory creation')
    await expect(registry.upload({ spaceId: space.id, parentId: null, fileName: 'file.txt', mediaType: 'text/plain', data: 'YQ==', authorId: 'owner' })).rejects.toThrow()
    expect(registry.listPages(space.id)).toEqual([])
  })

  it('requires the mount writer host and keeps deleting original bytes separate from purge', async () => {
    const { registry, space } = await boot()
    const mount = await registry.attachMount(space.id, 'directory', null, null, 'host-a')
    expect(() =>{  registry.assertMountWriter(mount.id, 'host-b') }).toThrow()
    registry.assertMountWriter(mount.id, 'host-a')
    const { page } = await registry.createPage({ spaceId: space.id, title: 'Local', kind: 'content', bodyKind: 'mount-file', mountId: mount.id, mountRelativePath: 'file.txt', mediaType: 'text/plain', text: 'retained history' })
    const preview = await registry.deleteExternalOriginal(page.id, 'owner', null)
    await registry.deleteExternalOriginal(page.id, 'owner', preview)
    expect(registry.readFor(page.id, null, null).text).toBe('retained history')
    await registry.detachMount(mount.id)
    expect(() =>{  registry.assertMountWriter(mount.id, 'host-a') }).toThrow()
  })

  it.each(['head', 'authority'] as const)('rechecks the mounted deletion %s after confirmation waits for a page write',
    async (changed) => {
      const { registry, space, directory, reopen } = await boot()
      const operator = await registry.inviteMember(space.id, null, 'Operator', 'member', 'fixture-password')
      const mount = await registry.attachMount(space.id, 'fixture-directory', null, null, 'host-a')
      const original = 'Original file'
      const replacement = 'Edited file'
      const file = join(directory, 'source.txt')
      await writeFile(file, original)
      const { page, revision } = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content',
        bodyKind: 'mount-file', mountId: mount.id, mountRelativePath: 'source.txt', mediaType: 'text/plain', text: original })
      const grant = { pageId: page.id, actorId: 'owner', granteePrincipalId: operator.principalId,
        actions: ['admin'] as const, expiresAt: null, previewId: null }
      await registry.share({ ...grant, previewId: await registry.share(grant) })
      const deleteFile = vi.fn(async () => {
        registry.assertMountWriter(mount.id, 'host-a')
        await unlink(file)
      })
      const previewId = await registry.deleteExternalOriginal(page.id, operator.principalId, null, deleteFile)
      if (previewId === null) throw new Error('Original deletion must require confirmation')
      expect(deleteFile).not.toHaveBeenCalled()

      const entered = Promise.withResolvers<undefined>()
      const resume = Promise.withResolvers<undefined>()
      const writing = registry.appendRevision(page.id, revision.id, { text: replacement }, {
        writeMountedFile: async () => {
          entered.resolve(undefined)
          await resume.promise
          await writeFile(file, replacement)
          return { digest: createHash('sha256').update(replacement).digest('hex'), byteSize: Buffer.byteLength(replacement) }
        },
      })
      let deletion: Promise<PromiseSettledResult<string | null>[]> | undefined
      try {
        const first = await Promise.race([entered.promise.then(() => 'entered'), writing.then(() => 'completed')])
        expect(first).toBe('entered')
        deletion = Promise.allSettled([registry.deleteExternalOriginal(page.id, operator.principalId, previewId, deleteFile)])
        await expect.poll(() => registry.snapshot(space.id, operator.principalId).previews
          .find(preview => preview.id === previewId)?.status, { timeout: 2_000 }).toBe('consumed')
        expect(deleteFile).not.toHaveBeenCalled()
        if (changed === 'authority') await registry.revoke(page.id, operator.principalId)
        resume.resolve(undefined)
        const head = await writing
        const reason = changed === 'authority'
          ? { code: 'page/forbidden', message: 'the page grant does not allow that' }
          : { name: 'SpaceRevisionConflictError', pageId: page.id, expected: revision.id, actual: head.id }
        expect(await deletion).toMatchObject([{ status: 'rejected', reason }])
        expect(deleteFile).not.toHaveBeenCalled()
        expect(await readFile(file, 'utf8')).toBe(replacement)

        const restored = await reopen()
        expect(restored.getPage(page.id)?.headRevisionId).toBe(head.id)
        const receipts = restored.listReceipts(space.id).filter(receipt => receipt.operation === 'delete-original'
          && receipt.previewId === previewId)
        expect(receipts).toHaveLength(2)
        expect(receipts).toContainEqual(expect.objectContaining({
          status: changed === 'authority' ? 'denied' : 'failed',
          items: [expect.objectContaining({ targetId: page.id,
            errorCode: changed === 'authority' ? 'page/forbidden' : 'page/revision-conflict' })],
          writtenRevisionIds: [],
        }))
      } finally {
        resume.resolve(undefined)
        await Promise.allSettled([writing, deletion])
      }
    })

  it('records a real unlink failure and requires fresh confirmation before deleting restored bytes', async () => {
    const { registry, space, directory, reopen } = await boot()
    const mount = await registry.attachMount(space.id, 'fixture-directory', null, null, 'host-a')
    const original = 'Retained original'
    const file = join(directory, 'source.txt')
    await writeFile(file, original)
    const { page, revision } = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content',
      bodyKind: 'mount-file', mountId: mount.id, mountRelativePath: 'source.txt', mediaType: 'text/plain', text: original })
    const deleteFile = vi.fn(async () => {
      registry.assertMountWriter(mount.id, 'host-a')
      await unlink(file)
    })
    const previewId = await registry.deleteExternalOriginal(page.id, 'owner', null, deleteFile)
    if (previewId === null) throw new Error('Original deletion must require confirmation')
    expect(deleteFile).not.toHaveBeenCalled()
    expect(await readFile(file, 'utf8')).toBe(original)
    await unlink(file)
    await expect(registry.deleteExternalOriginal(page.id, 'owner', previewId, deleteFile))
      .rejects.toMatchObject({ code: 'ENOENT' })
    expect(deleteFile).toHaveBeenCalledOnce()

    const restored = await reopen()
    expect(restored.listReceipts(space.id).filter(receipt => receipt.operation === 'delete-original'
      && receipt.previewId === previewId && receipt.status === 'failed')).toMatchObject([{
      items: [{ targetId: page.id, status: 'failed' }], writtenRevisionIds: [],
    }])
    expect(restored.getPage(page.id)).toEqual(page)
    await writeFile(file, original)
    const retryDelete = vi.fn(async () => {
      restored.assertMountWriter(mount.id, 'host-a')
      await unlink(file)
    })
    await expect(restored.deleteExternalOriginal(page.id, 'owner', previewId, retryDelete))
      .rejects.toMatchObject({ code: 'confirm/required' })
    expect(retryDelete).not.toHaveBeenCalled()
    expect(await readFile(file, 'utf8')).toBe(original)
    const fresh = await restored.deleteExternalOriginal(page.id, 'owner', null, retryDelete)
    if (fresh === null) throw new Error('A fresh confirmation must precede original deletion')
    await expect(restored.deleteExternalOriginal(page.id, 'owner', fresh, retryDelete)).resolves.toBeNull()
    expect(retryDelete).toHaveBeenCalledOnce()
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(restored.listRevisions(page.id)).toEqual([revision])
    expect(restored.readFor(page.id, 'owner', null).text).toBe(original)
    expect(restored.listReceipts(space.id).filter(receipt => receipt.operation === 'delete-original'
      && receipt.previewId === fresh && receipt.status === 'succeeded')).toMatchObject([{
      items: [{ targetId: page.id, status: 'succeeded' }], writtenRevisionIds: [],
    }])
  })

  it('refuses ungranted destructive operations and a nonwritable copy destination', async () => {
    const { registry, space } = await boot()
    const destination = await registry.createSpace('Destination')
    const { page } = await registry.createPage({ spaceId: space.id, title: 'Protected', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'retained' })
    await registry.setMember(space.id, 'reader', 'guest')
    await registry.setMember(destination.id, 'reader', 'guest')
    await expect(registry.purgeConfirmed(page.id, 'reader', null)).rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(registry.deleteExternalOriginal(page.id, 'reader', null)).rejects.toMatchObject({ code: 'page/forbidden' })
    const request = { pageId: page.id, actorId: 'owner', granteePrincipalId: 'reader', actions: ['read', 'copy'] as const, expiresAt: null, previewId: null }
    const previewId = await registry.share(request)
    await registry.share({ ...request, previewId })
    await expect(registry.crossSpaceCopy({ pageId: page.id, targetSpaceId: destination.id, parentId: null, actorId: 'reader', previewId: null })).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.readFor(page.id, null, null).text).toBe('retained')
    expect(registry.listPages(destination.id)).toEqual([])
  })

  it('claims a directory once when two spaces attach it concurrently', async () => {
    const { registry, space } = await boot()
    const destination = await registry.createSpace('Other')
    const attempts = await Promise.allSettled([
      registry.attachMount(space.id, 'shared-directory', null, null, 'host-a'),
      registry.attachMount(destination.id, 'shared-directory', null, null, 'host-b'),
    ])
    expect(attempts.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(registry.snapshot(destination.id).mounts).toEqual([])
  })

  it('keeps views, property definitions, and automation within their owning database', async () => {
    const { registry, space, reopen } = await boot()
    const prose = { spaceId: space.id, kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const first = await registry.createPage({ ...prose, title: 'Measurements' })
    const second = await registry.createPage({ ...prose, title: 'Forecast' })
    const local = await registry.defineDatabase(first.page.id, [{ name: 'Reading', type: 'number' }], 'owner')
    const other = await registry.defineDatabase(second.page.id, [{ name: 'Estimate', type: 'number' }], 'owner')
    const [reading] = local.database.properties, [estimate] = other.database.properties
    if (reading === undefined || estimate === undefined) throw new Error('Both databases must have a column')
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const before = registry.snapshot(space.id)
    await expect(registry.saveView({ ...local.view, databasePageId: second.page.id }, local.view.id, 'owner'))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'a view cannot change its database' })
    await expect(registry.savePropertyDefinition({ pageId: first.page.id, actorId: 'owner', scope: 'database',
      propertyId: estimate.id, name: 'Wrong column', type: 'number', expectedRevision: local.database.revision }))
      .rejects.toMatchObject({ code: 'page/not-found', message: 'property definition does not exist' })
    await expect(registry.addTrigger(space.id, first.page.id, estimate.id, agent.id))
      .rejects.toMatchObject({ code: 'page/not-found', message: 'automation requires a property and agent in this database space' })

    const restored = await reopen()
    expect(restored.snapshot(space.id)).toMatchObject({ databases: before.databases, views: before.views, triggers: [] })
    const trigger = await restored.addTrigger(space.id, first.page.id, reading.id, agent.id)
    expect(restored.snapshot(space.id).triggers).toMatchObject([{
      id: trigger, databasePageId: first.page.id, propertyId: reading.id, agentId: agent.id,
    }])
  })

  it('updates a saved view in place and recomputes statistics after a grant is revoked', async () => {
    const { registry, space } = await boot()
    const { page } = await registry.createPage({ spaceId: space.id, title: 'Table', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
    const { view } = await registry.defineDatabase(page.id, [{ name: 'Name', type: 'text' }], 'owner')
    await registry.saveView({ ...view, name: 'Renamed', kind: 'board' }, view.id)
    expect(registry.snapshot(space.id).views).toMatchObject([{ id: view.id, name: 'Renamed', kind: 'board' }])
    const task = await registry.createPage({ spaceId: space.id, title: 'Work', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', status: 'queued' })
    await registry.setMember(space.id, 'reader', 'guest')
    const request = { pageId: task.page.id, actorId: 'owner', granteePrincipalId: 'reader', actions: ['read'] as const, expiresAt: null, previewId: null }
    const previewId = await registry.share(request)
    await registry.share({ ...request, previewId })
    const now = new Date().toISOString()
    expect((await registry.statsFor(space.id, 'reader', now)).buckets.start).toBe(1)
    await registry.revoke(task.page.id, 'reader')
    expect((await registry.statsFor(space.id, 'reader', now)).buckets.start).toBe(0)
    expect(registry.snapshot(space.id, 'reader').projection?.buckets.start).toBe(0)
  })


  it('holds the page revision while writing mounted bytes and refuses a stale second writer', async () => {
    const { registry, space, directory } = await boot()
    const mount = await registry.attachMount(space.id, 'project', null, null, 'host')
    const path = join(directory, 'document.txt')
    await writeFile(path, 'original')
    const { page, revision } = await registry.createPage({ spaceId: space.id, title: 'Document', kind: 'content', bodyKind: 'mount-file', mountId: mount.id, mountRelativePath: 'document.txt', mediaType: 'text/plain', text: 'original' })
    const entered = Promise.withResolvers<undefined>()
    const resume = Promise.withResolvers<undefined>()
    const first = registry.appendRevision(page.id, revision.id, { text: 'first' }, {
      writeMountedFile: async () => {
        entered.resolve(undefined)
        await resume.promise
        await writeFile(path, 'first')
        return { digest: createHash('sha256').update('first').digest('hex'), byteSize: 5 }
      },
    })
    try {
      await entered.promise
      const second = registry.appendRevision(page.id, revision.id, { text: 'second' }, {
        writeMountedFile: async () => {
          await writeFile(path, 'second')
          return { digest: createHash('sha256').update('second').digest('hex'), byteSize: 6 }
        },
      })
      const settled = Promise.allSettled([first, second])
      resume.resolve(undefined)
      expect((await settled).map(result => result.status)).toEqual(['fulfilled', 'rejected'])
      expect(await readFile(path, 'utf8')).toBe('first')
      expect(registry.readFor(page.id, null, null).text).toBe('first')
    } finally {
      resume.resolve(undefined)
      await first
    }
  })

  it('flushes the index on shutdown after a pending mounted write publishes its revision', async () => {
    const { registry, space, directory, reopen } = await boot()
    const mount = await registry.attachMount(space.id, 'project', null, null, 'host')
    const path = join(directory, 'document.txt')
    await writeFile(path, 'original text')
    const { page, revision } = await registry.createPage({ spaceId: space.id, title: 'Document', kind: 'content',
      bodyKind: 'mount-file', mountId: mount.id, mountRelativePath: 'document.txt', mediaType: 'text/plain', text: 'original text' })
    const entered = Promise.withResolvers<undefined>()
    const resume = Promise.withResolvers<undefined>()
    const writing = registry.appendRevision(page.id, revision.id, { text: 'replacement text' }, {
      writeMountedFile: async () => {
        entered.resolve(undefined)
        await resume.promise
        await writeFile(path, 'replacement text')
        return { digest: createHash('sha256').update('replacement text').digest('hex'), byteSize: 16 }
      },
    })
    let reopening: ReturnType<typeof reopen> | undefined
    try {
      const first = await Promise.race([entered.promise.then(() => 'entered'), writing.then(() => 'completed')])
      expect(first).toBe('entered')
      reopening = reopen()
      resume.resolve(undefined)
      const [saved, restored] = await Promise.all([writing, reopening])
      expect(restored.getPage(page.id)?.headRevisionId).toBe(saved.id)
      expect(restored.search(space.id, 'replacement text')).toMatchObject([{ pageId: page.id }])
      expect(restored.search(space.id, 'original text')).toEqual([])
      using database = new DatabaseSync(join(directory, 'space.db'))
      expect(database.prepare("SELECT json_extract(value, '$.body') AS body FROM u_space_search_index WHERE key = ?").get(page.id))
        .toMatchObject({ body: 'replacement text' })
    } finally {
      resume.resolve(undefined)
      await Promise.allSettled([writing, reopening])
    }
  })

  it('invalidates a preview when references change and records the refused confirmation', async () => {
    const { registry, space } = await boot()
    const source = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const dependent = await registry.createPage({ spaceId: space.id, title: 'Dependent', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const previewId = await registry.purgeConfirmed(source.page.id, 'owner', null)
    const preview = registry.snapshot(space.id).previews.find(item => item.id === previewId)
    expect(preview?.targets).toEqual([{ pageId: source.page.id, expectedHeadRevisionId: source.revision.id, range: null }])
    await registry.addReference({ fromPageId: dependent.page.id, fromSpaceId: space.id, toPageId: source.page.id,
      toSpaceId: space.id, kind: 'source', pin: source.revision.id, anchor: null, createdBy: 'owner' })
    await expect(registry.purgeConfirmed(source.page.id, 'owner', previewId)).rejects.toMatchObject({ code: 'confirm/required' })
    expect(registry.getPage(source.page.id)?.lifecycle).toBe('active')
    expect(registry.listReceipts(space.id).at(-1)).toMatchObject({ operation: 'purge', status: 'denied', previewId })
  })

  it('retains the saved cell and a partial receipt when automation authorization is revoked', async () => {
    const { registry, space } = await boot()
    const database = await registry.createPage({ spaceId: space.id, title: 'Database', kind: 'organization',
      organizationRole: 'database', bodyKind: 'prose', mediaType: 'text/plain' })
    const definition = await registry.defineDatabase(database.page.id, [{ name: 'Status', type: 'status' }], 'owner')
    const property = definition.database.properties[0]!
    const row = await registry.createPage({ spaceId: space.id, parentId: database.page.id, title: 'Row',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Recorder', duty: 'Record changes', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    await registry.setMember(space.id, 'operator', 'admin')
    await registry.addTrigger(space.id, database.page.id, property.id, agent.id, 'operator')
    await registry.setProperty(row.page.id, property.id, 'ready', 'owner', null)
    expect(registry.listComments(row.page.id)).toHaveLength(1)
    await registry.setProperty(row.page.id, property.id, 'ready', 'owner', 'ready')
    expect(registry.listComments(row.page.id)).toHaveLength(1)
    await registry.removeMember(space.id, 'owner', 'operator')
    await expect(registry.setProperty(row.page.id, property.id, 'done', 'owner', 'ready')).rejects.toThrow('property saved but automation dispatch failed')
    expect(registry.snapshot(space.id).propertyValues).toContainEqual(expect.objectContaining({ pageId: row.page.id, text: 'done' }))
    expect(registry.listReceipts(space.id).at(-1)).toMatchObject({ operation: 'property-automation', status: 'partial',
      items: [expect.objectContaining({ status: 'succeeded' }), expect.objectContaining({ status: 'failed' })] })
    expect(registry.listComments(row.page.id)).toHaveLength(1)
  })

  it('stores explicit visits per viewer without changing the page and removes revoked pages from recents', async () => {
    const { registry, space } = await boot()
    const created = await registry.createPage({ spaceId: space.id, title: 'Visited', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const before = registry.getPage(created.page.id)
    expect(registry.snapshot(space.id).recentVisits).toEqual([])
    await registry.recordVisit(space.id, created.page.id, 'owner')
    await registry.recordVisit(space.id, created.page.id, 'owner')
    expect(registry.getPage(created.page.id)).toEqual(before)
    expect(registry.snapshot(space.id).recentVisits).toHaveLength(1)
    await registry.setMember(space.id, 'visitor', 'member')
    expect(registry.snapshot(space.id, 'visitor').recentVisits).toEqual([])
    await registry.recordVisit(space.id, created.page.id, 'visitor')
    expect(registry.snapshot(space.id, 'visitor').recentVisits).toHaveLength(1)
    await registry.removeMember(space.id, 'owner', 'visitor')
    expect(registry.snapshot(space.id, 'visitor').recentVisits).toEqual([])
    await expect(registry.recordVisit(space.id, created.page.id, 'visitor')).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.snapshot(space.id).recentVisits).toHaveLength(1)
  })

  it('restores one cursor per member and page within its own Space', async () => {
    const { registry, space, reopen } = await boot()
    const other = await registry.createSpace('Other')
    const first = await registry.createPage({ spaceId: space.id, title: 'First',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const second = await registry.createPage({ spaceId: other.id, title: 'Second',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.setCursor(space.id, 'owner', first.page.id, 'line', '1')
    await registry.setCursor(space.id, 'owner', first.page.id, 'line', '2')
    await registry.setCursor(other.id, 'owner', second.page.id, 'line', '3')

    const restored = await reopen()
    expect(restored.listCursors(space.id)).toMatchObject([{ principalId: 'owner', pageId: first.page.id, unit: 'line', anchor: '2' }])
    expect(restored.listCursors(other.id)).toMatchObject([{ principalId: 'owner', pageId: second.page.id, unit: 'line', anchor: '3' }])
  })

  it('filters restored search by author, parent, date, and the revision the viewer can read', async () => {
    const { registry, space, reopen } = await boot()
    const prose = { spaceId: space.id, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const parent = await registry.createPage({ ...prose, title: 'Reports' })
    const pinned = await registry.createPage({ ...prose, title: 'Quarterly report', actorId: 'owner',
      parentId: parent.page.id, text: 'published forecast' })
    const sibling = await registry.createPage({ ...prose, title: 'Sibling report', text: 'draft forecast' })
    await registry.setMember(space.id, 'pinned-reader', 'guest')
    await registry.appendRevision(pinned.page.id, pinned.revision.id, { text: 'draft forecast' })
    const share = { pageId: pinned.page.id, actorId: 'owner', granteePrincipalId: 'pinned-reader', actions: ['read'] as const,
      pinRevisionId: pinned.revision.id, expiresAt: null, previewId: null }
    await registry.share({ ...share, previewId: await registry.share(share) })

    const restored = await reopen()
    expect(restored.search(space.id, 'published forecast', 'pinned-reader')).toMatchObject([
      { pageId: pinned.page.id, inTitle: false },
    ])
    expect(restored.search(space.id, 'draft forecast', 'pinned-reader')).toEqual([])
    expect(restored.search(space.id, 'draft forecast', 'owner').map(hit => hit.pageId))
      .toEqual(expect.arrayContaining([pinned.page.id, sibling.page.id]))
    expect(restored.search(space.id, 'forecast', 'owner', { createdBy: 'owner' })).toMatchObject([{ pageId: pinned.page.id }])
    expect(restored.search(space.id, 'forecast', 'owner', { parentId: parent.page.id })).toMatchObject([{ pageId: pinned.page.id }])
    expect(restored.search(space.id, 'forecast', 'owner', { parentId: sibling.page.id })).toEqual([])
    expect(restored.search(space.id, 'forecast', 'owner', { since: '2099-01-01T00:00:00.000Z' })).toEqual([])
  })

  it('persists declined previews and refuses to consume them afterwards', async () => {
    const { registry, space } = await boot()
    const created = await registry.createPage({ spaceId: space.id, title: 'Keep', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const previewId = await registry.purgeConfirmed(created.page.id, 'owner', null)
    if (previewId === null) throw new Error('purge confirmation missing')
    await expect(registry.rejectPreview(space.id, previewId, 'someone-else')).rejects.toMatchObject({ code: 'page/forbidden' })
    await registry.rejectPreview(space.id, previewId, 'owner')
    await registry.rejectPreview(space.id, previewId, 'owner')
    expect(registry.snapshot(space.id).previews.find(preview => preview.id === previewId)?.status).toBe('rejected')
    await expect(registry.purgeConfirmed(created.page.id, 'owner', previewId)).rejects.toMatchObject({ code: 'confirm/required' })
    expect(registry.getPage(created.page.id)?.lifecycle).toBe('active')
  })

  it('requires directory restoration before a removed SAML principal can sign in again', async () => {
    const { registry, space } = await boot()
    const login = await registry.admitSaml(space.id, 'directory-subject')
    await expect(registry.login(space.id, 'directory-subject', 'saml-directory-subject-pass')).rejects.toThrow()
    await registry.removeMember(space.id, 'owner', login.principalId)
    expect(registry.whoami(login.token)).toBeUndefined()
    await expect(registry.admitSaml(space.id, 'directory-subject')).rejects.toMatchObject({ code: 'space/not-member' })
    await registry.applyDirectory(space.id, [{ externalId: 'directory-subject', displayName: 'Restored name', active: true }])
    expect((await registry.admitSaml(space.id, 'directory-subject')).principalId).toBe(login.principalId)
    expect(registry.whoami(login.token)).toBeUndefined()
    expect(registry.getPrincipal(login.principalId)?.displayName).toBe('Restored name')
  })

  it('rejects stale and duplicate agent page names while retaining the current body and principal', async () => {
    const { registry, space, reopen } = await boot()
    const config = { spaceId: space.id, duty: '', instructions: 'Initial instructions', modelId: 'provider/model',
      toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' as const } }
    const agent = await registry.upsertAgent({ ...config, name: 'First analyst' })
    const other = await registry.upsertAgent({ ...config, name: 'Second analyst' })
    const page = registry.getPage(agent.pageId)
    if (page === undefined) throw new Error('The agent page must exist')
    const current = await registry.appendRevision(page.id, page.headRevisionId, { text: 'Retained new instructions' })
    const before = registry.snapshot(space.id)
    const principal = registry.getPrincipal(agent.id)
    const stale = { title: 'New analyst' }
    await expect(registry.updatePage(page.id, stale, page.headRevisionId, agent.name))
      .rejects.toMatchObject({ name: 'SpaceRevisionConflictError', pageId: page.id, expected: page.headRevisionId, actual: current.id })
    await expect(registry.updatePage(page.id, { title: other.name }, current.id, agent.name))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'another agent already uses this name' })
    const restored = await reopen()
    expect(restored.snapshot(space.id)).toMatchObject({ pages: before.pages, revisions: before.revisions, notices: before.notices })
    expect(restored.getAgent(agent.id)).toMatchObject({ name: agent.name, instructions: current.text })
    expect(restored.getPrincipal(agent.id)).toEqual(principal)
    const renamed = await restored.updatePage(page.id, stale, current.id, agent.name)
    expect(renamed).toMatchObject({ title: stale.title, headRevisionId: current.id })
    expect(restored.getAgent(agent.id)).toMatchObject({ name: stale.title, instructions: current.text })
    expect(restored.getPrincipal(agent.id)?.displayName).toBe(stale.title)
    expect(restored.getAgent(other.id)?.name).toBe(other.name)
  })

  it('requires an eligible local AI owner for both record creation and reassignment', async () => {
    const { registry, space, reopen } = await boot()
    const foreign = await registry.createSpace('Other Space')
    const config = { duty: '', instructions: '', modelId: 'provider/model', toolPreset: 'read', avatar: { kind: 'monogram' as const } }
    const eligible = await registry.upsertAgent({ ...config, spaceId: space.id, name: 'Worker', mayOwnTasks: true })
    const observer = await registry.upsertAgent({ ...config, spaceId: space.id, name: 'Observer', mayOwnTasks: false })
    const paused = await registry.upsertAgent({ ...config, spaceId: space.id, name: 'Paused worker', mayOwnTasks: true })
    const outside = await registry.upsertAgent({ ...config, spaceId: foreign.id, name: 'Other worker', mayOwnTasks: true })
    await registry.setAgentStatus(paused.id, 'paused')
    const input = { spaceId: space.id, kind: 'content' as const, bodyKind: 'prose' as const, mediaType: 'text/plain' }
    const record = await registry.createPage({ ...input, title: 'Measurements' })
    const folder = await registry.createPage({ ...input, kind: 'organization', title: 'Folder' })
    const before = registry.snapshot(space.id)
    for (const assigneeAgentId of [observer.id, paused.id, outside.id]) {
      await expect(registry.createPage({ ...input, title: 'Denied assignment', assigneeAgentId }))
        .rejects.toMatchObject({ code: 'page/forbidden', message: 'the selected member cannot own this record' })
      await expect(registry.updatePage(record.page.id, { assigneeAgentId }, record.revision.id))
        .rejects.toMatchObject({ code: 'forbidden', message: 'this agent cannot own the record' })
    }
    await expect(registry.createPage({ ...input, kind: 'organization', title: 'Denied folder', assigneeAgentId: eligible.id }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'the selected member cannot own this record' })
    await expect(registry.updatePage(folder.page.id, { assigneeAgentId: eligible.id }, folder.revision.id))
      .rejects.toMatchObject({ code: 'forbidden', message: 'this agent cannot own the record' })

    const restored = await reopen()
    expect(restored.snapshot(space.id)).toMatchObject({ pages: before.pages, revisions: before.revisions, notices: before.notices })
    expect(await restored.updatePage(record.page.id, { assigneeAgentId: eligible.id }, record.revision.id))
      .toMatchObject({ assigneeAgentId: eligible.id, headRevisionId: record.revision.id })
    expect(restored.listRevisions(record.page.id)).toEqual([record.revision])
  })

  it('updates the logical project revision on a page rename and preserves it on other metadata writes', async () => {
    const { registry, space, reopen } = await boot()
    const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'create-project',
      action: 'create', project: { title: 'Measurement project', description: 'Review collected measurements' } })
    const page = registry.getPage(project.projectId)
    if (page === undefined) throw new Error('The project page must exist')
    const body = registry.listRevisions(page.id)
    const title = 'Verified measurements'
    const renamed = await registry.updatePage(page.id, { title }, page.headRevisionId, page.title)
    expect(renamed).toMatchObject({ title, headRevisionId: page.headRevisionId, project: { revision: project.revision + 1 } })
    await registry.updatePage(page.id, { favorite: true }, page.headRevisionId, title)
    const restored = await reopen()
    expect(restored.projectOverview(page.id, 'owner')).toMatchObject({
      title, description: project.description, revision: project.revision + 1,
    })
    expect(restored.getPage(page.id)).toMatchObject({ title, favorite: true, headRevisionId: page.headRevisionId })
    expect(restored.listRevisions(page.id)).toEqual(body)
  })

  it('records rejected page creation and metadata changes once without publishing invalid state', async () => {
    const { registry, space } = await boot()
    const count = registry.listReceipts(space.id).length
    await expect(registry.createPage({ spaceId: space.id, title: 'Unavailable file', kind: 'content',
      bodyKind: 'file', mediaType: 'text/plain', blobId: 'missing-blob' })).rejects.toMatchObject({ code: 'page/not-found' })
    expect(registry.listPages(space.id)).toEqual([])
    expect(registry.listReceipts(space.id)).toHaveLength(count + 1)
    expect(registry.listReceipts(space.id).at(-1)).toMatchObject({ operation: 'create-page', status: 'failed', writtenRevisionIds: [] })
    const created = await registry.createPage({ spaceId: space.id, title: 'Retained', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const before = registry.listReceipts(space.id).length
    await expect(registry.updatePage(created.page.id, { parentId: 'missing-parent' })).rejects.toMatchObject({ code: 'page/not-found' })
    expect(registry.listReceipts(space.id)).toHaveLength(before + 1)
    expect(registry.listReceipts(space.id).at(-1)).toMatchObject({ operation: 'update-page', status: 'failed' })
    expect(registry.getPage(created.page.id)?.parentId).toBeNull()
  })

  it('associates a shared-page output only with the run that explicitly produced it', async () => {
    const { registry, space } = await boot()
    const output = await registry.createPage({ spaceId: space.id, title: 'Shared output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const first = await registry.createPage({ spaceId: space.id, title: 'First task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    const second = await registry.createPage({ spaceId: space.id, title: 'Second task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.transitionTask(first.page.id, 'queued', 'owner')
    await registry.transitionTask(second.page.id, 'queued', 'owner')
    const one = await registry.startRun({ taskPageId: first.page.id, ownerPrincipalId: 'owner', readablePageIds: [], writablePageIds: [output.page.id], toolPreset: 'write' })
    const two = await registry.startRun({ taskPageId: second.page.id, ownerPrincipalId: 'owner', readablePageIds: [], writablePageIds: [output.page.id], toolPreset: 'write' })
    const manual = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Human edit' })
    expect(registry.getRun(one.run.id).outputRevisionIds).toEqual([])
    expect(registry.getRun(two.run.id).outputRevisionIds).toEqual([])
    const revision = await registry.appendRevision(output.page.id, manual.id, { text: 'First run output' })
    await registry.appendOutput(one.run.id, revision.id)
    await registry.appendOutput(one.run.id, revision.id)
    expect(registry.getRun(one.run.id).outputRevisionIds).toEqual([revision.id])
    expect(registry.getRun(two.run.id).outputRevisionIds).toEqual([])
  })

  it('binds edit, move and restore confirmations to their payload, actor and page metadata', async () => {
    const { registry, space } = await boot()
    await registry.updateSettings(space.id, space.settings.revision, { confirm: { ...space.settings.confirm,
      edit: 'confirm', move: 'confirm', restore: 'confirm' } })
    const created = await registry.createPage({ spaceId: space.id, title: 'Confirm changes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const request = { pageId: created.page.id, op: 'edit' as const, actorId: 'owner', expectedHeadId: created.revision.id,
      payload: { text: 'approved text' }, previewId: null }
    const previewId = await registry.previewOperation(request)
    expect(previewId).not.toBeNull()
    expect(registry.getPage(created.page.id)?.headRevisionId).toBe(created.revision.id)
    await expect(registry.previewOperation({ ...request, payload: { text: 'unapproved text' }, previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    expect(await registry.previewOperation({ ...request, previewId })).toBeNull()
    await expect(registry.previewOperation({ ...request, previewId })).rejects.toMatchObject({ code: 'confirm/required' })
    const move = await registry.previewOperation({ ...request, op: 'move', payload: { parentId: null } })
    await registry.updatePage(created.page.id, { title: 'Metadata changed' })
    await expect(registry.previewOperation({ ...request, op: 'move', payload: { parentId: null }, previewId: move })).rejects.toMatchObject({ code: 'confirm/required' })
    const restore = await registry.previewOperation({ ...request, op: 'restore', payload: { revisionId: created.revision.id } })
    expect(restore).not.toBeNull()
    expect(registry.snapshot(space.id).previews.find(item => item.id === restore)?.op).toBe('restore')
  })

  it('keeps batch failures durable and checks reference ownership before unciting', async () => {
    const { registry, space } = await boot()
    await registry.setMember(space.id, 'writer', 'member')
    const owned = await registry.createPage({ spaceId: space.id, title: 'Owned', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', actorId: 'writer' })
    const privatePage = await registry.createPage({ spaceId: space.id, title: 'Restricted', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.updatePage(privatePage.page.id, { aclMode: 'restrict' })
    const reference = await registry.addReference({ fromPageId: privatePage.page.id, fromSpaceId: space.id,
      toPageId: owned.page.id, toSpaceId: space.id, kind: 'cite', pin: owned.revision.id, anchor: null, createdBy: 'owner' })
    await expect(registry.uncite(reference.id, 'writer')).rejects.toMatchObject({ code: 'page/forbidden' })
    const count = registry.listReceipts(space.id).length
    const result = await registry.executeBatch({ spaceId: space.id, actorId: 'writer', ops: [
      { kind: 'trash', pageId: owned.page.id }, { kind: 'trash', pageId: privatePage.page.id },
      { kind: 'uncite', pageId: owned.page.id, referenceId: reference.id },
    ] })
    expect(result.status).toBe('partial')
    expect(result.items.map(item => item.status)).toEqual(['succeeded', 'failed', 'failed'])
    expect(registry.listReceipts(space.id)).toHaveLength(count + 1)
    expect(registry.listReceipts(space.id).at(-1)).toMatchObject({ id: result.receiptIds[0], operation: 'batch', status: 'partial' })
    expect(registry.snapshot(space.id).references.some(item => item.id === reference.id)).toBe(true)
  })

  it('keeps permitted batch writes while retaining refusals and the one receipt across reopen', async () => {
    const { registry, space, reopen } = await boot()
    await registry.updateSettings(space.id, space.settings.revision, {
      confirm: { ...space.settings.confirm, edit: 'auto' },
    })
    const makePage = (spaceId: string, title: string) => registry.createPage({
      spaceId, title, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Retained document text',
    })
    const converted = await makePage(space.id, 'Convertible page')
    const cited = await makePage(space.id, 'Citation owner')
    const foreignSpace = await registry.createSpace('Other Space')
    const foreign = await makePage(foreignSpace.id, 'Foreign page')
    const task = await registry.createPage({ spaceId: space.id, title: 'Live task', kind: 'task',
      bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.transitionTask(task.page.id, 'queued', 'owner')
    const { run } = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'worker',
      actorId: 'owner', readablePageIds: [], toolPreset: 'read' })
    const reference = await registry.addReference({ fromPageId: cited.page.id, fromSpaceId: space.id,
      toPageId: converted.page.id, toSpaceId: space.id, kind: 'cite', pin: converted.revision.id,
      anchor: null, createdBy: 'owner' })

    const result = await registry.executeBatch({ spaceId: space.id, actorId: 'owner', ops: [
      { kind: 'trash', pageId: foreign.page.id },
      { kind: 'trash', pageId: task.page.id },
      { kind: 'uncite', pageId: cited.page.id },
      { kind: 'convert', pageId: converted.page.id, mediaType: 'text/markdown' },
      { kind: 'uncite', pageId: cited.page.id, referenceId: reference.id },
      { kind: 'convert', pageId: cited.page.id, mediaType: 'image/png' },
    ] })
    expect(result.status).toBe('partial')
    expect(result.items.map(item => item.status)).toEqual([
      'failed', 'failed', 'failed', 'succeeded', 'succeeded', 'failed',
    ])
    expect(result.receiptIds).toHaveLength(1)
    const revised = registry.listRevisions(converted.page.id).find(row => row.mediaType === 'text/markdown')
    expect(revised).toMatchObject({ text: converted.revision.text, origin: 'convert' })

    const restored = await reopen()
    expect(restored.getPage(foreign.page.id)?.lifecycle).toBe('active')
    expect(restored.getPage(task.page.id)?.lifecycle).toBe('active')
    expect(restored.getRun(run.id)).toEqual(run)
    expect(restored.getPage(cited.page.id)?.headRevisionId).toBe(cited.revision.id)
    expect(restored.getPage(converted.page.id)?.headRevisionId).toBe(revised?.id)
    expect(restored.listReferences(space.id, 'owner', { fromPageId: cited.page.id })).toEqual([])
    expect(restored.listReceipts(space.id).find(item => item.id === result.receiptIds[0])).toMatchObject({
      operation: 'batch', status: 'partial', writtenRevisionIds: [revised?.id],
      items: expect.arrayContaining([
        expect.objectContaining({ targetId: foreign.page.id, errorCode: 'page/forbidden' }),
        expect.objectContaining({ targetId: task.page.id, errorCode: 'task/active-run' }),
        expect.objectContaining({ targetId: cited.page.id, errorCode: 'page/not-found' }),
      ]) as object,
    })

    await restored.updateSettings(space.id, restored.getSpace(space.id)!.settings.revision, {
      confirm: { ...space.settings.confirm, edit: 'confirm' },
    })
    const denied = await restored.executeBatch({ spaceId: space.id, actorId: 'owner', ops: [
      { kind: 'convert', pageId: cited.page.id },
    ] })
    expect(denied.status).toBe('failed')
    expect(restored.getPage(cited.page.id)?.headRevisionId).toBe(cited.revision.id)
    expect(restored.listReceipts(space.id).find(item => item.id === denied.receiptIds[0])).toMatchObject({
      status: 'failed', writtenRevisionIds: [], items: [{ targetId: cited.page.id, errorCode: 'confirm/required' }],
    })
  })

  it('records a batch revision write even when advancing its page head fails', async () => {
    const { registry, space, directory, reopen } = await boot()
    await registry.updateSettings(space.id, space.settings.revision, {
      confirm: { ...space.settings.confirm, edit: 'auto' },
    })
    const source = await registry.createPage({ spaceId: space.id, title: 'Original Markdown', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/markdown', text: 'Retained text' })
    const spare = await registry.createPage({ spaceId: space.id, title: 'Unused page', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const database = new DatabaseSync(join(directory, 'space.db'))
    cleanups.push(async () => { database.close() })
    database.exec(`CREATE TRIGGER reject_batch_head BEFORE UPDATE ON u_space_pages
      WHEN OLD.key = '${source.page.id}'
      BEGIN SELECT RAISE(ABORT, 'batch head unavailable'); END`)
    const conversion = { kind: 'convert' as const, pageId: source.page.id }
    const result = await registry.executeBatch({ spaceId: space.id, actorId: 'owner', ops: [conversion] })
    expect(result).toMatchObject({ status: 'partial', items: [{ targetId: source.page.id, status: 'failed' }] })
    expect(result.receiptIds).toHaveLength(1)
    expect(registry.getPage(source.page.id)?.headRevisionId).toBe(source.revision.id)
    const recorded = registry.listRevisions(source.page.id).find(item => item.origin === 'convert')
    expect(recorded).toMatchObject({ mediaType: 'text/plain', text: 'Retained text' })
    expect(registry.listReceipts(space.id).find(item => item.id === result.receiptIds[0])).toMatchObject({
      status: 'partial', writtenRevisionIds: [recorded?.id],
      items: [{ targetId: source.page.id, status: 'failed', errorCode: 'operation/failed' }],
    })

    database.exec('DROP TRIGGER reject_batch_head')
    const restored = await reopen()
    expect(restored.getPage(source.page.id)?.headRevisionId).toBe(source.revision.id)
    expect(restored.listRevisions(source.page.id)).toContainEqual(recorded)
    const completed = await restored.executeBatch({ spaceId: space.id, actorId: 'owner', ops: [
      conversion, { kind: 'trash', pageId: spare.page.id },
    ] })
    expect(completed).toMatchObject({ status: 'succeeded', items: [
      { targetId: source.page.id, status: 'succeeded' }, { targetId: spare.page.id, status: 'succeeded' },
    ] })
    expect(restored.getPage(source.page.id)).toMatchObject({ mediaType: 'text/plain' })
    expect(restored.getPage(source.page.id)?.headRevisionId).not.toBe(source.revision.id)
    expect(restored.getPage(spare.page.id)?.lifecycle).toBe('trashed')
  })

  it('retains the uploaded file bytes for both pages when duplicating a file', async () => {
    const { registry, space, reopen } = await boot()
    const bytes = Buffer.from('Independent measurement file')
    const original = await registry.upload({ spaceId: space.id, parentId: null, fileName: 'measurement.txt',
      mediaType: 'text/plain', data: bytes.toString('base64'), authorId: 'owner' })
    const blobId = original.revision.blobId
    if (blobId === null) throw new Error('Expected uploaded bytes')
    expect(registry.getBlob(blobId)?.refCount).toBe(1)

    const copy = await registry.duplicatePage(original.page.id)
    expect(copy.page.id).not.toBe(original.page.id)
    expect(copy.revision.id).not.toBe(original.revision.id)
    const restored = await reopen()
    expect(restored.listRevisions(original.page.id)).toEqual([original.revision])
    expect(restored.listRevisions(copy.page.id)).toMatchObject([{ origin: 'copy', blobId,
      fileName: original.revision.fileName, digest: original.revision.digest, byteSize: bytes.byteLength }])
    const retained = restored.getBlob(blobId)
    expect(retained).toMatchObject({ refCount: 2, data: bytes.toString('base64') })
    if (retained === undefined) throw new Error('Expected retained bytes')
    expect(await readFile(spaceBlobPath(retained.storageKey))).toEqual(bytes)
  })

  it('keeps shared blob bytes through an interrupted purge and removes them after the last release', async () => {
    const { registry, space, directory, reopen } = await boot()
    const bytes = Buffer.from('Retained measurement bytes')
    const data = bytes.toString('base64')
    const input = { spaceId: space.id, parentId: null, mediaType: 'text/plain', data, authorId: 'owner' }
    const original = await registry.upload({ ...input, fileName: 'measurement.txt' })
    const blobId = original.revision.blobId
    if (blobId === null) throw new Error('The uploaded revision must retain a blob')
    const blob = registry.getBlob(blobId)
    if (blob === undefined) throw new Error('The uploaded blob is required')
    const path = spaceBlobPath(blob.storageKey)
    const previewId = await registry.purgeConfirmed(original.page.id, 'owner', null)
    if (previewId === null) throw new Error('Purging the file requires confirmation')
    const database = new DatabaseSync(join(directory, 'space.db'))
    cleanups.push(async () => { database.close() })
    database.exec(`CREATE TRIGGER reject_purge_revision BEFORE UPDATE ON u_space_revisions
      WHEN OLD.key = '${original.revision.id}' AND json_extract(NEW.value, '$.blobId') IS NULL
      BEGIN SELECT RAISE(ABORT, 'purge revision update unavailable'); END`)

    await expect(registry.purgeConfirmed(original.page.id, 'owner', previewId)).rejects.toThrow('purge revision update unavailable')
    const partial = registry.listReceipts(space.id).find(receipt => receipt.previewId === previewId && receipt.status === 'partial')
    if (partial === undefined) throw new Error('The interrupted purge must retain its partial receipt')
    const interrupted = registry.getPage(original.page.id)
    if (interrupted === undefined) throw new Error('The interrupted page must remain available')
    expect(interrupted).toMatchObject({ lifecycle: 'active', bodyKind: 'file' })
    expect(interrupted.headRevisionId).not.toBe(original.revision.id)
    expect(partial).toMatchObject({ operation: 'purge', writtenRevisionIds: [interrupted.headRevisionId],
      items: expect.arrayContaining([expect.objectContaining({ status: 'failed', message: 'purge revision update unavailable' })]) as object })
    expect(registry.getBlob(blobId)).toMatchObject({ refCount: 1, pendingReleaseRevisionIds: [original.revision.id] })
    database.exec('DROP TRIGGER reject_purge_revision')

    const restored = await reopen()
    expect(restored.getPage(original.page.id)).toEqual(interrupted)
    expect(restored.listReceipts(space.id).find(receipt => receipt.id === partial.id)).toEqual(partial)
    expect(restored.listRevisions(original.page.id)).toContainEqual(original.revision)
    expect(await readFile(path)).toEqual(bytes)
    await expect(restored.rejectPreview(space.id, previewId, 'owner'))
      .rejects.toMatchObject({ code: 'confirm/required', message: 'the preview has already been consumed' })
    await expect(restored.purgeConfirmed(original.page.id, 'owner', previewId)).rejects.toMatchObject({ code: 'confirm/required' })
    expect(restored.getPage(original.page.id)).toEqual(interrupted)
    expect(restored.getBlob(blobId)).toMatchObject({ refCount: 1, pendingReleaseRevisionIds: [original.revision.id], data })

    const recovered = await restored.restoreRevision(original.page.id, original.revision.id, { expectedHeadId: interrupted.headRevisionId })
    expect(recovered).toMatchObject({ blobId, restoredFromRevisionId: original.revision.id, digest: original.revision.digest })
    expect(restored.getBlob(blobId)).toMatchObject({ refCount: 2, pendingReleaseRevisionIds: [original.revision.id], data })
    const shared = await restored.upload({ ...input, fileName: 'same-measurement.txt' })
    expect(shared.revision.blobId).toBe(blobId)
    expect(restored.getBlob(blobId)).toMatchObject({ refCount: 3, pendingReleaseRevisionIds: [original.revision.id], data })
    expect(await readFile(path)).toEqual(bytes)

    const retry = await restored.purgeConfirmed(original.page.id, 'owner', null)
    expect(retry).not.toBe(previewId)
    await expect(restored.purgeConfirmed(original.page.id, 'owner', retry)).resolves.toBeNull()
    expect(restored.getPage(original.page.id)?.lifecycle).toBe('purged')
    const purgedRevisions = restored.listRevisions(original.page.id)
    expect(purgedRevisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: original.revision.id, blobId: null }),
      expect.objectContaining({ id: recovered.id, blobId: null }),
    ]))
    expect(purgedRevisions.every(revision => revision.blobId === null)).toBe(true)
    expect(restored.listRevisions(shared.page.id)).toEqual([shared.revision])
    expect(restored.getBlob(blobId)).toMatchObject({ refCount: 1, pendingReleaseRevisionIds: [], data })
    expect(await readFile(path)).toEqual(bytes)

    const finalPreview = await restored.purgeConfirmed(shared.page.id, 'owner', null)
    await expect(restored.purgeConfirmed(shared.page.id, 'owner', finalPreview)).resolves.toBeNull()
    expect(restored.getPage(shared.page.id)?.lifecycle).toBe('purged')
    expect(restored.getBlob(blobId)).toBeUndefined()
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports a purge as partial when its head advances but filesystem cleanup fails', async () => {
    const { registry, space } = await boot()
    const uploaded = await registry.upload({ spaceId: space.id, parentId: null, fileName: 'retained.txt',
      mediaType: 'text/plain', data: Buffer.from('bytes').toString('base64'), authorId: 'owner' })
    const blob = registry.getBlob(uploaded.revision.blobId!)!
    const path = spaceBlobPath(blob.storageKey)
    await rm(path)
    await mkdir(path)
    const previewId = await registry.purgeConfirmed(uploaded.page.id, 'owner', null)
    const count = registry.listReceipts(space.id).length
    await expect(registry.purgeConfirmed(uploaded.page.id, 'owner', previewId)).rejects.toThrow()
    expect(registry.listReceipts(space.id)).toHaveLength(count + 1)
    expect(registry.listReceipts(space.id).at(-1)).toMatchObject({ operation: 'purge', status: 'partial', previewId })
    expect(registry.listReceipts(space.id).at(-1)?.writtenRevisionIds).toHaveLength(1)
    expect(registry.getBlob(blob.id)?.pendingReleaseRevisionIds).toContain(uploaded.revision.id)
    await rm(path, { recursive: true })
    const retry = await registry.purgeConfirmed(uploaded.page.id, 'owner', null)
    await registry.purgeConfirmed(uploaded.page.id, 'owner', retry)
    expect(registry.getBlob(blob.id)).toBeUndefined()
    expect(registry.getPage(uploaded.page.id)?.lifecycle).toBe('purged')
  })

})

it.each(['sqlite', 'json'] as const)('keeps an execution root separate from task placement and checks its live %s subtree', async (kind) => {
  const { registry, space, reopen } = await boot(kind)
  await registry.setMember(space.id, 'writer', 'member')
  const create = (title: string, parentId: string | null = null, actorId = 'writer') => registry.createPage({
    spaceId: space.id, title, parentId, actorId, kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: title,
  })
  const root = await create('Execution root')
  const child = await create('Existing child', root.page.id)
  const hidden = await create('Restricted child', root.page.id, 'owner')
  await registry.updatePage(hidden.page.id, { aclMode: 'restrict' })
  const outside = await create('Task storage')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Writer', duty: '', instructions: '', modelId: 'model',
    toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await registry.createPage({ spaceId: space.id, title: 'Task', parentId: outside.page.id, actorId: 'writer',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', assigneeAgentId: agent.id })
  const request = { pageId: task.page.id, actorId: 'writer', expectedHeadId: task.revision.id, previewId: null,
    toolPreset: 'write', instruction: 'Organize the delegated subtree.', inputPageIds: [], sessionId: null,
    executionRootPageId: root.page.id }
  const preview = await registry.prepareRecordRun(request)
  expect(preview.review.executionRoot).toEqual({ pageId: root.page.id, title: root.page.title })
  await expect(registry.prepareRecordRun({ ...request, executionRootPageId: outside.page.id, previewId: preview.previewId }))
    .rejects.toMatchObject({ code: 'confirm/required' })
  const fresh = await registry.prepareRecordRun(request)
  const started = await registry.prepareRecordRun({ ...request, previewId: fresh.previewId })
  if (started.previewId !== null) throw new Error('expected a confirmed run')
  await registry.attachRunSession(started.run.id, 'root-session')
  await registry.activateRun(started.run.id, 1)
  const work = started.workSet
  expect(registry.getPage(task.page.id)?.parentId).toBe(outside.page.id)
  expect(started.run.inputPins).toEqual([])
  expect(work.readablePageIds).toEqual([])
  expect(work.executionRootPageId).toBe(root.page.id)
  expect(registry.listWorkSetPages(work.id, root.page.id).map(page => page.pageId)).toEqual([child.page.id])
  expect(() => { registry.assertWorkSetPage(work.id, hidden.page.id, 'read') }).toThrow('execution scope')
  await expect(registry.createWorkSetPage(work.id, hidden.page.id, 'Forbidden', '')).rejects.toMatchObject({ code: 'page/forbidden' })
  const output = await registry.createWorkSetPage(work.id, child.page.id, 'New output', 'First')
  await registry.appendOutput(started.run.id, output.revision.id)
  const nested = await registry.createWorkSetPage(work.id, output.page.id, 'Nested output', 'Nested')
  expect(registry.listWorkSetPages(work.id, output.page.id)[0]?.pageId).toBe(nested.page.id)
  await registry.withWorkSetPage(work.id, output.page.id, 'write', () => registry.appendRevision(output.page.id,
    output.revision.id, { text: 'Revised' }, { authorPrincipalId: 'writer' }))
  await registry.updatePage(output.page.id, { parentId: outside.page.id })
  expect(() => { registry.assertWorkSetPage(work.id, output.page.id, 'write') }).toThrow('execution scope')
  expect(() => { registry.assertWorkSetPage(work.id, nested.page.id, 'read') }).toThrow('execution scope')
  const restored = await reopen()
  expect(restored.getRecordRunExecution(started.run.id)?.executionRootPageId).toBe(root.page.id)
  expect(restored.getRunWorkSet(started.run.id).executionRootPageId).toBe(root.page.id)
  expect(restored.listWorkSetPages(work.id, root.page.id).map(page => page.pageId)).toEqual([child.page.id])
  await restored.updatePage(root.page.id, { aclMode: 'restrict' })
  expect(() => { restored.assertWorkSetPage(work.id, child.page.id, 'write') }).toThrow('execution scope')
})

const anyString: unknown = expect.any(String)

it('lists fixed input revisions and follows current output heads after human edits', async () => {
  const { registry, space } = await boot()
  const source = await registry.createPage({ spaceId: space.id, title: 'Shared source', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Pinned input' })
  const reference = await registry.createPage({ spaceId: space.id, title: 'Read-only input', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Fixed source' })
  const task = await registry.createPage({ spaceId: space.id, title: 'Revise', kind: 'task', status: 'queued', bodyKind: 'prose',
    mediaType: 'text/plain', text: '' })
  const { run, workSet } = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner', actorId: 'owner',
    readablePageIds: [source.page.id, reference.page.id], writablePageIds: [source.page.id], toolPreset: 'write' })
  const newer = await registry.appendRevision(source.page.id, source.revision.id, { text: 'Human edit before model output' })
  await registry.appendRevision(reference.page.id, reference.revision.id, { text: 'New reference head' })
  expect(registry.resolveWorkSetRevision(workSet.id, reference.page.id)?.id).toBe(reference.revision.id)
  expect(registry.listWorkSetPages(workSet.id, null).find(page => page.pageId === reference.page.id)?.revisionId)
    .toBe(reference.revision.id)
  expect(registry.resolveWorkSetRevision(workSet.id, source.page.id)?.id).toBe(newer.id)
  expect(registry.listWorkSetPages(workSet.id, null).find(page => page.pageId === source.page.id)?.revisionId).toBe(newer.id)
  const output = await registry.appendRevision(source.page.id, newer.id, { text: 'Model revision' })
  await registry.appendOutput(run.id, output.id)
  const edited = await registry.appendRevision(source.page.id, output.id, { text: 'Human edited output' })
  expect(registry.resolveWorkSetRevision(workSet.id, source.page.id)).toMatchObject({ id: edited.id, text: 'Human edited output' })
  expect(registry.listWorkSetPages(workSet.id, null).find(page => page.pageId === source.page.id)?.revisionId).toBe(edited.id)
  const final = await registry.withWorkSetPage(workSet.id, source.page.id, 'write', () => registry.appendRevision(source.page.id,
    edited.id, { text: 'Reconciled output' }))
  expect(final.text).toBe('Reconciled output')
})

it('keeps only the latest member password after reopening and refuses unrelated resets', async () => {
  const { registry, space, reopen, backend, directory } = await boot()
  const owner = await registry.inviteMember(space.id, null, 'Space owner', 'owner', 'fixture-owner')
  const member = await registry.inviteMember(space.id, owner.principalId, 'Reviewer', 'member', 'fixture-original')
  const peer = await registry.inviteMember(space.id, owner.principalId, 'Peer', 'member', 'fixture-peer')
  const otherSpace = await registry.createSpace('Other Space')
  const other = await registry.inviteMember(otherSpace.id, null, 'Reviewer', 'member', 'fixture-other')

  const original = await registry.login(space.id, member.name, 'fixture-original')
  const ownerLogin = await registry.login(space.id, owner.name, 'fixture-owner')
  expect(registry.whoami(original.token)).toEqual({
    spaceId: space.id, principalId: member.principalId, role: 'member', name: member.name,
  })
  await registry.resetPassword(space.id, original.principalId, member.principalId, 'fixture-self-reset')
  await expect(registry.login(space.id, member.name, 'fixture-self-reset')).resolves.toMatchObject({
    principalId: member.principalId, role: 'member',
  })
  await registry.resetPassword(space.id, ownerLogin.principalId, member.principalId, 'fixture-owner-reset')

  await expect(registry.resetPassword(space.id, peer.principalId, member.principalId, 'fixture-denied'))
    .rejects.toMatchObject({ code: 'forbidden', message: 'only the member or an owner can reset a password' })
  await expect(registry.resetPassword(space.id, ownerLogin.principalId, member.principalId, 'abc'))
    .rejects.toThrow('password must be at least 4 characters')
  await expect(registry.resetPassword(space.id, ownerLogin.principalId, other.principalId, 'fixture-denied'))
    .rejects.toThrow('has no password')
  await expect(registry.resetPassword(space.id, ownerLogin.principalId, 'missing-principal', 'fixture-denied'))
    .rejects.toThrow('has no password')

  const restored = await reopen(async () => {
    await backend.close()
    const disk = new SqliteStorageBackend(new Config({ path: join(directory, 'space.db') }))
    cleanups.push(() => disk.close())
    return disk
  })
  for (const former of ['fixture-original', 'fixture-self-reset', 'fixture-denied']) {
    await expect(restored.login(space.id, member.name, former)).rejects.toThrow('password does not match')
  }
  const current = await restored.login(space.id, member.name, 'fixture-owner-reset')
  expect(restored.whoami(current.token)).toEqual({
    spaceId: space.id, principalId: member.principalId, role: 'member', name: member.name,
  })
  await expect(restored.login(otherSpace.id, other.name, 'fixture-other')).resolves.toMatchObject({
    principalId: other.principalId, role: 'member',
  })
})

it('refuses Teams Sends outside the sender’s Space and conversation scope without reserving a receipt', async () => {
  const { registry, space, reopen } = await boot()
  const sender = await registry.inviteMember(space.id, null, 'Sender', 'member', 'fixture-sender')
  const recipient = await registry.inviteMember(space.id, null, 'Reviewer', 'member', 'fixture-reviewer')
  const otherSpace = await registry.createSpace('Other Space')
  const otherMember = await registry.inviteMember(otherSpace.id, null, 'Other member', 'member', 'fixture-other')
  const otherPage = await registry.createPage({ spaceId: otherSpace.id, title: 'Other context', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer agent', duty: 'Review',
    instructions: '', modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await registry.setAgentStatus(agent.id, 'paused')
  const request = { spaceId: space.id, actorId: sender.principalId, requestId: 'scope-check',
    targetPrincipalId: recipient.principalId, text: 'Review the source' }
  const refused = [
    [{ ...request, targetPrincipalId: otherMember.principalId }, 'the mentioned member is unavailable in this space'],
    [{ ...request, targetPrincipalId: agent.id }, 'the mentioned AI member cannot receive tasks'],
    [{ ...request, contextPageIds: [otherPage.page.id] }, 'message context belongs to another space'],
    [{ ...request, sourceSessionId: 'unbound-conversation' }, 'the source conversation is unavailable to this person'],
    [{ ...request, requestId: ' ' }, 'a Send requires a request id and message text'],
    [{ ...request, text: ' ' }, 'a Send requires a request id and message text'],
  ] as const
  for (const [send, message] of refused) {
    await expect(registry.reserveTeamDispatch(send)).rejects.toMatchObject({ code: 'page/forbidden', message })
  }

  const restored = await reopen()
  for (const requestId of new Set(refused.map(([send]) => send.requestId))) {
    const id = createHash('sha256').update(JSON.stringify([space.id, sender.principalId, requestId])).digest('hex')
    expect(() => restored.getTeamDispatch(id)).toThrow('the Send receipt is unavailable')
  }
  await expect(restored.reserveTeamDispatch(request)).resolves.toMatchObject({
    requestId: request.requestId, state: 'pending', taskPageId: null, targetPrincipalId: recipient.principalId,
  })
})

it('delivers a collaborator notice and activity only after the human recipient can read the task', async () => {
  const { registry, space, reopen } = await boot()
  const recipient = await registry.inviteMember(space.id, null, 'Collaborator', 'member', 'fixture-password')
  const peer = await registry.inviteMember(space.id, null, 'Other member', 'member', 'fixture-password')
  const sender = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: '',
    modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' },
    collaboratorIds: [recipient.principalId] })
  const task = await registry.createPage({ spaceId: space.id, title: 'Review measurements', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', assigneeAgentId: sender.id })
  await registry.setAudience(task.page.id, 'private', 'owner')
  registry.assertCollaborator(sender.id, recipient.principalId, 'owner')
  const text = 'Please verify the retained measurements. '.repeat(5).trim()
  const activities = { spaceId: space.id, actorId: 'owner', memberId: sender.id, limit: 20, cursor: null }
  await expect(registry.notifyTeamMember(space.id, sender.id, recipient.principalId, task.page.id, text))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'the recipient cannot read this discussion page' })
  expect(registry.teamActivity(activities).items.filter(item => item.action === 'collaborator-message')).toEqual([])
  const grant = { pageId: task.page.id, actorId: 'owner', granteePrincipalId: recipient.principalId,
    actions: ['read'] as const, expiresAt: null, previewId: null }
  await registry.share({ ...grant, previewId: await registry.share(grant) })
  expect(registry.snapshot(space.id, recipient.principalId).notices.filter(notice => notice.kind === 'mention')).toEqual([])
  const peerGrant = { ...grant, granteePrincipalId: peer.principalId }
  await registry.share({ ...peerGrant, previewId: await registry.share(peerGrant) })
  await registry.notifyTeamMember(space.id, sender.id, recipient.principalId, task.page.id, text)

  const restored = await reopen()
  expect(restored.snapshot(space.id, recipient.principalId).notices.filter(notice => notice.kind === 'mention')).toMatchObject([
    { pageId: task.page.id, recipientPrincipalId: recipient.principalId, summary: text.slice(0, 160), readAt: null, archivedAt: null },
  ])
  expect(restored.resolveReadableRevision(task.page.id, peer.principalId)?.id).toBe(task.revision.id)
  expect(restored.snapshot(space.id, peer.principalId).notices.filter(notice => notice.kind === 'mention')).toEqual([])
  expect(restored.teamActivity(activities).items.filter(item => item.action === 'collaborator-message')).toMatchObject([
    { actorId: sender.id, actorName: sender.name, target: { pageId: task.page.id, title: task.page.title }, detail: text },
  ])
  await restored.revoke(task.page.id, recipient.principalId)
  expect(restored.snapshot(space.id, recipient.principalId).notices.filter(notice => notice.kind === 'mention')).toEqual([])
  expect(restored.teamActivity({ ...activities, actorId: recipient.principalId }).items).toEqual([])
})

it('reserves one Teams Send for a member’s current conversation and exact readable context', async () => {
  const { registry, space, reopen } = await boot()
  const other = await registry.createSpace('Other Space')
  const sender = await registry.inviteMember(space.id, null, 'Sender', 'member', 'fixture-password')
  const recipient = await registry.inviteMember(space.id, null, 'Reviewer', 'member', 'fixture-password')
  await registry.setMember(other.id, sender.principalId, 'member')
  const agentInput = { duty: '', instructions: '', modelId: 'provider/model', toolPreset: 'read',
    mayOwnTasks: true, avatar: { kind: 'monogram' as const } }
  const local = await registry.upsertAgent({ ...agentInput, spaceId: space.id, name: 'Local analyst' })
  const foreign = await registry.upsertAgent({ ...agentInput, spaceId: other.id, name: 'Foreign analyst' })
  const conversation = { runId: null, purpose: 'conversation' as const, readablePageIds: [], writablePageIds: [],
    searchRootIds: [], includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null }
  await registry.bindWorkSet({ ...conversation, spaceId: other.id, aiMemberId: foreign.id, authorizedBy: sender.principalId,
    sessionId: 'foreign-conversation' })
  await registry.bindWorkSet({ ...conversation, spaceId: space.id, aiMemberId: local.id, authorizedBy: recipient.principalId,
    sessionId: 'reviewer-conversation' })
  await registry.bindWorkSet({ ...conversation, spaceId: space.id, aiMemberId: local.id, authorizedBy: sender.principalId,
    sessionId: 'previous-conversation' })
  await registry.bindWorkSet({ ...conversation, spaceId: space.id, aiMemberId: local.id, authorizedBy: sender.principalId,
    sessionId: 'sender-conversation' })
  const page = { spaceId: space.id, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' } as const
  const original = await registry.createPage({ ...page, title: 'Readings' })
  const alternate = await registry.createPage({ ...page, title: 'Other readings' })
  const hidden = await registry.createPage({ ...page, title: 'Private readings' })
  await registry.setAudience(hidden.page.id, 'private', 'owner')
  const send = { spaceId: space.id, actorId: sender.principalId, targetPrincipalId: recipient.principalId,
    requestId: 'send-from-conversation', text: 'Review the selected readings.', sourceSessionId: 'sender-conversation',
    contextPageIds: [original.page.id] }
  expect(registry.sessionBindings(sender.principalId).map(binding => binding.sessionId).sort())
    .toEqual(['foreign-conversation', 'previous-conversation', 'sender-conversation'])
  for (const sourceSessionId of ['foreign-conversation', 'reviewer-conversation']) {
    await expect(registry.reserveTeamDispatch({ ...send, sourceSessionId }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'the source conversation is unavailable to this person' })
  }
  await expect(registry.reserveTeamDispatch({ ...send, contextPageIds: [hidden.page.id] }))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'the page grant does not allow that' })
  const first = await registry.reserveTeamDispatch({ ...send, contextPageIds: [original.page.id, original.page.id] })
  expect(first).toMatchObject({ ...send, state: 'pending', taskPageId: null })

  const restored = await reopen()
  expect(await restored.reserveTeamDispatch(send)).toEqual(first)
  for (const changed of [{ contextPageIds: [alternate.page.id] }, { sourceSessionId: 'previous-conversation' }]) {
    await expect(restored.reserveTeamDispatch({ ...send, ...changed }))
      .rejects.toMatchObject({ code: 'page/revision-conflict', message: 'this Send request id already identifies a different message' })
  }
  await restored.setAudience(local.pageId, 'private', 'owner')
  await expect(restored.reserveTeamDispatch(send))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'the source conversation is unavailable to this person' })
  expect(restored.getTeamDispatch(first.id)).toEqual(first)
})

it.each(['sqlite', 'json'] as const)('persists Teams members, exact Send identities and live space scope in %s', async (kind) => {
  const { registry, space, reopen } = await boot(kind)
  const human = await registry.inviteMember(space.id, null, 'Researcher', 'member', 'secret')
  await registry.setMemberResponsibility(space.id, human.principalId, 'Verify experiment results', 'owner', { displayName: 'Senior researcher', avatar: { kind: 'emoji', value: '🔬' } })
  const ai = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: 'Use measured evidence.',
    modelId: 'provider/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' }, collaboratorIds: [human.principalId] })
  expect(ai).toMatchObject({ readableScope: 'space', writableScope: 'space', collaboratorIds: [human.principalId] })
  const request = { spaceId: space.id, actorId: 'owner', requestId: 'committed-send', targetPrincipalId: human.principalId,
    text: '@Researcher Verify the measured values.\nPreserve this exact instruction.', attachments: [{ type: 'image' as const, mediaType: 'image/png' as const, data: 'AA==' }] }
  const [first, duplicate] = await Promise.all([registry.reserveTeamDispatch(request), registry.reserveTeamDispatch(request)])
  expect(duplicate.id).toBe(first.id)
  await expect(registry.reserveTeamDispatch({ ...request, attachments: [] })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  await expect(registry.reserveTeamDispatch({ ...request, text: 'different' })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  const [pageId, samePageId] = await Promise.all([registry.prepareTeamTask(first.id), registry.prepareTeamTask(first.id)])
  expect(samePageId).toBe(pageId)
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === pageId)).toMatchObject({
    objective: request.text, ownerPrincipalId: human.principalId })
  expect(registry.getPage(pageId)).toMatchObject({ kind: 'task', status: 'queued', assigneeAgentId: null })
  await registry.updateTeamDispatch(first.id, { state: 'sent' })
  const work = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: human.principalId, aiMemberId: ai.id,
    runId: null, sessionId: 'scoped-team-session', purpose: 'conversation', readablePageIds: [], writablePageIds: [],
    searchRootIds: [], spaceReadable: true, spaceWritable: true, includeChildren: false, followReferences: false,
    toolPreset: 'write', maxTokens: null, instruction: null })
  const page = await registry.createPage({ spaceId: space.id, actorId: human.principalId, title: 'Later page', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain' })
  expect(registry.listWorkSetPages(work.id, null).map(item => item.pageId)).toContain(page.page.id)
  registry.assertWorkSetPage(work.id, page.page.id, 'write')
  const otherSpace = await registry.createSpace('Other space')
  const other = await registry.createPage({ spaceId: otherSpace.id, title: 'Other', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  expect(() => { registry.assertWorkSetPage(work.id, other.page.id, 'read') }).toThrow('execution scope')
  await registry.updatePage(page.page.id, { aclMode: 'restrict' })
  expect(registry.listWorkSetPages(work.id, null).map(item => item.pageId)).not.toContain(page.page.id)
  expect(() => { registry.assertWorkSetPage(work.id, page.page.id, 'write') }).toThrow('execution scope')
  const restored = await reopen()
  expect(restored.getTeamDispatch(first.id)).toMatchObject({ state: 'sent', taskPageId: pageId, text: request.text, attachments: request.attachments })
  expect(restored.listTeamDispatches(space.id, 'owner')).toEqual([{
    id: first.id, requestId: request.requestId, targetPrincipalId: human.principalId, taskPageId: pageId, runId: null,
    state: 'sent', updatedAt: restored.getTeamDispatch(first.id).updatedAt,
  }])
  expect(restored.listTeamDispatches(space.id, human.principalId)).toEqual([])
  expect(() => restored.listTeamDispatches(space.id, 'outside')).toThrow('not a member')
  expect(restored.getPrincipal(human.principalId)).toMatchObject({ displayName: 'Senior researcher', avatar: { kind: 'emoji', value: '🔬' } })
  expect((await restored.reserveTeamDispatch(request)).id).toBe(first.id)
  expect(await restored.prepareTeamTask(first.id)).toBe(pageId)
  expect(restored.listMembers(space.id).find(member => member.principalId === human.principalId)?.responsibility).toBe('Verify experiment results')
})

it('filters activity before pagination and records the actual affected task or file', async () => {
  const { ctx, registry, space } = await boot()
  const at = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(at)
    await registry.setMember(space.id, 'reader', 'member')
    const visible = await registry.createPage({ spaceId: space.id, actorId: 'reader', title: 'Visible', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain' })
    const hidden = await registry.createPage({ spaceId: space.id, title: 'Private', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.updatePage(hidden.page.id, { aclMode: 'restrict' })
    vi.setSystemTime(at + 1)
    await registry.recordTeamActivity(space.id, 'reader', 'review-result', visible.page.id, 'Checked measured values')
    vi.setSystemTime(at + 2)
    await registry.recordTeamActivity(space.id, 'owner', 'private-result', hidden.page.id, 'Secret result')
    const first = registry.teamActivity({ spaceId: space.id, actorId: 'reader', limit: 1, cursor: null, memberId: 'reader' })
    expect(first.items).toHaveLength(1)
    expect(first.items[0]).toMatchObject({ action: 'review-result', detail: 'Checked measured values',
      target: { pageId: visible.page.id } })
    const all = registry.teamActivity({ spaceId: space.id, actorId: 'reader', limit: 100, cursor: null })
    expect(all.items.some(item => item.action === 'private-result')).toBe(false)
    expect(registry.teamActivity({ spaceId: space.id, actorId: 'reader', limit: 100,
      cursor: first.items[0]!.id, memberId: 'reader' }).items
      .some(item => item.id === first.items[0]!.id)).toBe(false)
    const removed: string[] = []
    const stop = ctx.on('space/changed', ({ spaceId, reason }) => {
      if (spaceId === space.id && reason === 'member') {
        expect(registry.listMembers(space.id).some(member => member.principalId === 'reader')).toBe(false)
        removed.push(reason)
      }
    })
    await registry.removeMember(space.id, 'owner', 'reader')
    stop()
    expect(removed).toEqual(['member'])
    expect(() => registry.teamActivity({ spaceId: space.id, actorId: 'reader', limit: 1, cursor: null })).toThrow('membership')
  } finally {
    vi.useRealTimers()
  }
})

it('validates human responsibility and updates reciprocal human and AI collaborators', async () => {
  const { registry, space, reopen } = await boot()
  const person = await registry.inviteMember(space.id, null, 'Researcher', 'member', 'fixture-password')
  const peer = await registry.inviteMember(space.id, null, 'Reviewer', 'member', 'fixture-password')
  const inactive = await registry.inviteMember(space.id, null, 'Former reviewer', 'member', 'fixture-password')
  await registry.removeMember(space.id, 'owner', inactive.principalId)
  const other = await registry.createSpace('Other Space')
  const foreign = await registry.inviteMember(other.id, null, 'External reviewer', 'member', 'fixture-password')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const settings = { collaboratorIds: [peer.principalId, agent.id, peer.principalId], roleDescription: 'Verify measurements.' }
  const members = registry.listMembers(space.id)
  for (const unavailable of [person.principalId, inactive.principalId, foreign.principalId]) {
    await expect(registry.setMemberResponsibility(space.id, person.principalId, 'Check', person.principalId,
      { ...settings, collaboratorIds: [peer.principalId, unavailable] }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'select another active space collaborator' })
  }
  for (const [responsibility, roleDescription] of [['r'.repeat(81), settings.roleDescription], ['Check', 'd'.repeat(4001)]] as const) {
    await expect(registry.setMemberResponsibility(space.id, person.principalId, responsibility, person.principalId,
      { ...settings, roleDescription }))
      .rejects.toMatchObject({ code: 'page/forbidden', message: 'member responsibility or description is too long' })
  }
  await expect(registry.setMemberResponsibility(space.id, inactive.principalId, 'Check', 'owner'))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'select an existing human member in this space' })
  await expect(registry.setMemberResponsibility(space.id, agent.id, 'Check', 'owner'))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'select an existing human member in this space' })
  expect(registry.listMembers(space.id)).toEqual(members)
  expect(registry.getAgent(agent.id)?.collaboratorIds).toEqual([])

  const responsibility = 'Verify measurements'
  const saved = await registry.setMemberResponsibility(space.id, person.principalId, responsibility, person.principalId, settings)
  expect(saved).toMatchObject({ responsibility, roleDescription: settings.roleDescription, collaboratorIds: [peer.principalId, agent.id] })
  const restored = await reopen()
  const membership = (id: string) => restored.listMembers(space.id).find(member => member.principalId === id)
  expect(membership(person.principalId)).toEqual(saved)
  expect(membership(peer.principalId)?.collaboratorIds).toEqual([person.principalId])
  expect(restored.getAgent(agent.id)?.collaboratorIds).toEqual([person.principalId])
  await restored.setMemberResponsibility(space.id, person.principalId, responsibility, person.principalId, { collaboratorIds: [] })
  expect(membership(person.principalId)?.collaboratorIds).toEqual([])
  expect(membership(peer.principalId)?.collaboratorIds).toEqual([])
  expect(restored.getAgent(agent.id)?.collaboratorIds).toEqual([])
})

it('clears a reciprocal link after a partial agent write loses its peer', async () => {
  const { registry, space, directory, reopen } = await boot()
  const person = await registry.inviteMember(space.id, null, 'Researcher', 'member', 'fixture-password')
  const agentId = 'partial-membership-agent'
  using database = new DatabaseSync(join(directory, 'space.db'))
  database.exec(`CREATE TRIGGER reject_new_agent_membership BEFORE INSERT ON u_space_members
    WHEN json_extract(NEW.value, '$.principalId') = 'partial-membership-agent'
    BEGIN SELECT RAISE(ABORT, 'new agent membership unavailable'); END`)
  try {
    await expect(registry.upsertAgent({ agentId, spaceId: space.id, name: 'Interrupted analyst', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' },
      collaboratorIds: [person.principalId] })).rejects.toThrow('new agent membership unavailable')
  } finally {
    database.exec('DROP TRIGGER reject_new_agent_membership')
  }

  const restored = await reopen()
  const membership = database.prepare("SELECT value FROM u_space_members WHERE json_extract(value, '$.principalId') = ?")
  const member = () => restored.listMembers(space.id).find(item => item.principalId === person.principalId)
  const interrupted = restored.getAgent(agentId)
  if (interrupted === undefined) throw new Error('The prior agent write must survive the membership failure')
  expect(interrupted.collaboratorIds).toEqual([person.principalId])
  expect(member()?.collaboratorIds).toEqual([agentId])
  expect(membership.get(agentId)).toBeUndefined()

  expect(await restored.deletePage(interrupted.pageId)).toBe(true)
  expect(restored.getAgent(agentId)).toBeUndefined()
  expect(membership.get(agentId)).toBeUndefined()
  expect(member()?.collaboratorIds).toEqual([agentId])
  const saved = await restored.setMemberResponsibility(space.id, person.principalId, 'Check measurements',
    person.principalId, { collaboratorIds: [] })
  expect(saved.collaboratorIds).toEqual([])
  expect(member()).toEqual(saved)
  const durable = database.prepare(
    "SELECT json_extract(value, '$.collaboratorIds') AS collaborators FROM u_space_members WHERE json_extract(value, '$.principalId') = ?",
  ).get(person.principalId)
  expect(durable).toEqual({ collaborators: '[]' })
})

it('keeps collaborator selection mutual and refuses inactive or cross-space recipients', async () => {
  const { registry, space } = await boot()
  const settings = { spaceId: space.id, duty: '', instructions: '', modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true,
    avatar: { kind: 'monogram' as const } }
  const a = await registry.upsertAgent({ ...settings, name: 'First' })
  const b = await registry.upsertAgent({ ...settings, name: 'Second', collaboratorIds: [a.id] })
  expect(registry.getAgent(a.id)?.collaboratorIds).toEqual([b.id])
  registry.assertCollaborator(a.id, b.id, 'owner')
  await registry.upsertAgent({ ...settings, name: a.name, agentId: a.id, collaboratorIds: [] })
  expect(registry.getAgent(b.id)?.collaboratorIds).toEqual([])
  expect(() => { registry.assertCollaborator(a.id, b.id, 'owner') }).toThrow('collaborator')
  const other = await registry.createSpace('Other')
  const foreign = await registry.upsertAgent({ ...settings, spaceId: other.id, name: 'Foreign' })
  await expect(registry.upsertAgent({ ...settings, name: a.name, agentId: a.id, collaboratorIds: [foreign.id] }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
})

it.each(['sqlite', 'json'] as const)('keeps %s workspace refreshes independent of unreferenced revision bodies and pages history on demand', async (kind) => {
  const { registry, space } = await boot(kind)
  const document = 'Research paragraph with equations and measured values.\n'.repeat(400)
  const created = await registry.createPage({ spaceId: space.id, title: 'Long document', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: document })
  let current = created.revision
  const versions = [current]
  for (let index = 1; index <= 24; index += 1) {
    current = await registry.appendRevision(created.page.id, current.id, { text: `${document}\nRevision ${index}` })
    versions.push(current)
  }
  const compact = registry.snapshot(space.id)
  expect(compact.revisions.filter(revision => revision.pageId === created.page.id).map(revision => revision.id)).toEqual([current.id])
  expect(registry.listRevisions(created.page.id)).toHaveLength(25)
  const first = registry.pageRevisions(created.page.id, 'owner', 5, null)
  expect(first.items.map(revision => revision.sequence)).toEqual([25, 24, 23, 22, 21])
  expect(first.items.every(revision => !('text' in revision) && !('blocks' in revision))).toBe(true)
  expect(JSON.stringify(first).length).toBeLessThan(document.length)
  await registry.appendRevision(created.page.id, current.id, { text: `${document}\nConcurrent new version` })
  const second = registry.pageRevisions(created.page.id, 'owner', 5, first.nextBeforeSequence)
  expect(second.items.map(revision => revision.sequence)).toEqual([20, 19, 18, 17, 16])
  const pinned = versions[7]!
  await registry.addComment({ pageId: created.page.id, revisionId: pinned.id, anchor: 'page', body: 'Discuss this exact version',
    authorId: 'owner', mentionedPrincipalIds: [] })
  const pinnedSnapshot = registry.snapshot(space.id)
  expect(pinnedSnapshot.revisions.map(revision => revision.id)).toContain(pinned.id)
  expect(pinnedSnapshot.revisions.map(revision => revision.id)).toContain(pinned.predecessorId)
  expect(pinnedSnapshot.revisions.filter(revision => revision.pageId === created.page.id)).toHaveLength(3)
  await registry.setMember(space.id, 'pinned-reader', 'guest')
  await registry.updatePage(created.page.id, { aclMode: 'restrict' })
  const share = { pageId: created.page.id, granteePrincipalId: 'pinned-reader', actions: ['read' as const],
    pinRevisionId: pinned.id, expiresAt: null, actorId: 'owner', previewId: null }
  const previewId = await registry.share(share)
  if (previewId !== null) await registry.share({ ...share, previewId })
  expect(registry.pageRevisions(created.page.id, 'pinned-reader', 5, null).items.map(revision => revision.id)).toEqual([pinned.id])
  expect(registry.resolveReadableRevision(created.page.id, 'pinned-reader', current.id)).toBeUndefined()
})

it('refuses to publish project data from another Space as a local project', async () => {
  const { registry, space, reopen } = await boot()
  const foreign = await registry.createSpace('Other Space')
  const project = await registry.applyProject({ spaceId: foreign.id, actorId: 'owner', action: 'create',
    requestId: 'foreign-project', project: { title: 'Source project' } })
  const source = registry.getPage(project.projectId)
  if (source?.project === undefined) throw new Error('The source project must be retained')
  const localPages = registry.snapshot(space.id).pages
  await expect(registry.createPage({ spaceId: space.id, actorId: 'owner', requestId: 'local-project',
    title: 'Local project', kind: 'organization', organizationRole: 'project', bodyKind: 'prose',
    mediaType: 'text/plain', initialProject: source.project })).rejects.toMatchObject({
    code: 'page/forbidden', message: 'logical project creation requires its page, actor, space, and request identity',
  })
  const restored = await reopen()
  expect(restored.snapshot(space.id).pages).toEqual(localPages)
  expect(restored.getPage(project.projectId)).toEqual(source)
})

it('rechecks task ownership when the assigned agent pauses after revision preparation', async () => {
  const { ctx, registry, space, reopen } = await boot()
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Analyst', duty: 'Analyze', instructions: '',
    modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const input = { spaceId: space.id, actorId: 'owner', title: 'Compare measurements', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Compare the measured values.', assigneeAgentId: agent.id,
    taskAgreement: { requestId: 'paused-during-preparation', objective: 'Compare measurements', acceptanceCriteria: 'Cite the input' } } as const
  let preparedRevisionId: string | undefined
  let pausing: ReturnType<SpaceRegistry['setAgentStatus']> | undefined
  const stop = ctx.on('domain/changed', (change) => {
    if (change.domain !== 'space' || change.table !== 'revisions' || change.operation !== 'put' || pausing !== undefined) return
    preparedRevisionId = change.key
    pausing = registry.setAgentStatus(agent.id, 'paused')
  })
  try {
    await expect(registry.createPage(input)).rejects.toMatchObject({
      code: 'page/forbidden', message: 'the assigned agent cannot own a task in this space',
    })
  } finally {
    stop()
    await pausing
  }
  expect(preparedRevisionId).toBeTypeOf('string')
  expect(registry.getAgent(agent.id)?.status).toBe('paused')
  expect(registry.snapshot(space.id).pages.filter(page => page.kind === 'task')).toEqual([])

  const restored = await reopen()
  expect(restored.getAgent(agent.id)?.status).toBe('paused')
  expect(restored.snapshot(space.id).pages.filter(page => page.kind === 'task')).toEqual([])
  await restored.setAgentStatus(agent.id, 'active')
  const created = await restored.createPage(input)
  expect(created.revision.id).toBe(preparedRevisionId)
  expect(restored.snapshot(space.id).pages.filter(page => page.kind === 'task').map(page => page.id)).toEqual([created.page.id])
})

it('preserves distinct agent names and the original owner of an occupied Session', async () => {
  const { registry, space, reopen } = await boot()
  const input = { spaceId: space.id, duty: '', instructions: '', modelId: 'fixture/model',
    toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } } as const
  const first = await registry.upsertAgent({ ...input, name: 'First analyst' })
  const second = await registry.upsertAgent({ ...input, name: 'Second analyst' })
  const sessionId = 'first-analyst-conversation'
  await registry.attachAgentSession(first.id, sessionId)
  await expect(registry.upsertAgent({ ...input, name: first.name })).rejects.toThrow("agent name 'First analyst' is already used")
  await expect(registry.attachAgentSession(second.id, sessionId)).rejects.toMatchObject({
    code: 'forbidden', message: 'a session already belongs to a task or another AI member',
  })

  const restored = await reopen()
  expect(restored.listAgents(space.id).map(agent => agent.id).sort()).toEqual([first.id, second.id].sort())
  expect(restored.getAgent(first.id)).toMatchObject({ name: first.name, sessionId })
  expect(restored.getAgent(second.id)).toMatchObject({ name: second.name, sessionId: null })
})

it('rejects a write grant pinned to a retained revision without exposing that page', async () => {
  const { registry, space, reopen } = await boot()
  const reader = await registry.inviteMember(space.id, null, 'Reviewer', 'guest', 'fixture-password')
  const { page, revision } = await registry.createPage({ spaceId: space.id, title: 'Reviewed page', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Exact reviewed bytes' })
  const request = { pageId: page.id, actorId: 'owner', granteePrincipalId: reader.principalId, actions: ['write'],
    pinRevisionId: revision.id, expiresAt: null, previewId: null } as const
  const previewId = await registry.share(request)
  if (previewId === null) throw new Error('Sharing the page requires confirmation')
  await expect(registry.share({ ...request, previewId })).rejects.toMatchObject({
    code: 'page/forbidden', message: 'a revision pin grants read access to that page revision only',
  })

  const restored = await reopen()
  expect(restored.resolveReadableRevision(page.id, reader.principalId, revision.id)).toBeUndefined()
  expect(() => { restored.assertPageAction(page.id, reader.principalId, 'write') }).toThrow('the page grant does not allow that')
  expect(restored.listReceipts(space.id)).toContainEqual(expect.objectContaining({
    operation: 'share', previewId, status: 'denied',
    items: [expect.objectContaining({ targetId: page.id, errorCode: 'page/forbidden' })],
  }))
})

it('requires an exact read pin and keeps manual work fenced by a private ancestor', async () => {
  const { registry, space, reopen } = await boot()
  const human = await registry.inviteMember(space.id, null, 'Reviewer', 'member', 'fixture-password')
  const dispatch = await registry.reserveTeamDispatch({ spaceId: space.id, actorId: 'owner', targetPrincipalId: human.principalId,
    requestId: 'private-review', text: 'Review the measurements.' })
  const pageId = await registry.prepareTeamTask(dispatch.id)
  const task = registry.getPage(pageId)
  if (task === undefined) throw new Error('The assigned task must be retained')
  expect(registry.humanTaskActions(pageId, human.principalId)).toEqual(['start'])
  const folder = await registry.createPage({ spaceId: space.id, title: 'Private folder',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.movePage(pageId, folder.page.id, null, 'owner')
  await registry.setAudience(folder.page.id, 'private', 'owner')
  const share = { pageId, actorId: 'owner', granteePrincipalId: human.principalId, actions: ['read'], expiresAt: null,
    previewId: null } as const
  const invalid = { ...share, pinRevisionId: folder.revision.id }
  const invalidPreview = await registry.share(invalid)
  await expect(registry.share({ ...invalid, previewId: invalidPreview })).rejects.toMatchObject({
    code: 'page/forbidden', message: 'a revision pin grants read access to that page revision only',
  })
  expect(registry.resolveReadableRevision(pageId, human.principalId)).toBeUndefined()

  const valid = { ...share, pinRevisionId: task.headRevisionId }
  const previewId = await registry.share(valid)
  if (previewId !== null) await registry.share({ ...valid, previewId })
  const restored = await reopen()
  expect(restored.resolveReadableRevision(pageId, human.principalId)?.id).toBe(task.headRevisionId)
  expect(restored.resolveReadableRevision(folder.page.id, human.principalId)).toBeUndefined()
  expect(restored.humanTaskActions(pageId, human.principalId)).toEqual([])
  await expect(restored.advanceHumanTask({ pageId, actorId: human.principalId, action: 'start' }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(restored.getPage(pageId)?.status).toBe('queued')
})

it('rejects native execution of a human assignment even when another task has a run', async () => {
  const { registry, space, reopen } = await boot()
  const nativeTask = await registry.createPage({ spaceId: space.id, title: 'Collect measurements',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.transitionTask(nativeTask.page.id, 'queued', 'owner')
  const { run } = await registry.startRun({ taskPageId: nativeTask.page.id, ownerPrincipalId: 'owner',
    toolPreset: 'read', readablePageIds: [], actorId: 'owner' })
  const human = await registry.inviteMember(space.id, null, 'Reviewer', 'member', 'secret')
  const dispatch = await registry.reserveTeamDispatch({ spaceId: space.id, actorId: 'owner', targetPrincipalId: human.principalId,
    requestId: 'manual-review', text: 'Review the collected measurements.' })
  const taskPageId = await registry.prepareTeamTask(dispatch.id)
  expect(registry.humanTaskActions(taskPageId, human.principalId)).toEqual(['start'])
  const before = registry.getPage(taskPageId)
  await expect(registry.startRun({ taskPageId, ownerPrincipalId: human.principalId, actorId: 'owner',
    readablePageIds: [], toolPreset: 'read' }))
    .rejects.toMatchObject({
      code: 'forbidden', message: 'human assignments use manual task actions; select an AI member for native execution',
    })

  const restored = await reopen()
  expect(restored.getPage(taskPageId)).toEqual(before)
  expect(restored.snapshot(space.id).runs).toMatchObject([{ id: run.id, taskPageId: nativeTask.page.id }])
  expect(restored.humanTaskActions(taskPageId, human.principalId)).toEqual(['start'])
})

it.each(['sqlite', 'json'] as const)('keeps human work and independent acceptance durable without native executions in %s', async (kind) => {
  const { registry, space, reopen } = await boot(kind)
  const human = await registry.inviteMember(space.id, null, 'Reviewer', 'member', 'secret')
  const colleague = await registry.inviteMember(space.id, null, 'Colleague', 'member', 'secret')
  const send = await registry.reserveTeamDispatch({ spaceId: space.id, actorId: 'owner', targetPrincipalId: human.principalId,
    requestId: 'manual-work', text: 'Review the measured output.' })
  const pageId = await registry.prepareTeamTask(send.id)
  expect(() => { registry.assertPageAction(pageId, human.principalId, 'write') }).toThrow()
  expect(registry.humanTaskActions(pageId, human.principalId)).toEqual(['start'])
  expect(registry.humanTaskActions(pageId, colleague.principalId)).toEqual([])
  await expect(registry.advanceHumanTask({ pageId, actorId: human.principalId, action: 'submit', note: 'Too early' })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.advanceHumanTask({ pageId, actorId: colleague.principalId, action: 'start' })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.startRun({ taskPageId: pageId, ownerPrincipalId: human.principalId, actorId: 'owner', readablePageIds: [], toolPreset: 'write' }))
    .rejects.toMatchObject({ code: 'forbidden' })
  await registry.advanceHumanTask({ pageId, actorId: human.principalId, action: 'start' })
  expect(registry.getPage(pageId)?.status).toBe('running')
  expect(registry.humanTaskActions(pageId, human.principalId)).toEqual(['submit'])
  await expect(registry.advanceHumanTask({ pageId, actorId: human.principalId, action: 'submit' })).rejects.toMatchObject({ code: 'forbidden' })
  const current = registry.getSpace(space.id)!
  await registry.updateSettings(space.id, current.settings.revision, { memberCanWriteOwn: false })
  expect(registry.humanTaskActions(pageId, human.principalId)).toEqual([])
  await expect(registry.advanceHumanTask({ pageId, actorId: human.principalId, action: 'submit', note: 'Review evidence' })).rejects.toMatchObject({ code: 'page/forbidden' })
  await registry.updateSettings(space.id, registry.getSpace(space.id)!.settings.revision, { memberCanWriteOwn: true })
  await registry.updatePage(pageId, { aclMode: 'restrict' })
  expect(registry.humanTaskActions(pageId, human.principalId)).toEqual([])
  await registry.updatePage(pageId, { aclMode: 'inherit' })
  await registry.advanceHumanTask({ pageId, actorId: human.principalId, action: 'submit', note: 'Compared the measured values and checked the output.' })
  expect(registry.getPage(pageId)?.status).toBe('review')
  expect(registry.humanTaskActions(pageId, 'owner')).toEqual(['accept'])
  expect(registry.humanTaskActions(pageId, human.principalId)).toEqual([])
  await expect(registry.advanceHumanTask({ pageId, actorId: human.principalId, action: 'accept', note: 'Self acceptance' })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.advanceHumanTask({ pageId, actorId: 'owner', action: 'accept' })).rejects.toMatchObject({ code: 'forbidden' })
  await registry.advanceHumanTask({ pageId, actorId: 'owner', action: 'accept', note: 'Independently checked the submitted evidence.' })
  const snapshot = registry.snapshot(space.id)
  expect(snapshot.runs).toEqual([])
  expect(snapshot.acceptances).toEqual([])
  expect(snapshot.taskMeta.find(meta => meta.pageId === pageId)).toMatchObject({ acceptedBy: 'owner', acceptedAt: anyString,
    humanTask: { startedAt: anyString, submission: { submittedBy: human.principalId, note: 'Compared the measured values and checked the output.' },
      acceptance: { acceptedBy: 'owner', note: 'Independently checked the submitted evidence.' } } })
  const restored = await reopen()
  expect(restored.getPage(pageId)?.status).toBe('done')
  expect(restored.snapshot(space.id).taskMeta.find(meta => meta.pageId === pageId)?.humanTask?.acceptance?.note).toBe('Independently checked the submitted evidence.')
  expect(restored.teamActivity({ spaceId: space.id, actorId: 'owner', memberId: human.principalId, limit: 20, cursor: null }).items
    .map(item => item.action)).toContain('human-task-submit')
})


it('records actual member objects for role changes and removal while omitting unknown or foreign targets', async () => {
  const { registry, space } = await boot()
  const person = await registry.inviteMember(space.id, null, 'Reviewer', 'member', 'secret')
  await registry.setRole(space.id, 'owner', person.principalId, 'admin')
  await registry.removeMember(space.id, 'owner', person.principalId)
  const activity = registry.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 100, cursor: null }).items
  expect(activity).toContainEqual(expect.objectContaining({ actorId: 'owner', action: 'set-role', target: null,
    detail: `Reviewer (${person.principalId}): succeeded: member → admin`, at: anyString }))
  expect(activity).toContainEqual(expect.objectContaining({ actorId: 'owner', action: 'remove-member', target: null,
    detail: `Reviewer (${person.principalId}): succeeded: removed`, at: anyString }))
  const foreignSpace = await registry.createSpace('Foreign directory')
  const foreign = await registry.inviteMember(foreignSpace.id, null, 'Foreign private name', 'member', 'secret')
  const before = registry.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 100, cursor: null }).items.length
  const result = await registry.executeBatch({ spaceId: space.id, actorId: 'owner', ops: [
    { kind: 'trash', pageId: 'unknown-private-object' }, { kind: 'trash', pageId: foreign.principalId },
  ] })
  expect(result.status).toBe('failed')
  const after = registry.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 100, cursor: null }).items
  expect(after).toHaveLength(before)
  expect(after.some(item => item.detail.includes('Foreign private name') || item.detail.includes('unknown-private-object'))).toBe(false)
})

it.each(['json', 'sqlite'] as const)('reopens %s logical projects, active formal plans, and multi-project task relations', async (storageKind) => {
  const { registry, space, reopen } = await boot(storageKind)
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
    action: 'create', project: { title: 'Logical project' } })
  const task = (await registry.createPage({ spaceId: space.id, title: 'Linked task', actorId: 'owner',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })).page
  await registry.relateTask({ taskPageId: task.id, actorId: 'owner', requestId: 'relations', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'draft', expectedRevision: 0,
    action: 'create_draft', plan: { goal: 'Verified outcome', phases: [], milestones: [
      { id: 'verified', title: 'Verified', phaseId: null, acceptance: ['Reviewed evidence'], taskIds: [] }], acceptanceRules: [], taskBlueprints: [] } })
  const activate = { ownerPageId: project.projectId, actorId: 'owner', requestId: 'activate', expectedRevision: 1,
    action: 'activate' as const }
  await registry.applyPlan(activate)
  const restored = await reopen()
  expect(restored.projectOverview(project.projectId, 'owner')).toMatchObject({ title: 'Logical project', taskIds: [task.id],
    progress: { accepted: 0, planned: 1, ratio: 0 } })
  expect(restored.taskRelations(task.id, 'owner')).toMatchObject({ revision: 1, projectIds: [project.projectId] })
  expect(await restored.applyPlan(activate)).toMatchObject({ revision: 2, activeVersion: 1 })
  expect(restored.snapshot(space.id).pages.find(page => page.id === project.projectId)?.project).toBeUndefined()
})


it.each(['json', 'sqlite'] as const)('reopens explicit submitted prerequisites through %s storage', async (storageKind) => {
  const { registry, space, reopen } = await boot(storageKind)
  const source = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  const reviewer = await registry.createPage({ spaceId: space.id, title: 'Reviewer', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.relateTask({ taskPageId: reviewer.page.id, actorId: 'owner', requestId: 'review-prerequisite', expectedRevision: 0,
    dependencies: [{ taskId: source.page.id, requires: 'submitted' }] })
  const restored = await reopen()
  expect(restored.taskRelations(reviewer.page.id, 'owner')).toMatchObject({ dependencyTaskIds: [source.page.id],
    dependencies: [{ taskId: source.page.id, requires: 'submitted' }] })
  expect(restored.snapshot(space.id).dependencies).toContainEqual(expect.objectContaining({
    fromTaskPageId: reviewer.page.id, toTaskPageId: source.page.id, requires: 'submitted' }))
})

it('announces durable member removal even if the later audit write fails', async () => {
  const { backend, registry, space, reopen } = await boot('json')
  const member = await registry.inviteMember(space.id, 'owner', 'Reader', 'member', 'fixture-password')
  const login = await registry.login(space.id, member.name, 'fixture-password')
  const auditFailure = new Error('audit unavailable')
  const openSpace = backend.kv.open.bind(backend.kv)
  const onOpen = vi.spyOn(backend.kv, 'open').mockImplementation(async (descriptor) => {
    const unit = await openSpace(descriptor)
    const update = unit.putRecord.bind(unit)
    vi.spyOn(unit, 'putRecord').mockImplementation(async (table, key, value) => {
      if (table === 'audits') throw auditFailure
      await update(table, key, value)
    })
    return unit
  })
  try {
    const observed = vi.fn()
    const restored = await reopen(undefined, (next) => {
      next.on('space/changed', ({ reason }) => {
        if (reason === 'member') observed(next.spaceRegistry.listMembers(space.id).some(item => item.principalId === member.principalId))
      })
    })
    await expect(restored.removeMember(space.id, 'owner', member.principalId)).rejects.toThrow(auditFailure)
    expect(observed).toHaveBeenCalledExactlyOnceWith(false)
    expect(restored[resolvePeerLogin](login.token)).toBeUndefined()
  } finally {
    onOpen.mockRestore()
  }
})
