/** Real private AI conversations, restored in a second profile process. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import type { SessionRequestId } from '@moonweaveai/orsus-api-session-controller'
import { SessionId } from '@moonweaveai/orsus-session'
import { installLlmReplay } from '@moonweaveai/orsus-llm-replay'
import { pageMutationRevision } from '@moonweaveai/orsus-space'
import type {} from '../../src/index.ts'

/** Profile plugin identity. */
export const name = 'space-conversation-test'
/** Production services used by the conversation lifecycle. */
export const inject = ['spaceController', 'sessionController', 'spaceRegistry', 'permissionPresets', 'agents', 'llm', 'tools']

/**
 * Open and prompt a genuine conversation, or restore its durable identity after host restart.
 * @param ctx - shipped web profile context.
 */
export async function apply(ctx: Context): Promise<void> {
  try { await exercise(ctx) } catch (error) {
    process.stdout.write(`SPACE_CONVERSATION_FAILURE ${JSON.stringify(error instanceof Error ? error.message : String(error))}\n`)
    throw error
  }
}

/** The Host feed collector owns the two feed tools; every other native tool belongs to its Agent. */
function assertFeedToolsOnlyGlobal(ctx: Context, failure: string): void {
  const names = ctx.tools.schemas().map(tool => tool.name).filter(name => name.startsWith('canti_')).sort()
  if (names.join() !== 'canti_feed_read,canti_feed_search') throw new Error(`${failure}: ${names.join(', ')}`)
}

