import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { SpaceRevisionConflictError, SpaceStateError, mentionedAgent, resolvePeerLogin } from '../src/index.ts'
import { agentRecord, blobRecord, commentRecord, credentialRecord, grantRecord, loginRecord, memberRecord, memberRole, pageRecord, principalRecord, receiptRecord, referenceRecord, revisionRecord, runRecord, spaceDomainSpec, spaceRecord, taskMetaRecord, workSetRecord } from '../src/spec.ts'
import { AcceptanceConsumerId } from '../src/acceptance-outbox-records.ts'
import { pageReferences } from '../src/references.ts'
import { detailedBuckets, overdueCount, taskBuckets, taskProgress, transitionTask } from '../src/tasks.ts'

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

describe('mention, links, and task arithmetic', () => {
  it('matches the longest @name at a boundary and ignores a name glued to the previous character', () => {
    const agents = [
      { id: 'short', name: '记' },
      { id: 'long', name: '记录员' },
      { id: 'blank', name: '' },
    ]
    expect(mentionedAgent('没有', agents)).toBeNull()
    expect(mentionedAgent('x@记录员', agents)).toBeNull()
    expect(mentionedAgent('x@记录员 @记录员', agents)?.id).toBe('long')
    expect(mentionedAgent('@记录员请处理', agents)?.id).toBe('long')
    expect(memberRole.parse('viewer')).toBe('guest')
    expect(memberRole.parse('owner')).toBe('owner')
    expect(receiptRecord.parse({
      spaceId: 's', operation: 'x', actorId: 'a', status: 'denied',
      items: [{ targetId: 't', result: 'denied', message: 'm' }], createdAt: 't',
    }).status).toBe('denied')
    expect(spaceRecord.parse({ title: '旧', mountWorkspaceId: null, archived: false, createdAt: 't', updatedAt: 't' }).settings.agentDefaultRead).toBe('none')
    expect(pageRecord.parse({
      spaceId: 's', title: '页', kind: 'content', parentId: null, bodyKind: 'prose', mediaType: 'text/plain',
      mountRelativePath: null, status: null, assigneeAgentId: null, sessionId: null, weight: null,
      organizationRole: null, lifecycle: 'active', favorite: false, orderKey: 'a', dueAt: null, aclMode: 'inherit',
      tags: [], headRevisionId: 'r', createdAt: 't', updatedAt: 't',
    }).createdBy).toBeNull()
    expect(revisionRecord.parse({ pageId: 'p', sequence: 1, predecessorId: null, mediaType: 'text/plain', text: 'a', digest: null, createdAt: 't' }).origin).toBe('edit')
    expect(agentRecord.parse({
      spaceId: 's', pageId: 'p', name: '记', duty: '', instructions: '', instructionsRevision: 1, modelId: 'm',
      toolPreset: 'read', mayOwnTasks: true, access: 'user', sessionId: null, avatar: { kind: 'monogram' }, updatedAt: 't',
    }).status).toBe('active')
    expect(commentRecord.parse({
      pageId: 'p', revisionId: 'r', anchor: 'page', body: '评', authorId: 'a', mentionAgentId: null, parentId: null,
      sessionId: null, replyState: 'none', replyError: null, createdAt: 't',
    }).anchorUnit).toBe('char')
    expect(referenceRecord.parse({ fromPageId: 'a', toPageId: 'b' }).kind).toBe('cite')
    expect(grantRecord.parse({ pageId: 'p', agentId: 'g', level: 'view' }).actions).toEqual(['read'])
    expect(memberRecord.parse({ spaceId: 's', principalId: 'p', role: 'viewer' }).role).toBe('guest')
    expect(credentialRecord.parse({ spaceId: 's', principalId: 'p', name: 'n', role: 'viewer', salt: 's', passwordHash: 'h' }).role).toBe('guest')
    expect(workSetRecord.parse({
      spaceId: 's', authorizedBy: 'owner', runId: null, revision: 1, aiMemberId: 'a',
      readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false,
      followReferences: false, toolPreset: 'workspace-read', maxTokens: null, instruction: null, createdAt: 't',
    })).toMatchObject({ sessionId: null, purpose: null })
    expect(runRecord.parse({
      spaceId: 's', taskPageId: 't', attempt: 1, phase: 'running', sessionId: null, ownerPrincipalId: 'o', planRevision: 1,
      inputPins: [{ pageId: 'p', revisionId: 'r' }], outputRevisionIds: [], workSetRevision: 1, stageLabel: null, failure: null,
      startedAt: 't', endedAt: null,
    }).inputPins[0]?.anchor).toBeNull()
    expect(taskMetaRecord.parse({ objective: '', acceptanceCriteria: '', acceptanceRuleId: null, recheckRequired: false, planRevision: 1, blockedReason: '旧' }).blockedReason).toBe('旧')
    expect(blobRecord.parse({ mediaType: 'text/plain', data: 'YQ==', createdAt: 't' }).refCount).toBe(1)
    expect(receiptRecord.parse({
      spaceId: 's', operation: 'x', actorId: 'a', status: 'committed',
      items: [{ targetId: 't', result: 'written', message: 'm' }], createdAt: 't',
    }).status).toBe('succeeded')
    expect(mentionedAgent('@校', [
      { id: 'a', name: '记' },
      { id: 'b', name: '校' },
    ])?.id).toBe('b')
  })

  it('collects unique page links', () => {
    expect(pageReferences('没有链接')).toEqual([])
    expect(pageReferences('见 [[abcdef12]] 和 [[abcdef12]] 以及 [[1234abcd]]')).toEqual(['abcdef12', '1234abcd'])
  })

  it('folds draft out of progress and keeps a parent open when a child is done', () => {
    const pages = [
      { id: 'parent', kind: 'task', parentId: null, status: 'running' as const, weight: 10 },
      { id: 'done', kind: 'task', parentId: 'parent', status: 'done' as const, weight: 2 },
      { id: 'again', kind: 'task', parentId: 'parent', status: 'rework' as const, weight: 2 },
      { id: 'zero', kind: 'task', parentId: null, status: 'queued' as const, weight: 0 },
      { id: 'draft', kind: 'task', parentId: null, status: 'draft' as const, weight: 5 },
      { id: 'cancelled', kind: 'task', parentId: null, status: 'cancelled' as const, weight: 5 },
      { id: 'note', kind: 'content', parentId: null, status: null, weight: null },
      { id: 'plain', kind: 'task', parentId: null, status: null, weight: null },
      { id: 'paused', kind: 'task', parentId: null, status: 'paused' as const, weight: null },
      { id: 'failed', kind: 'task', parentId: null, status: 'failed' as const, weight: 1 },
      { id: 'waiting', kind: 'task', parentId: null, status: 'waiting' as const, weight: 1 },
      { id: 'review', kind: 'task', parentId: null, status: 'review' as const, weight: 1 },
    ]
    expect(taskProgress(pages)).toEqual({ accepted: 2, planned: 8, ratio: 0.25 })
    expect(taskProgress([{ id: 'zero', kind: 'task', parentId: null, status: 'queued', weight: 0 }]).ratio).toBeNull()
    expect(taskBuckets(pages)).toEqual({ start: 4, active: 2, review: 1, done: 1 })
    expect(detailedBuckets(pages)).toMatchObject({ done: 1, cancelled: 1 })
    expect(overdueCount([
      { ...pages[0]!, dueAt: '2000-01-01T00:00:00.000Z' },
      { ...pages[1]!, dueAt: '2000-01-01T00:00:00.000Z' },
    ], '2026-01-01T00:00:00.000Z')).toBe(1)
    expect(transitionTask('review', 'done', true)).toBe('self-accept')
    expect(transitionTask('review', 'done', false)).toBe('ok')
    expect(transitionTask('done', 'queued', false)).toBe('illegal')
  })
})

