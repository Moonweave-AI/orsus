/** Private Space conversations through the production Session controller, AgentLoop, and persistence. */

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/orsus-agent-loop-testkit'
import OrsusToolRegistry from '@moonweaveai/orsus-workspace-tools'
import * as Agency from '@moonweaveai/orsus-workspace-tools/agency'
import * as Content from '@moonweaveai/orsus-workspace-tools/content'
import * as Space from '@moonweaveai/orsus-workspace-tools/space'
import * as Work from '@moonweaveai/orsus-workspace-tools/work'
import DataTree from '@moonweaveai/orsus-data-tree'
import { spaceAdapter } from '@moonweaveai/orsus-data-sources/src/space.ts'
import { createUserMessage, type StreamChunk } from '@moonweaveai/orsus-llm'
import PermissionPresets from '@moonweaveai/orsus-permission-presets'
import ProjectGraph from '@moonweaveai/orsus-project-graph'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import { SessionId } from '@moonweaveai/orsus-session'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import SessionTitleService from '@moonweaveai/orsus-session-title'
import * as TitleProvider from '@moonweaveai/orsus-session-title-first-prompt-llm'
import SpaceRegistry, { SpaceStateError, spaceDomainSpec } from '@moonweaveai/orsus-space'
import Storage from '@moonweaveai/orsus-storage'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { createSessionTestController } from '../../session-controller/tests/test-remote.ts'
import SpaceController from '../src/index.ts'
import { CommentReplyBridge } from '../src/reply.ts'
import { sessionReplyRuntime } from '../src/session-reply.ts'

class ConversationAdapter extends MockAdapter {
  override listModels() { return Promise.resolve([{ provider: 'mock', id: 'mock', name: 'Fixture model' }]) }
}