async function exercise(ctx: Context): Promise<void> {
  const recording = process.env['ORSUS_SPACE_CONVERSATION_REPLAY']
  const replay = recording === undefined ? undefined : installLlmReplay(ctx, {
    file: recording,
    providers: [{ id: 'orsus-official', name: 'Recorded provider', models: [{ id: 'deepseek-flash', contextWindow: 128_000 }] }],
  })
  if (replay !== undefined) ctx.effect(() => replay.dispose)
  const api = ctx.spaceController
  const restore = process.env['ORSUS_SPACE_CONVERSATION_AGENT']
  if (process.env['ORSUS_SPACE_CONVERSATION_MENTION'] === '1') {
    await exerciseMention(ctx, restore, () => replay?.assertConsumed())
    return
  }
  if (restore !== undefined) {
    const expected = process.env['ORSUS_SPACE_CONVERSATION_SESSION']
    if (expected === undefined) throw new Error('restore needs the recorded session identity')
    if (ctx.agents.get(SessionId(expected)) !== undefined) throw new Error('restore fixture began with a live agent')
    const resolved = await ctx.sessionController.resolveAgent(SessionId(expected))
    if ('error' in resolved) throw new Error(resolved.error.message)
    const restoredTools = resolved.agent.ctx.tools.schemas(resolved.agent).map(tool => tool.name)
    if (!restoredTools.includes('space_read') || !restoredTools.includes('read')
      || restoredTools.filter(name => name.startsWith('canti_')).length !== 25) {
      throw new Error('direct Session restore lost its workspace tool confinement')
    }
    assertFeedToolsOnlyGlobal(ctx, 'restored native tools escaped their Agent')
    const opened = await api.openAgentConversation({ agentId: restore, actorId: 'owner' })
    if (opened.sessionId !== expected) throw new Error('reopening replaced the persisted conversation')
    const agent = ctx.agents.get(SessionId(expected))
    if (agent === undefined || !agent.session.deriveMessages().some(message => message.role === 'assistant')) {
      throw new Error('restoring did not recover the real conversation history')
    }
    process.stdout.write(`SPACE_CONVERSATION_RESULT ${JSON.stringify({ agentId: restore, sessionId: expected, restored: true })}\n`)
    return
  }
  const space = (await api.createSpace({ title: 'Private conversations' })).space
  const member = (await api.upsertAgent({ actorId: 'owner', spaceId: space.id, name: 'Collaborator', duty: 'Answer the requesting person',
    instructions: 'Answer the user directly. Do not call tools for greetings.', modelId: 'orsus-official/deepseek-flash',
    toolPreset: 'danger-full-access', mayOwnTasks: true, avatar: { kind: 'monogram' } })).agent
  const [opened, duplicate] = await Promise.all([
    api.openAgentConversation({ agentId: member.id, actorId: 'owner' }),
    api.openAgentConversation({ agentId: member.id, actorId: 'owner' }),
  ])
  if (opened.sessionId !== duplicate.sessionId) throw new Error('concurrent opens created separate conversations')
  const work = ctx.spaceRegistry.getSessionWorkSet(opened.sessionId)
  if (work === undefined || work.readablePageIds.length !== 0 || work.writablePageIds.length !== 0
    || work.searchRootIds.length !== 0) throw new Error('a new conversation inherited page access')
  const guest = await ctx.spaceRegistry.inviteMember(space.id, 'owner', 'Guest collaborator', 'guest', 'test-password-37')
  const grant = { pageId: member.pageId, granteePrincipalId: guest.principalId, actions: ['read', 'comment'] as const,
    expiresAt: null, actorId: 'owner' }
  const previewId = await ctx.spaceRegistry.share({ ...grant, previewId: null })
  if (previewId !== null) await ctx.spaceRegistry.share({ ...grant, previewId })
  const guestConversation = await api.openAgentConversation({ agentId: member.id, actorId: guest.principalId })
  if (guestConversation.sessionId === opened.sessionId) throw new Error('an interacting guest received private owner history')
  if (ctx.spaceRegistry.getAgent(member.id)?.sessionId !== opened.sessionId) throw new Error('the guest replaced the owner conversation')
  const ownerBindings = (await api.bindings({ actorId: 'owner' })).bindings
  const guestBindings = (await api.bindings({ actorId: guest.principalId })).bindings
  if (ownerBindings.length !== 1 || ownerBindings[0]?.sessionId !== opened.sessionId
    || guestBindings.length !== 1 || guestBindings[0]?.sessionId !== guestConversation.sessionId) {
    throw new Error('private conversation identities were omitted or shared with another person')
  }
  const guestSnapshot = ctx.spaceRegistry.snapshot(space.id, guest.principalId)
  if (guestSnapshot.assignments.length !== 1 || guestSnapshot.assignments[0]?.sessionId !== guestConversation.sessionId) {
    throw new Error('the private conversation assignment is absent from its workspace')
  }

  const stranger = await ctx.spaceRegistry.inviteMember(space.id, 'owner', 'Unshared guest', 'guest', 'test-password-38')
  let denied = false
  try { await api.openAgentConversation({ agentId: member.id, actorId: stranger.principalId }) } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'page/forbidden')) throw error
    denied = true
  }
  if (!denied) throw new Error('a guest without interaction permission opened a conversation')
  const live = ctx.agents.get(SessionId(opened.sessionId))
  if (live === undefined) throw new Error('the new conversation is not live')
  const names = live.ctx.tools.schemas(live).map(tool => tool.name).sort()
  if (!names.includes('space_read') || !names.includes('read') || names.filter(name => name.startsWith('canti_')).length !== 25) {
    throw new Error(`conversation lost configured native tools: ${names.join(', ')}`)
  }
  assertFeedToolsOnlyGlobal(ctx, 'native tools escaped their Agent')
  const root = await api.createPage({ spaceId: space.id, actorId: 'owner', title: 'Conversation execution root',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: '' })
  const scopedRequest = { actorId: 'owner', spaceId: space.id, agentId: member.id, readablePageIds: [], writablePageIds: [],
    searchRootIds: [], includeChildren: false, followReferences: false, toolPreset: member.toolPreset, maxTokens: null, instruction: null }
  await api.bindWorkSet({ ...scopedRequest, executionRootPageId: root.page.id })
  const scoped = ctx.spaceRegistry.getSessionWorkSet(opened.sessionId)
  if (scoped?.executionRootPageId !== root.page.id) throw new Error('the existing conversation did not retain its selected execution root')
  const list = await live.ctx.tools.execute({ agent: live, callId: ToolCallId('conversation-roots'),
    name: 'space_list', arguments: {}, signal: new AbortController().signal })
  if (list.isError || !JSON.stringify(list).includes(root.page.id)) throw new Error('the conversation root is not discoverable')
  const create = await live.ctx.tools.execute({ agent: live, callId: ToolCallId('conversation-create'),
    name: 'space_create', arguments: { parent_page_id: root.page.id, title: 'Conversation output', text: 'Draft' },
    signal: new AbortController().signal })
  if (create.isError || !ctx.spaceRegistry.snapshot(space.id).pages.some(page => page.parentId === root.page.id)) {
    throw new Error('an ordinary conversation could not create beneath its delegated root')
  }
  const readonly = ctx.permissionPresets.catalog().defaultOptions.find(option => ctx.permissionPresets.resolve(option.value).sandbox === 'read-only')
  if (readonly === undefined) throw new Error('the profile has no configured read-only preset')
  const nativeCreate = { action: 'create', spaceId: space.id, parentNodeId: root.page.id,
    title: 'Native permission check', text: 'Authorized native output', requestId: 'conversation-native-create' }
  const invokeNativeCreate = () => live.ctx.tools.execute({ agent: live, callId: ToolCallId(randomUUID()),
    name: 'canti_content_edit', arguments: nativeCreate, signal: new AbortController().signal })
  await api.bindWorkSet({ ...scopedRequest, executionRootPageId: root.page.id, toolPreset: readonly.value })
  const deniedCreate = await invokeNativeCreate()
  const readable = await live.ctx.tools.execute({ agent: live, callId: ToolCallId('conversation-native-readonly'),
    name: 'canti_content_read', arguments: { refs: [{ spaceId: space.id, nodeId: root.page.id }], view: 'content' },
    signal: new AbortController().signal })
  if (!deniedCreate.isError || readable.isError
    || ctx.spaceRegistry.snapshot(space.id).pages.some(page => page.title === nativeCreate.title)) {
    throw new Error('the current read-only preset did not retain reads and reject native creation')
  }
  await api.bindWorkSet({ ...scopedRequest, executionRootPageId: root.page.id })
  ctx.permissionPresets.set(live.session, readonly.value)
  if (!(await invokeNativeCreate()).isError) throw new Error('a live Session read-only override bypassed the configured writable work set')
  ctx.permissionPresets.set(live.session, member.toolPreset)
  const nativeCreated = await invokeNativeCreate()
  if (nativeCreated.isError || ctx.spaceRegistry.snapshot(space.id).pages.filter(page => page.title === nativeCreate.title).length !== 1) {
    throw new Error('restoring write permission did not create exactly one native output')
  }
  const nativePage = ctx.spaceRegistry.snapshot(space.id).pages.find(page => page.title === nativeCreate.title)
  if (nativePage === undefined) throw new Error('the native output is unavailable')
  const policyTask = await api.createPage({ spaceId: space.id, actorId: 'owner', parentId: root.page.id,
    title: 'Confirmation task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const policyProject = await api.createPage({ spaceId: space.id, actorId: 'owner', parentId: root.page.id,
    title: 'Confirmation project', kind: 'organization', organizationRole: 'project', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const graph = await live.ctx.tools.execute({ agent: live, callId: ToolCallId('conversation-project-graph'),
    name: 'canti_project_query', arguments: { spaceId: space.id, projectId: policyProject.page.id, view: 'graph' },
    signal: new AbortController().signal })
  if (graph.isError || !JSON.stringify(graph).includes('graphRevision') || !JSON.stringify(graph).includes(policyProject.page.id)) {
    throw new Error('the production conversation cannot navigate its delegated project graph')
  }
  const settings = ctx.spaceRegistry.getSpace(space.id)!.settings
  await api.updateSettings({ spaceId: space.id, expectedRevision: settings.revision, confirm: { ...settings.confirm, edit: 'confirm' } })
  const plan = { goal: 'Reviewed plan', phases: [{ id: 'check', title: 'Check' }] }
  const confirmedOperations = [
    { name: 'canti_content_edit', arguments: nativeCreate },
    { name: 'canti_task_apply', arguments: { action: 'update', spaceId: space.id, taskId: policyTask.page.id,
      expectedRevision: 1, task: { title: 'Unreviewed task change' }, requestId: 'unreviewed-task' } },
    { name: 'canti_task_plan', arguments: { action: 'create_draft', taskId: policyTask.page.id, expectedRevision: 0,
      plan, requestId: 'unreviewed-task-plan' } },
    { name: 'canti_project_apply', arguments: { action: 'update', spaceId: space.id, projectId: policyProject.page.id,
      expectedRevision: 0, project: { title: 'Unreviewed project change' }, requestId: 'unreviewed-project' } },
    { name: 'canti_project_plan', arguments: { action: 'create_draft', projectId: policyProject.page.id, expectedRevision: 0,
      plan, requestId: 'unreviewed-project-plan' } },
  ]
  for (const operation of confirmedOperations) {
    const denied = await live.ctx.tools.execute({ agent: live, callId: ToolCallId(randomUUID()), ...operation,
      signal: new AbortController().signal })
    if (!denied.isError || !JSON.stringify(denied).includes('APPROVAL_REQUIRED')) {
      throw new Error(`${operation.name} bypassed the current space edit confirmation policy`)
    }
  }
  const move = await live.ctx.tools.execute({ agent: live, callId: ToolCallId('confirmation-independent-move'),
    name: 'canti_content_organize', arguments: { action: 'move', targetId: nativePage.id,
      destination: { parentNodeId: root.page.id }, expectedRevision: pageMutationRevision(nativePage), requestId: 'confirmed-policy-move' },
    signal: new AbortController().signal })
  if (move.isError) throw new Error('edit confirmation incorrectly blocked an independently automatic move policy')
  await api.updateSettings({ spaceId: space.id, expectedRevision: ctx.spaceRegistry.getSpace(space.id)!.settings.revision,
    confirm: settings.confirm })
  await api.bindWorkSet({ ...scopedRequest, executionRootPageId: root.page.id, toolPreset: readonly.value })
  if (!(await invokeNativeCreate()).isError) throw new Error('cached native creation bypassed the current read-only preset')
  await api.bindWorkSet({ ...scopedRequest, executionRootPageId: null })
  const revoked = await live.ctx.tools.execute({ agent: live, callId: ToolCallId('conversation-revoked-root'),
    name: 'space_read', arguments: { page_id: root.page.id }, signal: new AbortController().signal })
  if (!revoked.isError) throw new Error('the conversation kept a removed root capability')
  const nativeRevoked = await live.ctx.tools.execute({ agent: live, callId: ToolCallId('conversation-native-revoked'),
    name: 'canti_content_read', arguments: { refs: [{ spaceId: space.id, nodeId: root.page.id }], view: 'content' },
    signal: new AbortController().signal })
  if (!nativeRevoked.isError) throw new Error('native reading retained a removed root capability')
  const guestAgent = ctx.agents.get(SessionId(guestConversation.sessionId))
  if (guestAgent === undefined) throw new Error('the guest conversation is not live')
  const foreign = await guestAgent.ctx.tools.execute({ agent: guestAgent, callId: ToolCallId('conversation-native-foreign'),
    name: 'canti_content_read', arguments: { refs: [{ spaceId: space.id, nodeId: root.page.id }], view: 'content' },
    signal: new AbortController().signal })
  if (!foreign.isError) throw new Error('another conversation inherited the owner root capability')
  let busyChecked = false
  ctx.on('agent/request', async ({ agent }, next) => {
    if (agent !== live) return next()
    const before = agent.session.seq
    const reopened = await api.openAgentConversation({ agentId: member.id, actorId: 'owner' })
    if (reopened.sessionId !== opened.sessionId || before !== agent.session.seq) throw new Error('opening a busy conversation changed its context')
    busyChecked = true
    return next()
  })
  const end = new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => { remove(); reject(new Error('conversation did not settle')) }, 90_000)
    const remove = ctx.on('session/event', (session, event) => {
      if (session.id !== live.session.id || event.type !== 'turn/end') return
      clearTimeout(deadline)
      remove()
      if (event.data.reason.kind === 'error') reject(new Error(event.data.reason.error.message))
      else resolve()
    })
  })
  void end.catch(() => undefined)
  await ctx.sessionController.prompt({ sessionId: live.session.id,
    requestId: brandString<SessionRequestId>(randomUUID()), mode: 'steer',
    content: [{ type: 'text', text: 'Greet me with exactly: Conversation ready.' }] }, new AbortController().signal)
  await end
  const text = live.session.deriveMessages().filter(message => message.role === 'assistant')
    .flatMap(message => message.content.flatMap(part => part.type === 'text' ? [part.text] : [])).join('\n')
  if (!text.includes('Conversation ready.') || !busyChecked) throw new Error('the real conversation did not answer through its installed persona')
  replay?.assertConsumed()
  process.stdout.write(`SPACE_CONVERSATION_RESULT ${JSON.stringify({ agentId: member.id, sessionId: opened.sessionId, restored: false, text })}\n`)
}

