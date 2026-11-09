/** Private Space conversations through the production Session controller, AgentLoop, and persistence. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import AgentLoop from '@moonweaveai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/dsh-agent-loop-testkit'
import CantiluneToolRegistry from '@moonweaveai/dsh-cantilune-tools'
import * as Agency from '@moonweaveai/dsh-cantilune-tools/agency'
import * as Content from '@moonweaveai/dsh-cantilune-tools/content'
import * as Space from '@moonweaveai/dsh-cantilune-tools/space'
import * as Work from '@moonweaveai/dsh-cantilune-tools/work'
import DataTree from '@moonweaveai/dsh-data-tree'
import { spaceAdapter } from '@moonweaveai/dsh-data-sources/src/space.ts'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import PermissionPresets from '@moonweaveai/dsh-permission-presets'
import ProjectGraph from '@moonweaveai/dsh-project-graph'
import SandboxPolicy from '@moonweaveai/dsh-sandbox-policy'
import { SessionId } from '@moonweaveai/dsh-session'
import * as Persistence from '@moonweaveai/dsh-session-persistence-jsonl'
import SpaceRegistry from '@moonweaveai/dsh-space'
import Storage from '@moonweaveai/dsh-storage'
import * as Domain from '@moonweaveai/dsh-storage-domain'
import * as Sqlite from '@moonweaveai/dsh-storage-sqlite'
import WorkspaceRegistry from '@moonweaveai/dsh-workspace'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { createSessionTestController } from '../../session-controller/tests/test-remote.ts'
import SpaceController from '../src/index.ts'

class ConversationAdapter extends MockAdapter {
  override listModels() { return Promise.resolve([{ provider: 'mock', id: 'mock', name: 'Fixture model' }]) }
}

async function conversationFixture() {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-conversation-lifecycle-'))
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
    await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
    await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
    await ctx.plugin(SpaceRegistry)
    await ctx.plugin(DataTree)
    await ctx.plugin(ProjectGraph)
    ctx.effect(() => ctx.dataTree.register(spaceAdapter(ctx)))
    await ctx.plugin(CantiluneToolRegistry)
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
    await ctx.plugin(SpaceController, { trashSweepIntervalMs: 0 })
    return { ctx, adapter, space: ctx.spaceRegistry, controller: ctx.spaceController }
  }
}

const persona = {
  duty: 'Review independent observations', instructions: 'Answer with the source measurements.',
  modelId: 'mock/mock', toolPreset: 'read-only', mayOwnTasks: true, avatar: { kind: 'monogram' },
} as const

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
    detail: request.text, target: expect.objectContaining({ pageId: recipient.pageId }),
  })])
})

it.each(['persona', 'prepare', 'stream'] as const)('fails a pending mention when its AI member is removed during %s', async (boundary) => {
  const boot = await conversationFixture()
  const { ctx, adapter, space, controller } = await boot(['The retained measurement was checked.'])
  const created = await space.createSpace('Comment review')
  const member = await space.upsertAgent({ ...persona, spaceId: created.id, name: 'Archivist' })
  const page = await space.createPage({ spaceId: created.id, title: 'Source measurements',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'The measurement is 3 ms.' })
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
        await hold()
        yield* stream(options)
      })
  let commentId: string | undefined
  const current = () => space.listComments(page.page.id).find(comment => comment.id === commentId)
  try {
    const submitted = await controller.addComment({ pageId: page.page.id, revisionId: page.revision.id, anchor: 'page',
      authorId: 'owner', body: 'Check the retained measurement.', mentionedPrincipalIds: [member.id] })
    commentId = submitted.comment.id
    expect(submitted.mentioned).toBe(true)
    await expect.poll(() => entered).toBe(true)
    expect(current()).toMatchObject({ replyState: 'pending', sessionId: expect.any(String) })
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
  expect(adapter.requests).toHaveLength(boundary === 'stream' ? 1 : 0)
  expect(live.session.snapshotEvents().some(event => event.type === 'assistant/message')).toBe(boundary === 'stream')
  expect(space.listComments(page.page.id)).toHaveLength(1)
})