async function conversationFixture() {
  const root = await mkdtemp(join(tmpdir(), 'orsus-conversation-lifecycle-'))
  const sqlitePath = join(root, 'space.sqlite')
  let active: Context | undefined
  onTestFinished(async () => {
    try {
      await active?.fiber.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  return async (responses: string[] = []) => {
    await active?.fiber.dispose()
    const ctx = new Context()
    active = ctx
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
    await ctx.plugin(WorkspaceRegistry)
    await ctx.plugin(Storage)
    await ctx.plugin(Sqlite, { path: sqlitePath, journalMode: 'wal' })
    await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
    const registryPlugin = ctx.plugin(SpaceRegistry)
    await registryPlugin
    await ctx.plugin(DataTree)
    await ctx.plugin(ProjectGraph)
    ctx.effect(() => ctx.dataTree.register(spaceAdapter(ctx)))
    await ctx.plugin(OrsusToolRegistry)
    for (const provider of [Space, Content, Work, Agency]) await ctx.plugin(provider)
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
    ctx.provide('shell', { sandboxMode: 'workspace-write' })
    ctx.provide('approval', { config: { policy: 'ask' } })
    await ctx.plugin(PermissionPresets, { presets: {
      'read-only': { sandbox: 'read-only', approval: 'ask' },
      'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    } })
    const adapter = new ConversationAdapter(responses.map(textResponse))
    ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
    await ctx.plugin(AgentLoop, { agents: [] })
    createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: root })
    const controllerPlugin = ctx.plugin(SpaceController, { trashSweepIntervalMs: 0 })
    await controllerPlugin
    return { ctx, adapter, space: ctx.spaceRegistry, controller: ctx.spaceController, controllerPlugin, registryPlugin, sqlitePath }
  }
}

const persona = {
  duty: 'Review independent observations', instructions: 'Answer with the source measurements.',
  modelId: 'mock/mock', toolPreset: 'read-only', mayOwnTasks: true, avatar: { kind: 'monogram' },
} as const

async function mountTitleProvider(ctx: Context): Promise<void> {
  await ctx.plugin(SessionTitleService, { fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 80 })
  await ctx.plugin(TitleProvider, {
    targetWords: 5, targetCjkCharacters: 10, maxInputBytes: 4096, maxOutputTokens: 4096, timeoutMs: 60000,
  })
}

async function reviewDiscussion(space: SpaceRegistry) {
  const created = await space.createSpace('Comment review')
  const member = await space.upsertAgent({ ...persona, spaceId: created.id, name: 'Archivist' })
  const page = await space.createPage({ spaceId: created.id, title: 'Source measurements',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'The measurement is 3 ms.' })
  return { created, member, page, mention: {
    pageId: page.page.id, revisionId: page.revision.id, anchor: 'page', authorId: 'owner',
    body: 'Check the retained measurement.', mentionedPrincipalIds: [member.id],
  } }
}

async function openNestedDiscussion(controller: SpaceController, mention: Awaited<ReturnType<typeof reviewDiscussion>>['mention']) {
  const root = await controller.addComment({ ...mention, body: 'Measurements for review', mentionedPrincipalIds: [] })
  const parent = await controller.addComment({
    ...mention, parentId: root.comment.id, body: 'Notes on these measurements', mentionedPrincipalIds: [],
  })
  return { root: root.comment, parent: parent.comment }
}

function refuseFailedMentionReceipt(database: DatabaseSync, commentId: string): Disposable {
  const key = commentId.replaceAll("'", "''")
  database.exec(`CREATE TRIGGER reject_failed_mention BEFORE INSERT ON u_space_comments
    WHEN NEW.key = '${key}' AND json_extract(NEW.value, '$.replyState') = 'failed'
    BEGIN SELECT RAISE(ABORT, 'failure receipt unavailable'); END`)
  return { [Symbol.dispose]() { database.exec('DROP TRIGGER reject_failed_mention') } }
}

it('coalesces same-person opens and restores the separate retained conversations in a new Host', async () => {
  const boot = await conversationFixture()
  const first = await boot(['A retained private answer'])
  const created = await first.space.createSpace('Private conversations')
  const member = await first.space.upsertAgent({ ...persona, spaceId: created.id, name: 'Archivist' })
  const guest = await first.space.inviteMember(created.id, 'owner', 'Reader', 'guest', 'fixture-password')
  const grant = { pageId: member.pageId, granteePrincipalId: guest.principalId,
    actions: ['read', 'comment'] as const, expiresAt: null, actorId: 'owner' }
  const previewId = await first.space.share({ ...grant, previewId: null })
  await first.space.share({ ...grant, previewId })
  const notes = await first.space.createPage({ spaceId: created.id, title: 'Source measurements',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await first.controller.bindWorkSet({ spaceId: created.id, agentId: member.id, actorId: 'owner',
    readablePageIds: [notes.page.id], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: persona.toolPreset, maxTokens: null, instruction: null })
  const ownerRequest = { agentId: member.id, actorId: 'owner' }
  const guestRequest = { agentId: member.id, actorId: guest.principalId }
  const opening = [
    first.controller.openAgentConversation(ownerRequest),
    first.controller.openAgentConversation(ownerRequest),
    first.controller.openAgentConversation(guestRequest),
  ] as const
  const [owner, duplicate, other] = await Promise.all(opening).catch(async (error: unknown) => {
    await Promise.allSettled(opening)
    throw error
  })
  expect(duplicate).toEqual(owner)
  expect(other.sessionId).not.toBe(owner.sessionId)
  expect(first.space.getAgent(member.id)?.sessionId).toBe(owner.sessionId)
  expect(first.space.getSessionWorkSet(owner.sessionId)).toMatchObject({ purpose: 'conversation',
    authorizedBy: 'owner', readablePageIds: [notes.page.id] })
  expect(first.space.getSessionWorkSet(other.sessionId)).toMatchObject({ purpose: 'conversation',
    authorizedBy: guest.principalId, readablePageIds: [] })
  const ownerSessionId = SessionId(owner.sessionId)
  const agent = first.ctx.agents.get(ownerSessionId)
  if (agent === undefined) throw new Error('The owner conversation was not published')
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Keep this in the owner conversation' }],
    source: { kind: 'user' } }))
  await agent.whenIdle()
  await first.ctx.sessions.flush(agent.session)
  expect(first.adapter.requests).toHaveLength(1)

  const restored = await boot()
  expect(restored.ctx.agents.get(ownerSessionId)).toBeUndefined()
  expect(await restored.controller.openAgentConversation(ownerRequest)).toEqual(owner)
  expect(await restored.controller.openAgentConversation(guestRequest)).toEqual(other)
  const history = restored.ctx.agents.get(ownerSessionId)?.session.deriveMessages()
  expect(history).toContainEqual(expect.objectContaining({ role: 'assistant',
    content: [{ type: 'text', text: 'A retained private answer' }] }))
  expect(restored.ctx.agents.get(SessionId(other.sessionId))?.session.deriveMessages()).toEqual([])
  expect(restored.adapter.requests).toEqual([])
})

it('keeps a conversation in history while excluding its different directory from task execution', async () => {
  const boot = await conversationFixture()
  const { ctx, space, controller, sqlitePath } = await boot()
  const directory = join(dirname(sqlitePath), 'task-workspace')
  await mkdir(directory)
  const workspace = await ctx.workspaceRegistry.create(directory, 'Task workspace')
  const created = await space.createSpace('Separate work directory', workspace.id)
  const member = await space.upsertAgent({ ...persona, spaceId: created.id, name: 'Reviewer' })
  const request = { agentId: member.id, actorId: 'owner' }
  const conversation = await controller.openAgentConversation(request)
  const compatible = await ctx.sessionController.create({ workspaceId: workspace.id })
  await space.bindWorkSet({ spaceId: created.id, aiMemberId: member.id, authorizedBy: 'owner',
    runId: null, sessionId: compatible.sessionId, purpose: 'conversation', toolPreset: persona.toolPreset,
    readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false,
    followReferences: false, maxTokens: null, instruction: null })
  const history = await controller.taskSessions(request)
  expect(history.sessions.find(item => item.sessionId === conversation.sessionId)?.directoryMismatch).toBeUndefined()
  const choices = await controller.taskSessions({ ...request, forExecution: true })
  expect(choices.sessions).toEqual(expect.arrayContaining([
    expect.objectContaining({ sessionId: conversation.sessionId, directoryMismatch: true }),
    expect.objectContaining({ sessionId: compatible.sessionId }),
  ]))
  expect(choices.sessions.find(item => item.sessionId === compatible.sessionId)?.directoryMismatch).toBeUndefined()
  const task = await space.createPage({ spaceId: created.id, title: 'Collect observations', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', assigneeAgentId: member.id })
  await expect(controller.prepareRecordRun({ pageId: task.page.id, actorId: 'owner', expectedHeadId: task.revision.id,
    previewId: null, instruction: 'Check the observations.', inputPageIds: [], sessionId: conversation.sessionId }))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'The selected conversation belongs to another directory.' })
  expect(space.snapshot(created.id).runs).toEqual([])
})

it('keeps an active task attached when reopening and relays only through its current collaborator authority', async () => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller } = await boot(['I received the measurements'])
  const created = await space.createSpace('Collaboration')
  const recipient = await space.upsertAgent({ ...persona, spaceId: created.id, name: 'Reviewer' })
  const unrelated = await space.upsertAgent({ ...persona, spaceId: created.id, name: 'Unrelated member' })
  const sender = await space.upsertAgent({ ...persona, spaceId: created.id, name: 'Researcher', collaboratorIds: [recipient.id] })
  const request = { fromAgentId: sender.id, toAgentId: recipient.id, text: 'The final measurements are ready.' }
  await expect(controller.sendAgentMessage(request)).rejects.toThrow('the sending AI member has no authorized conversation')

  const open = { agentId: sender.id, actorId: 'owner' }
  const conversation = await controller.openAgentConversation(open)
  await expect(controller.sendAgentMessage({ ...request, toAgentId: unrelated.id })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(controller.sendAgentMessage({ ...request, text: '  ' })).rejects.toThrow('a collaborator message needs text')
  expect(space.getAgentConversation(recipient.id, 'owner')).toBeNull()
  expect(space.getAgentConversation(unrelated.id, 'owner')).toBeNull()

  const task = await space.createPage({ spaceId: created.id, title: 'Collect measurements', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain' })
  await space.transitionTask(task.page.id, 'queued', 'owner')
  const started = await space.startRun({ taskPageId: task.page.id, ownerPrincipalId: sender.id,
    actorId: 'owner', readablePageIds: [task.page.id], toolPreset: persona.toolPreset, hold: true })
  await space.attachRunSession(started.run.id, conversation.sessionId)
  await space.activateRun(started.run.id)
  const sendingSessionId = SessionId(conversation.sessionId)
  const sending = ctx.agents.get(sendingSessionId)
  if (sending === undefined) throw new Error('The sending conversation was not published')
  const beforeReopen = sending.session.seq
  expect(await controller.openAgentConversation(open)).toEqual(conversation)
  expect(sending.session.seq).toBe(beforeReopen)
  expect(space.getSessionRun(conversation.sessionId)).toMatchObject({ id: started.run.id, phase: 'running' })

  expect(await controller.sendAgentMessage(request)).toEqual({ delivered: true })
  const recipientSessionId = space.getAgentConversation(recipient.id, 'owner')
  if (recipientSessionId === null) throw new Error('The recipient conversation was not retained')
  const receiving = ctx.agents.get(SessionId(recipientSessionId))
  if (receiving === undefined) throw new Error('The recipient conversation was not published')
  await receiving.whenIdle()
  expect(receiving.session.deriveMessages()).toContainEqual(expect.objectContaining({ role: 'user',
    source: { kind: 'agent-message', form: 'relay', senderSessionId: sendingSessionId },
    content: [{ type: 'text', text: request.text }] }))
  expect(adapter.requests).toHaveLength(1)

  await space.setRunPhase(started.run.id, 'waiting', 'Reviewing the handoff', null)
  await expect(controller.sendAgentMessage(request)).rejects.toThrow('the sending task no longer accepts member messages')
  await receiving.whenIdle()
  expect(adapter.requests).toHaveLength(1)
  expect(space.teamActivity({ spaceId: created.id, actorId: 'owner', memberId: sender.id, limit: 20, cursor: null })
    .items.filter(item => item.action === 'collaborator-message')).toEqual([expect.objectContaining({
    detail: request.text, target: expect.objectContaining({ pageId: recipient.pageId }) as object,
  })])
})

it('delegates a model request without a Session while Space Controller is active', async () => {
  const boot = await conversationFixture()
  const answer = 'A Session-less answer'
  const { ctx, adapter } = await boot([answer])
  const chunks: StreamChunk[] = []
  for await (const chunk of ctx.llm.stream({ provider: 'mock', model: 'mock', messages: [] })) chunks.push(chunk)
  expect(chunks).toEqual(textResponse(answer))
  expect(adapter.requests).toHaveLength(1)
  expect(adapter.requests[0]?.sessionId).toBeUndefined()
})

it.each(['kept', 'made private'] as const)('gives a mention its comment attachment only while it is readable: %s', async (attachment) => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller } = await boot(['The attached note was checked.'])
  const { created, page, mention } = await reviewDiscussion(space)
  const author = await space.inviteMember(created.id, null, 'Ada', 'member', 'fixture-password')
  const uploaded = await controller.uploadCommentAttachment({ pageId: page.page.id, actorId: 'owner', fileName: 'note.txt',
    mediaType: 'text/plain', data: Buffer.from('Attached reading: 4 ms.').toString('base64') })
  const sessions = ctx.sessionController
  const select = sessions.selectModel.bind(sessions)
  vi.spyOn(sessions, 'selectModel').mockImplementationOnce(async (...args) => {
    if (attachment === 'made private') await space.setAudience(uploaded.pageId, 'private', 'owner')
    return select(...args)
  })
  const submitted = await controller.addComment({ ...mention, authorId: author.principalId, attachments: [uploaded] })
  const current = () => space.listComments(page.page.id).find(comment => comment.id === submitted.comment.id)
  await expect.poll(() => current()?.replyState).not.toBe('pending')
  if (attachment === 'made private') {
    expect(current()).toMatchObject({ replyState: 'failed', replyError: 'a comment attachment is no longer authorized' })
    expect(adapter.requests).toEqual([])
    return
  }
  expect(current()).toMatchObject({ replyState: 'answered' })
  expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('Attached reading: 4 ms.')
})

it.each(['persona', 'prepare', 'stream', 'empty stream'] as const)('fails a pending mention when its AI member is removed during %s', async (boundary) => {
  const boot = await conversationFixture()
  const answer = boundary === 'empty stream' ? ' ' : 'The retained measurement was checked.'
  const { ctx, adapter, space, controller } = await boot([answer])
  let titleFinished = false
  const titleRelease = Promise.withResolvers<undefined>()
  if (boundary === 'prepare') {
    await mountTitleProvider(ctx)
    ctx.on('llm/stream', (options, next) => {
      if (options.purpose !== 'session-title') return next()
      return (async function* () {
        await titleRelease.promise
        try {
          yield* next()
        } finally {
          titleFinished = true
        }
      })()
    }, { prepend: true })
    onTestFinished(() => { titleRelease.resolve(undefined) })
  }
  const { created, member, page, mention } = await reviewDiscussion(space)
  const release = Promise.withResolvers<undefined>()
  let entered = false
  const hold = async () => {
    entered = true
    await release.promise
  }
  const sessions = ctx.sessionController
  const select = sessions.selectModel.bind(sessions)
  const prepare = adapter.prepareCall.bind(adapter)
  const stream = adapter.stream.bind(adapter)
  const pause = boundary === 'persona'
    ? vi.spyOn(sessions, 'selectModel').mockImplementationOnce(async (...args) => {
      await hold()
      return select(...args)
    })
    : boundary === 'prepare'
      ? vi.spyOn(adapter, 'prepareCall').mockImplementationOnce(async (...args) => {
        await hold()
        return prepare(...args)
      })
      : vi.spyOn(adapter, 'stream').mockImplementationOnce(async function* (options) {
        for await (const chunk of stream(options)) {
          if (chunk.type === 'finish') await hold()
          yield chunk
        }
      })
  let commentId: string | undefined
  const current = () => space.listComments(page.page.id).find(comment => comment.id === commentId)
  try {
    const submitted = await controller.addComment(mention)
    commentId = submitted.comment.id
    expect(submitted.mentioned).toBe(true)
    await expect.poll(() => ({ entered, error: current()?.replyError })).toEqual({ entered: true, error: null })
    expect(current()).toMatchObject({ replyState: 'pending', sessionId: expect.any(String) as string })
    await space.removeMember(created.id, 'owner', member.id)
  } finally {
    release.resolve(undefined)
    try {
      if (commentId !== undefined) await expect.poll(() => current()?.replyState).not.toBe('pending')
    } finally {
      pause.mockRestore()
    }
  }
  expect(current()).toMatchObject({ replyState: 'failed', replyError: 'the mentioned AI member is no longer active in this space' })
  const sessionId = current()?.sessionId
  if (sessionId == null) throw new Error('The reply attempt did not retain its Session')
  const live = ctx.agents.get(SessionId(sessionId))
  if (live === undefined) throw new Error('The reply attempt Session was not published')
  await live.whenIdle()
  if (boundary === 'prepare') {
    titleRelease.resolve(undefined)
    await expect.poll(() => titleFinished).toBe(true)
    expect(live.session.snapshotEvents().some(event => event.type === 'session/title-llm-request')).toBe(true)
  }
  const dispatched = boundary === 'stream' || boundary === 'empty stream'
  expect(adapter.requests).toHaveLength(dispatched ? 1 : 0)
  const messages = live.session.deriveMessages().filter(message => message.role === 'assistant')
  expect(messages).toEqual(dispatched ? [expect.objectContaining({ content: [{ type: 'text', text: answer }] })] : [])
  expect(space.listComments(page.page.id)).toHaveLength(1)
})

it('drains an automatic reply during controller unload and keeps an ordinary Session live', async () => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller, controllerPlugin } = await boot(['Ordinary conversation', 'Ordinary answer'])
  await mountTitleProvider(ctx)
  const ordinary = await ctx.sessionController.create({})
  const ordinaryAgent = ctx.agents.get(ordinary.sessionId)
  if (ordinaryAgent === undefined) throw new Error('The ordinary Session was not published')
  ordinaryAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'Ordinary prompt' }], source: { kind: 'user' } }))
  await ordinaryAgent.whenIdle()
  await expect.poll(() => adapter.requests.map(request => request.sessionId)).toEqual([ordinary.sessionId, ordinary.sessionId])
  expect(adapter.requests.filter(request => request.purpose === 'session-title')).toHaveLength(1)

  const { page, mention } = await reviewDiscussion(space)
  const release = Promise.withResolvers<undefined>()
  const prepare = adapter.prepareCall.bind(adapter)
  let preparing: AbortSignal | undefined
  const pause = vi.spyOn(adapter, 'prepareCall').mockImplementationOnce(async (provider, model, signal) => {
    preparing = signal
    await release.promise
    return prepare(provider, model, signal)
  })
  let unloading: Promise<void> | undefined
  let sessionId: SessionId | undefined
  try {
    const submitted = await controller.addComment(mention)
    const current = () => space.listComments(page.page.id).find(comment => comment.id === submitted.comment.id)
    await expect.poll(() => ({ preparing: preparing !== undefined, error: current()?.replyError }))
      .toEqual({ preparing: true, error: null })
    const replySessionId = current()?.sessionId
    if (replySessionId == null) throw new Error('The automatic reply Session was not retained')
    sessionId = SessionId(replySessionId)
    expect(ctx.agents.get(sessionId)?.session.header.cwd).toBe(ordinaryAgent.session.header.cwd)
    unloading = controllerPlugin.dispose()
    await expect.poll(() => preparing?.aborted).toBe(true)
    expect(current()).toMatchObject({ replyState: 'failed', replyError: expect.stringContaining('Space controller stopped') as string })
  } finally {
    release.resolve(undefined)
    try {
      await unloading
    } finally {
      pause.mockRestore()
    }
  }
  expect(sessionId).toBeDefined()
  if (sessionId === undefined) throw new Error('The automatic reply Session was not retained')
  expect(ctx.agents.get(sessionId)).toBeUndefined()
  expect(ctx.sessions.get(sessionId)).toBeUndefined()
  expect(ctx.agents.get(ordinary.sessionId)).toBe(ordinaryAgent)
  expect(adapter.requests.map(request => request.sessionId)).toEqual([ordinary.sessionId, ordinary.sessionId])
  expect(space.listComments(page.page.id)).toHaveLength(1)
})

