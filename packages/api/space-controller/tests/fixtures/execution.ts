/** Real profile exercise of a task's model, page tools, and human acceptance. */
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import type { Context } from '@moonweaveai/cordis'
import type {} from '../../src/index.ts'
import type { SpaceRecordRunRequest } from '../../src/types.ts'
import { installLlmReplay } from '@moonweaveai/orsus-llm-replay'
import { SessionId } from '@moonweaveai/orsus-session'

/** Fixture plugin identity. */
export const name = 'space-execution-test'
/** Production services needed to exercise the complete execution path. */
export const inject = ['teamController', 'spaceController', 'sessionController', 'spaceRegistry', 'permissionPresets', 'agents', 'goals', 'llm', 'workspaceRegistry', 'tools', 'sessionQuery']

/**
 * Submit a real task, observe durable output, and verify that acceptance stays human-owned.
 * @param ctx - the launched web profile's service context.
 */
export async function apply(ctx: Context): Promise<void> {
  try { await exercise(ctx) } catch (error) {
    process.stdout.write(`SPACE_EXECUTION_FAILURE ${JSON.stringify(error instanceof Error ? error.message : String(error))}\n`)
    throw error
  }
}

async function exercise(ctx: Context): Promise<void> {
  const replayFile = process.env['ORSUS_SPACE_TEST_REPLAY']
  const replay = replayFile === undefined ? undefined : installLlmReplay(ctx, {
    file: replayFile,
    ...(process.env['ORSUS_SPACE_TEST_REPLAY_OVERRIDE'] === undefined ? {} : { overrideFile: process.env['ORSUS_SPACE_TEST_REPLAY_OVERRIDE'] }),
    providers: [{ id: 'orsus-official', name: 'Recorded provider', models: [{ id: 'deepseek-flash', contextWindow: 128_000 }] }],
  })
  if (replay !== undefined) ctx.effect(() => replay.dispose)
  const recordMode = process.env['ORSUS_SPACE_TEST_RECORD'] === '1'
  const teamsMode = process.env['ORSUS_SPACE_TEST_TEAMS'] === '1'
  const nativeMode = process.env['ORSUS_SPACE_TEST_NATIVE'] === '1'
  const api = ctx.spaceController
  const catalog = ctx.permissionPresets.catalog()
  if (catalog.defaultOptions.length === 0 || !catalog.defaultOptions.some(option => option.value === catalog.defaultPreset)) {
    throw new Error('the production permission catalog has no selectable configured default')
  }
  for (const option of catalog.defaultOptions) {
    ctx.permissionPresets.resolve(option.value)
    if (option.name.trim() === '' || Object.keys(option).some(key => !['value', 'name', 'description'].includes(key))) {
      throw new Error('the permission catalog does not contain only public presentation fields')
    }
  }
  const space = (await api.createSpace({ title: 'Execution verification' })).space
  const input = await api.createPage({ spaceId: space.id, title: 'Measurements', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'The measured values are 7 and 11. Their sum is 18.' })
  const output = await api.createPage({ spaceId: space.id, title: 'Result', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const database = recordMode ? await api.createPage({ spaceId: space.id, actorId: 'owner', title: 'Research records',
    kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '', databaseDefinition: {
      requestId: 'execution-database', viewName: 'Table', properties: [{ name: 'Unit', type: 'text' }],
    } }) : null
  let task = await api.createPage({ spaceId: space.id, title: 'Record measurement total', kind: recordMode || teamsMode ? 'content' : 'task',
    parentId: database?.page.id ?? null, bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const graphProject = nativeMode ? await ctx.spaceRegistry.applyProject({ spaceId: space.id, actorId: 'owner',
    requestId: 'graph-project', action: 'create', project: { title: 'Measurement project' } }) : null
  if (graphProject !== null) await ctx.spaceRegistry.relateTask({ taskPageId: task.page.id, actorId: 'owner',
    requestId: 'graph-task', expectedRevision: ctx.spaceRegistry.taskRelations(task.page.id, 'owner').revision,
    projectIds: [graphProject.projectId], primaryProjectId: graphProject.projectId })
  const inputId = recordMode ? task.page.id : input.page.id
  const outputId = recordMode ? task.page.id : output.page.id
  const objective = `Read page ${inputId}; write exactly Total: 18 to output page ${outputId}. Then submit.${nativeMode
    ? ` Logical space ${space.id}. Business task ${task.page.id}. Graph project ${graphProject!.projectId}.` : ''}`
  let recordRequest: SpaceRecordRunRequest | null = null

  const instructions = nativeMode
    ? 'Read the supplied input and output pages using canti_content_read. Replace the output paragraph using canti_content_edit with the displayed expectedRevision and stable block id. Register that exact output page revision as a real candidate with canti_artifact_submit for this task and attempt. Request independent review using canti_task_transition with the returned taskRevision and concrete evidence. Never claim human acceptance.'
    : 'Read the supplied input page using space_read, write exactly "Total: 18" to the designated Result page using space_write, then call space_run_status with phase submitted and explain the check. Never claim human acceptance. Use only the provided page capabilities.'
  const member = (await api.upsertAgent({ actorId: 'owner', spaceId: space.id, name: 'Analyst', duty: 'Record measurements', instructions: 'Read the supplied measurements.', modelId: process.env['ORSUS_SPACE_TEST_MODEL'] ?? 'orsus-official/deepseek-flash', toolPreset: 'danger-full-access', mayOwnTasks: true, avatar: { kind: 'monogram' } })).agent
  const unavailablePreset = `${member.id}-unavailable`
  let refusedPreset = false
  try {
    await api.bindWorkSet({ actorId: 'owner', spaceId: space.id, agentId: member.id, readablePageIds: [],
      writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
      toolPreset: unavailablePreset, maxTokens: null, instruction: null })
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes(unavailablePreset)) throw error
    refusedPreset = true
  }
  if (!refusedPreset || ctx.spaceRegistry.snapshot(space.id).workSets.length !== 0) {
    throw new Error('an unavailable permission preset was saved without visible rejection')
  }
  await api.saveText({ pageId: member.pageId, expectedHeadId: ctx.spaceRegistry.getPage(member.pageId)!.headRevisionId,
    actorId: 'owner', text: instructions })
  if (ctx.spaceRegistry.getAgent(member.id)?.instructions !== instructions) throw new Error('edited instructions did not update the AI member')
  ctx.on('system-prompt/assemble', async (assembly, _context, next) => {
    const persona = assembly.sections.find(section => section.name === 'deployment:persona-prefix')
    if (persona !== undefined && persona.text !== instructions) throw new Error('the run did not use the edited page instructions')
    return next()
  })
  let conversationId: string | null = null
  let commandExecuted = false
  let nativeOutputCreated = false
  let executionRootId: string | null = null
  if (recordMode) {
    const root = await api.createPage({ spaceId: space.id, actorId: 'owner', title: 'Execution destination',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: '' })
    executionRootId = root.page.id
    const folder = join(process.env['ORSUS_HOME']!, 'task-project')
    await mkdir(folder)
    await writeFile(join(folder, 'sum.sh'), 'echo $((7 + 11))\n')
    const workspace = await ctx.workspaceRegistry.create(folder, 'Task project')
    const mounted = await api.attachMount({ spaceId: space.id, directoryWorkspaceId: workspace.id, label: 'Task project', beforeMountId: null })
    await writeFile(join(folder, 'notes.txt'), 'Direct source')
    const pageCount = ctx.spaceRegistry.snapshot(space.id).pages.length
    const project = { spaceId: space.id, mountId: mounted.mount.id, actorId: 'owner', relativePath: 'notes.txt' }
    const listing = await api.browseProject({ ...project, relativePath: '' })
    if (!listing.entries.some(entry => entry.relativePath === 'notes.txt' && entry.kind === 'file')) {
      throw new Error('the linked project did not expose its real direct file')
    }
    const source = await api.readProject(project)
    await api.saveProject({ ...project, expectedDigest: source.digest, text: 'Updated source' })
    const updated = await api.readProject(project)
    if (updated.body.kind !== 'text' || updated.body.text !== 'Updated source'
      || ctx.spaceRegistry.snapshot(space.id).pages.length !== pageCount) throw new Error('native project editing created a page or lost source text')
    let conflict = false
    try { await api.saveProject({ ...project, expectedDigest: source.digest, text: 'Stale source' }) }
    catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'space-project/conflict') throw error
      conflict = true
    }
    if (!conflict) throw new Error('native project editing overwrote a stale source')
    const idle = await ctx.sessionController.create({ workspaceId: workspace.id })
    await ctx.spaceRegistry.bindWorkSet({ spaceId: space.id, aiMemberId: member.id, runId: null,
      sessionId: String(idle.sessionId), purpose: 'conversation', authorizedBy: 'owner',
      readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
      toolPreset: member.toolPreset, maxTokens: null, instruction: null })
    conversationId = (await api.openAgentConversation({ agentId: member.id, actorId: 'owner' })).sessionId
    if (conversationId !== String(idle.sessionId)) throw new Error('the selected workspace conversation was not reused')
    const choices = await api.taskSessions({ agentId: member.id, actorId: 'owner' })
    if (!choices.sessions.some(item => item.sessionId === conversationId && !item.running && item.activeRunId === null)) {
      throw new Error('the real idle conversation was not offered for continuation')
    }
    const image = await api.uploadPage({ spaceId: space.id, parentId: null, fileName: 'pixel.png', mediaType: 'image/png',
      actorId: 'owner', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC' })
    const attachment = await api.uploadPage({ spaceId: space.id, parentId: null, fileName: 'opaque.bin', mediaType: 'application/octet-stream',
      actorId: 'owner', data: Buffer.from([0, 255, 1]).toString('base64') })
    const imageBlob = ctx.spaceRegistry.listRevisions(image.pageId).at(-1)?.blobId
    const fileBlob = ctx.spaceRegistry.listRevisions(attachment.pageId).at(-1)?.blobId
    if (imageBlob == null || fileBlob == null) throw new Error('uploaded fixture resources lack immutable blobs')
    const evidence = await api.createPage({ spaceId: space.id, actorId: 'owner', title: 'Embedded evidence',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    await api.editBlocks({ pageId: evidence.page.id, expectedHeadId: evidence.revision.id, authorId: 'owner', blocks: [
      { id: 'nested', type: 'toggle', text: 'Evidence', children: [
        { id: 'details', type: 'callout', tone: 'info', text: 'Recorded resources', children: [
          { id: 'pixel', type: 'image', uri: `space-blob:${imageBlob}`, title: 'Embedded pixel.png' },
          { id: 'binary', type: 'file', uri: `space-blob:${fileBlob}`, title: 'Embedded opaque.bin' },
        ] },
      ] },
    ] })
    const text = 'Source measurements: 7 and 11. Their sum is 18.'
    const edited = await api.saveText({ pageId: task.page.id, actorId: 'owner', expectedHeadId: task.revision.id, text })
    if (edited.revision === null) throw new Error('record editing unexpectedly required confirmation')
    const assigned = await api.updatePage({ pageId: task.page.id, actorId: 'owner', expectedHeadId: edited.revision.id,
      assigneeAgentId: member.id })
    if (assigned.page === null) throw new Error('record assignment unexpectedly required confirmation')
    const unit = ctx.spaceRegistry.snapshot(space.id).databases.find(item => item.pageId === database?.page.id)?.properties[0]
    if (unit === undefined) throw new Error('the real database has no Unit column')
    await api.setProperty({ pageId: task.page.id, propertyId: unit.id, actorId: 'owner', text: 'centimeters', expectedText: null })
    const request = { pageId: task.page.id, actorId: 'owner', expectedHeadId: edited.revision.id, previewId: null,
      instruction: objective, inputPageIds: [task.page.id, evidence.page.id], sessionId: conversationId,
      executionRootPageId: executionRootId,
      command: { mountId: mounted.mount.id, command: 'sh ./sum.sh' } }
    const preview = await api.prepareRecordRun(request)
    if (preview.previewId === null || preview.run !== null || ctx.spaceRegistry.snapshot(space.id).runs.length !== 0
      || ctx.spaceRegistry.getPage(task.page.id)?.kind !== 'content') throw new Error('preparation started work before confirmation')
    await api.setProperty({ pageId: task.page.id, propertyId: unit.id, actorId: 'owner', text: 'millimeters', expectedText: 'centimeters' })
    let refused = false
    try { await api.prepareRecordRun({ ...request, previewId: preview.previewId }) } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'confirm/required')) throw error
      refused = true
    }
    if (!refused || ctx.spaceRegistry.snapshot(space.id).runs.length !== 0) throw new Error('changed properties executed a stale preview')
    const refreshed = await api.prepareRecordRun(request)
    if (refreshed.previewId === null || refreshed.review.instruction !== objective || refreshed.review.inputs[0]?.pageId !== task.page.id) {
      throw new Error('review does not show the authored instructions and selected input')
    }
    recordRequest = { ...request, previewId: refreshed.previewId }
  } else if (!teamsMode) {
    await api.saveTask({ pageId: task.page.id, expectedRevision: 1, objective,
      acceptanceCriteria: 'Output is Total: 18 and the task waits for human acceptance.', outputPageId: output.page.id })
    await api.transitionTask({ pageId: task.page.id, status: 'queued', actorId: 'owner' })
  }

  ctx.on('agent/request', async ({ agent }, next) => {
    if (nativeMode && !nativeOutputCreated) {
      nativeOutputCreated = true
      const created = await agent.ctx.tools.execute({ agent, callId: ToolCallId('native-owned-output'), name: 'canti_content_edit',
        arguments: { action: 'create', spaceId: space.id, parentNodeId: output.page.id, title: 'Native auxiliary output',
          text: 'Auxiliary evidence', requestId: 'native-owned-output' }, signal: new AbortController().signal })
      if (created.isError) throw new Error(`native output creation failed: ${JSON.stringify(created.error)}`)
      const page = ctx.spaceRegistry.snapshot(space.id).pages.find(item => item.parentId === output.page.id && item.title === 'Native auxiliary output')
      const run = ctx.spaceRegistry.snapshot(space.id).runs.find(item => item.sessionId === String(agent.session.id))
      if (page === undefined || run === undefined || !run.outputRevisionIds.includes(page.headRevisionId)) {
        throw new Error('the native output was not retained in its actual attempt')
      }
      const read = await agent.ctx.tools.execute({ agent, callId: ToolCallId('native-owned-output-read'), name: 'canti_content_read',
        arguments: { refs: [{ spaceId: space.id, nodeId: page.id }], view: 'content' }, signal: new AbortController().signal })
      if (read.isError || !JSON.stringify(read).includes('Auxiliary evidence')) throw new Error('the native output was not readable in its fixed work set')
    }
    if (recordMode && !commandExecuted) {
      commandExecuted = true
      if (executionRootId === null) throw new Error('the prepared task lost its execution root')
      const invoke = async (name: string, args: Record<string, string>) => {
        const result = await agent.ctx.tools.execute({ agent, callId: ToolCallId(`root-${name}-${randomUUID()}`),
          name, arguments: args, signal: new AbortController().signal })
        if (result.isError) throw new Error(`execution root ${name} failed: ${JSON.stringify(result.error)}`)
        return result
      }
      const entry = await invoke('space_list', {})
      if (!JSON.stringify(entry).includes(executionRootId)) throw new Error('the execution root is not discoverable')
      await invoke('space_create', { parent_page_id: executionRootId, title: 'Nested output', text: 'Output' })
      const created = ctx.spaceRegistry.snapshot(space.id).pages.find(page => page.parentId === executionRootId)
      if (created === undefined) throw new Error('the scoped tool did not publish its real output')
      await invoke('space_create', { parent_page_id: created.id, title: 'Deeper output', text: 'Nested' })
      const children = await invoke('space_list', { parent_page_id: created.id })
      if (!JSON.stringify(children).includes('Deeper output')) throw new Error('new descendants were absent from the live scope')
      await invoke('space_read', { page_id: created.id })
      await invoke('space_write', { page_id: created.id, expected_head_id: created.headRevisionId, text: 'Revised scoped output' })
      if (ctx.spaceRegistry.listRevisions(created.id).at(-1)?.text !== 'Revised scoped output') {
        throw new Error('the scoped write did not reach durable storage')
      }
      const written = ctx.spaceRegistry.getPage(created.id)
      if (written === undefined) throw new Error('the output page disappeared')
      const human = await api.saveText({ pageId: created.id, actorId: 'owner', expectedHeadId: written.headRevisionId,
        text: 'Human updated output' })
      if (human.revision === null) throw new Error('the human edit unexpectedly requires confirmation')
      const reread = await invoke('space_read', { page_id: created.id })
      if (!JSON.stringify(reread).includes('Human updated output') || !JSON.stringify(reread).includes(human.revision.id)) {
        throw new Error('space_read pinned an old output and prevented recovery from a concurrent human edit')
      }
      await invoke('space_write', { page_id: created.id, expected_head_id: human.revision.id, text: 'Reconciled output' })
      const executed = await agent.ctx.tools.execute({ agent, callId: ToolCallId('confirmed-project-command'),
        name: 'space_execute', arguments: {}, signal: new AbortController().signal })
      if (executed.isError || !JSON.stringify(executed).includes('18')) {
        throw new Error('the confirmed project command did not return its actual output')
      }
    }
    return next()
  })
  const pauseRequested = process.env['ORSUS_SPACE_TEST_PAUSE'] === '1'
  let paused = false
  let resumed = false
  let requests = 0
  let resolveResume: () => void = () => undefined
  let rejectResume: (error: unknown) => void = () => undefined
  const lifecycle = new Promise<void>((resolve, reject) => { resolveResume = resolve; rejectResume = reject })
  void lifecycle.catch(() => undefined)
  if (!pauseRequested) resolveResume()
  ctx.on('agent/request', async ({ agent }, next) => {
    const run = ctx.spaceRegistry.snapshot(space.id).runs.find(item => item.sessionId === String(agent.session.id))
    if (pauseRequested && run !== undefined && ++requests === 2) {
      await api.transitionTask({ pageId: task.page.id, status: 'paused', actorId: 'owner' })
      if (ctx.spaceRegistry.getRun(run.id).phase !== 'paused' || ctx.goals.get(agent)?.activation !== 'disarmed') {
        throw new Error('pausing did not stop the task and disarm its goal')
      }
      const body = await api.readBody({ pageId: output.page.id })
      if (body.kind !== 'text' || body.text !== '') throw new Error('the paused run changed its output')
      paused = true
    }
    return next()
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle' || !paused || resumed) return
    const run = ctx.spaceRegistry.snapshot(space.id).runs.find(item => item.sessionId === String(agent.session.id))
    if (run === undefined) return
    resumed = true
    void api.transitionTask({ pageId: task.page.id, status: 'running', actorId: 'owner' }).then(() =>{  resolveResume() }, rejectResume)
  })
  const deadline = AbortSignal.timeout(120_000)
  const ended = new Promise<void>((resolve, reject) => {
    const remove = ctx.on('session/event', (session, event) => {
      if (nativeMode && event.type === 'tool/result' && event.data.message.isError) {
        remove(); reject(new Error(`native recorded tool failed: ${JSON.stringify(event.data.error ?? event.data.message)}`)); return
      }
      if (nativeMode && event.type === 'tool/result' && ['native-data-query', 'native-data-resolve', 'native-data-read'].includes(event.data.message.toolCallId)) {
        const raw = event.data.message.content.filter(part => part.type === 'text').map(part => part.text).join('')
        const data: unknown = JSON.parse(raw)
        if (data === null || typeof data !== 'object' || !('status' in data) || data.status !== 'resolved') {
          remove(); reject(new Error(`Recorded Data Tree request was unavailable: ${raw}`)); return
        }
      }
      if (event.type !== 'turn/end') return
      const run = ctx.spaceRegistry.snapshot(space.id).runs.find(item => item.sessionId === String(session.id))
      if (run === undefined) return
      if (event.data.reason.kind === 'error') { remove(); reject(new Error(event.data.reason.error.message)); return }
      if (run.phase === 'submitted') { remove(); resolve() }
    })
    deadline.addEventListener('abort', () => { remove(); reject(new Error('real model task did not submit before the deadline')) }, { once: true })
  })
  void ended.catch(() => undefined)
  const startTeams = async () => {
    const source = await ctx.sessionController.create({})
    const uploads = ctx.get('fileUploads')
    if (uploads === undefined) throw new Error('native file upload service is unavailable')
    const uploaded = await uploads.uploadStream({ sessionId: source.sessionId, name: 'measurement-note.txt',
      data: (async function* () { yield Buffer.from('Additional measured note: total is 18.') })() })
    const request = { spaceId: space.id, actorId: 'owner', requestId: 'profile-member-send', targetPrincipalId: member.id,
      sourceSessionId: String(source.sessionId), text: objective, contextPageIds: [input.page.id],
      attachments: [{ type: 'file' as const, receiptId: uploaded.receiptId }] }
    const sent = await ctx.teamController.sendMessage(request)
    if (sent.state !== 'sent' || sent.runId === null || sent.taskPageId === null) throw new Error(`Teams Send failed: ${sent.error}`)
    const repeated = await ctx.teamController.sendMessage(request)
    if (repeated.runId !== sent.runId || repeated.taskPageId !== sent.taskPageId
      || ctx.spaceRegistry.snapshot(space.id).runs.length !== 1) {
      throw new Error('replayed Teams Send duplicated native execution')
    }
    if (sent.attachmentPageIds.length !== 1
      || !ctx.spaceRegistry.getRun(sent.runId).inputPins.some(pin => pin.pageId === sent.attachmentPageIds[0])) {
      throw new Error('Teams file attachment was absent from the durable native run inputs')
    }
    const attachment = await api.readBody({ pageId: sent.attachmentPageIds[0]! })
    if (attachment.kind !== 'text' || attachment.text !== 'Additional measured note: total is 18.') throw new Error('Teams file bytes changed')
    const page = ctx.spaceRegistry.getPage(sent.taskPageId)
    const revision = ctx.spaceRegistry.listRevisions(sent.taskPageId)[0]
    if (page === undefined || revision === undefined) throw new Error('Teams Send lost its durable task page')
    task = { page, revision }
    return { run: ctx.spaceRegistry.getRun(sent.runId), workSet: ctx.spaceRegistry.getRunWorkSet(sent.runId) }
  }
  const started = teamsMode ? await startTeams() : recordRequest === null
    ? await api.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id, readablePageIds: [input.page.id], toolPreset: 'danger-full-access' })
    : await api.prepareRecordRun(recordRequest)
  if (started.run === null || started.workSet === null) throw new Error('explicit confirmation did not create a run')
  if (recordMode && (started.run.taskPageId !== task.page.id || started.run.executionSnapshot?.body !== 'Source measurements: 7 and 11. Their sum is 18.'
    || started.run.executionSnapshot.objective !== objective)) {
    throw new Error('execution did not preserve the confirmed record identity and body')
  }

  await Promise.all([ended, lifecycle])
  const body = await api.readBody({ pageId: outputId })
  if (body.kind !== 'text' || body.text.trim() !== 'Total: 18') throw new Error('the real model did not save the requested output')
  if (ctx.spaceRegistry.getPage(task.page.id)?.status !== 'review') throw new Error('the model accepted its own task')
  const submitted = ctx.spaceRegistry.getRun(started.run.id)
  for (const pageId of new Set([outputId, ...ctx.spaceRegistry.taskOutputPageIds(task.page.id, 'owner')])) {
    if (!submitted.artifacts.some(item => item.pageId === pageId && item.revisionId === ctx.spaceRegistry.getPage(pageId)?.headRevisionId
      && submitted.outputRevisionIds.includes(item.revisionId))) throw new Error('submission lacks its actual written destination candidate')
  }
  if (recordMode) {
    let scopeRejected = false
    try {
      await api.bindWorkSet({ actorId: 'owner', spaceId: space.id, agentId: member.id, executionRootPageId: null,
        readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
        toolPreset: member.toolPreset, maxTokens: null, instruction: null })
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'active-run')) throw error
      scopeRejected = true
    }
    if (!scopeRejected || ctx.spaceRegistry.getRunWorkSet(started.run.id).executionRootPageId !== executionRootId) {
      throw new Error('editing the conversation scope changed a submitted task awaiting acceptance')
    }
  }
  let selfAccepted = false
  try { await api.acceptRun({ runId: started.run.id, acceptedBy: member.id, basis: 'self approval' }); selfAccepted = true } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'self-accept')) throw error
  }
  if (selfAccepted) throw new Error('self acceptance was not rejected')
  let reviewer = 'owner'
  let independentMemberReview = false
  const basis = 'Verified the persisted output against the supplied measurements.'
  if (teamsMode) {
    const signIn = async (name: string, role: 'member' | 'guest') => {
      const password = randomUUID()
      const { member: invitation } = await api.inviteMember({ spaceId: space.id, actorId: 'owner', name, role, password })
      const result = await api.login({ spaceId: space.id, name, password })
      const { member: verified } = api.whoami({ token: result.token })
      if (verified?.principalId !== invitation.principalId || verified.role !== role) {
        throw new Error('the isolated test member did not authenticate as the invited principal')
      }
      return verified.principalId
    }
    reviewer = await signIn('Independent evidence reviewer', 'member')
    const guest = await signIn('Read-only evidence reader', 'guest')
    const candidate = submitted.artifacts.find(item => item.pageId === outputId)
    if (candidate === undefined) throw new Error('the submitted attempt has no fixed output to review')
    const grant = async (granteePrincipalId: string, pageId: string, level: 'interact' | 'edit') => {
      const input = { pageId, granteePrincipalId, level, actorId: 'owner', expiresAt: null, pinRevisionId: null, previewId: null }
      const { previewId } = await api.sharePage(input)
      if (previewId !== null) await api.sharePage({ ...input, previewId })
    }
    await grant(reviewer, task.page.id, 'edit')
    await grant(reviewer, inputId, 'interact')
    await grant(reviewer, outputId, 'interact')
    await grant(guest, task.page.id, 'interact')
    const evidence = await api.readCommentAttachment({ pageId: outputId, revisionId: candidate.revisionId, actorId: reviewer })
    if (evidence.kind !== 'text' || evidence.text.trim() !== 'Total: 18') throw new Error('the reviewer could not read the submitted output')
    let guestDenied = false
    try { await api.acceptRun({ runId: started.run.id, acceptedBy: guest, basis }) } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'page/forbidden')) throw error
      guestDenied = true
    }
    if (!guestDenied || ctx.spaceRegistry.getPage(task.page.id)?.status !== 'review'
      || ctx.spaceRegistry.snapshot(space.id).acceptances.some(decision => decision.runId === started.run.id)) {
      throw new Error('the rejected read-only action changed the review state')
    }
  }
  const { acceptance } = await api.acceptRun({ runId: started.run.id, acceptedBy: reviewer, basis })
  if (teamsMode) {
    const retained = ctx.spaceRegistry.snapshot(space.id, reviewer).acceptances.find(item => item.runId === started.run.id)
    independentMemberReview = retained?.acceptedBy === reviewer && acceptance.acceptedBy === reviewer
      && retained.basis === basis && retained.artifacts?.some(artifact => artifact.pageId === outputId
        && submitted.outputRevisionIds.includes(artifact.revisionId)) === true
    if (!independentMemberReview) throw new Error('the exact candidate acceptance did not persist under the independent member identity')
  }
  const sessionId = ctx.spaceRegistry.getRun(started.run.id).sessionId
  if (sessionId === null) throw new Error('the run lost its session')
  if (recordMode && (sessionId !== conversationId || !commandExecuted)) throw new Error('task execution replaced its selected conversation or skipped the command')
  const agent = ctx.agents.get(SessionId(sessionId))
  using observation = await ctx.sessionQuery.observeSession(SessionId(sessionId), { projectionMode: 'none' })
  const events = agent?.session.snapshotEvents() ?? observation.events
  if (observation.header.origin === 'subagent' && ctx.spaceRegistry.getSessionWorkSet(sessionId) !== undefined) {
    throw new Error('A task child acquired an unrelated conversation scope')
  }
  if (recordMode) {
    const admitted = events.filter(event => event.type === 'user/message').flatMap(event => event.data.content)
    if (!admitted.some(part => part.type === 'image') || !admitted.some(part => part.type === 'file')) {
      throw new Error('selected images and files were not admitted as durable attachment parts')
    }
    const sent = events.filter(event => event.type === 'user/message').flatMap(event => event.data.content)
      .filter(part => part.type === 'text').map(part => part.text).join('\n')
    if (!sent.includes('millimeters') || !sent.includes('Source measurements: 7 and 11.')) {
      throw new Error('confirmed body and properties were not admitted into the real model log')
    }
    const rows = ctx.spaceRegistry.snapshot(space.id).pages.filter(page => page.parentId === database?.page.id)
    if (rows.length !== 1 || rows[0]?.id !== task.page.id || rows[0].status !== 'done') {
      throw new Error('collection views did not retain the single accepted record')
    }
  }
  const bindings = (await api.bindings({ actorId: 'owner' })).bindings.filter(binding => binding.sessionId === sessionId)
  if (bindings.length !== 1 || bindings[0]?.agentId !== member.id || bindings[0].name !== member.name) {
    throw new Error('the task conversation lost its single durable agent identity')
  }
  const histories = await api.taskSessions({ agentId: member.id, actorId: 'owner' })
  if (histories.sessions.filter(item => item.sessionId === sessionId).length !== 1) {
    throw new Error('the completed task conversation is missing or duplicated in its agent history')
  }
  const tools = events.filter(event => event.type === 'tool/call').map(event => event.data.name)
  if (nativeMode) {
    if (!tools.includes('canti_content_read') || !tools.includes('canti_content_edit') || !tools.includes('canti_task_query')
      || !tools.includes('canti_artifact_submit') || !tools.includes('project_command') || !tools.includes('data_reference_resolve') || !tools.includes('data_object_read') || tools.some(tool => tool.startsWith('space_'))) {
      throw new Error('the model did not execute the native semantic page capabilities')
    }
    if (events.some(event => event.type === 'tool/result' && event.data.message.isError)) throw new Error('a native recorded tool call failed')
    const graphObservations = ['native-graph-overview', 'native-graph-inspect', 'native-graph-next'].map((callId) => {
      const event = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === callId)
      if (event?.type !== 'tool/result') throw new Error(`Missing graph observation ${callId}`)
      const value: unknown = JSON.parse(event.data.message.content.filter(part => part.type === 'text').map(part => part.text).join(''))
      if (value === null || typeof value !== 'object' || !('projectId' in value) || value.projectId !== graphProject?.projectId
        || !('nodes' in value) || !Array.isArray(value.nodes) || !('edges' in value) || !Array.isArray(value.edges)
        || !('graphRevision' in value) || typeof value.graphRevision !== 'string') throw new Error('Invalid shared graph observation')
      if (JSON.stringify(value).includes('The measured values are 7 and 11. Their sum is 18.')) throw new Error('Graph navigation copied source body')
      const nodes = value.nodes.map((node: unknown) => {
        if (node === null || typeof node !== 'object' || !('kind' in node) || typeof node.kind !== 'string'
          || !('entityId' in node) || typeof node.entityId !== 'string' || !('id' in node) || typeof node.id !== 'string'
          || !('details' in node) || node.details === null || typeof node.details !== 'object') throw new Error('Invalid graph node')
        return { kind: node.kind, entityId: node.entityId, id: node.id,
          action: 'suggestedAction' in node.details ? node.details.suggestedAction : null }
      })
      const edges = value.edges.map((edge: unknown) => {
        if (edge === null || typeof edge !== 'object' || !('source' in edge) || typeof edge.source !== 'string'
          || !('target' in edge) || typeof edge.target !== 'string' || !('kind' in edge) || typeof edge.kind !== 'string') throw new Error('Invalid graph edge')
        return { source: edge.source, target: edge.target, kind: edge.kind }
      })
      const ids = new Set(nodes.map(node => node.id))
      if (edges.some(edge => !ids.has(edge.source) || !ids.has(edge.target))) throw new Error('Graph page has dangling endpoints')
      return { callId, matchesProject: true, taskPresent: nodes.some(node => node.entityId === task.page.id),
        kinds: [...new Set(nodes.map(node => node.kind))].sort(),
        relationKinds: [...new Set(edges.map(edge => edge.kind))].sort(),
        taskActions: nodes.filter(node => node.kind === 'task').map(node => node.action),
        meta: event.data.meta }
    })
    if (!graphObservations[0]?.taskPresent || !graphObservations[1]?.taskPresent) throw new Error('Graph lost the actual task')
    await writeFile(join(process.env['ORSUS_HOME']!, 'native-graph-results.json'), `${JSON.stringify(graphObservations, null, 2)}\n`)
    const dataResult = (callId: string) => {
      const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === callId)
      if (result?.type !== 'tool/result') throw new Error(`Data Tree result ${callId} was not recorded`)
      const raw = result.data.message.content.filter(part => part.type === 'text').map(part => part.text).join('')
      const value: unknown = JSON.parse(raw)
      if (value === null || typeof value !== 'object' || !('status' in value) || value.status !== 'resolved'
        || !('value' in value) || value.value === null || typeof value.value !== 'object') throw new Error('The recorded Data Tree source did not resolve')
      return { value: value.value, meta: result.data.meta }
    }
    const rootEvent = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'native-data-roots')
    if (rootEvent?.type !== 'tool/result') throw new Error('The model did not record its delegated data-root discovery')
    const rootValue: unknown = JSON.parse(rootEvent.data.message.content.filter(part => part.type === 'text').map(part => part.text).join(''))
    if (rootValue === null || typeof rootValue !== 'object' || !('dataRoots' in rootValue) || !Array.isArray(rootValue.dataRoots)
      || rootValue.dataRoots.length !== 2 || !rootValue.dataRoots.every((root: unknown) => root !== null && typeof root === 'object'
        && 'scopeId' in root && root.scopeId === space.id && 'objectId' in root && root.objectId === 'root')) {
      throw new Error('Delegated discovery did not retain only its authorized space and Session roots')
    }
    const tree = dataResult('native-data-query')
    if (!('items' in tree.value) || !Array.isArray(tree.value.items) || !tree.value.items.some((item: unknown) => item !== null && typeof item === 'object'
      && 'target' in item && item.target !== null && typeof item.target === 'object' && 'objectId' in item.target && item.target.objectId === input.page.id)) {
      throw new Error('The model did not discover its actual delegated input through the Data Tree')
    }
    const resolvedData = dataResult('native-data-resolve'), readData = dataResult('native-data-read')
    const resolvedObject = resolvedData.value, read = readData.value
    if (!('version' in resolvedObject) || resolvedObject.version === null || typeof resolvedObject.version !== 'object'
      || !('versionId' in resolvedObject.version) || resolvedObject.version.versionId !== input.revision.id
      || !('object' in read) || read.object === null || typeof read.object !== 'object'
      || !('version' in read.object) || read.object.version === null || typeof read.object.version !== 'object'
      || !('versionId' in read.object.version) || read.object.version.versionId !== input.revision.id
      || !('encoding' in read) || read.encoding !== 'base64' || !('content' in read) || typeof read.content !== 'string') {
      throw new Error('The Data Tree read did not preserve its exact input revision and byte encoding')
    }
    const selectedTarget = 'target' in resolvedObject ? resolvedObject.target : undefined
    const targetMatchesInput = selectedTarget !== null && typeof selectedTarget === 'object' && 'sourceKind' in selectedTarget
      && selectedTarget.sourceKind === 'space' && 'scopeId' in selectedTarget && selectedTarget.scopeId === space.id
      && 'objectId' in selectedTarget && selectedTarget.objectId === input.page.id
    if (!targetMatchesInput) throw new Error('The Data Tree resolved a different source object')
    const sourceText = Buffer.from(read.content, 'base64').toString()
    if (sourceText !== 'The measured values are 7 and 11. Their sum is 18.'
      || ctx.spaceRegistry.getPage(input.page.id)?.headRevisionId !== input.revision.id) throw new Error('Data Tree discovery changed or substituted its fixed source')
    await writeFile(join(process.env['ORSUS_HOME']!, 'native-data-results.json'), `${JSON.stringify({
      roots: { kinds: rootValue.dataRoots.map((root: { sourceKind: string }) => root.sourceKind).sort(), scopeMatchesTask: true },
      query: { inputPresent: true, meta: tree.meta },
      resolved: { status: 'resolved', targetMatchesInput,
        versionMatchesInput: true, availability: 'availability' in resolvedObject.version ? resolvedObject.version.availability : null, meta: resolvedData.meta },
      read: { status: 'resolved', versionMatchesInput: true, text: sourceText, encoding: read.encoding,
        offset: 'offset' in read ? read.offset : null, totalBytes: 'totalBytes' in read ? read.totalBytes : null,
        truncated: 'truncated' in read ? read.truncated : null, meta: readData.meta },
    }, null, 2)}\n`)

    const header = events.find(event => event.type === 'request/header')
    if (header?.type !== 'request/header') throw new Error('the native run did not persist its model-visible tool schemas')
    const schemas = [...(header.data.header.tools ?? [])].sort((left, right) => left.name.localeCompare(right.name))
    if (schemas.filter(schema => schema.name.startsWith('canti_') || schema.name.startsWith('data_') || schema.name.startsWith('project_')).length !== 41) throw new Error('the native default Agent lacks one of its forty-one tools')
    // The Host feed collector owns the two feed tools; every other native tool belongs to its Agent.
    const globalNative = ctx.tools.schemas().map(schema => schema.name)
      .filter(name => name.startsWith('canti_') || name.startsWith('data_') || name.startsWith('project_')).sort()
    if (globalNative.join() !== 'canti_feed_read,canti_feed_search') throw new Error(`native session tools escaped to the global registry: ${globalNative.join(', ')}`)
    await writeFile(join(process.env['ORSUS_HOME']!, 'native-tool-schemas.json'), `${JSON.stringify({ initial: schemas, changes: [] }, null, 2)}\n`)
  } else if (!tools.includes('space_read') || !tools.includes('space_write') || !tools.includes('space_run_status')) {
    throw new Error('the model did not use the production page capabilities')
  }
  replay?.assertConsumed()
  process.stdout.write(`SPACE_EXECUTION_RESULT ${JSON.stringify({ sessionId, tools, paused, resumed, record: recordMode, text: body.text,
    status: ctx.spaceRegistry.getPage(task.page.id)?.status, teams: teamsMode, native: nativeMode, independentMemberReview })}\n`)
}