async function exerciseMention(ctx: Context, restore: string | undefined, assertConsumed: () => void): Promise<void> {
  const api = ctx.spaceController
  if (restore !== undefined) {
    const sessionId = process.env['ORSUS_SPACE_CONVERSATION_SESSION']
    if (sessionId === undefined) throw new Error('mention restore needs its actual session')
    const resolved = await ctx.sessionController.resolveAgent(SessionId(sessionId))
    if ('error' in resolved) throw new Error(resolved.error.message)
    const member = ctx.spaceRegistry.getAgent(restore)
    if (member === undefined) throw new Error('mention member was not persisted')
    const discussion = ctx.spaceRegistry.snapshot(member.spaceId).comments.find(comment =>
      comment.parentId === null && comment.sessionId === sessionId)
    if (discussion?.replyState !== 'answered') throw new Error('the completed discussion was not restored')
    await assertMentionEvidence(ctx, sessionId, discussion.pageId, discussion.revisionId, discussion.attachments)
    process.stdout.write(`SPACE_CONVERSATION_RESULT ${JSON.stringify({ agentId: restore, sessionId, restored: true })}\n`)
    return
  }
  const space = (await api.createSpace({ title: 'Pinned discussion' })).space
  const member = (await api.upsertAgent({ actorId: 'owner', spaceId: space.id, name: 'Collaborator', duty: 'Answer comments',
    instructions: 'Answer the comment directly using its supplied evidence. Do not call tools for a requested exact acknowledgment.',
    modelId: 'orsus-official/deepseek-flash', toolPreset: 'danger-full-access', mayOwnTasks: true,
    avatar: { kind: 'monogram' } })).agent
  const page = await api.createPage({ spaceId: space.id, actorId: 'owner', title: 'Approved evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Pinned original: the approved color is blue.' })
  const image = await api.uploadCommentAttachment({ pageId: page.page.id, actorId: 'owner', fileName: 'pixel.png', mediaType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC' })
  const note = await api.uploadCommentAttachment({ pageId: page.page.id, actorId: 'owner', fileName: 'note.txt', mediaType: 'text/plain',
    data: Buffer.from('Attachment evidence: the reviewer approved blue.').toString('base64') })
  const binary = await api.uploadCommentAttachment({ pageId: page.page.id, actorId: 'owner', fileName: 'opaque.bin',
    mediaType: 'application/octet-stream', data: Buffer.from([0, 255, 1]).toString('base64') })
  await api.saveText({ pageId: page.page.id, expectedHeadId: page.revision.id, actorId: 'owner',
    text: 'New head only: unapproved color is red.' })
  const settled = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => { remove(); reject(new Error('the mentioned agent did not answer')) }, 90_000)
    const remove = ctx.on('space/changed', () => {
      const comments = ctx.spaceRegistry.listComments(page.page.id)
      const root = comments.find(comment => comment.parentId === null)
      if (root?.replyState === 'failed') {
        clearTimeout(timer); remove(); reject(new Error(root.replyError ?? 'mention failed')); return
      }
      if (root?.replyState !== 'answered' || root.sessionId === null) return
      const reply = comments.find(comment => comment.parentId === root.id)
      if (!reply?.body.includes('Pinned blue evidence ready.')) return
      clearTimeout(timer); remove(); resolve(root.sessionId)
    })
  })
  void settled.catch(() => undefined)
  const attached = [image, note, binary]
  await api.addComment({ pageId: page.page.id, revisionId: page.revision.id, anchor: 'page', anchorUnit: 'page', authorId: 'owner',
    body: '@Collaborator Review the supplied pinned page and attachments, then reply exactly: Pinned blue evidence ready.',
    mentionedPrincipalIds: [member.id], attachments: attached })
  const sessionId = await settled
  await assertMentionEvidence(ctx, sessionId, page.page.id, page.revision.id, attached)
  assertConsumed()
  process.stdout.write(`SPACE_CONVERSATION_RESULT ${JSON.stringify({ agentId: member.id, sessionId, restored: false })}\n`)
}