it('cancels a title preparation still running when its automatic reply Session detaches', async () => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller, controllerPlugin } = await boot(['The measurement is 3 ms.'])
  await mountTitleProvider(ctx)
  const { page, mention } = await reviewDiscussion(space)
  const release = Promise.withResolvers<undefined>()
  const prepared = Promise.withResolvers<undefined>()
  const prepare = adapter.prepareCall.bind(adapter)
  let titleSignal: AbortSignal | undefined
  const pause = vi.spyOn(adapter, 'prepareCall')
    .mockImplementationOnce(prepare)
    .mockImplementationOnce(async (provider, model, signal) => {
      titleSignal = signal
      await release.promise
      try {
        return await prepare(provider, model, signal)
      } finally {
        prepared.resolve(undefined)
      }
    })
  try {
    const submitted = await controller.addComment(mention)
    const current = () => space.listComments(page.page.id).find(comment => comment.id === submitted.comment.id)
    await expect.poll(() => ({ titlePreparing: titleSignal !== undefined, replyState: current()?.replyState }))
      .toEqual({ titlePreparing: true, replyState: 'answered' })
    await controllerPlugin.dispose()
    expect(titleSignal?.aborted).toBe(true)
    expect(adapter.requests.map(request => request.sessionId)).toEqual([current()?.sessionId])
  } finally {
    release.resolve(undefined)
    try {
      if (titleSignal !== undefined) await prepared.promise
    } finally {
      pause.mockRestore()
    }
  }
  expect(adapter.requests.filter(request => request.purpose === 'session-title')).toEqual([])
  expect(space.listComments(page.page.id)).toHaveLength(2)
})