describe('space ledger', () => {
  const contexts: Context[] = []

  afterEach(async () => {
    const pending = contexts.splice(0)
    for (const ctx of pending) await ctx.fiber.dispose()
  })

  it('refuses work before the domain is open', () => {
    const registry = new SpaceRegistry(new Context())
    expect(() => registry.listSpaces()).toThrow(/not ready/)
    expect(() => registry.listPages('x')).toThrow(/not ready/)
    expect(() => registry.listRevisions('x')).toThrow(/not ready/)
    expect(() => registry.getAgent('x')).toThrow(/not ready/)
    expect(() => registry.listComments('x')).toThrow(/not ready/)
    expect(() => registry.backlinks('x')).toThrow(/not ready/)
    expect(() => registry.grantsFor('x')).toThrow(/not ready/)
    expect(() => registry.listMembers('x')).toThrow(/not ready/)
    expect(() => registry.getBlob('x')).toThrow(/not ready/)
    expect(() => registry.listReceipts('x')).toThrow(/not ready/)
  })

  it('refuses domain, delivery and acceptance-event work before the Registry starts', async () => {
    const registry = new SpaceRegistry(new Context())
    await expect(registry.rebuildIndex('x')).rejects.toThrow('the space domain is unavailable')
    expect(() => registry.deliveryBaselineState('p', 'a')).toThrow('the delivery service is unavailable')
    expect(() => registry.listProjects('s', 'a')).toThrow('space registry is not ready')
    expect(() => registry.activeVerificationCaseId('t')).toThrow('the verification service is unavailable')
    expect(() => registry.registerAcceptanceConsumer(AcceptanceConsumerId('c'), async () => {})).toThrow('the acceptance event service is unavailable')
  })

  it('opens the Registry only after storage is ready and refuses early work', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Storage)
    const backend = new MemoryStorageBackend(new MemoryMediaPool())
    const entered = Promise.withResolvers<undefined>()
    const resume = Promise.withResolvers<undefined>()
    const open = backend.kv.open.bind(backend.kv)
    vi.spyOn(backend.kv, 'open').mockImplementation(async (descriptor) => {
      entered.resolve(undefined)
      await resume.promise
      return open(descriptor)
    })
    ctx.storage.backend.register('memory', backend)
    const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    const starting = Promise.resolve(ctx.plugin(SpaceRegistry))
    try {
      await Promise.race([entered.promise, starting])
      const registry = ctx.spaceRegistry
      expect(() => registry.listCursors('not-created')).toThrow('space registry is not ready')
      await expect(registry.createSpace('Too early')).rejects.toThrow('space registry is not ready')
      resume.resolve(undefined)
      await starting
      expect(registry.listSpaces()).toEqual([])
      const space = await registry.createSpace('Ready')
      expect(registry.listSpaces()).toEqual([space])
    } finally {
      resume.resolve(undefined)
      await starting
    }
  })

  it('keeps project bytes on the mount and records the intersection as a page', async () => {
    const { ctx, space } = await boot()
    contexts.push(ctx)
    const created = await space.createSpace('实验室', 'workspace-1')
    expect(space.getSpace(created.id)?.title).toBe('实验室')
    expect(space.getSpace('missing')).toBeUndefined()
    await expect(space.createSpace('另一处', 'workspace-1')).rejects.toThrow(/already mounted/)
    const note = await space.createPage({
      spaceId: created.id,
      title: '讨论',
      kind: 'content',
      bodyKind: 'prose',
      mediaType: 'text/html',
      text: '一段笔记',
    })
    const adopted = await space.createPage({
      spaceId: created.id,
      title: 'readme',
      kind: 'content',
      bodyKind: 'mount-file',
      mediaType: 'text/markdown',
      mountRelativePath: 'README.md',
      digest: 'abc',
    })
    expect(adopted.page.mountRelativePath).toBe('README.md')
    expect(space.classifyProjectPaths(created.id, ['README.md', 'src/index.ts'])).toEqual([
      { relativePath: 'README.md', pageId: adopted.page.id },
      { relativePath: 'src/index.ts', pageId: null },
    ])
    await expect(space.createPage({
      spaceId: created.id, title: 'again', kind: 'content', bodyKind: 'mount-file', mediaType: 'text/plain', mountRelativePath: 'README.md',
    })).rejects.toThrow(/already a page/)
    await expect(space.createPage({
      spaceId: created.id, title: 'bad', kind: 'content', bodyKind: 'mount-file', mediaType: 'text/plain',
    })).rejects.toThrow(/relative path/)
    await expect(space.createPage({
      spaceId: created.id, title: 'bad', kind: 'content', bodyKind: 'mount-file', mediaType: 'text/plain', mountRelativePath: '/etc/passwd',
    })).rejects.toThrow(/relative path/)
    await expect(space.createPage({
      spaceId: created.id, title: 'bad', kind: 'content', bodyKind: 'mount-file', mediaType: 'text/plain', mountRelativePath: 'a/../../b',
    })).rejects.toThrow(/relative path/)
    for (const illegalWinPath of ['C:escape.md', 'CON.md', 'dir/aux', 'notes:stream.txt', 'bad?name.md', 'trailing./a.md', 'trailingSpace ']) {
      await expect(space.createPage({
        spaceId: created.id, title: 'win-bad', kind: 'content', bodyKind: 'mount-file', mediaType: 'text/plain', mountRelativePath: illegalWinPath,
      })).rejects.toThrow(/relative path/)
    }
    expect(note.page.bodyKind).toBe('prose')
    const other = await space.createSpace('空的')
    await space.setMount(created.id, 'workspace-1')
    await expect(space.setMount(other.id, 'workspace-1')).rejects.toThrow(/already mounted/)
    expect((await space.setMount(created.id, null)).mountWorkspaceId).toBeNull()
  })

  it('rejects a stale head and restores an older revision without deleting a purged mount path', async () => {
    const { ctx, space } = await boot()
    contexts.push(ctx)
    const created = await space.createSpace('实验室')
    await expect(space.renameSpace('missing', 'x')).rejects.toThrow(/does not exist/)
    expect((await space.renameSpace(created.id, '实验室改名')).title).toBe('实验室改名')
    const page = await space.createPage({
      spaceId: created.id, title: '讨论', kind: 'content', bodyKind: 'prose', mediaType: 'text/html', text: '第一版',
    })
    const next = await space.appendRevision(page.page.id, page.revision.id, { text: '第二版' })
    expect(next.sequence).toBe(2)
    await expect(space.appendRevision(page.page.id, page.revision.id, { text: '迟到的一版' })).rejects.toBeInstanceOf(SpaceRevisionConflictError)
    const restored = await space.restoreRevision(page.page.id, page.revision.id)
    expect(restored.text).toBe('第一版')
    expect(restored.sequence).toBe(3)
    await expect(space.restoreRevision(page.page.id, next.id)).resolves.toMatchObject({ text: '第二版' })
    const mounted = await space.createPage({
      spaceId: created.id, title: '文件', kind: 'content', bodyKind: 'mount-file', mediaType: 'text/plain', mountRelativePath: 'notes.txt', text: '磁盘上',
    })
    const purged = await space.purgePage(mounted.page.id)
    expect(purged.bodyKind).toBe('purged')
    expect(purged.mountRelativePath).toBe('notes.txt')
    expect(space.listRevisions(mounted.page.id).at(-1)?.text).toBeNull()
    await expect(space.restoreRevision(page.page.id, mounted.revision.id)).rejects.toThrow(/not on page/)
    expect(await space.deletePage('missing')).toBe(false)
    expect(await space.deletePage(page.page.id)).toBe(true)
    expect(space.getPage(page.page.id)).toBeUndefined()
  })

  it('checks a comment author without page access through the access principal the Host names', async () => {
    const { ctx, space } = await boot()
    contexts.push(ctx)
    const created = await space.createSpace('实验室')
    const page = await space.createPage({
      spaceId: created.id, title: '讨论', kind: 'content', bodyKind: 'prose', mediaType: 'text/html', text: '原文',
    })
    await space.upsertAgent({
      spaceId: created.id, name: '记录员', duty: '整理', instructions: '只根据划线回复',
      modelId: 'deepseek', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'emoji', value: '笔' },
    })
    const input = { pageId: page.page.id, revisionId: page.revision.id, anchor: 'page', body: '@记录员 请处理', authorId: 'resident-1' }
    await expect(space.addComment(input)).rejects.toThrow(SpaceStateError)
    const { comment } = await space.addComment(input, 'owner')
    expect(comment).toMatchObject({ authorId: 'resident-1', accessPrincipalId: 'owner', replyState: 'pending' })
    await space.addReply(comment.id, '写好了', 'session-1')
    expect(space.listComments(page.page.id).find(row => row.id === comment.id)?.replyState).toBe('answered')
    await expect(space.editComment(comment.id, '改', 'resident-1', comment.body)).rejects.toThrow(SpaceStateError)
    await expect(space.editComment(comment.id, '改', 'resident-2', comment.body, 'owner')).rejects.toThrow(SpaceStateError)
    await expect(space.deleteComment(comment.id, 'resident-2', 'owner')).rejects.toThrow(SpaceStateError)
    await space.editComment(comment.id, '改', 'resident-1', comment.body, 'owner')
    expect((await space.resolveComment(comment.id, true, 'resident-1', 'owner')).resolvedBy).toBe('resident-1')
    expect((await space.deleteComment(comment.id, 'resident-1', 'owner')).authorId).toBe('resident-1')
  })

  it('stores a comment without invoking an agent unless the body @-mentions one', async () => {
    const { ctx, space } = await boot()
    contexts.push(ctx)
    const mentions: string[] = []
    ctx.on('space/comment-mentioned', (payload) => { mentions.push(payload.agent.id) })
    const created = await space.createSpace('实验室')
    const page = await space.createPage({
      spaceId: created.id, title: '讨论', kind: 'content', bodyKind: 'prose', mediaType: 'text/html', text: '原文',
    })
    const agent = await space.upsertAgent({
      spaceId: created.id, name: '记录员', duty: '整理', instructions: '只根据划线回复',
      modelId: 'deepseek', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'emoji', value: '笔' },
    })
    expect(agent.access).toBe('user')
    expect(agent.instructionsRevision).toBe(1)
    expect(space.getPage(agent.pageId)?.kind).toBe('agent')
    const silent = await space.addComment({
      pageId: page.page.id, revisionId: page.revision.id, anchor: 'char:0-2', body: '只是一条评论', authorId: 'owner',
    })
    expect(silent.mentioned).toBe(false)
    expect(silent.comment.replyState).toBe('none')
    const noted = await space.addReply(silent.comment.id, '没有提到人', 'session-0')
    expect(noted.authorId).toBe('owner')
    const ignored = await space.addComment({
      pageId: page.page.id, revisionId: page.revision.id, anchor: 'char:0-2', body: '邮件a@记录员不叫人', authorId: 'owner',
    })
    expect(ignored.mentioned).toBe(false)
    const asked = await space.addComment({
      pageId: page.page.id, revisionId: page.revision.id, anchor: 'char:0-2', body: '@记录员 请处理', authorId: 'owner',
    })
    expect(asked.mentioned).toBe(true)
    expect(asked.comment.replyState).toBe('pending')
    expect(mentions).toEqual([agent.id])
    const reply = await space.addReply(asked.comment.id, '@记录员 写好了', 'session-1')
    expect(reply.mentionAgentId).toBeNull()
    expect(mentions).toEqual([agent.id])
    expect(space.listComments(page.page.id)).toHaveLength(5)
    const failed = await space.markReply(silent.comment.id, 'failed', 'runtime missing', null)
    expect(failed.replyState).toBe('failed')
    const renamed = await space.upsertAgent({
      ...agent, agentId: agent.id, avatar: { kind: 'image', blobId: 'blob-1' }, instructions: agent.instructions,
    })
    expect(renamed.instructionsRevision).toBe(1)
    const edited = await space.upsertAgent({ ...renamed, agentId: agent.id, instructions: '改过的提示' })
    expect(edited.instructionsRevision).toBe(2)
    expect(space.listRevisions(agent.pageId).at(-1)?.text).toBe('改过的提示')
    expect(space.sessionBindings('owner')).toEqual([])
    const bound = await space.attachAgentSession(agent.id, 'session-1')
    expect(space.sessionBindings('owner')).toEqual([{
      sessionId: 'session-1', agentId: agent.id, pageId: agent.pageId, purpose: 'legacy', spaceId: created.id, name: '记录员', avatar: { kind: 'image', blobId: 'blob-1' },
      location: { spaceTitle: created.title, project: null, pages: [], incomplete: false },
    }])
    expect(bound.sessionId).toBe('session-1')
    const kept = await space.upsertAgent({
      spaceId: created.id, agentId: agent.id, name: bound.name, duty: bound.duty, instructions: bound.instructions,
      modelId: bound.modelId, toolPreset: bound.toolPreset, mayOwnTasks: bound.mayOwnTasks, avatar: bound.avatar,
    })
    expect(kept.sessionId).toBe('session-1')
    expect(kept.access).toBe('user')
    const elsewhere = await space.createSpace('别处')
    await expect(space.upsertAgent({ ...edited, agentId: agent.id, spaceId: elsewhere.id })).rejects.toThrow(/another space/)
    expect(space.getAgent(agent.id)?.name).toBe('记录员')
    expect(await space.deleteAgent('missing')).toBe(false)
    expect(await space.deleteAgent(agent.id)).toBe(true)
    expect(space.getAgent(agent.id)).toBeUndefined()
    expect(space.getPage(agent.pageId)).toBeUndefined()
    await expect(space.addComment({
      pageId: page.page.id, revisionId: 'missing-revision', anchor: 'page', body: 'x', authorId: 'owner',
    })).rejects.toThrow(/does not exist/)
    const other = await space.createPage({
      spaceId: created.id, title: '另一页', kind: 'content', bodyKind: 'external', mediaType: 'text/uri-list', text: 'https://example.test',
    })
    await expect(space.addComment({
      pageId: page.page.id, revisionId: other.revision.id, anchor: 'page', body: 'x', authorId: 'owner',
    })).rejects.toThrow(/not on page/)
    await expect(space.addReply('missing', 'x', 'session-1')).rejects.toThrow(/does not exist/)
    await expect(space.markReply('missing', 'failed', null)).rejects.toThrow(/does not exist/)
  })

  it('tracks tasks, grants, links, blobs, and search without completing a parent from its children', async () => {
    const { ctx, space } = await boot()
    contexts.push(ctx)
    const created = await space.createSpace('实验室')
    const project = await space.createPage({
      spaceId: created.id, title: '项目', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain',
      text: '项目说明', organizationRole: 'project',
    })
    expect(project.page.organizationRole).toBe('project')
    const wiki = await space.createPage({
      spaceId: created.id, title: '维基', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '维基',
    })
    expect(wiki.page.organizationRole).toBeNull()
    await space.updatePage(wiki.page.id, { organizationRole: 'wiki', parentId: project.page.id, weight: null })
    expect(space.getPage(wiki.page.id)?.organizationRole).toBe('wiki')
    const parent = await space.createPage({
      spaceId: created.id, title: '父任务', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '父', weight: 10,
    })
    const child = await space.createPage({
      spaceId: created.id, title: '子任务', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '子',
      parentId: parent.page.id, assigneeAgentId: null,
    })
    await expect(space.createPage({
      spaceId: created.id, title: '坏任务', kind: 'task', bodyKind: 'mount-file', mediaType: 'text/plain', mountRelativePath: 'task.txt',
    })).rejects.toThrow(/prose/)
    const agent = await space.upsertAgent({
      spaceId: created.id, name: '记录员', duty: '', instructions: '按授权阅读', modelId: 'provider/model',
      toolPreset: 'workspace-write', mayOwnTasks: true, access: 'grants', avatar: { kind: 'monogram' },
    })
    const second = await space.upsertAgent({
      spaceId: created.id, name: '校对', duty: '', instructions: '校对', modelId: 'provider/model',
      toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'emoji', value: '校' },
    })
    await space.updatePage(child.page.id, { assigneeAgentId: agent.id, title: '子任务改名' })
    await expect(space.transitionTask(project.page.id, 'queued', 'user')).rejects.toBeInstanceOf(SpaceStateError)
    let task = await space.transitionTask(child.page.id, 'queued', 'user')
    task = await space.transitionTask(task.id, 'running', 'user')
    task = await space.transitionTask(task.id, 'waiting', 'user')
    task = await space.transitionTask(task.id, 'running', 'user')
    task = await space.transitionTask(task.id, 'paused', 'user')
    task = await space.transitionTask(task.id, 'running', 'user')
    task = await space.transitionTask(task.id, 'failed', 'user')
    task = await space.transitionTask(task.id, 'rework', 'user')
    task = await space.transitionTask(task.id, 'queued', 'user')
    task = await space.transitionTask(task.id, 'running', 'user')
    task = await space.transitionTask(task.id, 'review', 'user')
    await expect(space.transitionTask(task.id, 'done', agent.id)).rejects.toMatchObject({ code: 'self-accept' })
    task = await space.transitionTask(task.id, 'done', 'user')
    expect(task.status).toBe('done')
    expect(space.getPage(parent.page.id)?.status).toBe('draft')
    await space.transitionTask(parent.page.id, 'cancelled', 'user')
    await expect(space.transitionTask(parent.page.id, 'queued', 'user')).rejects.toMatchObject({ code: 'illegal-transition' })
    expect(space.search(created.id, '  ')).toEqual([])
    expect(space.search(created.id, '子任务改名').map(hit => hit.pageId)).toEqual([child.page.id])
    expect(space.agentMayReadPage(agent.id, child.page.id)).toBe(false)
    expect(space.agentMayReadPage(second.id, child.page.id)).toBe(false)
    await expect(space.grant(child.page.id, 'missing', 'view')).rejects.toThrow(/does not exist/)
    const elsewhere = await space.createSpace('别处')
    const outsider = await space.upsertAgent({
      spaceId: elsewhere.id, name: '外人', duty: '', instructions: '不在本空间', modelId: 'm',
      toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'monogram' },
    })
    await expect(space.grant(child.page.id, outsider.id, 'view')).rejects.toThrow(/not in this space/)
    await space.grant(outsider.pageId, outsider.id, 'view')
    const outsiderRevision = space.listRevisions(outsider.pageId)[0]
    if (outsiderRevision === undefined) throw new Error('outsider page has no revision')
    await space.addComment({
      pageId: outsider.pageId, revisionId: outsiderRevision.id, anchor: 'page', body: '别处的评论', authorId: 'owner',
    })
    const outsideNote = await space.createPage({
      spaceId: elsewhere.id, title: '外页', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '外',
    })
    await space.appendRevision(outsider.pageId, outsiderRevision.id, { text: `[[${outsideNote.page.id}]]` })
    await space.appendRevision(wiki.page.id, wiki.revision.id, { text: `[[${project.page.id}]]` })
    const linked = await space.appendRevision(project.page.id, project.revision.id, {
      text: `见 [[${child.page.id}]] [[${child.page.id}]] [[${project.page.id}]] [[abcdef9876543210]] [[${outsider.pageId}]]`,
    })
    expect(linked.text).toContain(child.page.id)
    expect(space.backlinks(child.page.id)).toEqual([project.page.id])
    expect(await space.grant(child.page.id, agent.id, 'edit')).toMatchObject({ level: 'edit' })
    const view = space.snapshot(created.id)
    expect(view.progress.accepted).toBe(0)
    expect(view.buckets).toMatchObject({ done: 0, review: 1 })
    expect(view.comments.some(comment => comment.body === '别处的评论')).toBe(false)
    expect(view.grants[0]).toMatchObject({ pageId: child.page.id, agentId: agent.id, level: 'edit', actions: ['read', 'comment', 'write'] })
    expect(space.agentMayReadPage(agent.id, child.page.id)).toBe(true)
    expect(space.grantsFor(child.page.id)).toHaveLength(1)
    expect(await space.revoke(child.page.id, agent.id)).toBe(true)
    expect(await space.revoke(child.page.id, agent.id)).toBe(false)
    expect(await space.setMember(created.id, 'ada', 'owner')).toMatchObject({ role: 'owner' })
    await space.setMember(elsewhere.id, 'bea', 'guest')
    expect(space.listMembers(created.id).map(member => member.principalId)).toEqual([agent.id, second.id, 'ada'])
    const blobId = await space.putBlob('image/png', 'aGVsbG8=')
    expect(space.getBlob(blobId)?.mediaType).toBe('image/png')
    expect(space.getBlob('missing')).toBeUndefined()
    await expect(space.putBlob('image/png', 'a'.repeat(1_500_001))).rejects.toThrow(/size limit/)
    await space.createPage({
      spaceId: created.id, title: '附件', kind: 'content', bodyKind: 'file', mediaType: 'application/pdf', digest: 'pdf',
    })
    expect(space.search(created.id, '子任务改名').map(hit => hit.pageId)).toEqual([child.page.id])
    expect(await space.deletePage(second.pageId)).toBe(true)
    expect(space.getAgent(second.id)).toBeUndefined()
    await expect(space.createPage({
      spaceId: 'missing', title: 'x', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
    })).rejects.toThrow(/does not exist/)
    await expect(space.appendRevision('missing', 'missing', { text: 'x' })).rejects.toThrow(/does not exist/)
    const childId = child.page.id
    await expect(space.updatePage(childId, { parentId: childId })).rejects.toThrow(/cycle/)
    await space.updatePage(childId, { parentId: null })
    await space.updatePage(parent.page.id, { parentId: childId })
    await expect(space.updatePage(childId, { parentId: parent.page.id })).rejects.toThrow(/cycle/)
    const trashed = await space.trashPage(wiki.page.id)
    expect(trashed.lifecycle).toBe('trashed')
    expect((await space.untrashPage(wiki.page.id)).lifecycle).toBe('active')
    const starred = await space.updatePage(childId, { favorite: true, dueAt: '2026-10-24T00:00:00.000Z', aclMode: 'restrict', tags: ['重点'] })
    expect(starred.favorite).toBe(true)
    expect(space.agentMayReadPage(outsider.id, childId)).toBe(false)
    await space.updatePage(parent.page.id, { parentId: null, aclMode: 'restrict' })
    await space.updatePage(childId, { parentId: parent.page.id, aclMode: 'inherit' })
    expect(space.agentMayReadPage(outsider.id, childId)).toBe(false)
    await expect(space.updatePage(childId, { parentId: 'missing-parent' })).rejects.toMatchObject({ code: 'page/not-found' })
    expect(space.agentMayReadPage(outsider.id, childId)).toBe(false)
    const mounted = await space.createPage({
      spaceId: created.id, title: '挂载', kind: 'content', bodyKind: 'mount-file', mediaType: 'text/plain', mountRelativePath: 'notes.txt', text: '磁盘上',
    })
    expect((await space.duplicatePage(mounted.page.id)).page.bodyKind).toBe('prose')
    const purged = await space.purgePage(mounted.page.id)
    expect((await space.duplicatePage(purged.id)).page.bodyKind).toBe('prose')
    const plain = await space.duplicatePage(wiki.page.id)
    expect(plain.page.mountRelativePath).toBeNull()
    const agentCopy = await space.duplicatePage(agent.pageId)
    expect(agentCopy.page.kind).toBe('content')
    const copy = await space.duplicatePage(childId)
    expect(copy.page.id).not.toBe(childId)
    expect(copy.page.title).toContain('副本')
    const favored = await space.duplicatePage(starred.id)
    expect(favored.page.favorite).toBe(true)
    expect((await space.setArchived(created.id, true)).archived).toBe(true)
    expect((await space.setArchived(created.id, false)).archived).toBe(false)
  })

  it('resolves a sign-in for an active human member until its original expiry', async () => {
    const { ctx, space } = await boot()
    const start = new Date('2026-11-09T00:00:00Z')
    vi.setSystemTime(start)
    try {
      const { id } = await space.createSpace('Peer login')
      const member = await space.inviteMember(id, null, 'Member', 'member', 'test-password')
      const { token } = await space.login(id, member.name, 'test-password')
      const expiresAt = start.getTime() + 12 * 60 * 60 * 1000
      const peerLogin = space[resolvePeerLogin](token)
      const uncheckedLogin = space[resolvePeerLogin](token)
      expect(peerLogin).toMatchObject({ spaceId: id, principalId: member.principalId, expiresAt })
      expect(space[resolvePeerLogin]('forged-login')).toBeUndefined()
      const removed = vi.fn()
      const held = Promise.withResolvers<undefined>()
      const changed = vi.fn()
      const failure = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
      ctx.on('space/member-removed', () => { throw new Error('test listener failed') })
      ctx.on('space/member-removed', () => held.promise)
      ctx.on('space/member-removed', removed)
      ctx.on('space/changed', changed)
      try {
        await expect(space.removeMember(id, 'owner', member.principalId)).resolves.toMatchObject({ status: 'removed' })
        expect(space.snapshot(id).receipts).toContainEqual(expect.objectContaining({ operation: 'remove-member' }))
        expect(changed).toHaveBeenCalledWith({ spaceId: id, reason: 'member' })
      } finally {
        held.resolve(undefined)
      }
      await vi.waitFor(() => { expect(failure).toHaveBeenCalledOnce() })
      failure.mockRestore()
      expect(removed).toHaveBeenCalledWith({ spaceId: id, principalId: member.principalId })
      expect(peerLogin?.isCurrent()).toBe(false)
      expect(space[resolvePeerLogin](token)).toBeUndefined()
      await space.setMember(id, member.principalId, 'member')
      expect(peerLogin?.isCurrent()).toBe(false)
      expect(uncheckedLogin?.isCurrent()).toBe(false)
      // Removal deletes the stored sign-in, so rejoining does not restore it.
      expect(space[resolvePeerLogin](token)).toBeUndefined()
      expect(space.whoami(token)).toBeUndefined()
      const { token: renewed } = await space.login(id, member.name, 'test-password')
      const rejoined = space[resolvePeerLogin](renewed)
      expect(rejoined).toMatchObject({ spaceId: id, principalId: member.principalId, expiresAt })
      vi.setSystemTime(expiresAt - 1)
      expect(rejoined?.isCurrent()).toBe(true)
      vi.setSystemTime(expiresAt)
      expect(rejoined?.isCurrent()).toBe(false)
      expect(space[resolvePeerLogin](renewed)).toBeUndefined()
    } finally {
      vi.useRealTimers()
      await ctx.fiber.dispose()
    }
  })

  it('rechecks stored Space login expiry, human identity, and roster association', async () => {
    const { ctx, space } = await boot()
    try {
      const { id } = await space.createSpace('Peer login records')
      const member = await space.inviteMember(id, null, 'Member', 'member', 'test-password')
      const { token } = await space.login(id, member.name, 'test-password')
      const hash = createHash('sha256').update(token).digest('hex')
      const domain = ctx.storageDomain.get(spaceDomainSpec.name)
      if (domain === undefined) throw new Error('fixture requires an open Space domain')
      const logins = domain.table('logins')
      const credentials = domain.table('credentials')
      const principals = domain.table('principals')
      const members = domain.table('members')
      const key = `${id}\0${member.principalId}`
      const login = loginRecord.parse(logins.get(hash))
      const credential = credentialRecord.parse(credentials.get(member.principalId))
      const principal = principalRecord.parse(principals.get(member.principalId))
      const membership = memberRecord.parse(members.get(key))
      const original = space[resolvePeerLogin](token)
      expect(original?.isCurrent()).toBe(true)
      await logins.put(hash, { ...login, expiresAt: '' })
      expect(space[resolvePeerLogin](token)?.expiresAt).toBe(Date.parse(login.createdAt) + 12 * 60 * 60 * 1000)
      await logins.put(hash, { ...login, expiresAt: new Date(Date.parse(login.expiresAt) + 1000).toISOString() })
      expect(original?.isCurrent()).toBe(false)
      await logins.put(hash, { ...login, expiresAt: 'invalid' })
      expect(space[resolvePeerLogin](token)).toBeUndefined()
      await logins.put(hash, { ...login, tokenHash: 'another-hash' })
      expect(space[resolvePeerLogin](token)).toBeUndefined()
      await logins.put(hash, login)
      await credentials.put(member.principalId, { ...credential, spaceId: 'another-space' })
      expect(space[resolvePeerLogin](token)).toBeUndefined()
      await credentials.put(member.principalId, { ...credential, principalId: 'another-member' })
      expect(space[resolvePeerLogin](token)).toBeUndefined()
      await credentials.put(member.principalId, credential)
      await principals.put(member.principalId, { ...principal, kind: 'agent' })
      expect(space[resolvePeerLogin](token)).toBeUndefined()
      await principals.put(member.principalId, principal)
      await members.put(key, { ...membership, spaceId: 'another-space' })
      expect(space[resolvePeerLogin](token)).toBeUndefined()
      await members.put(key, { ...membership, principalId: 'another-member' })
      expect(space[resolvePeerLogin](token)).toBeUndefined()
      await members.put(key, membership)
      await logins.delete(hash)
      expect(original?.isCurrent()).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('accepts an email invitation only when the invitee replaces its temporary password', async () => {
    const { ctx, space } = await boot()
    try {
      const created = await space.createSpace('Invitation registry')
      const email = 'researcher@example.invalid'
      const temporary = 'first-use-fixture'
      const replacement = 'member-selected-fixture'
      const member = await space.inviteMember(created.id, null, 'Researcher', 'member', temporary, email)
      await expect(space.inviteMember(created.id, null, 'Duplicate', 'member', temporary, email.toUpperCase())).rejects.toThrow(/already exists/)
      expect(space.snapshot(created.id).credentials).toContainEqual(expect.objectContaining({ email, pendingInvitation: true }))
      expect(() => { space.verifyInvitation(created.id, email, temporary) }).not.toThrow()
      await expect(space.login(created.id, email, temporary)).rejects.toThrow(/different password/)
      const attempts = await Promise.allSettled([
        space.login(created.id, email.toUpperCase(), temporary, replacement),
        space.login(created.id, email, temporary, 'duplicate-replacement'),
      ])
      expect(attempts.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
      expect(space.snapshot(created.id).credentials).toContainEqual(expect.objectContaining({ email, pendingInvitation: false }))
      expect(() => { space.verifyInvitation(created.id, email, temporary) }).toThrow(/does not match/)
      await expect(space.login(created.id, email, temporary)).rejects.toThrow(/password does not match/)
      await expect(space.login(created.id, email, replacement)).resolves.toMatchObject({ principalId: member.principalId, name: 'Researcher' })
      await space.setDisplayName(created.id, member.principalId, 'Lead researcher')
      await expect(space.login(created.id, email, replacement)).resolves.toMatchObject({ name: 'Lead researcher' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('records receipts, sign-in, work sets, acceptance, and database views', async () => {
    const { space } = await boot()
    const created = await space.createSpace('实验室')
    const other = await space.createSpace('另一处')
    expect(space.snapshot(created.id).planProgress).toBeNull()
    await expect(space.inviteMember(created.id, null, '简', 'owner', 'no')).rejects.toThrow(/4/)
    const owner = await space.inviteMember(created.id, null, '简', 'owner', 'secret')
    await expect(space.inviteMember(created.id, null, '简', 'member', 'secret')).rejects.toThrow(/already exists/)
    const member = await space.inviteMember(created.id, owner.principalId, '可写', 'member', 'secret')
    await expect(space.inviteMember(created.id, member.principalId, '旁观', 'guest', 'secret')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(space.inviteMember(created.id, 'missing-person', '旁观', 'guest', 'secret')).rejects.toMatchObject({ code: 'space/not-member' })
    const viewer = await space.inviteMember(created.id, owner.principalId, '旁观', 'guest', 'secret')
    await expect(space.login(created.id, '没有', 'secret')).rejects.toMatchObject({ code: 'not-member' })
    await expect(space.login(created.id, '简', 'wrong')).rejects.toThrow(/password/)
    expect(space.whoami('missing')).toBeUndefined()
    const session = await space.login(created.id, '简', 'secret')
    expect(space.whoami(session.token)?.principalId).toBe(owner.principalId)
    space.requireEditor(created.id, null)
    space.requireEditor(created.id, member.principalId)
    expect(() =>{  space.requireEditor(created.id, viewer.principalId) }).toThrow(/guest/)

    const note = await space.createPage({ spaceId: created.id, title: '记录', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '原文' })
    const task = await space.createPage({ spaceId: created.id, title: '实验', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    const blocker = await space.createPage({ spaceId: created.id, title: '前置', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    const foreign = await space.createPage({ spaceId: other.id, title: '外地任务', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await expect(space.startRun({ taskPageId: note.page.id, ownerPrincipalId: owner.principalId, readablePageIds: [], toolPreset: 'default' })).rejects.toMatchObject({ code: 'not-a-task' })
    await expect(space.startRun({ taskPageId: task.page.id, ownerPrincipalId: owner.principalId, readablePageIds: [], toolPreset: 'default' })).rejects.toMatchObject({ code: 'illegal-transition' })
    await space.transitionTask(task.page.id, 'queued', 'owner')
    await space.savePlan(foreign.page.id, [{ title: '外地项', weight: 1, countable: true, parentIndex: null, orderKey: '1' }], [blocker.page.id])
    await expect(space.savePlan(task.page.id, [], [blocker.page.id])).resolves.toBe(1)
    await expect(space.startRun({ taskPageId: task.page.id, ownerPrincipalId: owner.principalId, readablePageIds: [note.page.id], toolPreset: 'default' })).rejects.toMatchObject({ code: 'dependency' })
    expect(space.snapshot(created.id).taskMeta.find(meta => meta.pageId === task.page.id)?.blockedReason).toEqual({ code: 'dependency', message: 'dependency requirement is not satisfied', assigneePrincipalId: null })
    await space.transitionTask(blocker.page.id, 'queued', 'owner')
    await space.transitionTask(blocker.page.id, 'running', 'owner')
    await space.transitionTask(blocker.page.id, 'review', 'owner')
    await space.transitionTask(blocker.page.id, 'done', 'owner')
    const agent = await space.upsertAgent({ spaceId: created.id, name: '记录员', duty: '写', instructions: '只写划线', modelId: 'orsus/default', toolPreset: 'default', mayOwnTasks: true, avatar: { kind: 'emoji', value: '笔' } })
    await space.updateSettings(created.id, 1, { ...space.getSpace(created.id)!.settings, agentMayStartRuns: true })
    const started = await space.startRun({ taskPageId: task.page.id, ownerPrincipalId: agent.id, readablePageIds: [note.page.id], toolPreset: 'default', instruction: '只改记录' })
    expect(started.run.phase).toBe('running')
    expect(started.workSet.revision).toBe(1)
    await expect(space.acceptRun(started.run.id, owner.principalId, '还没提交')).rejects.toMatchObject({ code: 'illegal-transition' })
    await expect(space.startRun({ taskPageId: task.page.id, ownerPrincipalId: agent.id, readablePageIds: [], toolPreset: 'default' })).rejects.toMatchObject({ code: 'active-run' })
    const widened = await space.bindWorkSet({
      authorizedBy: 'owner',
      spaceId: created.id, runId: started.run.id, aiMemberId: agent.id, readablePageIds: [note.page.id, task.page.id],
      writablePageIds: [task.page.id], searchRootIds: [note.page.id], includeChildren: true, followReferences: true, toolPreset: 'default', maxTokens: 100, instruction: null,
    })
    expect(widened.revision).toBe(2)
    expect(space.latestWorkSet(agent.id)).toBeUndefined()
    expect(space.getRunWorkSet(started.run.id).revision).toBe(1)
    expect(space.getRunWorkSet(started.run.id).readablePageIds).toContain(note.page.id)
    expect(space.workSetAllows(agent.id, note.page.id)).toBe(false)
    expect(space.workSetAllows(agent.id, blocker.page.id)).toBe(false)
    expect(space.workSetAllows('nobody', note.page.id)).toBe(false)
    expect(space.latestWorkSet('nobody')).toBeUndefined()
    const workingRevision = await space.appendRevision(note.page.id, note.revision.id, { text: '改过' })
    expect(workingRevision.id).not.toBe(note.revision.id)
    expect(space.getRun(started.run.id).inputPins).toContainEqual(expect.objectContaining({
      pageId: note.page.id, revisionId: note.revision.id,
    }))
    expect(space.snapshot(created.id).taskMeta.find(meta => meta.pageId === task.page.id)).toMatchObject({
      recheckRequired: false, currentAcceptance: { current: false },
    })
    const submitted = await space.submitRun(started.run.id)
    expect(submitted.phase).toBe('submitted')
    await expect(space.acceptRun(started.run.id, agent.id, '我自己通过')).rejects.toMatchObject({ code: 'self-accept' })
    await expect(space.acceptRun(started.run.id, owner.principalId, '  ')).rejects.toThrow(/basis/)
    await expect(space.acceptRun('missing', owner.principalId, '过')).rejects.toThrow(/does not exist/)
    const acceptance = await space.acceptRun(started.run.id, owner.principalId, '对照图一致', null)
    expect(acceptance.acceptedBy).toBe(owner.principalId)
    expect(space.getPage(task.page.id)?.status).toBe('done')
    await expect(space.acceptRun(started.run.id, owner.principalId, '再来一次')).rejects.toThrow(/already/)
    await expect(space.submitRun(started.run.id)).rejects.toMatchObject({ code: 'illegal-transition' })
    await expect(space.reopenTask(task.page.id, ' ')).rejects.toThrow(/reason/)
    await expect(space.reopenTask(note.page.id, '重来')).rejects.toMatchObject({ code: 'illegal-transition' })
    expect((await space.reopenTask(task.page.id, '补一张图')).status).toBe('queued')
    const second = await space.startRun({ taskPageId: task.page.id, ownerPrincipalId: owner.principalId, readablePageIds: [], toolPreset: 'default' })
    expect(second.run.attempt).toBe(2)
    const bare = await space.createPage({ spaceId: created.id, title: '无计划', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await space.transitionTask(bare.page.id, 'queued', 'owner')
    await expect(space.startRun({ taskPageId: bare.page.id, ownerPrincipalId: owner.principalId, readablePageIds: [],
      toolPreset: 'default', sessionId: 'session-2' })).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(space.snapshot(created.id).runs.some(run => run.taskPageId === bare.page.id)).toBe(false)
    expect((await space.startRun({ taskPageId: bare.page.id, ownerPrincipalId: owner.principalId,
      readablePageIds: [], toolPreset: 'default' })).run.sessionId).toBeNull()
    await space.bindWorkSet({
      authorizedBy: 'owner',
      spaceId: created.id, runId: null, aiMemberId: agent.id, readablePageIds: [note.page.id], writablePageIds: [], searchRootIds: [],
      includeChildren: false, followReferences: false, toolPreset: 'default', maxTokens: null, instruction: null,
    })
    await space.bindWorkSet({
      authorizedBy: 'owner',
      spaceId: created.id, runId: null, aiMemberId: null, readablePageIds: [], writablePageIds: [], searchRootIds: [],
      includeChildren: false, followReferences: false, toolPreset: 'default', maxTokens: null, instruction: null,
    })
    await space.appendRevision(task.page.id, space.getPage(task.page.id)!.headRevisionId, { text: '任务正文' })

    await expect(space.savePlan(note.page.id, [], [])).rejects.toMatchObject({ code: 'not-a-task' })
    await expect(space.savePlan(task.page.id, [
      { title: '父项', weight: 1, countable: true, parentIndex: null, orderKey: '1' },
      { title: '子项', weight: 2, countable: true, parentIndex: 0, orderKey: '2' },
    ], [])).rejects.toThrow(/countable/)
    await expect(space.savePlan(task.page.id, [
      { title: '父项', weight: 1, countable: true, parentIndex: 9, orderKey: '1' },
    ], [])).rejects.toThrow(/parent/)
    await space.savePlan(task.page.id, [
      { title: '父项', weight: 1, countable: false, parentIndex: null, orderKey: '1' },
      { title: '子项', weight: 2, countable: true, parentIndex: 0, orderKey: '2' },
    ], [blocker.page.id])
    await expect(space.savePlan(blocker.page.id, [], [task.page.id])).rejects.toThrow(/cycle/)
    const child = space.snapshot(created.id).planItems.find(item => item.title === '子项')
    expect(child).toBeDefined()
    await expect(space.acceptPlanItem('missing', owner.principalId)).rejects.toThrow(/does not exist/)
    await expect(space.dropPlanItem('missing')).rejects.toThrow(/does not exist/)
    const dropped = await space.dropPlanItem(child!.id)
    await expect(space.acceptPlanItem(dropped.id, owner.principalId)).rejects.toThrow(/dropped/)
    const kept = space.snapshot(created.id).planItems.find(item => item.title === '父项')
    expect(kept).toBeDefined()
    await space.acceptPlanItem(kept!.id, owner.principalId)
    expect(space.snapshot(created.id).planProgress).toMatchObject({ accepted: 0, planned: 0, ratio: null })
    await space.savePlan(task.page.id, [{ title: '验收项', weight: 2, countable: true, parentIndex: null, orderKey: '1' }], [])
    const counted = space.snapshot(created.id).planItems.find(item => item.title === '验收项')
    expect(counted).toBeDefined()
    await space.acceptPlanItem(counted!.id, owner.principalId)
    expect(space.snapshot(created.id).planProgress).toMatchObject({ accepted: 2, planned: 2, ratio: 1 })
    expect(space.snapshot(other.id).planProgress?.planned).toBe(1)
    await space.savePlan(task.page.id, [{ title: '两条边', weight: 1, countable: true, parentIndex: null, orderKey: '3' }], [blocker.page.id, note.page.id])
    await space.savePlan(task.page.id, [{ title: '三条边', weight: 1, countable: true, parentIndex: null, orderKey: '4' }], [blocker.page.id])

    const databasePage = await space.createPage({
      spaceId: created.id, title: '表', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', organizationRole: 'database',
    })
    await expect(space.defineDatabase(note.page.id, [{ name: '状态', type: 'select' }], 'owner')).rejects.toThrow(/organization/)
    await expect(space.defineDatabase(databasePage.page.id, [], 'owner')).rejects.toThrow(/property/)
    const defined = await space.defineDatabase(databasePage.page.id, [{ name: '状态', type: 'select' }, { name: '日期', type: 'date' }], 'owner')
    const statusProperty = defined.database.properties[0]
    expect(statusProperty).toBeDefined()
    const row = await space.submitForm(databasePage.page.id, '第一行', [{ propertyId: statusProperty!.id, text: '进行中' }], null)
    await expect(space.submitForm(databasePage.page.id, '未授权行', [], member.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
    const formGrant = { pageId: databasePage.page.id, granteePrincipalId: member.principalId,
      actions: ['read', 'write'] as const, actorId: 'owner', expiresAt: null }
    const formPreview = await space.share({ ...formGrant, previewId: null })
    await space.share({ ...formGrant, previewId: formPreview })
    await space.submitForm(databasePage.page.id, '第二行', [{ propertyId: statusProperty!.id, text: '进行中' }], member.principalId)
    await expect(space.setProperty(note.page.id, statusProperty!.id, 'x', 'owner', null)).rejects.toThrow(/property/)
    await expect(space.submitForm(databasePage.page.id, '禁止', [], viewer.principalId)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(space.submitForm('missing', '没有', [], null)).rejects.toThrow(/database/)
    await expect(space.setProperty(row.id, 'missing', 'x', 'owner', null)).rejects.toThrow(/property/)
    const filtered = await space.saveView({
      spaceId: created.id, databasePageId: databasePage.page.id, name: '进行中', kind: 'board',
      filterPropertyId: statusProperty!.id, filterEquals: '进行中', sortPropertyId: statusProperty!.id, groupPropertyId: statusProperty!.id,
    })
    expect(space.databaseRows(filtered.id)).toHaveLength(2)
    const missed = await space.saveView({
      spaceId: created.id, databasePageId: databasePage.page.id, name: '空', kind: 'gallery',
      filterPropertyId: statusProperty!.id, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
    })
    expect(space.databaseRows(missed.id)).toEqual([])
    expect(space.databaseCounts(defined.view.id, statusProperty!.id)).toEqual([{ text: '进行中', count: 2 }])
    const dateProperty = defined.database.properties[1]
    expect(dateProperty).toBeDefined()
    expect(space.databaseCounts(defined.view.id, dateProperty!.id)).toEqual([{ text: '', count: 2 }])
    expect(() => space.databaseRows('missing')).toThrow(/does not exist/)
    const citation = await space.cite({
      spaceId: created.id, sessionId: null, pageId: note.page.id, revisionId: note.revision.id, relativePath: null, purpose: 'read', includedInPrompt: false,
    })
    expect(citation.includedInPrompt).toBe(false)
    await space.cite({
      spaceId: created.id, sessionId: 'session-1', pageId: note.page.id, revisionId: null, relativePath: '记录.md', purpose: 'input', includedInPrompt: true,
    })
    expect((await space.setPageMeta(databasePage.page.id, true, owner.principalId)).verified).toBe(true)
    const view = space.snapshot(created.id)
    expect(view.receipts.some(receipt => receipt.operation === 'login' && receipt.status === 'denied')).toBe(true)
    expect(view.credentials.map(credential => credential.name)).toContain('简')
    expect(view.citations).toHaveLength(2)
    expect(view.databases).toHaveLength(1)
    expect(view.views.length).toBeGreaterThan(1)
    expect(space.databaseRows(defined.view.id)).toHaveLength(2)
    const ascending = space.databaseRows(defined.view.id).map(page => page.id)
    const descending = await space.saveView({
      spaceId: created.id, databasePageId: databasePage.page.id, name: '降序', kind: 'table',
      filterPropertyId: null, filterEquals: null, sortPropertyId: null, sortDirection: 'desc', groupPropertyId: null,
    })
    expect(space.databaseRows(descending.id).map(page => page.id)).toEqual(ascending.toReversed())
    await expect(space.deleteView(note.page.id, descending.id, 'owner')).rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(space.deleteView(databasePage.page.id, descending.id, 'owner')).resolves.toBe(true)
    await expect(space.deleteView(databasePage.page.id, descending.id, 'owner')).resolves.toBe(false)
    expect(space.databaseRows(defined.view.id).map(page => page.id)).toEqual(ascending)
    expect(space.snapshot(other.id).databases).toEqual([])
  })

  it('previews member reads only while the page inherits the Space audience', async () => {
    const { ctx, space } = await boot()
    try {
      const home = await space.createSpace('Dashboard ACL')
      const owner = await space.inviteMember(home.id, null, 'Owner', 'owner', 'test-password')
      const viewer = await space.inviteMember(home.id, owner.principalId, 'Viewer', 'member', 'test-password')
      const { page } = await space.createPage({ spaceId: home.id, title: 'Dashboard', kind: 'content',
        bodyKind: 'prose', mediaType: 'text/plain', text: 'Private report', actorId: owner.principalId, audience: 'private' })
      expect(space.pageAudience(page.id)).toBe('private')
      expect(space.resolveReadableRevision(page.id, viewer.principalId)).toBeUndefined()
      await expect(space.setAudience(page.id, 'space', owner.principalId, () => {
        throw new SpaceStateError('page/forbidden', 'test denied')
      })).rejects.toMatchObject({ code: 'page/forbidden' })
      expect(space.pageAudience(page.id)).toBe('private')
      await space.setAudience(page.id, 'space', owner.principalId)
      expect(space.resolveReadableRevision(page.id, viewer.principalId)?.text).toBe('Private report')
      expect(() => { space.assertPageAction(page.id, viewer.principalId, 'write') }).toThrow(SpaceStateError)
      await space.setAudience(page.id, 'private', owner.principalId)
      expect(space.resolveReadableRevision(page.id, viewer.principalId)).toBeUndefined()
      expect(space.resolveReadableRevision(page.id, owner.principalId)?.text).toBe('Private report')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('stores settings, mounts, blocks, confirmations, conflicts, and statistics', async () => {
    const { space } = await boot()
    const first = await space.ensureDefaultSpace('zh')
    expect(first.titleSource).toBe('automatic')
    expect((await space.ensureDefaultSpace('en')).id).toBe(first.id)
    expect((await space.renameSpace(first.id, '改名')).titleSource).toBe('manual')
    await expect(space.updateSettings(first.id, 9, {
      memberCanReadInherited: true, memberCanWriteOwn: true, orgStructureMinRole: 'admin', agentMayStartRuns: false, confirm: space.getSpace(first.id)!.settings.confirm,
    })).rejects.toMatchObject({ code: 'page/revision-conflict' })
    const tuned = await space.updateSettings(first.id, 1, {
      memberCanReadInherited: false, memberCanWriteOwn: true, orgStructureMinRole: 'admin', agentMayStartRuns: true, confirm: { ...space.getSpace(first.id)!.settings.confirm, purge: 'auto' },
    })
    expect(tuned.settings.memberCanReadInherited).toBe(false)
    expect(tuned.settings.agentDefaultRead).toBe('none')
    const mounted = await space.attachMount(first.id, 'dir-a', '主目录', null)
    const secondMount = await space.attachMount(first.id, 'dir-b', null, mounted.id)
    expect(secondMount.orderKey < mounted.orderKey || secondMount.orderKey !== mounted.orderKey).toBe(true)
    await expect(space.attachMount(first.id, 'dir-a', null, null)).resolves.toMatchObject({ status: 'active' })
    const other = await space.createSpace('别处')
    await expect(space.attachMount(other.id, 'dir-b', null, null)).rejects.toMatchObject({ code: 'mount/workspace-taken' })
    expect((await space.detachMount(mounted.id)).status).toBe('detached')
    await expect(space.detachMount('missing-mount')).rejects.toThrow(/does not exist/)
    const owner = await space.inviteMember(first.id, null, '主人', 'owner', 'secret')
    const guest = await space.inviteMember(first.id, owner.principalId, '客人', 'guest', 'secret')
    const admin = await space.inviteMember(first.id, owner.principalId, '管理', 'admin', 'secret')
    await expect(space.removeMember(first.id, owner.principalId, owner.principalId)).rejects.toMatchObject({ code: 'cannot-remove-self' })
    await expect(space.removeMember(first.id, admin.principalId, owner.principalId)).rejects.toThrow(/one owner/)
    expect((await space.removeMember(first.id, admin.principalId, guest.principalId)).status).toBe('removed')
    expect(space.listMembers(first.id).some(member => member.principalId === guest.principalId)).toBe(false)
    expect(space.snapshot(first.id).members.some(member => member.principalId === guest.principalId && member.status === 'removed')).toBe(true)
    const agent = await space.upsertAgent({
      spaceId: first.id, name: '记录员', duty: '记', instructions: '记', modelId: 'm', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' },
    })
    await expect(space.setMember(first.id, agent.id, 'owner')).rejects.toThrow(/cannot own/)
    await expect(space.setRole(first.id, admin.principalId, owner.principalId, 'member')).rejects.toMatchObject({ code: 'page/forbidden' })
    const reader = await space.upsertAgent({
      spaceId: first.id, name: '读者', duty: '', instructions: '读', modelId: 'm', toolPreset: 'workspace-read', mayOwnTasks: true, access: 'user', avatar: { kind: 'emoji', value: '读' },
    })
    const note = await space.createPage({ spaceId: first.id, title: '笔记', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '原文', actorId: owner.principalId })
    expect(space.agentMayReadPage(reader.id, note.page.id)).toBe(false)
    await space.updateSettings(first.id, tuned.settings.revision, {
      memberCanReadInherited: true, memberCanWriteOwn: true, orgStructureMinRole: 'owner', agentMayStartRuns: true, confirm: tuned.settings.confirm,
    })
    expect(space.agentMayReadPage(reader.id, note.page.id)).toBe(false)
    const blocks = await space.editBlocks(note.page.id, note.revision.id, [
      { id: 'h', type: 'heading', level: 2, text: '标题' },
      { id: 'p', type: 'paragraph', text: '段落' },
      { id: 'l', type: 'list', ordered: false, text: '一项' },
      { id: 'c', type: 'code', language: 'ts', text: 'const n = 1' },
      { id: 'r', type: 'reference', pageId: note.page.id },
      { id: 't', type: 'todo', checked: false, text: '待办' },
      { id: 'g', type: 'toggle', text: '折叠' },
      { id: 'a', type: 'callout', tone: 'info', text: '标注' },
      { id: 'k', type: 'bookmark', uri: 'https://example.test', title: '书签' },
      { id: 'b', type: 'button', label: '按钮', action: null },
    ], owner.principalId)
    expect(blocks.text).toContain('标题')
    expect(blocks.blocks).toHaveLength(10)
    expect(blocks.text).toContain('https://example.test')
    await expect(space.editBlocks(note.page.id, note.revision.id, [], admin.principalId)).rejects.toBeInstanceOf(SpaceRevisionConflictError)
    const uploaded = await space.upload({ spaceId: first.id, parentId: null, fileName: '图.png', mediaType: 'image/png', data: 'aGVsbG8=', authorId: owner.principalId })
    const again = await space.upload({ spaceId: first.id, parentId: null, fileName: '图2.png', mediaType: 'image/png', data: 'aGVsbG8=', authorId: null })
    expect(uploaded.revision.blobId).toBe(again.revision.blobId)
    expect(space.getBlob(uploaded.revision.blobId ?? '')?.refCount).toBe(2)
    await space.purgePage(uploaded.page.id)
    await space.purgePage(again.page.id)
    expect(space.getBlob(again.revision.blobId ?? '')).toBeUndefined()
    const scratch = await space.createPage({ spaceId: first.id, title: '草稿', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '草稿' })
    const keptBlob = await space.putBlob('text/plain', 'YQ==')
    const revised = await space.appendRevision(scratch.page.id, scratch.revision.id, { text: '草稿' }, { blobId: keptBlob })
    expect(space.getBlob(keptBlob)?.refCount).toBe(2)
    await expect(space.appendRevision(scratch.page.id, revised.id, { text: '仍在' }, { blobId: 'missing-blob' })).rejects.toMatchObject({ code: 'page/not-found' })
    await expect(space.convertPage(scratch.page.id, revised.id, 'text/markdown', 'owner')).rejects.toThrow(/unsupported conversion/)
    const prose = await space.appendRevision(scratch.page.id, revised.id, { text: '草稿' })
    const converted = await space.convertPage(scratch.page.id, prose.id, 'text/markdown', 'owner')
    expect(converted.origin).toBe('convert')
    const folder = await space.createPage({ spaceId: first.id, title: '夹', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', organizationRole: 'folder' })
    await expect(space.movePage(folder.page.id, null, null, admin.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
    const moved = await space.movePage(note.page.id, folder.page.id, null, owner.principalId)
    expect(moved.parentId).toBe(folder.page.id)
    const child = await space.createPage({ spaceId: first.id, title: '子', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '子', parentId: folder.page.id })
    const third = await space.createPage({ spaceId: first.id, title: '第三', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '三', parentId: folder.page.id })
    await space.updatePage(note.page.id, { orderKey: 'a' })
    await space.updatePage(child.page.id, { orderKey: 'c' })
    await space.updatePage(third.page.id, { orderKey: 'e' })
    const before = await space.movePage(third.page.id, folder.page.id, child.page.id, 'owner')
    expect(before.orderKey < note.page.orderKey || before.orderKey !== moved.orderKey).toBe(true)
    await space.movePage(child.page.id, null, 'missing-sibling', 'owner')
    const aside = await space.createPage({ spaceId: first.id, title: '旁边', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '旁边' })
    await space.addReference({
      fromPageId: note.page.id, fromSpaceId: first.id, toPageId: aside.page.id, toSpaceId: first.id,
      kind: 'cite', pin: aside.revision.id, anchor: 'keep', createdBy: owner.principalId,
    })
    await space.bindWorkSet({
      authorizedBy: 'owner',
      spaceId: first.id, runId: null, aiMemberId: reader.id, readablePageIds: [note.page.id, aside.page.id], writablePageIds: [],
      searchRootIds: [folder.page.id], includeChildren: false, followReferences: true, toolPreset: 'read', maxTokens: null, instruction: null,
    })
    expect(space.searchForAgent(reader.id, '旁边')).toEqual([])
    const linked = await space.addReference({
      fromPageId: note.page.id, fromSpaceId: first.id, toPageId: child.page.id, toSpaceId: first.id, kind: 'embed', pin: 'head', anchor: 'block:h', createdBy: owner.principalId,
    })
    expect(await space.uncite(linked.id, 'owner')).toBe(true)
    expect(await space.uncite(linked.id, 'owner')).toBe(false)
    const external = await space.createPage({ spaceId: first.id, title: '外链', kind: 'content', bodyKind: 'external', mediaType: 'text/uri-list', externalUri: 'https://example.test', text: 'https://example.test' })
    const synced = await space.syncExternal(external.page.id, external.revision.id, 'https://example.test/2', null, 'digest-2', owner.principalId, 'retrieved content')
    expect(synced?.origin).toBe('sync')
    expect(await space.syncExternal(external.page.id, synced!.id, 'https://example.test/3', 'stale-cursor', 'digest-3', owner.principalId, 'conflicting content')).toBeNull()
    expect(space.snapshot(first.id).conflicts.some(conflict => conflict.pageId === external.page.id)).toBe(true)
    const writer = await space.inviteMember(first.id, owner.principalId, '成员', 'member', 'secret')
    await expect(space.share({ pageId: note.page.id, granteePrincipalId: reader.id, actions: ['share'], expiresAt: null, actorId: writer.principalId, previewId: null })).rejects.toMatchObject({ code: 'page/forbidden' })
    const sharePreview = await space.share({ pageId: note.page.id, granteePrincipalId: reader.id, actions: ['read', 'comment'], expiresAt: null, actorId: owner.principalId, previewId: null })
    expect(sharePreview).not.toBeNull()
    await expect(space.share({ pageId: note.page.id, granteePrincipalId: reader.id, actions: ['read'], expiresAt: null, actorId: owner.principalId, previewId: 'missing' })).rejects.toMatchObject({ code: 'confirm/required' })
    expect(await space.share({ pageId: note.page.id, granteePrincipalId: reader.id, actions: ['read', 'comment'], expiresAt: null, actorId: owner.principalId, previewId: sharePreview })).toBeNull()
    const copyPreview = await space.crossSpaceCopy({ pageId: note.page.id, targetSpaceId: other.id, parentId: null, actorId: 'owner', previewId: null })
    expect(copyPreview.page).toBeNull()
    const copied = await space.crossSpaceCopy({ pageId: note.page.id, targetSpaceId: other.id, parentId: null, actorId: 'owner', previewId: copyPreview.previewId })
    expect(copied.page?.sourcePageId).toBe(note.page.id)
    const autoSpace = await space.createSpace('自动清除')
    await space.updateSettings(autoSpace.id, 1, {
      memberCanReadInherited: true, memberCanWriteOwn: true, orgStructureMinRole: 'admin', agentMayStartRuns: false,
      confirm: { ...space.getSpace(autoSpace.id)!.settings.confirm, purge: 'auto' },
    })
    const doomed = await space.createPage({ spaceId: autoSpace.id, title: '删', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '删' })
    expect(await space.purgeConfirmed(doomed.page.id, 'owner', null)).toBeNull()
    expect(space.getPage(doomed.page.id)?.lifecycle).toBe('purged')
    const kept = await space.createPage({ spaceId: first.id, title: '留', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '留' })
    const purgePreview = await space.purgeConfirmed(kept.page.id, owner.principalId, null)
    expect(await space.purgeConfirmed(kept.page.id, owner.principalId, purgePreview)).toBeNull()
    const originalPreview = await space.deleteExternalOriginal(kept.page.id, owner.principalId, null)
    expect(await space.deleteExternalOriginal(kept.page.id, owner.principalId, originalPreview)).toBeNull()
    const disk = await space.createPage({ spaceId: first.id, title: '磁盘', kind: 'content', bodyKind: 'mount-file', mediaType: 'text/plain', mountRelativePath: 'disk.txt', digest: 'old', text: '旧' })
    expect(await space.observeDigest(disk.page.id, 'old', 2, false)).toBe('unchanged')
    expect(await space.observeDigest(disk.page.id, 'new', 3, false)).toBe('appended')
    expect(await space.observeDigest(disk.page.id, 'newer', 4, true)).toBe('conflict')
    const openConflict = space.snapshot(first.id).conflicts.find(conflict => conflict.pageId === disk.page.id && conflict.status === 'open')
    expect(openConflict).toBeDefined()
    expect(await space.resolveConflict(openConflict!.id, 'keep', owner.principalId)).toBeNull()
    await space.observeDigest(disk.page.id, 'again', 5, true)
    const appendConflict = space.snapshot(first.id).conflicts.find(conflict => conflict.status === 'open' && conflict.pageId === disk.page.id)
    const appended = await space.resolveConflict(appendConflict!.id, 'append', owner.principalId)
    expect(appended?.id).toBe(disk.page.id)
    await space.observeDigest(disk.page.id, 'copy', 6, true)
    const copyConflict = space.snapshot(first.id).conflicts.find(conflict => conflict.status === 'open' && conflict.pageId === disk.page.id)
    expect((await space.resolveConflict(copyConflict!.id, 'copy', owner.principalId))?.sourcePageId).toBe(disk.page.id)
    await expect(space.resolveConflict('missing', 'keep', owner.principalId)).rejects.toThrow(/not open/)
    expect(space.readFor('missing-page', guest.principalId, null)).toMatchObject({ status: 'missing', message: '无法访问' })
    expect(space.readFor(note.page.id, 'stranger', null)).toMatchObject({ status: 'missing', message: '无法访问' })
    const invitedGuest = await space.inviteMember(first.id, owner.principalId, '再客', 'guest', 'secret')
    expect(space.readFor(note.page.id, invitedGuest.principalId, null).message).toBe('无法访问')
    expect(space.readFor(note.page.id, owner.principalId, { start: 0, end: 1 }).status).toBe('partial')
    expect(space.readFor(note.page.id, null, null).status).toBe('full')
    const stale = await space.createPage({ spaceId: first.id, title: '旧垃圾', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '旧' })
    await space.trashPage(stale.page.id)
    expect(await space.sweepTrash(first.id, '2000-01-01T00:00:00.000Z')).toBe(0)
    expect(await space.sweepTrash(first.id, '2099-01-01T00:00:00.000Z')).toBeGreaterThan(0)
    const task = await space.createPage({ spaceId: first.id, title: '任务', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await space.updatePage(task.page.id, { dueAt: '2000-01-01T00:00:00.000Z' })
    await expect(space.saveTask(note.page.id, 1, { objective: 'x' })).rejects.toMatchObject({ code: 'not-a-task' })
    await space.saveTask(task.page.id, 1, { objective: '完成笔记', acceptanceCriteria: '有段落', priority: 1, budget: { currency: 'CNY', amount: 1 }, outputPageId: note.page.id, collaboratorIds: [reader.id], ownerPrincipalId: owner.principalId })
    await expect(space.saveTask(task.page.id, 1, { objective: '再改' })).rejects.toMatchObject({ code: 'page/revision-conflict' })
    await space.transitionTask(task.page.id, 'queued', 'owner')
    const childPage = await space.createPage({ spaceId: first.id, title: '子页', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '子页', parentId: note.page.id })
    await space.addReference({ fromPageId: note.page.id, fromSpaceId: first.id, toPageId: childPage.page.id, toSpaceId: first.id, kind: 'cite', pin: childPage.revision.id, anchor: 'range', createdBy: owner.principalId })
    const bound = await space.bindWorkSet({
      authorizedBy: 'owner',
      spaceId: first.id, runId: null, aiMemberId: reader.id, readablePageIds: [note.page.id], writablePageIds: [task.page.id],
      searchRootIds: [note.page.id], includeChildren: true, followReferences: true, toolPreset: 'workspace-write', maxTokens: 2, instruction: null,
    })
    expect(bound.readablePageIds).toContain(childPage.page.id)
    expect(bound.toolPreset).toBe('workspace-write')
    expect(space.searchForAgent(reader.id, '子页').some(hit => hit.pageId === childPage.page.id)).toBe(true)
    const quiet = await space.upsertAgent({ spaceId: first.id, name: '静', duty: '', instructions: '静', modelId: 'm', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    expect(space.searchForAgent(quiet.id, '笔记')).toEqual([])
    const started = await space.startRun({ taskPageId: task.page.id, ownerPrincipalId: reader.id, readablePageIds: [note.page.id], toolPreset: 'workspace-write' })
    const output = await space.appendRevision(task.page.id, space.getPage(task.page.id)!.headRevisionId, { text: '产物' })
    await space.appendOutput(started.run.id, output.id)
    expect(space.snapshot(first.id).runs.find(run => run.id === started.run.id)?.outputRevisionIds.length).toBeGreaterThan(0)
    await space.appendOutput(started.run.id, note.revision.id)
    await expect(space.setRunPhase(started.run.id, 'failed', null, null)).rejects.toThrow(/failure/)
    const failed = await space.setRunPhase(started.run.id, 'failed', '失败', { code: 'check', message: '不对' })
    expect(failed.failure?.code).toBe('check')
    const queued = await space.createPage({ spaceId: first.id, title: '再跑', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await space.transitionTask(queued.page.id, 'queued', 'owner')
    const live = await space.startRun({ taskPageId: queued.page.id, ownerPrincipalId: owner.principalId, readablePageIds: [], toolPreset: 'read', hold: true })
    expect((await space.attachRunSession(live.run.id, 'session-9')).sessionId).toBe('session-9')
    await space.activateRun(live.run.id)
    await space.submitRun(live.run.id)
    await expect(space.acceptRun(live.run.id, owner.principalId, '过了', 'rule-1')).rejects.toMatchObject({ code: 'forbidden' })
    const agreement = space.snapshot(first.id).taskMeta.find(item => item.pageId === queued.page.id)!
    await space.saveTask(queued.page.id, agreement.revision, { acceptanceRuleId: 'rule-1' })
    await expect(space.acceptRun(live.run.id, owner.principalId, '过了', 'rule-1'))
      .rejects.toMatchObject({ code: 'page/revision-conflict' })
    const selected = space.getTaskEvidenceCandidate(queued.page.id, owner.principalId)
    if (selected === undefined) throw new Error('Submitted task has no selected evidence candidate')
    const candidate = await space.selectTaskEvidenceCandidate(live.run.id, owner.principalId, {
      expectedCandidateId: selected.id, artifacts: selected.artifacts, inputPins: selected.inputPins,
    })
    const accepted = await space.acceptRun(live.run.id, owner.principalId, '过了', 'rule-1', { candidateId: candidate.id })
    expect(accepted.acceptedBy).toContain('automation:')
    expect(space.snapshot(first.id).references.some(reference => reference.kind === 'output')).toBe(true)
    await space.setAgentStatus(reader.id, 'paused')
    const pausedTask = await space.createPage({ spaceId: first.id, title: '暂停', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await space.transitionTask(pausedTask.page.id, 'queued', 'owner')
    await expect(space.startRun({ taskPageId: pausedTask.page.id, ownerPrincipalId: reader.id, readablePageIds: [], toolPreset: 'read' })).rejects.toThrow(/paused/)
    const hanging = await space.createPage({ spaceId: first.id, title: '未结束', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await space.transitionTask(hanging.page.id, 'queued', 'owner')
    await space.startRun({ taskPageId: hanging.page.id, ownerPrincipalId: owner.principalId, readablePageIds: [], toolPreset: 'read' })
    const now = '2026-10-23T00:00:00.000Z'
    const stats = await space.statsFor(first.id, 'owner', now)
    expect((await space.statsFor(first.id, owner.principalId, now)).overdue).toBeGreaterThanOrEqual(0)
    expect((await space.statsFor(first.id, invitedGuest.principalId, now)).buckets.done).toBeGreaterThanOrEqual(0)
    expect(stats.overdue).toBeGreaterThan(0)
    expect(stats.usageCalls).toBeNull()
    const againStats = await space.statsFor(first.id, 'owner', now)
    expect(againStats.buckets).toEqual(stats.buckets)
    await space.recordUsage(first.id, 'owner', { calls: 2, tokens: null, cost: null })
    expect((await space.statsFor(first.id, 'owner', now)).usageCalls).toBe(2)
    expect((await space.statsFor(first.id, 'owner', '2027-01-01T00:00:00.000Z')).usageCalls).toBe(2)
    await space.recordUsage(first.id, 'missing-viewer', { calls: 1, tokens: 1, cost: 1 })
    expect((await space.bindAccount('account-1', '账号', 'acc-1')).kind).toBe('account')
    expect(space.visibleSpaces(guest.principalId)).toEqual([])
    expect(space.visibleSpaces(owner.principalId).some(item => item.id === first.id)).toBe(true)
    expect(space.visibleSpaces(null).some(item => item.id === first.id)).toBe(true)
    await space.setArchived(other.id, true)
    expect(space.visibleSpaces(null).some(item => item.id === other.id)).toBe(false)
    expect(space.listRevisions(note.page.id).length).toBeGreaterThan(1)
    const secondOwner = await space.inviteMember(first.id, owner.principalId, '另一主人', 'owner', 'secret')
    expect((await space.setRole(first.id, owner.principalId, secondOwner.principalId, 'member')).role).toBe('member')
    await expect(space.trashPage(hanging.page.id)).rejects.toMatchObject({ code: 'task/active-run' })
    await space.setAgentStatus(reader.id, 'active')
    const current = space.getSpace(first.id)!.settings
    await space.updateSettings(first.id, current.revision, {
      memberCanReadInherited: current.memberCanReadInherited, memberCanWriteOwn: false, orgStructureMinRole: current.orgStructureMinRole,
      agentMayStartRuns: false, confirm: { ...current.confirm, share: 'auto' },
    })
    await expect(space.startRun({ taskPageId: hanging.page.id, ownerPrincipalId: reader.id, readablePageIds: [], toolPreset: 'read' })).rejects.toMatchObject({ code: 'active-run' })
    await space.share({ pageId: note.page.id, granteePrincipalId: reader.id, actions: ['read'], expiresAt: '2000-01-01T00:00:00.000Z', actorId: 'owner', previewId: null })
    expect(space.agentMayReadPage(reader.id, note.page.id)).toBe(false)
    await space.revoke(note.page.id, reader.id)
    const org = await space.createPage({ spaceId: autoSpace.id, title: '组织', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', organizationRole: 'folder' })
    expect(await space.purgeConfirmed(org.page.id, 'owner', null)).toBeNull()
    const confirmSpace = await space.createSpace('确认删除')
    const doomedConfirm = await space.createPage({ spaceId: confirmSpace.id, title: '待确认', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '待确认' })
    expect(await space.purgeConfirmed(doomedConfirm.page.id, 'owner', null)).not.toBeNull()
    await expect(space.removeMember(first.id, owner.principalId, 'missing-member')).rejects.toMatchObject({ code: 'space/not-member' })
    await expect(space.share({ pageId: note.page.id, granteePrincipalId: reader.id, actions: ['share'], expiresAt: null, actorId: invitedGuest.principalId, previewId: null })).rejects.toMatchObject({ code: 'page/forbidden' })
    await expect(space.editBlocks(third.page.id, third.revision.id, [{ id: 'p', type: 'paragraph', text: '三' }], writer.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
    const foreign = await space.createPage({ spaceId: other.id, title: '外地', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await space.transitionTask(foreign.page.id, 'queued', 'owner')
    await space.startRun({ taskPageId: foreign.page.id, ownerPrincipalId: owner.principalId, readablePageIds: [], toolPreset: 'read' })
    expect(space.snapshot(first.id).projection?.viewerPrincipalId).toBe('owner')
    await space.statsFor(first.id, 'owner', now)
    await space.updatePage(note.page.id, { cover: 'cover', icon: '笔' })
    await space.untrashPage(scratch.page.id)
    const english = await boot()
    expect((await english.space.ensureDefaultSpace('en')).title).toBe('Workspace')
    await english.ctx.fiber.dispose()
    const agentCopy = await space.crossSpaceCopy({ pageId: agent.pageId, targetSpaceId: confirmSpace.id, parentId: null, actorId: 'owner', previewId: null })
    const agentPage = agentCopy.page ?? (await space.crossSpaceCopy({ pageId: agent.pageId, targetSpaceId: confirmSpace.id, parentId: null, actorId: 'owner', previewId: agentCopy.previewId })).page
    expect(agentPage?.kind).toBe('content')
    const mountCopy = await space.crossSpaceCopy({ pageId: disk.page.id, targetSpaceId: confirmSpace.id, parentId: null, actorId: 'owner', previewId: null })
    expect((mountCopy.page ?? (await space.crossSpaceCopy({ pageId: disk.page.id, targetSpaceId: confirmSpace.id, parentId: null, actorId: 'owner', previewId: mountCopy.previewId })).page)?.bodyKind).toBe('prose')
    await space.observeDigest(agent.pageId, 'agent-digest', 1, true)
    const agentConflict = space.snapshot(first.id).conflicts.find(conflict => conflict.pageId === agent.pageId && conflict.status === 'open')
    expect((await space.resolveConflict(agentConflict!.id, 'copy', 'owner'))?.kind).toBe('content')
    const hangingRun = space.snapshot(first.id).runs.find(run => run.taskPageId === hanging.page.id && run.endedAt === null)
    if (hangingRun !== undefined) expect((await space.setRunPhase(hangingRun.id, 'cancelled', '停', null)).phase).toBe('cancelled')
    await space.setMount(first.id, null)
    const latest = space.getSpace(first.id)!.settings
    await space.updateSettings(first.id, latest.revision, {
      memberCanReadInherited: false, memberCanWriteOwn: false, orgStructureMinRole: latest.orgStructureMinRole,
      agentMayStartRuns: false, confirm: latest.confirm,
    })
    expect(space.readFor(note.page.id, writer.principalId, null).status).toBe('denied')
    await expect(space.updatePage(aside.page.id, { parentId: 'missing-parent', aclMode: 'restrict' })).rejects.toMatchObject({ code: 'page/not-found' })
    await space.updatePage(aside.page.id, { aclMode: 'restrict' })
    await expect(space.editBlocks(aside.page.id, aside.revision.id, [], writer.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(space.readFor(aside.page.id, writer.principalId, null).status).toBe('denied')
    await space.addReference({
      fromPageId: note.page.id, fromSpaceId: first.id, toPageId: aside.page.id, toSpaceId: first.id,
      kind: 'cite', pin: 'head', anchor: 'kept', createdBy: 'owner',
    })
    await space.appendRevision(note.page.id, space.getPage(note.page.id)!.headRevisionId, { text: '再写' })
    await space.attachMount(confirmSpace.id, 'dir-other', null, null)
    const extra = await space.attachMount(first.id, 'dir-extra', null, null)
    const extraToo = await space.attachMount(first.id, 'dir-extra-2', null, null)
    await space.detachMount(extraToo.id)
    expect((await space.detachMount(extra.id)).status).toBe('detached')
    await space.share({ pageId: third.page.id, granteePrincipalId: writer.principalId, actions: ['admin'], expiresAt: null, actorId: 'owner', previewId: null })
    await space.editBlocks(third.page.id, space.getPage(third.page.id)!.headRevisionId, [{ id: 'p', type: 'paragraph', text: '三' }], writer.principalId)
    const waiting = space.snapshot(other.id).runs.find(run => run.taskPageId === foreign.page.id)
    expect(waiting).toBeDefined()
    expect((await space.setRunPhase(waiting!.id, 'waiting', '等', null)).endedAt).toBeNull()
    await expect(space.updatePage(scratch.page.id, { parentId: 'missing-parent' })).rejects.toMatchObject({ code: 'page/not-found' })
    await expect(space.editBlocks(scratch.page.id, space.getPage(scratch.page.id)!.headRevisionId, [], writer.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
  })

  it('orders title hits before body hits and stores cursors, triggers, and pin ranges', async () => {
    const { ctx, space } = await boot()
    const created = await space.createSpace('检索')
    const titled = await space.createPage({ spaceId: created.id, title: '标题里有针', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '普通' })
    const body = await space.createPage({ spaceId: created.id, title: '另一页', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '正文里有针' })
    const hits = space.search(created.id, '针')
    expect(hits.map(hit => hit.pageId)).toEqual([titled.page.id, body.page.id])
    expect(hits[0]?.inTitle).toBe(true)
    const guest = await space.inviteMember(created.id, null, '客', 'guest', 'secret')
    await space.updatePage(body.page.id, { aclMode: 'restrict' })
    expect(space.search(created.id, '针', guest.principalId).some(hit => hit.pageId === body.page.id)).toBe(false)
    await space.setCursor(created.id, guest.principalId, titled.page.id, 'line', '1')
    expect(space.snapshot(created.id).cursors).toHaveLength(1)
    const database = await space.createPage({ spaceId: created.id, title: '表', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '', organizationRole: 'database' })
    await space.defineDatabase(database.page.id, [{ name: '状态', type: 'status' }], 'owner')
    const result = await space.addProperty(database.page.id, '公式', 'formula', 'owner', 0)
    if (result.database === null) throw new Error('database column unexpectedly requires confirmation')
    const added = result.database
    expect(added.properties).toHaveLength(2)
    const agent = await space.upsertAgent({
      spaceId: created.id, name: '记录员', duty: '', instructions: '', modelId: 'orsus/default',
      toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' }, shareLevel: 'interact',
    })
    const row = await space.createPage({ spaceId: created.id, title: '行', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '', parentId: database.page.id })
    const propertyId = added.properties[0]?.id
    expect(propertyId).toBeDefined()
    await space.addTrigger(created.id, database.page.id, propertyId!, agent.id)
    await space.setProperty(row.page.id, propertyId!, '完成', 'owner', null)
    expect(space.snapshot(created.id).comments.some(comment => comment.body.includes('@记录员'))).toBe(true)
    const task = await space.createPage({ spaceId: created.id, title: '任务', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    await space.transitionTask(task.page.id, 'queued', 'owner')
    const started = await space.startRun({
      taskPageId: task.page.id, ownerPrincipalId: 'owner', readablePageIds: [task.page.id], toolPreset: 'read',
      pinRanges: [{ pageId: task.page.id, start: 1, end: 4, unit: 'char' }],
    })
    expect(started.run.inputPins[0]?.anchor).toEqual({ start: 1, end: 4, unit: 'char' })
    const pinned = await space.pinSessionRange(started.run.id, 3, 8)
    expect(pinned.sessionSeqFrom).toBe(3)
    const failed = await space.setRunPhase(started.run.id, 'failed', '检查', { code: 'check', message: '没过' })
    expect(space.listChecks(failed.id)).toHaveLength(1)
    await space.editBlocks(titled.page.id, space.getPage(titled.page.id)!.headRevisionId, [
      { id: 'c', type: 'columns', left: '左', right: '右' },
      { id: 't', type: 'table', rows: [['a']] },
      { id: 's', type: 'synced', sourcePageId: body.page.id, blockId: 'c' },
      { id: 'e', type: 'agentEmbed', agentId: agent.id },
      { id: 'd', type: 'divider' },
      { id: 'q', type: 'equation', text: 'a+b' },
      { id: 'i', type: 'image', uri: 'https://example.test/a.png', title: '图' },
      { id: 'v', type: 'video', uri: 'https://example.test/a.mp4' },
      { id: 'f', type: 'file', uri: 'https://example.test/a.txt', title: '文件' },
    ], 'owner')
    expect(space.listRevisions(titled.page.id).at(-1)?.text).toContain('---')
    const maker = await space.upsertAgent({
      spaceId: created.id, name: '建造', duty: '', instructions: '', modelId: 'orsus/default',
      toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' }, shareLevel: 'full',
    })
    expect((await space.spawnAgent(maker.id, '学徒', '帮忙')).name).toBe('学徒')
    await expect(space.spawnAgent(agent.id, '不行', '不行')).rejects.toThrow(/cannot create/)
    await space.inviteMember(created.id, null, '拥有者', 'owner', 'secret')
    const signedIn = await space.admitSaml(created.id, 'ada')
    expect((await space.admitSaml(created.id, 'ada')).principalId).toBe(signedIn.principalId)
    expect(await space.applyDirectory(created.id, [
      { externalId: 'ada', displayName: 'Ada Lovelace', active: true },
      { externalId: 'bea', displayName: 'Bea', active: true },
      { externalId: 'bea', displayName: 'Bea', active: false },
    ])).toBe(3)
    await ctx.fiber.dispose()
  })
})

describe('private page creation', () => {
  it('publishes a private page that other members never read, including inside the authorization callback', async () => {
    const { space } = await boot()
    const { id } = await space.createSpace('Private creation')
    const alice = await space.inviteMember(id, null, 'Alice', 'member', 'test-password')
    const bob = await space.inviteMember(id, null, 'Bob', 'member', 'test-password')
    const base = { spaceId: id, title: 'Mine', kind: 'content' as const, bodyKind: 'prose' as const, mediaType: 'text/markdown', text: 'secret body' }
    const seen: (string | undefined)[] = []
    const created = await space.createPage({ ...base, actorId: alice.principalId, audience: 'private' }, () => {
      seen.push(space.listPages(id).find(page => page.title === 'Mine')?.id)
    })
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(id => id === undefined)).toBe(true)
    expect(space.resolveReadableRevision(created.page.id, alice.principalId)?.text).toBe('secret body')
    expect(space.resolveReadableRevision(created.page.id, bob.principalId)).toBeUndefined()
    const retried = await space.createPage({ ...base, title: 'Retried', actorId: alice.principalId, audience: 'private', requestId: 'req-1' })
    expect(space.resolveReadableRevision(retried.page.id, bob.principalId)).toBeUndefined()
    await expect(space.createPage({ ...base, title: 'Anonymous', audience: 'private' })).rejects.toMatchObject({ code: 'page/forbidden' })
  })
})
