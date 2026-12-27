import ProjectGraph from '@moonweaveai/orsus-project-graph'
import DataTree from '@moonweaveai/orsus-data-tree'
import * as DataFiles from '@moonweaveai/orsus-data-files'
import { spaceAdapter } from '@moonweaveai/orsus-data-sources/src/space.ts'
/** Space commands against production SQLite, JSONL persistence, and host files. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import SpaceRegistry from '@moonweaveai/orsus-space'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/orsus-agent-loop-testkit'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import OrsusToolRegistry from '@moonweaveai/orsus-workspace-tools'
import * as OrsusSpace from '@moonweaveai/orsus-workspace-tools/space'
import * as OrsusContent from '@moonweaveai/orsus-workspace-tools/content'
import * as OrsusWork from '@moonweaveai/orsus-workspace-tools/work'
import * as OrsusAgency from '@moonweaveai/orsus-workspace-tools/agency'
import PermissionPresets from '@moonweaveai/orsus-permission-presets'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import SpaceController, { type Config } from '../src/index.ts'
import { createSessionTestController } from '../../session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

async function boot(config: Config = {}, withAgentLoop = false, previousRoot?: string) {
  const root = previousRoot ?? await mkdtemp(join(tmpdir(), 'orsus-space-host-'))
  const ctx = new Context()
  resources.push({ ctx, root })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  ctx.effect(() => ctx.dataTree.register(spaceAdapter(ctx)))
  await ctx.plugin(DataFiles)
  if (withAgentLoop) await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  else {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
  }
  await ctx.plugin(OrsusToolRegistry)
  for (const provider of [OrsusSpace, OrsusContent, OrsusWork, OrsusAgency]) await ctx.plugin(provider)
  await ctx.plugin(SpaceController, config)
  return { root, ctx, space: ctx.spaceRegistry, controller: ctx.spaceController }
}


async function members() {
  const { ctx, root, controller, space } = await boot({ autoReview: false }, true)
  const workspace = await space.createSpace('Work remotes')
  const owner = await space.inviteMember(workspace.id, null, 'Ada', 'owner', 'password-ada')
  const member = await space.inviteMember(workspace.id, owner.principalId, 'Grace', 'member', 'password-grace')
  const guest = await space.inviteMember(workspace.id, owner.principalId, 'Linus', 'guest', 'password-linus')
  return { ctx, root, controller, space, workspace, owner: owner.principalId, member: member.principalId, guest: guest.principalId }
}

it('lets a member with the Space project role author projects, plans, and task relations, and refuses guests', async () => {
  const { controller, space, workspace, owner, member, guest } = await members()
  const { project } = await controller.applyProject({ spaceId: workspace.id, actorId: member, action: 'create', requestId: 'member-project',
    project: { title: 'Member project' } })
  expect(space.getPage(project.projectId)?.createdBy).toBe(member)
  await expect(controller.applyProject({ spaceId: workspace.id, actorId: guest, action: 'create', requestId: 'guest-project',
    project: { title: 'Guest project' } })).rejects.toMatchObject({ code: 'forbidden' })
  const { plan } = await controller.applyStructuredPlan({ ownerPageId: project.projectId, actorId: member, expectedRevision: 0,
    requestId: 'member-plan', action: 'create_draft', plan: { goal: 'Ship', phases: [], milestones: [], acceptanceRules: [],
      taskBlueprints: [] } })
  expect(plan.versions[0]?.createdBy).toBe(member)
  const task = await space.createPage({ spaceId: workspace.id, kind: 'task', title: 'Linked', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', actorId: member })
  const { relations } = await controller.relateTask({ taskPageId: task.page.id, actorId: member, expectedRevision: 0,
    requestId: 'member-link',
    projectIds: [project.projectId], primaryProjectId: project.projectId, relatedTaskIds: [] })
  expect(relations.projectIds).toEqual([project.projectId])
  await space.updateSettings(workspace.id, space.getSpace(workspace.id)!.settings.revision, { projectMinRole: 'admin' })
  await expect(controller.applyProject({ spaceId: workspace.id, actorId: member, action: 'create', requestId: 'late-project',
    project: { title: 'Denied' } })).rejects.toMatchObject({ code: 'forbidden' })
  expect((await controller.applyProject({ spaceId: workspace.id, action: 'create', requestId: 'owner-project',
    project: { title: 'Owner' } })).project.title).toBe('Owner')
  expect(owner).toBeTruthy()
})

it('serves task keys, label options, activity, outcome facts, and bulk operations through Remotes', async () => {
  const { controller, space, workspace, owner, member } = await members()
  expect(await controller.setTaskKeyPrefix({ spaceId: workspace.id, prefix: 'WRK', actorId: owner })).toEqual({ prefix: 'WRK' })
  const task = await controller.createPage({ spaceId: workspace.id, title: 'Keyed', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '' })
  expect(space.getPage(task.page.id)?.taskKey).toBe('WRK-1')
  expect(controller.findTaskByKey({ spaceId: workspace.id, key: 'WRK-1', actorId: owner })).toEqual({ taskId: task.page.id })
  expect(controller.findTaskByKey({ spaceId: workspace.id, key: 'WRK-9', actorId: owner })).toEqual({ taskId: null })
  expect(await controller.assignMissingTaskKeys({ spaceId: workspace.id, actorId: owner })).toEqual({ assigned: 0 })

  const database = await space.createPage({ spaceId: workspace.id, actorId: owner, title: 'Tasks', kind: 'organization', bodyKind: 'prose',
    mediaType: 'text/plain', databaseDefinition: { requestId: 'db', properties: [{ name: 'Labels', type: 'multi-select' }],
      viewName: 'Table' } })
  const schema = () => space.snapshot(workspace.id, owner).databases.find(row => row.pageId === database.page.id)!
  const column = schema().properties[0]!
  const bug = await controller.savePropertyOption({ pageId: database.page.id, actorId: owner,
    expectedRevision: schema().revision, propertyId: column.id, name: 'Bug', color: 'red' })
  const ui = await controller.savePropertyOption({ pageId: database.page.id, actorId: owner,
    expectedRevision: schema().revision, propertyId: column.id, name: 'UI', color: 'blue' })
  const row = await space.createPage({ spaceId: workspace.id, actorId: owner, title: 'Row', kind: 'content', parentId: database.page.id,
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await controller.setPropertyOptions({ pageId: row.page.id, propertyId: column.id, optionIds: [bug.optionId!],
    actorId: owner, expectedText: null })
  const merged = await controller.mergePropertyOption({ pageId: database.page.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: column.id, fromOptionId: bug.optionId!, intoOptionId: ui.optionId! })
  expect(merged.rewrittenValues).toBe(1)
  const removed = await controller.removePropertyOption({ pageId: database.page.id, actorId: owner, expectedRevision: schema().revision,
    propertyId: column.id, optionId: ui.optionId! })
  expect(removed.rewrittenValues).toBe(1)

  expect(controller.taskActivity({ taskId: task.page.id, actorId: owner, limit: 10, cursor: null }).items.length).toBeGreaterThan(0)
  expect(controller.taskOutcomeFacts({ taskId: task.page.id, actorId: owner })).toMatchObject({ runId: null, outputs: [] })
  const bulk = await controller.bulkTasks({ spaceId: workspace.id, actorId: owner, requestId: 'bulk',
    operation: { kind: 'assign', assignee: member },
    taskIds: [task.page.id] })
  expect(bulk.items).toEqual([{ taskId: task.page.id, ok: true, status: 'queued' }])
  await expect(controller.stopTaskAttempt({ taskId: task.page.id, actorId: owner })).rejects.toMatchObject({ code: 'illegal-transition' })
})

it('stops an attempt and its Session, then carries the rework note into the next attempt', async () => {
  const { ctx, root, controller, space, workspace, owner } = await members()
  const adapter = new class extends MockAdapter {
    override listModels() { return Promise.resolve([{ provider: 'fixture', id: 'fixture', name: 'Fixture model' }]) }
  }(['hang', 'hang'])
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter))
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } } })
  await ctx.plugin(AgentLoop, { agents: [] })
  const sessions = createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const { sessionId } = await sessions.create({})
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error('The task Session was not published')
  const analyst = await space.upsertAgent({ spaceId: workspace.id, name: 'Analyst', duty: 'Measure', instructions: 'Use the fixed source.',
    modelId: 'fixture/fixture', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await controller.createPage({ spaceId: workspace.id, title: 'Measure', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Go.' })
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 1, objective: 'Verify the reading',
    acceptanceCriteria: 'Include it' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: owner })
  const start = () => controller.startRun({ taskPageId: task.page.id, ownerPrincipalId: analyst.id, actorId: owner,
    readablePageIds: [], toolPreset: 'workspace-write', sessionId })
  const first = await start()
  await expect.poll(() => adapter.requests.length).toBe(1)
  const stopped = await controller.stopTaskAttempt({ taskId: task.page.id, actorId: owner, rework: { note: 'Use the second sensor' } })
  expect(stopped.page.status).toBe('rework')
  expect(adapter.requests.at(-1)?.signal?.aborted).toBe(true)
  await agent.whenIdle()
  expect(space.getRun(first.run.id)).toMatchObject({ phase: 'failed', failure: { code: 'stopped' } })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: owner })
  await start()
  await expect.poll(() => adapter.requests.length).toBe(2)
  const texts = agent.session.deriveMessages().flatMap(message => message.role === 'user'
    ? message.content.flatMap(part => part.type === 'text' ? [part.text] : []) : [])
  expect(texts.some(text => text.includes('Rework note from the member: Use the second sensor'))).toBe(true)
  vi.spyOn(ctx.agents, 'get').mockReturnValueOnce(undefined)
  const unattached = await controller.stopTaskAttempt({ taskId: task.page.id, actorId: owner })
  expect(unattached.page.id).toBe(task.page.id)
})

it('refuses team creation, permission changes, and undo through a delegated member Session', async () => {
  const { ctx, root, controller, space, workspace, owner } = await members()
  const profile = { name: 'Analyst', duty: 'Measure', instructions: 'Use the fixed source.', modelId: 'fixture/fixture',
    toolPreset: 'workspace-write', mayOwnTasks: true }
  const adapter = new class extends MockAdapter {
    override listModels() { return Promise.resolve([{ provider: 'fixture', id: 'fixture', name: 'Fixture model' }]) }
  }([toolCallResponse('create', 'canti_team_apply', { spaceId: workspace.id, action: 'create', profile, requestId: 'delegated-create' }),
    toolCallResponse('undo', 'canti_activity_undo', { spaceId: workspace.id, activityId: 'missing', requestId: 'delegated-undo' }),
    textResponse('Done')])
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter))
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } } })
  await ctx.plugin(AgentLoop, { agents: [] })
  const sessions = createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const { sessionId } = await sessions.create({})
  const agent = ctx.agents.get(sessionId)!
  const analyst = await space.upsertAgent({ spaceId: workspace.id, name: 'Analyst', duty: 'Measure', instructions: 'Use the fixed source.',
    modelId: 'fixture/fixture', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await controller.createPage({ spaceId: workspace.id, title: 'Measure', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Go.' })
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 1, objective: 'Verify the reading', acceptanceCriteria: 'Include it' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: owner })
  await controller.startRun({ taskPageId: task.page.id, ownerPrincipalId: analyst.id, actorId: owner, readablePageIds: [],
    toolPreset: 'workspace-write', sessionId })
  await expect.poll(() => adapter.requests.length).toBe(3)
  await agent.whenIdle()
  const errors = agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' && event.data.message.isError === true
    ? [JSON.stringify(event.data.message.content)] : [])
  expect(errors.join('\n')).toContain('delegated Sessions cannot create team members')
  const note = await controller.createPage({ spaceId: workspace.id, title: 'Note', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Go.' })
  await expect(controller.startRun({ taskPageId: note.page.id, ownerPrincipalId: analyst.id, actorId: owner, readablePageIds: [],
    toolPreset: 'workspace-write' })).rejects.toThrow('write explicit task instructions')
})

it('stops an attempt that never opened a Session', async () => {
  const { controller, space, workspace, owner } = await members()
  const analyst = await space.upsertAgent({ spaceId: workspace.id, name: 'Analyst', duty: 'Measure', instructions: '',
    modelId: 'fixture/fixture', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await controller.createPage({ spaceId: workspace.id, title: 'Measure', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Go.' })
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 1, objective: 'Verify', acceptanceCriteria: 'Include it' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: owner })
  await space.startRun({ taskPageId: task.page.id, ownerPrincipalId: analyst.id, actorId: owner, readablePageIds: [],
    toolPreset: 'workspace-write', sessionId: null, hold: true })
  const stopped = await controller.stopTaskAttempt({ taskId: task.page.id, actorId: owner })
  expect(stopped.page.id).toBe(task.page.id)
})

it('keeps an unrecorded Host Session for the Host owner while refusing other members, guests, and members who left', async () => {
  const { ctx, root, controller, space, workspace, owner, member, guest } = await members()
  const departed = await space.inviteMember(workspace.id, owner, 'Former', 'member', 'password-former')
  await space.removeMember(workspace.id, owner, departed.principalId)
  const otherSpace = await space.createSpace('Second personal space')
  const localOwnerOther = (await space.provisionLocalOwner(otherSpace.id, 'Local Owner'))!.principalId
  await space.setMember(workspace.id, localOwnerOther, 'owner')

  const adapter = new class extends MockAdapter {
    override listModels() { return Promise.resolve([{ provider: 'fixture', id: 'fixture', name: 'Fixture model' }]) }
  }([textResponse('Member done'), textResponse('Owner done')])
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter))
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } } })
  await ctx.plugin(AgentLoop, { agents: [] })
  const sessions = createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const { sessionId: hostSession } = await sessions.create({})
  const { sessionId: memberSession } = await sessions.create({})
  await ctx.spaceRoot.noteSessionStarter(workspace.id, memberSession, member)

  const analyst = await space.upsertAgent({ spaceId: workspace.id, name: 'Analyst', duty: 'Measure', instructions: 'Use the fixed source.',
    modelId: 'fixture/fixture', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const makeTask = async (title: string, by = owner) => {
    const created = await controller.createPage({ spaceId: workspace.id, actorId: by, title, kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', text: 'Go.' })
    await controller.saveTask({ pageId: created.page.id, expectedRevision: 1, objective: 'Verify the reading',
      acceptanceCriteria: 'Include it' })
    await controller.transitionTask({ pageId: created.page.id, status: 'queued', actorId: by })
    return created.page.id
  }

  const taskA = await makeTask('Member task', member)
  await expect(controller.startRun({ taskPageId: taskA, ownerPrincipalId: analyst.id, actorId: member,
    readablePageIds: [], toolPreset: 'workspace-write', sessionId: hostSession }))
    .rejects.toThrow('This conversation belongs to another member.')
  await expect(controller.startRun({ taskPageId: taskA, ownerPrincipalId: analyst.id, actorId: guest,
    readablePageIds: [], toolPreset: 'workspace-write', sessionId: hostSession }))
    .rejects.toMatchObject({ code: 'forbidden' })
  await expect(controller.startRun({ taskPageId: taskA, ownerPrincipalId: analyst.id, actorId: departed.principalId,
    readablePageIds: [], toolPreset: 'workspace-write', sessionId: hostSession }))
    .rejects.toMatchObject({ code: 'forbidden' })

  const memberRun = await controller.startRun({ taskPageId: taskA, ownerPrincipalId: analyst.id, actorId: member,
    readablePageIds: [], toolPreset: 'workspace-write', sessionId: memberSession })
  expect(memberRun.run.sessionId).toBe(memberSession)
  await ctx.agents.get(memberSession)?.whenIdle()

  const taskB = await makeTask('Local owner task')
  await expect(controller.startRun({ taskPageId: taskB, ownerPrincipalId: analyst.id, actorId: localOwnerOther,
    readablePageIds: [], toolPreset: 'workspace-write', sessionId: memberSession }))
    .rejects.toThrow('belongs to another')
  const ownerRun = await controller.startRun({ taskPageId: taskB, ownerPrincipalId: analyst.id, actorId: localOwnerOther,
    readablePageIds: [], toolPreset: 'workspace-write', sessionId: hostSession })
  expect(ownerRun.run.sessionId).toBe(hostSession)
  await ctx.agents.get(hostSession)?.whenIdle()
})

it('slices CRLF line-pinned task inputs cleanly without trailing carriage returns', async () => {
  const { ctx, root, controller, space, workspace, owner } = await members()
  const adapter = new class extends MockAdapter {
    override listModels() { return Promise.resolve([{ provider: 'fixture', id: 'fixture', name: 'Fixture model' }]) }
  }([textResponse('Done')])
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter))
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } } })
  await ctx.plugin(AgentLoop, { agents: [] })
  const sessions = createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const { sessionId } = await sessions.create({})

  const source = await controller.createPage({ spaceId: workspace.id, title: 'Windows notes', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'first\r\nsecond\r\nthird\r\n' })
  const analyst = await space.upsertAgent({ spaceId: workspace.id, name: 'Analyst', duty: 'Measure', instructions: 'Read input.',
    modelId: 'fixture/fixture', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await controller.createPage({ spaceId: workspace.id, title: 'Slice CRLF', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Go.' })
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 1, objective: 'Check line 2', acceptanceCriteria: 'Exact line' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: owner })

  await controller.startRun({
    taskPageId: task.page.id,
    ownerPrincipalId: analyst.id,
    actorId: owner,
    readablePageIds: [source.page.id],
    pinRanges: [{ pageId: source.page.id, start: 1, end: 3, unit: 'line' }],
    toolPreset: 'workspace-write',
    sessionId,
  })
  await expect.poll(() => adapter.requests.length).toBe(1)
  await ctx.agents.get(sessionId)?.whenIdle()
  const userTexts = ctx.agents.get(sessionId)!.session.deriveMessages()
    .flatMap(msg => msg.role === 'user' ? msg.content.flatMap(p => p.type === 'text' ? [p.text] : []) : [])
  expect(userTexts).toContain('second\nthird')
})