it('retains an independent persona preparation failure during controller unload', async () => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller, controllerPlugin } = await boot()
  const { page, mention } = await reviewDiscussion(space)
  const release = Promise.withResolvers<undefined>()
  const sessions = ctx.sessionController
  const create = sessions.createOwnedSession.bind(sessions)
  let creationSignal: AbortSignal | undefined
  const observe = vi.spyOn(sessions, 'createOwnedSession').mockImplementationOnce((owner, signal) => {
    creationSignal = signal
    return create(owner, signal)
  })
  const failure = new Error('The selected persona model is unavailable.')
  const pause = vi.spyOn(sessions, 'selectModel').mockImplementationOnce(async () => {
    await release.promise
    throw failure
  })
  let unloading: Promise<void> | undefined
  try {
    const submitted = await controller.addComment(mention)
    await expect.poll(() => pause).toHaveBeenCalledOnce()
    unloading = controllerPlugin.dispose()
    await expect.poll(() => creationSignal?.aborted).toBe(true)
    release.resolve(undefined)
    await unloading
    expect(space.listComments(page.page.id)).toEqual([expect.objectContaining({
      id: submitted.comment.id, replyState: 'failed', replyError: failure.message,
    })])
    expect(adapter.requests).toEqual([])
  } finally {
    release.resolve(undefined)
    try {
      await unloading
    } finally {
      pause.mockRestore()
      observe.mockRestore()
    }
  }
})