async function assertMentionEvidence(ctx: Context, sessionId: string, pageId: string, revisionId: string,
  attachments: readonly { pageId: string; revisionId: string }[]): Promise<void> {
  const agent = ctx.agents.get(SessionId(sessionId))
  if (agent === undefined) throw new Error('the actual mention session is unavailable')
  const events = agent.session.snapshotEvents()
  const admitted = events.filter(event => event.type === 'user/message').flatMap(event => event.data.content)
  const text = admitted.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
  if (!text.includes('Pinned original: the approved color is blue.') || text.includes('New head only: unapproved color is red.')
    || !text.includes('Attachment evidence: the reviewer approved blue.')) {
    throw new Error('the mention log did not preserve the fixed page and attachment text')
  }
  if (!admitted.some(part => part.type === 'image') || !admitted.some(part => part.type === 'file')) {
    throw new Error('the mention omitted durable image or file content')
  }
  const used = events.filter(event => event.type === 'page/used').map(event => event.data)
  for (const source of [{ pageId, revisionId }, ...attachments]) {
    if (!used.some(event => event.pageId === source.pageId && event.revisionId === source.revisionId && event.includedInPrompt)) {
      throw new Error('the mention citation did not record the admitted revision')
    }
  }
  const scope = ctx.spaceRegistry.getSessionWorkSet(sessionId)
  if (scope?.purpose !== 'mention' || scope.writablePageIds.length !== 0) throw new Error('the mention lost its read-only scope')
  const binding = (await ctx.spaceController.bindings({ actorId: 'owner' })).bindings.find(item => item.sessionId === sessionId)
  if (binding === undefined || binding.purpose !== 'mention' || binding.agentId !== scope.aiMemberId) {
    throw new Error('the recorded discussion is absent from the agent conversation catalog')
  }
  const choices = await ctx.spaceController.taskSessions({ agentId: binding.agentId, actorId: 'owner' })
  const choice = choices.sessions.find(item => item.sessionId === sessionId)
  if (choice === undefined) throw new Error('the recorded discussion cannot be continued by its original author')
  const listed = await ctx.sessionController.list({}, AbortSignal.timeout(30_000))
  if (choice.updatedAt !== listed.items.find(item => String(item.sessionId) === sessionId)?.updatedAt) {
    throw new Error('conversation activity did not come from the persisted Session summary')
  }
  const references = await ctx.spaceController.referenceCandidates({ actorId: 'owner', query: '',
    parent: { type: 'session', sessionId } })
  const reply = events.find(event => event.type === 'assistant/message')
  if (reply === undefined) throw new Error('the recorded reply is unavailable')
  const resolved = await ctx.spaceController.resolveContentReference({ actorId: 'owner',
    reference: { type: 'session', sessionId, seq: reply.seq } })
  if (resolved.kind !== 'session' || resolved.reference.seq !== reply.seq || resolved.body.kind !== 'text'
    || resolved.body.text.length === 0 || !references.candidates.some(item => item.url === resolved.url)) {
    throw new Error('the exact recorded reply cannot be selected and resolved after reload')
  }
  if (!ctx.spaceRegistry.snapshot(binding.spaceId).assignments
    .some(item => item.sessionId === sessionId && item.agentId === binding.agentId)) {
    throw new Error('the recorded discussion has no durable turn identity')
  }

}