it.each(['member', 'authorizer'] as const)('denies title generation for a mention Session without its %s', async (missing) => {
  const boot = await conversationFixture()
  const answer = 'The ordinary turn finished.'
  const { ctx, adapter, space } = await boot([answer])
  await mountTitleProvider(ctx)
  const { created, member } = await reviewDiscussion(space)
  const { sessionId } = await ctx.sessionController.create({})
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error('The Session was not published')
  const scope = await space.bindWorkSet({
    spaceId: created.id, authorizedBy: 'owner', sessionId, purpose: 'mention', runId: null,
    aiMemberId: missing === 'member' ? null : member.id,
    readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false,
    followReferences: false, toolPreset: persona.toolPreset, maxTokens: null, instruction: null,
  })
  if (missing === 'authorizer') {
    const { id, authorizedBy: _authorizer, ...legacy } = scope
    const domain = ctx.storageDomain.get(spaceDomainSpec.name)
    if (domain === undefined) throw new Error('The Space domain was not opened')
    await domain.table('work_sets').put(id, spaceDomainSpec.tables.work_sets.valueSchema.parse(legacy))
    expect(space.getSessionWorkSet(sessionId)?.authorizedBy).toBeNull()
  }

  let refusal: unknown
  ctx.on('llm/stream', (options, next) => {
    if (options.purpose !== 'session-title') return next()
    return (async function* () {
      try {
        yield* next()
      } catch (error) {
        refusal = error
        throw error
      }
    })()
  }, { prepend: true })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'First prompt in a retained discussion' }],
    source: { kind: 'user' } }))
  await agent.whenIdle()
  await expect.poll(() => refusal).toBeInstanceOf(SpaceStateError)
  expect(refusal).toMatchObject({ code: 'page/forbidden', message: 'the mention Session has no authorized AI member' })
  expect(agent.session.snapshotEvents().some(event => event.type === 'session/title-llm-request')).toBe(true)
  expect(agent.session.deriveMessages()).toContainEqual(expect.objectContaining({
    role: 'assistant', content: [{ type: 'text', text: answer }],
  }))
  expect(adapter.requests.map(request => request.purpose)).not.toContain('session-title')
  expect(adapter.requests).toHaveLength(1)
})

it('reports a refused receipt write and retains the graceful shutdown repair after reopening', async () => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller, controllerPlugin, registryPlugin, sqlitePath } = await boot()
  const { created, member, page, mention } = await reviewDiscussion(space)
  const sessions = ctx.sessionController
  const select = sessions.selectModel.bind(sessions)
  const release = Promise.withResolvers<undefined>()
  const prepare = vi.spyOn(sessions, 'selectModel').mockImplementationOnce(async (...args) => {
    await release.promise
    return select(...args)
  })
  let reported: unknown
  ctx.logger.exporter({ export(message) {
    if (message.type === 'error' && message.args[0] === 'space mention failure could not be recorded') reported = message.args[1]
  } })
  let commentId: string
  {
    using database = new DatabaseSync(sqlitePath)
    const receipt = database.prepare(`SELECT json_extract(value, '$.replyState') AS state,
      json_extract(value, '$.replyError') AS error FROM u_space_comments WHERE key = ?`)
    try {
      const submitted = await controller.addComment(mention)
      commentId = submitted.comment.id
      await expect.poll(() => prepare).toHaveBeenCalledOnce()
      using _fault = refuseFailedMentionReceipt(database, commentId)
      await space.removeMember(created.id, 'owner', member.id)
      release.resolve(undefined)
      await expect.poll(() => reported).toBeInstanceOf(AggregateError)
      if (!(reported instanceof AggregateError)) throw new Error('The failure receipt was not reported')
      expect(reported.errors[0]).toBeInstanceOf(SpaceStateError)
      expect(reported.errors[1]).toBeInstanceOf(Error)
      expect(reported.errors).toEqual([
        expect.objectContaining({ code: 'page/forbidden', message: 'the mentioned AI member is no longer active in this space' }),
        expect.objectContaining({ message: expect.stringContaining('failure receipt unavailable') as string }),
      ])
      expect(space.listComments(page.page.id)).toEqual([expect.objectContaining({ id: commentId, replyState: 'pending' })])
      expect(receipt.get(commentId)).toMatchObject({ state: 'pending', error: null })
      expect(adapter.requests).toEqual([])
    } finally {
      release.resolve(undefined)
      prepare.mockRestore()
    }
    await controllerPlugin.dispose()
    await registryPlugin.dispose()
    expect(receipt.get(commentId)).toMatchObject({
      state: 'failed', error: expect.stringContaining('interrupted by a host restart') as string,
    })
  }
  const restored = await boot()
  expect(restored.space.listComments(page.page.id)).toEqual([expect.objectContaining({
    id: commentId, replyState: 'failed', replyError: expect.stringContaining('interrupted by a host restart') as string,
  })])
  expect(restored.adapter.requests).toEqual([])
})

it('answers the next mention after Session creation and its failure receipt both fail', async () => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller, sqlitePath } = await boot(['The queued reply completed.'])
  const { page, mention } = await reviewDiscussion(space)
  const release = Promise.withResolvers<undefined>()
  const failure = new Error('The first reply writer could not be created.')
  let rejectedSessionId: SessionId | undefined
  const opening = vi.spyOn(ctx.sessionPersistence, 'create').mockImplementationOnce(async (header) => {
    rejectedSessionId = header.id
    await release.promise
    throw failure
  })
  let reported: unknown
  ctx.logger.exporter({ export(message) {
    if (message.type === 'error' && message.args[0] === 'space mention failure could not be recorded') reported = message.args[1]
  } })
  using database = new DatabaseSync(sqlitePath)
  const comments = () => space.listComments(page.page.id)
  try {
    const first = await controller.addComment(mention)
    expect(first.mentioned).toBe(true)
    await expect.poll(() => opening).toHaveBeenCalledOnce()
    using _fault = refuseFailedMentionReceipt(database, first.comment.id)
    const next = await controller.addComment({ ...mention, body: 'Please check the next measurement.' })
    expect(next.mentioned).toBe(true)
    expect(opening).toHaveBeenCalledOnce()
    expect(adapter.requests).toEqual([])
    release.resolve(undefined)

    const nextComment = () => comments().find(comment => comment.id === next.comment.id)
    await expect.poll(nextComment).toMatchObject({ replyState: 'answered', sessionId: expect.any(String) as string })
    expect(reported).toBeInstanceOf(AggregateError)
    if (!(reported instanceof AggregateError)) throw new Error('The failure receipt was not reported')
    expect(reported.errors).toHaveLength(2)
    expect(reported.errors[0]).toBe(failure)
    expect(reported.errors[1]).toBeInstanceOf(Error)
    expect(reported.errors[1]).toMatchObject({ message: 'failure receipt unavailable' })
    expect(comments()).toContainEqual(expect.objectContaining({
      id: first.comment.id, sessionId: null, replyState: 'pending', replyError: null,
    }))
    expect(comments()).toContainEqual(expect.objectContaining({ parentId: next.comment.id, body: 'The queued reply completed.' }))
    expect(comments()).toHaveLength(3)
    if (rejectedSessionId === undefined) throw new Error('The first reply did not attempt Session creation')
    expect(ctx.agents.get(rejectedSessionId)).toBeUndefined()
    expect(ctx.sessions.get(rejectedSessionId)).toBeUndefined()
    expect(adapter.requests.map(request => request.sessionId)).toEqual([nextComment()?.sessionId])
  } finally {
    release.resolve(undefined)
    opening.mockRestore()
  }
})

it('reports an owned writer close failure after releasing the automatic Session', async () => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller, controllerPlugin } = await boot(['The retained reply.'])
  const ordinary = await ctx.sessionController.create({})
  const ordinaryAgent = ctx.agents.get(ordinary.sessionId)
  if (ordinaryAgent === undefined) throw new Error('The ordinary Session was not published')
  const { page, mention } = await reviewDiscussion(space)
  const persistence = ctx.sessionPersistence
  const create = persistence.create.bind(persistence)
  const failure = new Error('The owned writer reported a final drain failure.')
  const opening = vi.spyOn(persistence, 'create').mockImplementationOnce(async (...args) => {
    const writer = await create(...args)
    const close = writer.close.bind(writer)
    vi.spyOn(writer, 'close').mockImplementationOnce(async () => {
      await close()
      throw failure
    })
    return writer
  })
  let reported: unknown
  ctx.logger.exporter({ export(message) {
    if (message.type === 'error' && message.args[0] === 'Automatic comment replies could not be fully closed.') reported = message.args[1]
  } })
  try {
    const submitted = await controller.addComment(mention)
    const current = () => space.listComments(page.page.id).find(comment => comment.id === submitted.comment.id)
    await expect.poll(() => current()?.replyState).toBe('answered')
    const replySessionId = current()?.sessionId
    if (replySessionId == null) throw new Error('The reply Session was not retained')
    const sessionId = SessionId(replySessionId)
    await controllerPlugin.dispose()
    expect(reported).toBeInstanceOf(AggregateError)
    if (!(reported instanceof AggregateError)) throw new Error('The owned writer failure was not reported')
    expect(reported.errors).toHaveLength(1)
    expect(reported.errors[0]).toBe(failure)
    expect(ctx.agents.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.agents.get(ordinary.sessionId)).toBe(ordinaryAgent)
    const reopened = await persistence.open(sessionId, 'write')
    try {
      const stored = await reopened.read(0)
      expect(stored.events.some(event => event.type === 'assistant/message')).toBe(true)
    } finally {
      await reopened.close()
    }
    expect(space.listComments(page.page.id)).toContainEqual(expect.objectContaining({
      parentId: submitted.comment.id, body: 'The retained reply.',
    }))
    expect(adapter.requests.map(request => request.sessionId)).toEqual([sessionId])
  } finally {
    opening.mockRestore()
  }
})

it.each(['continuation', 'unload'] as const)('keeps a pre-step compaction membership refusal in force through %s', async (outcome) => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller, controllerPlugin } = await boot(['Ordinary compaction result.'])
  const ordinary = await ctx.sessionController.create({})
  const { created, member, page, mention } = await reviewDiscussion(space)
  const allowAuxiliary = Promise.withResolvers<undefined>()
  const allowMain = Promise.withResolvers<undefined>()
  const auxiliaryChunks: StreamChunk[] = []
  let mentionSessionId: SessionId | undefined
  let preStepSignal: AbortSignal | undefined
  let auxiliaryFailure: unknown
  let mainFailure: unknown
  let unloading: Promise<void> | undefined
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    if (agent.id === ordinary.sessionId) return next()
    mentionSessionId = agent.id
    preStepSignal = signal
    await allowAuxiliary.promise
    try {
      for await (const chunk of ctx.llm.stream({
        provider: 'mock', model: 'mock', sessionId: agent.id, purpose: 'compaction', messages: [], signal,
      })) auxiliaryChunks.push(chunk)
    } catch (error) {
      auxiliaryFailure = error
    }
    await allowMain.promise
    return next()
  }, { prepend: true })
  ctx.on('llm/stream', (options, next) => {
    if (options.sessionId !== mentionSessionId || options.purpose === 'compaction') return next()
    return (async function* () {
      try {
        yield* next()
      } catch (error) {
        mainFailure = error
        throw error
      }
    })()
  }, { prepend: true })
  try {
    const submitted = await controller.addComment(mention)
    const current = () => space.listComments(page.page.id).find(comment => comment.id === submitted.comment.id)
    await expect.poll(() => mentionSessionId).toBeDefined()
    const sessionId = mentionSessionId
    if (sessionId === undefined) throw new Error('The mention did not reach pre-step')
    const agent = ctx.agents.get(sessionId)
    if (agent === undefined) throw new Error('The mention Agent was not published')
    const waitingForIdle = vi.spyOn(agent, 'whenIdle')
    onTestFinished(() => { waitingForIdle.mockRestore() })
    await space.removeMember(created.id, 'owner', member.id)
    allowAuxiliary.resolve(undefined)
    await expect.poll(() => auxiliaryFailure).toBeInstanceOf(SpaceStateError)
    expect(auxiliaryFailure).toMatchObject({ code: 'page/forbidden' })
    await expect.poll(current).toMatchObject({
      replyState: 'failed', replyError: 'the mentioned AI member is no longer active in this space',
    })
    await expect.poll(() => waitingForIdle).toHaveBeenCalledOnce()
    expect(auxiliaryChunks).toEqual([])
    expect(adapter.requests).toEqual([])
    if (outcome === 'unload') {
      unloading = controllerPlugin.dispose()
      await expect.poll(() => preStepSignal?.aborted).toBe(true)
      allowMain.resolve(undefined)
      await unloading
      expect(ctx.agents.get(sessionId)).toBeUndefined()
    } else {
      allowMain.resolve(undefined)
      await agent.whenIdle()
    }
    expect(adapter.requests).toEqual([])
    if (outcome === 'continuation') expect(mainFailure).toBe(auxiliaryFailure)
    expect(space.listComments(page.page.id)).toHaveLength(1)

    const ordinaryChunks: StreamChunk[] = []
    for await (const chunk of ctx.llm.stream({
      provider: 'mock', model: 'mock', sessionId: ordinary.sessionId, purpose: 'compaction', messages: [],
    })) ordinaryChunks.push(chunk)
    expect(ordinaryChunks).toEqual(textResponse('Ordinary compaction result.'))
    expect(adapter.requests.map(request => request.sessionId)).toEqual([ordinary.sessionId])
  } finally {
    allowAuxiliary.resolve(undefined)
    allowMain.resolve(undefined)
    await unloading
  }
})

it('records a nested mention failure when an active member finishes without text', async () => {
  const boot = await conversationFixture()
  const { adapter, space, controller, sqlitePath } = await boot([' '])
  const { page, mention } = await reviewDiscussion(space)
  const { parent } = await openNestedDiscussion(controller, mention)
  const submitted = await controller.addComment({ ...mention, parentId: parent.id })
  expect(submitted.mentioned).toBe(true)
  const comments = () => space.listComments(page.page.id)
  const current = () => comments().find(comment => comment.id === submitted.comment.id)
  await expect.poll(current).toMatchObject({
    parentId: parent.id, replyState: 'failed', replyError: 'the agent finished without text',
  })
  const sessionId = current()?.sessionId
  if (sessionId == null) throw new Error('The nested mention did not retain its Session')
  expect(adapter.requests.map(request => request.sessionId)).toEqual([sessionId])
  expect(comments()).toHaveLength(3)
  using database = new DatabaseSync(sqlitePath)
  expect(database.prepare(`SELECT json_extract(value, '$.replyState') AS state,
    json_extract(value, '$.replyError') AS error FROM u_space_comments WHERE key = ?`).get(submitted.comment.id))
    .toMatchObject({ state: 'failed', error: 'the agent finished without text' })
})

it.each(['resolved', 'deleted'] as const)('skips a nested mention in a discussion %s during persona setup', async (closure) => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller } = await boot(['The new discussion is active.'])
  const { created, page, mention } = await reviewDiscussion(space)
  const { root, parent } = await openNestedDiscussion(controller, mention)
  const release = Promise.withResolvers<undefined>()
  const sessions = ctx.sessionController
  const select = sessions.selectModel.bind(sessions)
  const prepare = vi.spyOn(sessions, 'selectModel').mockImplementationOnce(async (...args) => {
    await release.promise
    return select(...args)
  })
  const comments = () => space.listComments(page.page.id)
  try {
    const nested = await controller.addComment({ ...mention, parentId: parent.id })
    const current = () => comments().find(comment => comment.id === nested.comment.id)
    expect(nested.mentioned).toBe(true)
    await expect.poll(() => prepare).toHaveBeenCalledOnce()
    expect(current()).toMatchObject({ replyState: 'pending', sessionId: expect.any(String) as string })
    const skippedSessionId = current()?.sessionId
    if (skippedSessionId == null) throw new Error('The skipped mention did not retain its Session')
    let nextPage = page
    if (closure === 'deleted') {
      expect(await controller.deletePage({ pageId: page.page.id })).toEqual({ deleted: true })
      expect(space.getPage(page.page.id)).toBeUndefined()
      expect(comments()).toEqual([])
      nextPage = await space.createPage({ spaceId: created.id, title: 'New measurements',
        kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    } else {
      expect(await controller.resolveComment({ commentId: parent.id, resolved: true, actorId: 'owner' }))
        .toEqual({ commentId: root.id })
      expect(comments()).toContainEqual(expect.objectContaining({ id: root.id, resolvedBy: 'owner', resolvedAt: expect.any(String) as string }))
    }
    const next = await controller.addComment({ ...mention, pageId: nextPage.page.id, revisionId: nextPage.revision.id,
      body: 'Check the measurements in this new discussion.' })
    expect(next.mentioned).toBe(true)
    release.resolve(undefined)

    const nextComments = () => space.listComments(nextPage.page.id)
    const nextComment = () => nextComments().find(comment => comment.id === next.comment.id)
    await expect.poll(nextComment).toMatchObject({ replyState: 'answered', sessionId: expect.any(String) as string })
    const skipped = ctx.agents.get(SessionId(skippedSessionId))
    if (skipped === undefined) throw new Error('The skipped Agent was not published')
    expect(skipped.session.deriveMessages()).toEqual([])
    expect(skipped.session.snapshotEvents().some(event => event.type === 'agent/inbox/spliced')).toBe(false)
    expect(adapter.requests.map(request => request.sessionId)).toEqual([nextComment()?.sessionId])
    expect(nextComments()).toContainEqual(expect.objectContaining({ parentId: next.comment.id, body: 'The new discussion is active.' }))
    expect(comments().filter(comment => comment.parentId === nested.comment.id)).toEqual([])
    if (closure === 'deleted') expect(comments()).toEqual([])
  } finally {
    release.resolve(undefined)
    prepare.mockRestore()
  }
})

it('skips closed mentions before opening a Session or binding its work set', async () => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller } = await boot(['The open discussion was reviewed.'])
  const { page, mention } = await reviewDiscussion(space)
  const release = Promise.withResolvers<undefined>()
  const markReply = space.markReply.bind(space)
  let sessionBound = false
  const pending = vi.spyOn(space, 'markReply').mockImplementationOnce(async (...args) => {
    const receipt = await markReply(...args)
    sessionBound = true
    await release.promise
    return receipt
  })
  const comments = () => space.listComments(page.page.id)
  try {
    const first = await controller.addComment(mention)
    await expect.poll(() => sessionBound).toBe(true)
    const second = await controller.addComment({ ...mention, body: 'Review this separate discussion.' })
    expect(first.mentioned && second.mentioned).toBe(true)
    await controller.resolveComment({ commentId: first.comment.id, actorId: 'owner', resolved: true })
    await controller.resolveComment({ commentId: second.comment.id, actorId: 'owner', resolved: true })
    const third = await controller.addComment({ ...mention, body: 'Review the open discussion.' })
    expect(third.mentioned).toBe(true)
    release.resolve(undefined)

    const find = (commentId: string) => comments().find(comment => comment.id === commentId)
    await expect.poll(() => find(third.comment.id)).toMatchObject({ replyState: 'answered', sessionId: expect.any(String) as string })
    const firstComment = find(first.comment.id)
    const skippedSessionId = firstComment?.sessionId
    if (skippedSessionId == null) throw new Error('The first discussion did not retain its opened Session')
    expect(firstComment).toMatchObject({ resolvedBy: 'owner', replyState: 'pending' })
    expect(find(second.comment.id)).toMatchObject({ resolvedBy: 'owner', sessionId: null, replyState: 'pending' })
    expect(space.getSessionWorkSet(skippedSessionId)).toBeUndefined()
    const skippedAgent = ctx.agents.get(SessionId(skippedSessionId))
    if (skippedAgent === undefined) throw new Error('The skipped Agent was not published')
    expect(skippedAgent.session.snapshotEvents().some(event => event.type === 'agent/inbox/spliced')).toBe(false)
    expect(adapter.requests.map(request => request.sessionId)).toEqual([find(third.comment.id)?.sessionId])
    expect(comments().filter(comment => comment.parentId !== null)).toEqual([
      expect.objectContaining({ parentId: third.comment.id, body: 'The open discussion was reviewed.' }),
    ])
  } finally {
    release.resolve(undefined)
    pending.mockRestore()
  }
})

it('records a citation without a Session sequence and reports a primitive page-reader failure', async () => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controllerPlugin } = await boot(['The page was reviewed.'])
  await controllerPlugin.dispose()
  const { created, page, mention } = await reviewDiscussion(space)
  const failedBody = 'Try the unavailable page reader.'
  const bridge = new CommentReplyBridge(space, sessionReplyRuntime(ctx, SpaceController.Config({}).replyTimeoutMs),
    signal => ctx.sessionController.createOwnedSession(ctx, signal),
    async ({ comment }) => {
      if (comment.body === failedBody) throw 'fixture page reader failed'
      return space.resolveReadableRevision(comment.pageId, comment.authorId, comment.revisionId)?.text ?? null
    })
  const replies = new Map<string, Promise<void>>()
  const stop = ctx.on('space/comment-mentioned', (payload) => {
    replies.set(payload.comment.id, bridge.handle(payload))
  })
  onTestFinished(async () => {
    stop()
    await bridge.close()
  })
  const first = await space.addComment(mention)
  await expect(replies.get(first.comment.id)).resolves.toBeUndefined()
  const comments = () => space.listComments(page.page.id)
  const answered = comments().find(comment => comment.id === first.comment.id)
  expect(answered).toMatchObject({ replyState: 'answered', sessionId: expect.any(String) as string })
  expect(space.snapshot(created.id).citations).toEqual([
    expect.objectContaining({ sessionId: answered?.sessionId, sessionSeq: null, pageId: page.page.id,
      revisionId: page.revision.id, includedInPrompt: true }),
  ])
  const second = await space.addComment({ ...mention, body: failedBody })
  await expect(replies.get(second.comment.id)).resolves.toBeUndefined()
  expect(comments().find(comment => comment.id === second.comment.id)).toMatchObject({
    replyState: 'failed', replyError: 'reply failed', sessionId: expect.any(String) as string,
  })
  expect(comments().filter(comment => comment.parentId !== null)).toEqual([
    expect.objectContaining({ parentId: first.comment.id, body: 'The page was reviewed.' }),
  ])
  expect(adapter.requests.map(request => request.sessionId)).toEqual([answered?.sessionId])
})

it('answers a mention whose author reads the page through the access principal the Host named', async () => {
  const open = await conversationFixture()
  const { adapter, space } = await open(['The measurement is 3 ms.'])
  const { page, mention } = await reviewDiscussion(space)
  const { comment } = await space.addComment({ ...mention, authorId: 'resident-1' }, 'owner')
  const current = () => space.listComments(page.page.id).find(row => row.id === comment.id)
  await expect.poll(() => current()?.replyState).toBe('answered')
  expect(current()).toMatchObject({ authorId: 'resident-1', replyError: null })
  expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('The measurement is 3 ms.')
})
