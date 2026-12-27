import ProjectGraph from '@moonweaveai/orsus-project-graph'
import DataTree from '@moonweaveai/orsus-data-tree'
import * as DataFiles from '@moonweaveai/orsus-data-files'
import { spaceAdapter } from '@moonweaveai/orsus-data-sources/src/space.ts'
/** Space commands against production SQLite, JSONL persistence, and host files. */
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { renameSync, symlinkSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import type { SessionHandle } from '@moonweaveai/orsus-session-persistence'
import SpaceRegistry from '@moonweaveai/orsus-space'
import { ProjectTeamId } from '@moonweaveai/orsus-space/src/workstreams.ts'
import { contentReferenceLink, parseContentReferenceLink, pageReferences } from '@moonweaveai/orsus-space/references'
import SessionStore, { Session, SessionId, SessionLogOffset } from '@moonweaveai/orsus-session'
import AgentRegistry from '@moonweaveai/orsus-agent'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/orsus-agent-loop-testkit'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import OrsusToolRegistry from '@moonweaveai/orsus-workspace-tools'
import * as OrsusSpace from '@moonweaveai/orsus-workspace-tools/space'
import * as OrsusContent from '@moonweaveai/orsus-workspace-tools/content'
import * as OrsusWork from '@moonweaveai/orsus-workspace-tools/work'
import * as OrsusAgency from '@moonweaveai/orsus-workspace-tools/agency'
import type { Agent } from '@moonweaveai/orsus-agent'
import { ApprovalRequestId } from '@moonweaveai/orsus-user-approval/types'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import * as SessionTurnOutline from '@moonweaveai/orsus-session-turn-outline'
import { titleProjectionDefinition } from '@moonweaveai/orsus-session-title'
import { createAssistantMessage, createToolResultMessage, freezeMessage, MessageId, ToolCallId, type GenerateOptions } from '@moonweaveai/orsus-llm'
import PermissionPresets from '@moonweaveai/orsus-permission-presets'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import SpaceController, { type Config } from '../src/index.ts'
import type { PeerId, RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import { assistantReplyText, BODY_WITHHELD, commentPrompt, REPLY_CLOSING } from '../src/prompt.ts'
import { embeddedInputResources } from '../src/input.ts'
import { createSessionTestController } from '../../session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

declare module '@moonweaveai/orsus-typert-protocol' {
  interface PrincipalMap {
    /** External caller used to check local project-operation denial. */
    'space-project-test-guest': { readonly kind: 'space-project-test-guest' }
  }
}

const publication = vi.hoisted((): { afterLink?: () => void } => ({}))

// Publication reaches the real filesystem; one case rearranges the tree immediately after it.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const link: typeof actual.link = async (from, to) => {
    await actual.link(from, to)
    publication.afterLink?.()
  }
  return { ...actual, link }
})

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  delete publication.afterLink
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

it('resolves fixed page selections and indexes cross-space links without granting their targets', async () => {
  const { space, controller } = await boot()
  const first = await space.createSpace('First'), second = await space.createSpace('Second')
  const target = await space.createPage({ spaceId: second.id, title: 'Evidence', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'first\r\nsecond\nthird' })
  const reference = { type: 'page', spaceId: second.id, pageId: target.page.id, revisionId: target.revision.id,
    anchor: { unit: 'char', start: 7, end: 13 } } as const
  const url = contentReferenceLink(reference)
  expect(parseContentReferenceLink(`https://example.test/${url}`)).toEqual(reference)
  expect(parseContentReferenceLink('#orsus-content=%zz')).toBeNull()
  expect(pageReferences(`[evidence](${url})`)).toEqual([target.page.id])
  const source = await space.createPage({ spaceId: first.id, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: `[evidence](${url})` })
  await controller.saveText({ pageId: target.page.id, expectedHeadId: target.revision.id, text: 'changed after capture', actorId: 'owner' })
  const resolved = await controller.resolveContentReference({ actorId: 'owner', reference })
  expect(resolved).toMatchObject({ kind: 'page', pinned: true, selectedText: 'second', revision: { id: target.revision.id } })
  expect(space.snapshot(first.id).references).toContainEqual(expect.objectContaining({ fromPageId: source.page.id,
    toPageId: target.page.id, toSpaceId: second.id, pin: target.revision.id }))
  await space.setMember(first.id, 'reader', 'admin')
  expect(space.snapshot(first.id, 'reader').references).toEqual([])
  expect((await controller.referenceCandidates({ actorId: 'reader', query: 'Evidence' })).candidates).toEqual([])
  await expect(controller.resolveContentReference({ actorId: 'reader', reference })).rejects.toMatchObject({ code: 'space-reference/unavailable' })
  await expect(controller.resolveContentReference({ actorId: 'owner', reference: { ...reference,
    anchor: { unit: 'char', start: 7, end: 100 } } })).rejects.toMatchObject({ code: 'space-reference/unavailable' })
  const changedSource = space.getPage(source.page.id)!
  await controller.saveText({ pageId: source.page.id, expectedHeadId: changedSource.headRevisionId, text: 'No reference remains', actorId: 'owner' })
  expect(space.snapshot(first.id).references).toEqual([])
})

it('browses real project references without materializing pages and refuses stale selections and escaped paths', async () => {
  const { root, ctx, space, controller } = await boot({ referenceListLimit: 1 })
  const directory = join(root, 'project')
  await mkdir(directory)
  await writeFile(join(directory, "notes (draft)'s.txt"), 'first\r\nsecond\r\n')
  await writeFile(join(directory, 'other.txt'), 'other')
  await mkdir(join(directory, 'nested'))
  await writeFile(join(directory, 'nested', 'evidence.txt'), 'Full nested evidence')
  const workspace = await ctx.workspaceRegistry.create(directory, 'Project')
  const { space: created } = await controller.createSpace({ title: 'Sources', mountWorkspaceId: workspace.id })
  const mount = space.snapshot(created.id).mounts[0]!
  const parent = { type: 'project', spaceId: created.id, mountId: mount.id, path: '', kind: 'directory' } as const
  const before = space.snapshot(created.id).pages.length
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: parent }))
    .toMatchObject({ title: mount.label ?? created.title })
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: { ...parent, path: 'nested' } }))
    .toMatchObject({ title: 'nested', location: mount.label ?? created.title })
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: { ...parent, kind: 'file', path: 'nested/evidence.txt' } }))
    .toMatchObject({ title: 'evidence.txt', location: `${mount.label ?? created.title} / nested`,
      body: { kind: 'text', text: 'Full nested evidence' } })
  const candidates = await controller.referenceCandidates({ actorId: 'owner', query: '', parent })
  expect(candidates.candidates).toHaveLength(1)
  expect(candidates.truncated).toBe(true)
  const target = { ...parent, kind: 'file', path: "notes (draft)'s.txt" } as const
  await expect(controller.referenceCandidates({ actorId: 'owner', query: '', parent: target }))
    .rejects.toMatchObject({ code: 'space-reference/unavailable', details: { reason: 'missing-anchor' } })
  expect(parseContentReferenceLink(contentReferenceLink(target))).toEqual(target)
  expect(contentReferenceLink(target)).not.toContain('(')
  const resolved = await controller.resolveContentReference({ actorId: 'owner', reference: target })
  if (resolved.kind !== 'project' || resolved.digest === null) throw new Error('File reference did not resolve')
  expect(resolved.pinned).toBe(false)
  const pinned = { ...target, digest: resolved.digest, anchor: { unit: 'line', start: 1, end: 2 } } as const
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: pinned })).toMatchObject({ pinned: true, selectedText: 'second' })
  await writeFile(join(directory, target.path), 'external replacement')
  await expect(controller.resolveContentReference({ actorId: 'owner', reference: pinned })).rejects.toMatchObject({ code: 'space-reference/unavailable' })
  await expect(controller.resolveContentReference({ actorId: 'owner', reference: { ...target, path: '../space.sqlite' } }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path' })
  await expect(controller.resolveContentReference({ actorId: 'stranger', reference: target }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  expect(space.snapshot(created.id).pages).toHaveLength(before)
})

it('caps conversations apart from pages, so a full page list still offers them', async () => {
  const { ctx, space, controller } = await boot({ referenceListLimit: 1 })
  const created = await space.createSpace('Crowded')
  for (const title of ['First page', 'Second page']) {
    await space.createPage({ spaceId: created.id, title, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  }
  ctx.provide('sessionController', { list: async () => ({ items: [
    { sessionId: 'older', updatedAt: 1, blank: false }, { sessionId: 'newer', updatedAt: 2, blank: false },
  ] }) } as never)
  const listed = await controller.referenceCandidates({ actorId: 'owner', query: '' })
  expect(listed.candidates.map(row => row.kind)).toEqual(['page', 'session'])
  expect(listed.candidates[1]?.label).toBe('newer')
  expect(listed.truncated).toBe(true)
})

it('discovers readable child pages and nested blocks from the exact shared revision', async () => {
  const { space, controller } = await boot()
  const created = await space.createSpace('Reference tree')
  const page = await space.createPage({ spaceId: created.id, title: 'Parent', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const child = await space.createPage({ spaceId: created.id, parentId: page.page.id, title: 'Child', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Child content' })
  const saved = await controller.editBlocks({ pageId: page.page.id, expectedHeadId: page.revision.id, authorId: 'owner', blocks: [
    { id: 'outer', type: 'toggle', text: 'Outer', children: [{ id: 'inner', type: 'paragraph', text: 'Exact nested text' }] },
  ] })
  if (saved.revisionId === null) throw new Error('The automatic edit was not committed')
  const parent = { type: 'page', spaceId: created.id, pageId: page.page.id, revisionId: saved.revisionId } as const
  const listed = await controller.referenceCandidates({ actorId: 'owner', query: '', parent })
  expect(listed.candidates.map(item => parseContentReferenceLink(item.url))).toContainEqual({ type: 'page', spaceId: created.id, pageId: child.page.id })
  const block = { ...parent, anchor: { unit: 'block', blockId: 'inner', start: 6, end: 12 } } as const
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: block })).toMatchObject({ selectedText: 'nested' })
  const multiple = { ...parent, anchor: { unit: 'blocks', ranges: [
    { blockId: 'outer', start: 0, end: 5 }, { blockId: 'inner', start: 6, end: 12 },
  ] } } as const
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: multiple })).toMatchObject({ selectedText: 'Outer\nnested' })
  await expect(controller.resolveContentReference({ actorId: 'owner', reference: { ...multiple,
    anchor: { unit: 'blocks', ranges: [{ blockId: 'inner', start: 0, end: 6 }, { blockId: 'missing', start: 0, end: 1 }] } } }))
    .rejects.toMatchObject({ code: 'space-reference/unavailable' })
  const grant = { pageId: page.page.id, granteePrincipalId: 'visitor', actions: ['read'] as const,
    expiresAt: null, actorId: 'owner', pinRevisionId: saved.revisionId }
  const previewId = await space.share({ ...grant, previewId: null })
  await space.share({ ...grant, previewId })
  await controller.saveText({ pageId: page.page.id, expectedHeadId: saved.revisionId, actorId: 'owner', text: 'New private head' })
  expect(await controller.resolveContentReference({ actorId: 'visitor', reference: block })).toMatchObject({ selectedText: 'nested' })
  expect((await controller.referenceCandidates({ actorId: 'visitor', query: '', parent })).candidates.map(item => item.label)).toEqual(['Outer', 'Exact nested text'])
  await expect(controller.resolveContentReference({ actorId: 'visitor', reference: { ...parent, revisionId: space.getPage(page.page.id)!.headRevisionId } }))
    .rejects.toThrow()
  expect(parseContentReferenceLink('#orsus-content=' + encodeURIComponent(JSON.stringify({ ...block, revisionId: undefined })))).toBeNull()
  await expect(controller.resolveContentReference({ actorId: 'owner', reference: { ...parent, anchor: { unit: 'block', blockId: 'absent' } } }))
    .rejects.toMatchObject({ code: 'space-reference/unavailable' })
})

it('resolves task agreements, member identities, and only readable ancestor titles', async () => {
  const { space, controller } = await boot()
  const created = await space.createSpace('Sources')
  const parent = await space.createPage({ spaceId: created.id, title: 'Private folder', kind: 'organization',
    bodyKind: 'prose', mediaType: 'text/plain', organizationRole: 'folder' })
  await controller.updatePage({ pageId: parent.page.id, expectedHeadId: parent.revision.id, actorId: 'owner', aclMode: 'restrict' })
  const task = await space.createPage({ spaceId: created.id, parentId: parent.page.id, title: 'Source comparison',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: 'Complete task body' })
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 1, objective: 'Compare the two original sources',
    acceptanceCriteria: 'Link each conclusion to its source' })
  const reference = { type: 'page', spaceId: created.id, pageId: task.page.id } as const
  expect(await controller.resolveContentReference({ actorId: 'owner', reference })).toMatchObject({
    title: 'Source comparison', location: 'Sources / Private folder', agent: null,
    task: { objective: 'Compare the two original sources', acceptanceCriteria: 'Link each conclusion to its source' },
    body: { kind: 'text', text: 'Complete task body' },
  })
  const grant = { pageId: task.page.id, granteePrincipalId: 'visitor', actions: ['read'] as const,
    expiresAt: null, actorId: 'owner', pinRevisionId: task.revision.id }
  const previewId = await space.share({ ...grant, previewId: null })
  await space.share({ ...grant, previewId })
  expect(await controller.resolveContentReference({ actorId: 'visitor', reference })).toMatchObject({ location: 'Sources',
    task: { objective: 'Compare the two original sources' } })
  await controller.saveText({ pageId: task.page.id, expectedHeadId: task.revision.id, actorId: 'owner', text: 'Updated task body' })
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 2, objective: 'Check the updated source measurements' })
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: { ...reference, revisionId: task.revision.id } }))
    .toMatchObject({ pinned: true, task: { objective: 'Check the updated source measurements' },
      body: { kind: 'text', text: 'Complete task body' } })
  expect(await controller.resolveContentReference({ actorId: 'visitor', reference: { ...reference, revisionId: task.revision.id } }))
    .toMatchObject({ pinned: true, task: null, body: { kind: 'text', text: 'Complete task body' } })
  const member = await space.upsertAgent({ spaceId: created.id, name: 'Archivist', duty: 'Maintains the research archive',
    instructions: 'Keep the sources organized.', modelId: 'provider/model', toolPreset: 'read-only', mayOwnTasks: true,
    avatar: { kind: 'emoji', value: '📚' } })
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: { type: 'page', spaceId: created.id,
    pageId: member.pageId } })).toMatchObject({ task: null,
    agent: { name: 'Archivist', duty: 'Maintains the research archive', avatar: { kind: 'emoji', value: '📚' } } })
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xQAAAAASUVORK5CYII='
  const image = await controller.putBlob({ mediaType: 'image/png', data })
  await space.upsertAgent({ ...member, agentId: member.id, avatar: { kind: 'image', blobId: image.blobId } })
  const memberReference = { type: 'page', spaceId: created.id, pageId: member.pageId } as const
  const avatarRead = vi.spyOn(controller, 'blob')
  try {
    expect(await controller.resolveContentReference({ actorId: 'owner', reference: memberReference }))
      .toMatchObject({ agentAvatarUrl: `data:image/png;base64,${data}` })
    expect(avatarRead).toHaveBeenCalledWith({ blobId: image.blobId })
    avatarRead.mockClear()
    await expect(controller.resolveContentReference({ actorId: 'visitor', reference: memberReference }))
      .rejects.toMatchObject({ code: 'space-reference/unavailable' })
    expect(avatarRead).not.toHaveBeenCalled()
  } finally { avatarRead.mockRestore() }
  await space.upsertAgent({ ...member, agentId: member.id, avatar: { kind: 'image', blobId: 'missing-avatar' } })
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: memberReference })).not.toHaveProperty('agentAvatarUrl')
})

it('keeps the stored conversation title separate from its member and uses the projected turn preview', async () => {
  const { ctx, root, space, controller } = await boot()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SessionTurnOutline)
  ctx.sessionProjections.register(titleProjectionDefinition)
  createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const created = await space.createSpace('Research')
  const avatarData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xQAAAAASUVORK5CYII='
  const image = await controller.putBlob({ mediaType: 'image/png', data: avatarData })
  const member = await space.upsertAgent({ spaceId: created.id, name: 'Archivist', duty: 'Checks original sources',
    instructions: '', modelId: 'provider/model', toolPreset: 'read-only', mayOwnTasks: true,
    avatar: { kind: 'image', blobId: image.blobId } })
  const session = Session.create(SessionId('reference-title-preview'))
  session.append('session/title', { title: 'Comparing the draft measurements', messageSeqs: [], source: { kind: 'user' } })
  session.append('turn/start', { turn: 1 })
  const question = session.append('user/message', freezeMessage({ id: MessageId('reference-preview-question'), role: 'user',
    content: [{ type: 'text', text: 'Which measurement changed?' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
    content: [{ type: 'text', text: 'The second measurement changed after calibration.' }],
    source: { provider: 'fixture', model: 'fixture' },
  }) }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const writer = await ctx.sessionPersistence.create(session.header)
  try { await writer.append(session.snapshotEvents()); await writer.flush() } finally { await writer.close() }
  await space.bindWorkSet({ spaceId: created.id, aiMemberId: member.id, authorizedBy: 'owner', runId: null,
    sessionId: String(session.id), purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: 'read-only', maxTokens: null, instruction: null })
  const reference = { type: 'session', sessionId: String(session.id) } as const
  expect(await controller.resolveContentReference({ actorId: 'owner', reference })).toMatchObject({
    title: 'Comparing the draft measurements', location: 'Research', agent: { name: 'Archivist', duty: 'Checks original sources' },
    agentAvatarUrl: `data:image/png;base64,${avatarData}`,
    body: { kind: 'text', text: 'The second measurement changed after calibration.' }, selectedText: null,
  })
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: { ...reference, seq: question.seq } }))
    .toMatchObject({ title: 'Comparing the draft measurements', selectedText: 'Which measurement changed?',
      agentAvatarUrl: `data:image/png;base64,${avatarData}` })
  const avatarRead = vi.spyOn(controller, 'blob')
  try {
    await expect(controller.resolveContentReference({ actorId: 'visitor', reference }))
      .rejects.toMatchObject({ code: 'space-reference/unavailable' })
    expect(avatarRead).not.toHaveBeenCalled()
  } finally { avatarRead.mockRestore() }
})

it('lists a titled conversation only in its authorized Space and a private Session only in owner discovery', async () => {
  const { ctx, root, space, controller } = await boot()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionProjectionRegistry)
  ctx.sessionProjections.register(titleProjectionDefinition)
  const sessions = createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const created = await space.createSpace('Fieldwork')
  const other = await space.createSpace('Other fieldwork')
  const visitor = await space.inviteMember(created.id, 'owner', 'Visitor', 'member', 'reference-test-password')
  const member = await space.upsertAgent({ spaceId: created.id, name: 'Archivist', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'read-only', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const session = ctx.sessions.create(SessionId('fieldwork-conversation'), { meta: { cwd: root } })
  const title = 'Comparing the draft measurements'
  session.append('turn/start', { turn: 1 })
  session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
  await space.bindWorkSet({ spaceId: created.id, aiMemberId: member.id, authorizedBy: 'owner', runId: null,
    sessionId: session.id, purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: 'read-only', maxTokens: null, instruction: null })
  await sessions.projections({ sessionId: session.id }, new AbortController().signal)
  expect(await controller.referenceCandidates({ actorId: 'owner', query: '  DRAFT MEASUREMENTS  ', spaceId: created.id }))
    .toEqual({ candidates: [{ kind: 'session', label: title, description: member.name,
      url: contentReferenceLink({ type: 'session', sessionId: session.id }) }], truncated: false })
  expect(await controller.referenceCandidates({ actorId: 'owner', query: 'draft measurements', spaceId: other.id }))
    .toEqual({ candidates: [], truncated: false })
  expect(await controller.referenceCandidates({ actorId: visitor.principalId, query: 'draft measurements' }))
    .toEqual({ candidates: [], truncated: false })
  const unbound = ctx.sessions.create(SessionId('private-owner-conversation'), { meta: { cwd: root } })
  const listed = (await sessions.list({}, new AbortController().signal)).items.find(item => item.sessionId === unbound.id)
  expect(listed?.blank).toBe(true)
  expect((await controller.referenceCandidates({ actorId: 'owner', query: 'private-owner' })).candidates).toEqual([])
  unbound.append('turn/start', { turn: 1 })
  const delegated = ctx.sessions.create(SessionId('private-owner-delegated'), { meta: { cwd: root, parentSession: unbound.id, origin: 'subagent' } })
  delegated.append('turn/start', { turn: 1 })
  expect(await controller.referenceCandidates({ actorId: 'owner', query: 'private-owner' }))
    .toEqual({ candidates: [{ kind: 'session', label: unbound.id,
      url: contentReferenceLink({ type: 'session', sessionId: unbound.id }) }], truncated: false })
  expect(await controller.referenceCandidates({ actorId: 'owner', query: 'private-owner', spaceId: created.id }))
    .toEqual({ candidates: [], truncated: false })
  expect(await controller.referenceCandidates({ actorId: visitor.principalId, query: unbound.id }))
    .toEqual({ candidates: [], truncated: false })
})

it('reads exact persisted conversation messages and keeps a member conversation private after revocation', async () => {
  const { ctx, space, controller } = await boot({ referenceListLimit: 1 })
  const created = await space.createSpace('Private discussions')
  await space.setMember(created.id, 'reader', 'admin')
  const agent = await space.upsertAgent({ spaceId: created.id, name: 'Colleague', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'read-only', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const session = Session.create(SessionId('reference-discussion'))
  session.append('user/message', freezeMessage({ id: MessageId('authored-message'), role: 'user',
    content: [{ type: 'text', text: 'The original human question.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('user/message', freezeMessage({ id: MessageId('follow-up-message'), role: 'user',
    content: [{ type: 'text', text: 'A later human question.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  const writer = await ctx.sessionPersistence.create(session.header)
  try { await writer.append(session.snapshotEvents()); await writer.flush() } finally { await writer.close() }
  expect(await controller.resolveContentReference({ actorId: 'owner', reference: { type: 'session', sessionId: String(session.id), seq: 0 } }))
    .toMatchObject({ selectedText: 'The original human question.' })
  await expect(controller.resolveContentReference({ actorId: 'reader', reference: { type: 'session', sessionId: String(session.id), seq: 0 } }))
    .rejects.toMatchObject({ code: 'space-reference/unavailable' })
  await space.bindWorkSet({ spaceId: created.id, aiMemberId: agent.id, authorizedBy: 'reader', runId: null,
    sessionId: String(session.id), purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: 'read-only', maxTokens: null, instruction: null })
  const reference = { type: 'session', sessionId: String(session.id), seq: 0 } as const
  expect(await controller.resolveContentReference({ actorId: 'reader', reference })).toMatchObject({
    selectedText: 'The original human question.', reference })
  const recent = await controller.referenceCandidates({ actorId: 'reader', query: 'human', parent: reference })
  expect(recent).toMatchObject({ nextBeforeSeq: 1, truncated: true })
  expect((await controller.referenceCandidates({ actorId: 'reader', query: 'human', parent: reference, beforeSeq: recent.nextBeforeSeq! })).candidates)
    .toContainEqual(expect.objectContaining({ url: contentReferenceLink(reference) }))
  expect(await controller.referenceCandidates({ actorId: 'reader', query: 'original', parent: reference }))
    .toEqual({ candidates: [], truncated: true, nextBeforeSeq: 1 })
  expect(await controller.referenceCandidates({ actorId: 'reader', query: '', parent: reference, beforeSeq: 0 }))
    .toEqual({ candidates: [], truncated: false })
  for (const beforeSeq of [-1, 0.5]) {
    await expect(controller.referenceCandidates({ actorId: 'reader', query: '', parent: reference, beforeSeq }))
      .rejects.toMatchObject({ code: 'space-reference/unavailable', details: { reason: 'missing-anchor' } })
  }
  await expect(controller.resolveContentReference({ actorId: 'owner', reference })).rejects.toMatchObject({ code: 'space-reference/unavailable' })
  await expect(controller.resolveContentReference({ actorId: 'reader', reference: { ...reference, seq: 2 } }))
    .rejects.toMatchObject({ code: 'space-reference/unavailable' })
  const persistence = ctx.sessionPersistence
  const open = persistence.open.bind(persistence)
  let opened: SessionHandle | undefined
  const revokeDuringOpen = vi.spyOn(persistence, 'open').mockImplementationOnce(async (...args) => {
    const handle = await open(...args)
    opened = handle
    await space.removeMember(created.id, 'owner', 'reader')
    return handle
  })
  try {
    await expect(controller.referenceCandidates({ actorId: 'reader', query: '', parent: reference }))
      .rejects.toMatchObject({ code: 'space-reference/unavailable', details: { reason: 'forbidden' } })
    if (opened === undefined) throw new Error('Expected the session to be open when access was revoked')
    await expect(opened.read()).rejects.toMatchObject({ name: 'SessionHandleClosedError' })
  } finally {
    revokeDuringOpen.mockRestore()
    await opened?.close()
  }
  await expect(controller.resolveContentReference({ actorId: 'reader', reference })).rejects.toMatchObject({ code: 'space-reference/unavailable' })
})

it('scopes candidate discovery to live pages and project mounts authorized on the current Host', async () => {
  const { ctx, root, space, controller } = await boot()
  const currentFolder = join(root, 'current')
  const remoteFolder = join(root, 'remote')
  await mkdir(currentFolder)
  await mkdir(remoteFolder)
  const current = await ctx.workspaceRegistry.create(currentFolder, 'Current directory')
  const remote = await ctx.workspaceRegistry.create(remoteFolder, 'Remote directory')
  const { space: created } = await controller.createSpace({ title: 'Evidence workspace' })
  const localMount = await controller.attachMount({ spaceId: created.id, directoryWorkspaceId: current.id, label: 'Local sources' })
  const remoteMount = await space.attachMount(created.id, remote.id, 'Remote sources', null, `${hostname()}-other`)
  const other = await space.createSpace('Other evidence workspace')
  const page = await space.createPage({ spaceId: created.id, title: 'Field notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  const trashed = await space.createPage({ spaceId: created.id, title: 'Discarded notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await space.trashPage(trashed.page.id)
  await space.createPage({ spaceId: other.id, title: 'Other notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  expect(space.snapshot(created.id, 'owner').mounts).toContainEqual(expect.objectContaining({ id: remoteMount.id, status: 'active' }))
  expect(await controller.referenceCandidates({ actorId: 'owner', query: ' Evidence WORKSPACE ', spaceId: created.id }))
    .toEqual({ candidates: [
      { kind: 'page', label: page.page.title, description: created.title,
        url: contentReferenceLink({ type: 'page', spaceId: created.id, pageId: page.page.id }) },
      { kind: 'project', label: 'Local sources', description: created.title,
        url: contentReferenceLink({ type: 'project', spaceId: created.id, mountId: localMount.mount.id, path: '', kind: 'directory' }) },
    ], truncated: false })
})

it('checks current comment access and agent availability before opening a conversation', async () => {
  const { ctx, space, controller } = await boot()
  const created = await space.createSpace('Conversation access')
  const member = await space.upsertAgent({ spaceId: created.id, name: 'Archivist', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'read-only', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const guest = await space.inviteMember(created.id, 'owner', 'Reader', 'guest', 'conversation-test-password')
  const grant = { pageId: member.pageId, granteePrincipalId: guest.principalId, actions: ['read'] as const,
    expiresAt: null, actorId: 'owner' }
  const previewId = await space.share({ ...grant, previewId: null })
  await space.share({ ...grant, previewId })
  expect(() => { space.assertPageAction(member.pageId, guest.principalId, 'read') }).not.toThrow()
  await expect(controller.openAgentConversation({ agentId: member.id, actorId: guest.principalId }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  await space.setAgentStatus(member.id, 'archived')
  await expect(controller.openAgentConversation({ agentId: member.id, actorId: 'owner' }))
    .rejects.toThrow('the AI member must be active to open its conversation')
  await expect(controller.openAgentConversation({ agentId: 'missing-agent', actorId: 'owner' }))
    .rejects.toThrow('the AI member no longer exists')
  expect(space.getAgentConversation(member.id, 'owner')).toBeNull()
  expect(space.getAgentConversation(member.id, guest.principalId)).toBeNull()
  expect(await ctx.sessionPersistence.list()).toEqual([])
})

it('keeps the mention prompt and selected assistant text precise', () => {
  expect(commentPrompt({ pageTitle: '讨论', anchor: '这里', body: '@记录员 改', pageText: null })).toContain(BODY_WITHHELD)
  expect(commentPrompt({ pageTitle: '讨论', anchor: '这里', body: '@记录员 改', pageText: '原文' })).toContain(REPLY_CLOSING)
  expect(assistantReplyText([])).toBeNull()
  expect(assistantReplyText([{ role: 'user', content: [{ type: 'text', text: '问' }] }])).toBeNull()
  expect(assistantReplyText([{ role: 'assistant', content: [{ type: 'image' }, { type: 'text' }] }])).toBeNull()
  expect(assistantReplyText([{ role: 'assistant', content: [{ type: 'text', text: ' 写好了 ' }] }])).toBe('写好了')
})

it('collects nested resources from the fixed ledger revision without expanding text selections', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Embedded sources' })
  const resource = await controller.putBlob({ mediaType: 'text/plain', data: Buffer.from('Pinned bytes').toString('base64') })
  const page = await controller.createPage({ spaceId: created.space.id, title: 'Evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const saved = await controller.editBlocks({ pageId: page.page.id, expectedHeadId: page.revision.id, authorId: 'owner', blocks: [
    { id: 'outer', type: 'toggle', text: 'Outer', children: [
      { id: 'inner', type: 'callout', tone: 'info', text: 'Inner', children: [
        { id: 'attachment', type: 'file', uri: `space-blob:${resource.blobId}`, title: 'evidence.txt' },
      ] },
    ] },
  ] })
  if (saved.revisionId === null) throw new Error('auto edit unexpectedly required confirmation')
  await controller.saveText({ pageId: page.page.id, expectedHeadId: saved.revisionId, actorId: 'owner', text: 'New body' })
  const pinned = space.resolveReadableRevision(page.page.id, 'owner', saved.revisionId)!
  const resources = embeddedInputResources(pinned.blocks, null)
  expect(resources).toEqual([{ blobId: resource.blobId, name: 'evidence.txt' }])
  expect(Buffer.from(space.getBlob(resources[0]!.blobId)!.data, 'base64').toString()).toBe('Pinned bytes')
  expect(embeddedInputResources(pinned.blocks, { start: 0, end: 5, unit: 'block', blockId: 'outer' })).toEqual([])
  expect(embeddedInputResources(pinned.blocks, { start: 0, end: 1, unit: 'line' })).toEqual([])
  expect(embeddedInputResources(pinned.blocks, { start: 0, end: 5, unit: 'char' })).toEqual([])
  expect(embeddedInputResources(space.resolveReadableRevision(page.page.id, 'owner')!.blocks, null)).toEqual([])
  expect(space.resolveReadableRevision(page.page.id, 'uninvited', saved.revisionId)).toBeUndefined()
})

describe('space file commands', () => {
  it('routes identical paths to distinct mounts and checks the writer before saving', async () => {
    const { ctx, root, controller, space } = await boot()
    const firstRoot = join(root, 'first')
    const secondRoot = join(root, 'second')
    await mkdir(firstRoot)
    await mkdir(secondRoot)
    await writeFile(join(firstRoot, 'notes.md'), 'first')
    await writeFile(join(secondRoot, 'notes.md'), 'second')
    const first = await ctx.workspaceRegistry.create(firstRoot, 'First')
    const second = await ctx.workspaceRegistry.create(secondRoot, 'Second')
    const created = await controller.createSpace({ title: 'Research', mountWorkspaceId: first.id })
    const extra = await controller.attachMount({ spaceId: created.space.id, directoryWorkspaceId: second.id, label: 'Extra' })
    const primary = await controller.adopt({ actorId: 'owner', spaceId: created.space.id, relativePath: 'notes.md', title: 'Primary' })
    const secondary = await controller.adopt({ actorId: 'owner', spaceId: created.space.id, mountId: extra.mount.id, relativePath: 'notes.md', title: 'Secondary' })
    expect(await controller.readBody({ pageId: primary.page.id })).toMatchObject({ kind: 'text', text: 'first' })
    expect(await controller.readBody({ pageId: secondary.page.id })).toMatchObject({ kind: 'text', text: 'second' })
    expect((await controller.project({ actorId: 'owner', spaceId: created.space.id, mountId: extra.mount.id })).paths).toEqual([{ relativePath: 'notes.md', pageId: secondary.page.id }])
    const saved = await controller.saveMount({ actorId: 'owner', pageId: secondary.page.id, expectedHeadId: secondary.revision.id, text: 'updated' })
    expect(await readFile(join(secondRoot, 'notes.md'), 'utf8')).toBe('updated')
    expect(await readFile(join(firstRoot, 'notes.md'), 'utf8')).toBe('first')
    if (saved.revision === null) throw new Error('auto edit unexpectedly required confirmation')
    expect(saved.revision.mountId).toBe(extra.mount.id)
    await expect(controller.saveMount({ actorId: 'owner', pageId: secondary.page.id, expectedHeadId: secondary.revision.id, text: 'stale' })).rejects.toMatchObject({ name: 'SpaceRevisionConflictError' })
    await expect(space.attachMount(created.space.id, second.id, null, null, `${hostname()}-other`)).rejects.toMatchObject({ code: 'page/forbidden' })
    await space.detachMount(extra.mount.id)
    await space.attachMount(created.space.id, second.id, null, null, `${hostname()}-other`)
    await expect(controller.saveMount({ actorId: 'owner', pageId: secondary.page.id, expectedHeadId: saved.revision.id, text: 'unauthorized' })).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(await readFile(join(secondRoot, 'notes.md'), 'utf8')).toBe('updated')
  })

  it('preserves an adopted revision when disk changes and exposes refresh failures', async () => {
    const { ctx, root, controller, space } = await boot()
    const folder = join(root, 'project')
    await mkdir(folder)
    await writeFile(join(folder, 'note.txt'), 'before')
    const workspace = await ctx.workspaceRegistry.create(folder, 'Project')
    const created = await controller.createSpace({ title: 'Notes', mountWorkspaceId: workspace.id })
    const adopted = await controller.adopt({ actorId: 'owner', spaceId: created.space.id, relativePath: 'note.txt', title: 'Note' })
    await writeFile(join(folder, 'note.txt'), 'after')
    await expect(controller.saveMount({ actorId: 'owner', pageId: adopted.page.id, expectedHeadId: adopted.revision.id, text: 'overwrite' })).rejects.toMatchObject({ name: 'SpaceRevisionConflictError' })
    expect(await controller.readBody({ pageId: adopted.page.id })).toMatchObject({ kind: 'text', text: 'before' })
    await controller.watchMount({ spaceId: created.space.id })
    expect(space.listRevisions(adopted.page.id)).toHaveLength(2)
    expect(await controller.readBody({ pageId: adopted.page.id })).toMatchObject({ kind: 'text', text: 'after' })
    await rm(join(folder, 'note.txt'))
    await expect(controller.watchMount({ spaceId: created.space.id })).rejects.toThrow()
    expect(space.listRevisions(adopted.page.id)).toHaveLength(2)
  })

  it('restores retained mounted text only while the current file still matches its head', async () => {
    const { ctx, root, controller, space } = await boot()
    const folder = join(root, 'restore-project')
    await mkdir(folder)
    const path = join(folder, 'notes.txt')
    const binaryPath = join(folder, 'measurement.bin')
    await writeFile(path, 'Original measurement')
    await writeFile(binaryPath, Buffer.from([0, 7, 128, 255]))
    const workspace = await ctx.workspaceRegistry.create(folder, 'Measurements')
    const created = await controller.createSpace({ title: 'Restoration', mountWorkspaceId: workspace.id })
    const adopted = await controller.adopt({ actorId: 'owner', spaceId: created.space.id, relativePath: 'notes.txt', title: 'Notes' })
    const binary = await controller.adopt({ actorId: 'owner', spaceId: created.space.id, relativePath: 'measurement.bin', title: 'Binary measurement' })
    const pageId = adopted.page.id
    const saved = await controller.saveMount({ pageId, actorId: 'owner', expectedHeadId: adopted.revision.id, text: 'New measurement' })
    if (saved.revision === null) throw new Error('The mounted edit was not stored')
    const restore = { pageId, actorId: 'owner', revisionId: adopted.revision.id, expectedHeadId: saved.revision.id }
    expect(await controller.readBody({ pageId, revisionId: adopted.revision.id }))
      .toMatchObject({ kind: 'text', text: 'Original measurement' })
    await expect(controller.readBody({ pageId, revisionId: binary.revision.id }))
      .rejects.toThrow('the requested revision does not belong to this page')
    await expect(controller.restore({ ...restore, revisionId: binary.revision.id }))
      .rejects.toThrow('this mounted revision has no retained text to restore')
    await expect(controller.restore({
      ...restore, pageId: binary.page.id, expectedHeadId: binary.revision.id, revisionId: binary.revision.id,
    }))
      .rejects.toThrow('this mounted revision has no retained text to restore')
    await writeFile(binaryPath, Buffer.from([0, 7, 128, 254]))
    await expect(controller.readBody({ pageId: binary.page.id, revisionId: binary.revision.id }))
      .rejects.toThrow('the mounted file no longer matches this revision')

    await writeFile(path, 'External measurement')
    await expect(controller.restore(restore)).rejects.toMatchObject({ name: 'SpaceRevisionConflictError' })
    expect(await readFile(path, 'utf8')).toBe('External measurement')
    expect(space.listRevisions(pageId).map(revision => revision.id)).toEqual([adopted.revision.id, saved.revision.id])

    await writeFile(path, 'New measurement')
    const restored = await controller.restore(restore)
    expect(restored).toMatchObject({ previewId: null, revision: { id: expect.any(String) as string, text: 'Original measurement' } })
    expect(await readFile(path, 'utf8')).toBe('Original measurement')
    expect(space.getPage(pageId)?.headRevisionId).toBe(restored.revision?.id)
    expect(space.listRevisions(pageId).map(revision => revision.id))
      .toEqual([adopted.revision.id, saved.revision.id, restored.revision?.id])
  })

  it('returns uploaded bytes and text, keeps revision history, and refuses stale edits', async () => {
    const { controller, space } = await boot()
    const created = await controller.createSpace({ title: 'Files' })
    const upload = await controller.uploadPage({ spaceId: created.space.id, parentId: null, fileName: 'report.pdf', mediaType: 'application/pdf', data: Buffer.from('%PDF-1.7\n').toString('base64'), actorId: 'owner' })
    expect(await controller.readBody({ pageId: upload.pageId })).toEqual({ kind: 'bytes', mediaType: 'application/pdf', data: Buffer.from('%PDF-1.7\n').toString('base64') })
    const text = await controller.uploadPage({ spaceId: created.space.id, parentId: null, fileName: 'note.txt', mediaType: 'text/plain', data: Buffer.from('研究记录').toString('base64'), actorId: 'owner' })
    expect(await controller.readBody({ pageId: text.pageId })).toMatchObject({ kind: 'text', text: '研究记录' })
    const page = await controller.createPage({ spaceId: created.space.id, title: 'Draft', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'one' })
    const next = await controller.saveText({ actorId: 'owner', pageId: page.page.id, expectedHeadId: page.revision.id, text: 'two' })
    await expect(controller.saveText({ actorId: 'owner', pageId: page.page.id, expectedHeadId: page.revision.id, text: 'lost update' })).rejects.toMatchObject({ name: 'SpaceRevisionConflictError' })
    if (next.revision === null) throw new Error('auto edit unexpectedly required confirmation')
    expect(next.revision.text).toBe('two')
    expect(space.listRevisions(page.page.id)[0]?.text).toBe('one')
    await controller.restore({ pageId: page.page.id, revisionId: page.revision.id, expectedHeadId: next.revision.id, actorId: 'owner' })
    expect(await controller.readBody({ pageId: page.page.id })).toMatchObject({ text: 'one' })
    await controller.trashPage({ pageId: page.page.id })
    await controller.untrashPage({ pageId: page.page.id })
    expect(space.getPage(page.page.id)?.lifecycle).toBe('active')
  })
})

it('paginates retained revision metadata and enforces a pinned reader grant', async () => {
  const { controller, space } = await boot({ revisionPageLimit: 1 })
  const created = await controller.createSpace({ title: 'Retained revisions' })
  const first = await controller.createPage({ spaceId: created.space.id, title: 'Measurements',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'First measurement' })
  const pageId = first.page.id
  const edited = await controller.saveText({ pageId, actorId: 'owner', expectedHeadId: first.revision.id, text: 'Second measurement' })
  if (edited.revision === null) throw new Error('The edit was not stored')
  const second = edited.revision
  const head = controller.pageRevisions({ pageId, actorId: 'owner' })
  expect(head).toMatchObject({ items: [{ id: second.id, sequence: second.sequence }], nextBeforeSequence: second.sequence })
  const history = controller.pageRevisions({ pageId, actorId: 'owner', beforeSequence: head.nextBeforeSequence })
  expect(history).toMatchObject({ items: [{ id: first.revision.id }], nextBeforeSequence: null })
  expect(history.items[0]).not.toHaveProperty('text')
  expect(history.items[0]).not.toHaveProperty('blocks')

  await space.setMember(created.space.id, 'pinned-reader', 'guest')
  await space.updatePage(pageId, { aclMode: 'restrict' })
  const grant = { pageId, actorId: 'owner', granteePrincipalId: 'pinned-reader', actions: ['read'] as const,
    pinRevisionId: first.revision.id, expiresAt: null, previewId: null }
  const previewId = await space.share(grant)
  if (previewId !== null) await space.share({ ...grant, previewId })
  const reader = { pageId, actorId: 'pinned-reader' }
  expect(controller.pageRevisions(reader)).toEqual(history)
  expect(controller.pageRevision({ ...reader, revisionId: first.revision.id }).revision.text).toBe('First measurement')
  const unavailable = { code: 'page/forbidden', message: 'the requested page revision is unavailable' }
  expect(() => controller.pageRevision({ ...reader, revisionId: second.id })).toThrow(expect.objectContaining(unavailable))
  expect(() => controller.pageRevision({ ...reader, revisionId: 'missing-revision' })).toThrow(expect.objectContaining(unavailable))
  await space.removeMember(created.space.id, 'owner', reader.actorId)
  expect(() => controller.pageRevision({ ...reader, revisionId: first.revision.id })).toThrow(expect.objectContaining(unavailable))
  expect(() => controller.pageRevisions(reader)).toThrow(expect.objectContaining({ code: 'page/forbidden' }))
})

it('pages retained task outputs and distinguishes stale history from revoked access', async () => {
  const { controller, space } = await boot({ revisionPageLimit: 1, autoReview: false })
  const created = await controller.createSpace({ title: 'Output versions' })
  const task = await controller.createPage({ spaceId: created.space.id, title: 'Compare measurements',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  const output = await controller.createPage({ spaceId: created.space.id, title: 'Output report',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'First report' })
  const taskId = task.page.id
  const pageId = output.page.id
  await controller.saveTask({ pageId: taskId, expectedRevision: 1, objective: 'Submit the checked report', outputPageId: pageId })
  await controller.transitionTask({ pageId: taskId, status: 'queued', actorId: 'owner' })
  const { run } = await space.startRun({ taskPageId: taskId, ownerPrincipalId: 'owner',
    readablePageIds: [pageId], toolPreset: 'read-only' })
  const register = (revisionId: string) => space.registerRunArtifacts(run.id, 'owner',
    [{ kind: 'page', pageId, revisionId, version: revisionId, evidence: 'Retain the exact report' }])
  await register(output.revision.id)
  const save = async (expectedHeadId: string, text: string) => {
    const next = await controller.saveText({ pageId, actorId: 'owner', expectedHeadId, text })
    if (next.revision === null) throw new Error('The report revision was not stored')
    await register(next.revision.id)
    return next.revision.id
  }
  const second = await save(output.revision.id, 'Second report')
  const selected = await save(second, 'Selected report')
  await controller.submitRun({ runId: run.id })
  expect(space.getTaskEvidenceCandidate(taskId, 'owner')?.artifacts).toMatchObject([{ pageId, revisionId: selected }])

  const actorId = 'history-reader'
  await space.setMember(created.space.id, actorId, 'member')
  const request = { taskId, actorId }
  const firstPage = controller.taskOutputHistory(request)
  expect(firstPage.items).toHaveLength(1)
  const cursor = firstPage.nextCursor
  if (cursor === null) throw new Error('The historical report requires a continuation cursor')
  const secondPage = controller.taskOutputHistory({ ...request, cursor })
  expect(secondPage.items).toHaveLength(1)
  expect(secondPage.nextCursor).toBeNull()
  const history = [...firstPage.items, ...secondPage.items]
  expect(history.map(item => item.revisionId).toSorted()).toEqual([output.revision.id, second].toSorted())
  for (const item of history) expect(item).toMatchObject({ pageId, selected: false, workingCopyChanged: true })
  expect(controller.pageRevision({ pageId, revisionId: output.revision.id, actorId }).revision.text).toBe('First report')
  expect(() => controller.taskOutputHistory({ ...request, cursor: 'unrecognized-history-cursor' }))
    .toThrow(expect.objectContaining({ code: 'page/revision-conflict' }))

  await space.removeMember(created.space.id, 'owner', actorId)
  const unavailable = { code: 'space/forbidden', message: 'This history is no longer available to the current reader.' }
  expect(() => controller.taskOutputHistory({ ...request, cursor })).toThrow(expect.objectContaining(unavailable))

  const disposable = await controller.createPage({ spaceId: created.space.id, title: 'Unrelated draft',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Disposable text' })
  await controller.trashPage({ pageId })
  const draftTrash = await controller.trashPage({ pageId: disposable.page.id })
  const lastTrashed = draftTrash.page.trashedAt
  if (lastTrashed === null) throw new Error('The draft did not enter the trash')
  const afterRetention = new Date(Date.parse(lastTrashed) + 31 * 24 * 60 * 60 * 1000).toISOString()
  expect(await controller.sweepTrash({ spaceId: created.space.id, now: afterRetention })).toEqual({ purged: 1 })
  expect(space.getPage(pageId)?.lifecycle).toBe('trashed')
  expect(await controller.readBody({ pageId, revisionId: output.revision.id })).toMatchObject({ kind: 'text', text: 'First report' })
  expect(await controller.readBody({ pageId: disposable.page.id, revisionId: disposable.revision.id }))
    .toEqual({ kind: 'unavailable', reason: 'purged' })
})

it('acknowledges persisted task revisions and broadcasts only accepted agreement edits', async () => {
  const { controller, space, ctx } = await boot()
  const created = await controller.createSpace({ title: 'Agreements' })
  const task = await controller.createPage({ spaceId: created.space.id, title: 'Research',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  const published: { spaceId: string; revision: number; objective: string; acceptanceCriteria: string }[] = []
  ctx.on('space/changed', (event) => {
    if (event.reason !== 'task-agreement') return
    const agreement = space.snapshot(event.spaceId).taskMeta.find(item => item.pageId === task.page.id)
    if (agreement === undefined) throw new Error('agreement must be readable before its change notification')
    published.push({ spaceId: event.spaceId, revision: agreement.revision, objective: agreement.objective,
      acceptanceCriteria: agreement.acceptanceCriteria })
  })
  const first = await controller.saveTask({ pageId: task.page.id, expectedRevision: 1, objective: 'Compare sources' })
  expect(first).toEqual({ objective: 'Compare sources', revision: 2 })
  expect(published).toEqual([{ spaceId: created.space.id, revision: 2, objective: 'Compare sources', acceptanceCriteria: '' }])
  await expect(controller.saveTask({ pageId: task.page.id, expectedRevision: 1, acceptanceCriteria: 'Stale criteria' }))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(published).toHaveLength(1)
  const second = await controller.saveTask({ pageId: task.page.id, expectedRevision: first.revision,
    acceptanceCriteria: 'Cite each source' })
  expect(second).toEqual({ objective: 'Compare sources', revision: 3 })
  expect(published.at(-1)).toEqual({ spaceId: created.space.id, revision: 3,
    objective: 'Compare sources', acceptanceCriteria: 'Cite each source' })
  expect(published).toHaveLength(2)
})

it('stores a nested task plan and recalculates progress after accepting and dropping items', async () => {
  const { controller, space } = await boot()
  const { space: created } = await controller.createSpace({ title: 'Measurement plan' })
  const createTask = (title: string) => controller.createPage({ spaceId: created.id, title,
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  const task = await createTask('Validate the result')
  const prerequisite = await createTask('Collect the raw measurements')
  const request = {
    taskPageId: task.page.id,
    items: [
      { title: 'Review', weight: 0, countable: false, parentIndex: null, orderKey: '1' },
      { title: 'Compare measurements', weight: 2, countable: true, parentIndex: 0, orderKey: '2' },
      { title: 'Check the optional source', weight: 3, countable: true, parentIndex: 0, orderKey: '3' },
    ],
    dependsOn: [prerequisite.page.id],
  }
  expect(await controller.savePlan(request)).toEqual({ planRevision: 1 })
  const items = () => space.snapshot(created.id).planItems.filter(item => item.taskPageId === task.page.id)
  const [parent, accepted, dropped] = items().toSorted((a, b) => a.orderKey.localeCompare(b.orderKey))
  if (parent === undefined || accepted === undefined || dropped === undefined) throw new Error('The plan items were not stored')
  expect(accepted.parentItemId).toBe(parent.id)
  expect(dropped.parentItemId).toBe(parent.id)
  expect(await controller.acceptPlanItem({ itemId: accepted.id, acceptedBy: 'owner' })).toEqual({ itemId: accepted.id })
  expect(space.snapshot(created.id).planProgress).toMatchObject({ accepted: 2, planned: 5, ratio: 0.4 })
  expect(await controller.dropPlanItem({ itemId: dropped.id })).toEqual({ itemId: dropped.id })
  await expect(controller.acceptPlanItem({ itemId: dropped.id, acceptedBy: 'owner' })).rejects.toThrow('a dropped plan item cannot be accepted')
  await expect(controller.savePlan({ taskPageId: prerequisite.page.id, items: [], dependsOn: [task.page.id] }))
    .rejects.toThrow('dependency cycle')
  expect(items()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: accepted.id, state: 'accepted', acceptedBy: 'owner', acceptedAt: expect.any(String) as string }),
    expect.objectContaining({ id: dropped.id, state: 'dropped', countable: false }),
  ]))
  const saved = space.snapshot(created.id)
  expect(saved.planProgress).toMatchObject({ accepted: 2, planned: 2, ratio: 1 })
  expect(saved.taskMeta.find(item => item.pageId === task.page.id)).toMatchObject({ planRevision: 1 })
})

it('pauses, resumes, and retries a task in the same retained Session', async () => {
  const { ctx, root, controller, space } = await boot({ autoReview: false }, true)
  const adapter = new class extends MockAdapter {
    override listModels() { return Promise.resolve([{ provider: 'fixture', id: 'fixture', name: 'Fixture model' }]) }
  }(['hang', 'hang', 'hang', 'hang', 'hang'])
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
  const { space: created } = await controller.createSpace({ title: 'Execution lifecycle' })
  const member = await space.upsertAgent({ spaceId: created.id, name: 'Analyst', duty: 'Measure', instructions: 'Use the fixed source.',
    modelId: 'fixture/fixture', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await controller.createPage({ spaceId: created.id, title: 'Check measurements', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Measure the reference twice.' })
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 1,
    objective: 'Verify the reading', acceptanceCriteria: 'Include the replacement measurement' })
  const transition = (status: Parameters<typeof controller.transitionTask>[0]['status']) =>
    controller.transitionTask({ pageId: task.page.id, status, actorId: 'owner' })
  await transition('queued')
  await expect(transition('done')).rejects.toThrow('accept the submitted run')
  await expect(transition('review')).rejects.toThrow('submit the current run')
  await expect(transition('cancelled')).rejects.toThrow('cancel the task with an explicit reason')
  await expect(transition('running')).rejects.toThrow('start a task run before changing its execution stage')
  const start = () => controller.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id, actorId: 'owner',
    readablePageIds: [], toolPreset: 'workspace-write', sessionId })
  const first = await start()
  expect(first.run).toMatchObject({ sessionId, phase: 'running', attempt: 1 })

  const halt = async (status: 'paused' | 'waiting' | 'failed', calls: number) => {
    await expect.poll(() => adapter.requests.length).toBe(calls)
    expect((await transition(status)).page.status).toBe(status)
    expect(adapter.requests.at(-1)?.signal?.aborted).toBe(true)
    await agent.whenIdle()
    expect(space.getRun(first.run.id).phase).toBe(status)
  }
  await halt('paused', 1)
  expect((await transition('running')).page.status).toBe('running')
  await halt('waiting', 2)
  expect((await transition('running')).page.status).toBe('running')
  await halt('failed', 3)
  await expect.poll(() => space.getRun(first.run.id)).toMatchObject({ sessionId, endedAt: expect.any(String) as string,
    sessionSeqTo: expect.any(Number) as number,
    failure: { code: 'manual', message: 'The task was marked failed by owner.' } })
  expect(agent.session.deriveMessages().filter(message => message.role === 'user'
    && message.content.some(part => part.type === 'text' && part.text.startsWith('Resume the task from its saved work set'))))
    .toHaveLength(2)

  await transition('rework')
  await transition('queued')
  const second = await start()
  expect(second.run).toMatchObject({ sessionId, attempt: 2 })
  await expect.poll(() => adapter.requests.length).toBe(4)
  const evidence = await controller.createPage({ spaceId: created.id, title: 'Replacement measurement',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'The replacement measurement is 3 ms.' })
  await space.appendOutput(second.run.id, evidence.revision.id)
  expect((await controller.submitRun({ runId: second.run.id })).run).toMatchObject({
    sessionId, phase: 'submitted', outputRevisionIds: [evidence.revision.id],
  })
  expect(adapter.requests.at(-1)?.signal?.aborted).toBe(true)
  await agent.whenIdle()
  const accepted = await controller.acceptRun({ runId: second.run.id, acceptedBy: 'owner', basis: 'Verified the replacement measurement.' })
  expect(accepted.acceptance).toMatchObject({ runId: second.run.id, acceptedBy: 'owner', basis: 'Verified the replacement measurement.' })
  expect(space.getPage(task.page.id)?.status).toBe('done')
  expect(await controller.reopenTask({ pageId: task.page.id, reason: 'Check a later reference.' })).toEqual({ pageId: task.page.id })
  expect(space.getPage(task.page.id)?.status).toBe('queued')
  expect(space.snapshot(created.id).taskMeta.find(meta => meta.pageId === task.page.id)).toMatchObject({
    reopenReason: 'Check a later reference.', acceptedRunId: null,
  })
  const third = await start()
  await expect.poll(() => adapter.requests.length).toBe(5)
  expect(await controller.cancelTask({ pageId: task.page.id, actorId: 'owner', reason: 'Use the accepted measurement.' }))
    .toEqual({ pageId: task.page.id })
  expect(adapter.requests.at(-1)?.signal?.aborted).toBe(true)
  await agent.whenIdle()
  await expect.poll(() => space.getRun(third.run.id)).toMatchObject({
    attempt: 3, sessionId, phase: 'cancelled', endedAt: expect.any(String) as string, sessionSeqTo: expect.any(Number) as number,
  })
  expect(space.getPage(task.page.id)?.status).toBe('cancelled')
  expect(adapter.requests.map(request => request.sessionId)).toEqual([sessionId, sessionId, sessionId, sessionId, sessionId])
})

async function runScriptedTaskTools(
  ctx: Context, root: string, adapter: MockAdapter, taskPageId: string, ownerPrincipalId: string,
  readablePageIds: readonly string[] = [], actorId = 'owner',
) {
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter))
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } } })
  await ctx.plugin(AgentLoop, { agents: [] })
  const sessions = createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const { sessionId } = await sessions.create({})
  const spaceId = ctx.spaceRegistry.getPage(taskPageId)?.spaceId
  // A member runs a task in a conversation they started.
  if (actorId !== 'owner' && spaceId !== undefined) await ctx.spaceRoot.noteSessionStarter(spaceId, sessionId, actorId)
  const { run } = await ctx.spaceController.startRun({ taskPageId, ownerPrincipalId, actorId,
    readablePageIds, toolPreset: 'workspace-write', sessionId })
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error('The task Session was not published')
  await expect.poll(() => agent.status, { timeout: 3_000 }).toBe('idle')
  await agent.whenIdle()
  await ctx.sessionPersistence.flush()
  await using stored = await ctx.sessionPersistence.open(sessionId, 'read')
  const { events } = await stored.read()
  const results = events.filter(event => event.type === 'tool/result').map(event => event.data.message)
  return { sessionId, run, results }
}

it('reads a pinned task input and writes only delegated outputs during the active attempt', async () => {
  const { ctx, root, controller, space } = await boot({ autoReview: false }, true)
  const { space: created } = await controller.createSpace({ title: 'Delegated measurements' })
  const editor = await space.inviteMember(created.id, 'owner', 'Task editor', 'member', 'editor-fixture-password')
  const member = await space.upsertAgent({ spaceId: created.id, name: 'Analyst', duty: 'Measure', instructions: 'Use the fixed source.',
    modelId: 'fixture/fixture', toolPreset: 'workspace-write', readableScope: 'selected', writableScope: 'selected',
    mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const page = (title: string, text: string, kind: 'content' | 'task' = 'content') =>
    controller.createPage({ spaceId: created.id, title, kind, bodyKind: 'prose', mediaType: 'text/plain', text })
  const input = await page('Read-only source', 'Original measurement')
  const unrelated = await page('Undelegated page', 'Other measurements')
  const output = await page('Output destination', 'Draft output')
  const task = await page('Check measurements', 'Measure the fixed source.', 'task')
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 1, outputPageId: output.page.id,
    objective: 'Verify the reading', acceptanceCriteria: 'Store the checked measurement' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: 'owner' })
  for (const pageId of [output.page.id, task.page.id]) {
    const grant = { pageId, actorId: 'owner', granteePrincipalId: editor.principalId, actions: ['read', 'write'] as const,
      expiresAt: null, previewId: null }
    const previewId = await space.share(grant)
    if (previewId !== null) await space.share({ ...grant, previewId })
  }

  using database = new DatabaseSync(join(root, 'space.sqlite'), { readOnly: true })
  const writeAudits = database.prepare(`SELECT key, json_extract(value, '$.action') AS action,
    json_extract(value, '$.pageId') AS pageId, json_extract(value, '$.detail') AS detail, json_extract(value, '$.actorId') AS actorId
    FROM u_space_audits WHERE json_extract(value, '$.spaceId') = ?
      AND json_extract(value, '$.action') IN ('write-page', 'create-page') ORDER BY action, detail`)
  const initialAuditKeys = new Set(writeAudits.all(created.id).map(row => row.key))

  const write = (pageId: string, revisionId: string, text: string) => ({ page_id: pageId, expected_head_id: revisionId, text })
  const adapter = new class extends MockAdapter {
    override listModels() { return Promise.resolve([{ provider: 'fixture', id: 'fixture', name: 'Fixture model' }]) }
    override async * stream(options: GenerateOptions) {
      if (this.requests.length === 0) {
        await controller.saveText({ pageId: input.page.id, expectedHeadId: input.revision.id,
          text: 'New measurement outside this attempt', actorId: 'owner' })
      }
      if (this.requests.length === 6) {
        expect(await space.revoke(output.page.id, editor.principalId)).toBe(true)
      }
      yield* super.stream(options)
    }
  }([
    toolCallResponse('read-pinned', 'space_read', { page_id: input.page.id }),
    toolCallResponse('read-outside', 'space_read', { page_id: unrelated.page.id }),
    toolCallResponse('write-input', 'space_write', write(input.page.id, input.revision.id, 'Do not change the source')),
    toolCallResponse('write-output', 'space_write', write(output.page.id, output.revision.id, 'Checked measurement')),
    toolCallResponse('blank-title', 'space_create', { parent_page_id: output.page.id, title: ' ', text: 'Discard this' }),
    toolCallResponse('create-output', 'space_create', { parent_page_id: output.page.id, title: 'Supporting detail', text: 'Checked twice' }),
    toolCallResponse('create-after-revocation', 'space_create', {
      parent_page_id: output.page.id, title: 'Detail after revocation', text: 'Do not create this',
    }),
    toolCallResponse('wait-attempt', 'space_run_status', { phase: 'waiting', message: 'Wait for a follow-up measurement.' }),
    toolCallResponse('write-while-waiting', 'space_write', write(output.page.id, output.revision.id, 'Do not overwrite')),
    textResponse('The result and supporting detail are recorded.'),
  ])
  const { sessionId, run, results } = await runScriptedTaskTools(ctx, root, adapter, task.page.id, member.id,
    [input.page.id], editor.principalId)

  expect(results.map(result => [result.source.callId, result.isError === true])).toEqual([
    ['read-pinned', false], ['read-outside', true], ['write-input', true], ['write-output', false],
    ['blank-title', true], ['create-output', false], ['create-after-revocation', true],
    ['wait-attempt', false], ['write-while-waiting', true],
  ])
  const resultText = (callId: string) => results.find(result => result.source.callId === callId)?.content
  expect(resultText('read-pinned')).toEqual([{ type: 'text', text: JSON.stringify({
    pageId: input.page.id, revisionId: input.revision.id,
    body: { kind: 'text', text: 'Original measurement', mediaType: 'text/plain' },
  }) }])
  expect(resultText('read-outside')).toContainEqual({ type: 'text', text: expect.stringContaining('outside the current authorized execution scope') as string })
  expect(resultText('write-input')).toContainEqual({ type: 'text', text: expect.stringContaining('outside the current authorized execution scope') as string })
  expect(resultText('blank-title')).toContainEqual({ type: 'text', text: expect.stringContaining('an output page needs a title') as string })
  expect(resultText('create-after-revocation')).toContainEqual({
    type: 'text', text: expect.stringContaining('outside the current authorized execution scope') as string,
  })
  expect(resultText('write-while-waiting')).toContainEqual({ type: 'text', text: expect.stringContaining('no longer accepts model operations') as string })
  expect(space.getTaskEvidenceReads(run.id, 'owner')).toMatchObject([{
    reference: { target: { sourceKind: 'space', scopeId: created.id, objectId: input.page.id },
      selection: { mode: 'pinned', versionId: input.revision.id } },
    sessionId, toolCallId: 'read-pinned',
  }])
  expect(await controller.readBody({ pageId: input.page.id }))
    .toMatchObject({ kind: 'text', text: 'New measurement outside this attempt' })
  expect(await controller.readBody({ pageId: unrelated.page.id }))
    .toMatchObject({ kind: 'text', text: 'Other measurements' })
  const updated = space.resolveReadableRevision(output.page.id, 'owner')
  expect(updated).toMatchObject({ text: 'Checked measurement', authorPrincipalId: editor.principalId })
  if (updated === undefined) throw new Error('The delegated output revision was not saved')
  const children = space.listPages(created.id).filter(item => item.parentId === output.page.id)
  expect(children).toMatchObject([{ title: 'Supporting detail' }])
  const [child] = children
  if (child === undefined) throw new Error('The delegated output child was not created')
  expect(space.resolveReadableRevision(child.id, 'owner')).toMatchObject({ text: 'Checked twice' })
  expect(space.getRun(run.id)).toMatchObject({ sessionId, phase: 'waiting',
    outputRevisionIds: [updated.id, child.headRevisionId], artifacts: [] })

  const persisted = writeAudits.all(created.id).filter(row => !initialAuditKeys.has(row.key))
  expect(persisted).toMatchObject([
    { action: 'create-page', actorId: member.id, pageId: child.id, detail: 'Supporting detail' },
    { action: 'create-page', actorId: editor.principalId, pageId: child.id, detail: 'succeeded: page created' },
    { action: 'write-page', actorId: member.id, pageId: output.page.id, detail: `Saved revision ${updated.id}` },
  ])
  const activity = space.teamActivity({ spaceId: created.id, actorId: 'owner', memberId: member.id, limit: 20, cursor: null })
    .items.filter(item => item.action === 'write-page' || item.action === 'create-page')
  expect(activity).toHaveLength(2)
  expect(activity).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'create-page', actorId: member.id, target: expect.objectContaining({ pageId: child.id }) as object }),
    expect.objectContaining({ action: 'write-page', actorId: member.id, target: expect.objectContaining({ pageId: output.page.id }) as object }),
  ]))
  expect(adapter.requests).toHaveLength(10)
  expect(adapter.requests.every(request => request.sessionId === sessionId)).toBe(true)
})

it('delivers a task tool message only to the selected human collaborator', async () => {
  const { ctx, root, controller, space } = await boot({ autoReview: false }, true)
  const { space: created } = await controller.createSpace({ title: 'Measurement review' })
  const reviewer = await space.inviteMember(created.id, 'owner', 'Reviewer', 'admin', 'reviewer-fixture-password')
  const other = await space.inviteMember(created.id, 'owner', 'Another reviewer', 'admin', 'other-fixture-password')
  const member = await space.upsertAgent({ spaceId: created.id, name: 'Analyst', duty: 'Measure', instructions: 'Report progress.',
    modelId: 'fixture/fixture', toolPreset: 'workspace-write', collaboratorIds: [reviewer.principalId],
    mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await controller.createPage({ spaceId: created.id, title: 'Check measurements', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Report the latest measurement.' })
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 1, objective: 'Request a human check' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: 'owner' })

  const message = 'The measurement is ready to check.'
  const adapter = new class extends MockAdapter {
    override listModels() { return Promise.resolve([{ provider: 'fixture', id: 'fixture', name: 'Fixture model' }]) }
  }([
    toolCallResponse('list-peers', 'space_collaborators', {}),
    toolCallResponse('outside-peer', 'space_collaborate', { member_id: other.principalId, message }),
    toolCallResponse('blank-message', 'space_collaborate', { member_id: reviewer.principalId, message: ' ' }),
    toolCallResponse('notify-peer', 'space_collaborate', { member_id: reviewer.principalId, message }),
    toolCallResponse('delegate-disabled', 'space_delegate', { member_id: reviewer.principalId, instruction: 'Start a new task.' }),
    textResponse('I asked the selected reviewer for feedback.'),
  ])
  const { results } = await runScriptedTaskTools(ctx, root, adapter, task.page.id, member.id)
  expect(results.map(result => [result.source.callId, result.isError === true])).toEqual([
    ['list-peers', false], ['outside-peer', true], ['blank-message', true], ['notify-peer', false], ['delegate-disabled', true],
  ])
  const resultText = (callId: string) => results.find(result => result.source.callId === callId)?.content
  const roster = resultText('list-peers')?.[0]
  if (roster?.type !== 'text') throw new Error('The collaborator list was not returned as text')
  expect(JSON.parse(roster.text)).toMatchObject([{ id: reviewer.principalId, kind: 'human', name: 'Reviewer' }])
  expect(resultText('outside-peer')).toContainEqual({ type: 'text', text: expect.stringContaining('select an active collaborator') as string })
  expect(resultText('blank-message')).toContainEqual({ type: 'text', text: expect.stringContaining('a collaborator message needs text') as string })
  expect(resultText('notify-peer')).toEqual([{ type: 'text', text: JSON.stringify({ delivered: true, sessionId: null }) }])
  expect(resultText('delegate-disabled')).toContainEqual({ type: 'text', text: expect.stringContaining('does not allow agent-started tasks') as string })
  expect(space.snapshot(created.id, reviewer.principalId).notices).toMatchObject([
    { kind: 'mention', pageId: task.page.id, recipientPrincipalId: reviewer.principalId, summary: message },
  ])
  expect(space.snapshot(created.id, other.principalId).notices).toEqual([])
  expect(space.listPages(created.id).filter(page => page.kind === 'task').map(page => page.id)).toEqual([task.page.id])
})

it('refuses a task start without an executable session before creating a run', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Tasks' })
  const task = await controller.createPage({ spaceId: created.space.id, title: 'Write a report', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  await controller.saveTask({ pageId: task.page.id, expectedRevision: 1, objective: 'Write a report', acceptanceCriteria: 'Contains the measurements' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: 'owner' })
  await expect(controller.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner', readablePageIds: [], toolPreset: 'workspace-write' })).rejects.toThrow(/requires the session and permission services/)
  expect(space.snapshot(created.space.id).runs).toHaveLength(0)
  expect(space.getPage(task.page.id)?.status).toBe('queued')
})

it('closes failed and returned attempts before allowing another run on the same task', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Attempt lifecycle' })
  const task = await controller.createPage({ spaceId: created.space.id, title: 'Review measurements',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: 'Measure again when the check fails.' })
  const transition = (status: Parameters<typeof controller.transitionTask>[0]['status']) =>
    controller.transitionTask({ pageId: task.page.id, status, actorId: 'owner' })
  await transition('queued')
  const first = await space.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner',
    readablePageIds: [task.page.id], toolPreset: 'configured' })
  await transition('failed')
  expect(space.getRun(first.run.id)).toMatchObject({ phase: 'failed', failure: { code: 'manual' } })
  expect(space.getRun(first.run.id).endedAt).not.toBeNull()
  expect(space.getPage(task.page.id)?.status).toBe('failed')
  await expect(controller.submitRun({ runId: first.run.id })).rejects.toMatchObject({ code: 'illegal-transition' })
  await transition('rework')
  await transition('queued')
  const second = await space.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner',
    readablePageIds: [task.page.id], toolPreset: 'configured' })
  await space.appendOutput(second.run.id, task.revision.id)
  await controller.submitRun({ runId: second.run.id })
  await transition('rework')
  expect(space.getRun(second.run.id)).toMatchObject({ phase: 'submitted', outputRevisionIds: [task.revision.id] })
  expect(space.getRun(second.run.id).endedAt).not.toBeNull()
  expect(space.getPage(task.page.id)?.status).toBe('rework')
  await expect(controller.acceptRun({ runId: second.run.id, acceptedBy: 'owner', basis: 'Obsolete review' }))
    .rejects.toMatchObject({ code: 'illegal-transition' })
  await transition('queued')
  const third = await space.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner',
    readablePageIds: [task.page.id], toolPreset: 'configured' })
  expect(third.run.attempt).toBe(3)
  await space.setRunPhase(third.run.id, 'paused', null, null)
  await expect(controller.submitRun({ runId: third.run.id })).rejects.toMatchObject({ code: 'illegal-transition' })
  expect(space.getRun(third.run.id).phase).toBe('paused')
  expect(space.getPage(task.page.id)?.status).toBe('paused')
  await space.setRunPhase(third.run.id, 'running', null, null)
  await expect(transition('rework')).rejects.toThrow('transition')
  expect(space.getRun(third.run.id)).toMatchObject({ phase: 'running', endedAt: null })
  await controller.cancelTask({ pageId: task.page.id, actorId: 'owner', reason: 'Stop the attempt' })
  expect(space.getRun(third.run.id).phase).toBe('cancelled')
  expect(space.getRun(third.run.id).endedAt).not.toBeNull()
  expect(space.getPage(task.page.id)?.status).toBe('cancelled')
})

it('updates a named database view without creating another view', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Data' })
  const page = await controller.createPage({ spaceId: created.space.id, title: 'Measurements', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
  const database = await controller.defineDatabase({ actorId: 'owner', pageId: page.page.id, properties: [{ name: 'Result', type: 'text' }] })
  await controller.saveView({ actorId: 'owner', spaceId: created.space.id, databasePageId: page.page.id, viewId: database.view.id, name: 'Results', kind: 'board', filterPropertyId: null, filterEquals: null, sortPropertyId: null })
  await expect(controller.saveView({ actorId: 'uninvited', spaceId: created.space.id, databasePageId: page.page.id, viewId: database.view.id, name: 'Unauthorized', kind: 'table', filterPropertyId: null, filterEquals: null, sortPropertyId: null })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(space.snapshot(created.space.id).views).toHaveLength(1)
  expect(space.snapshot(created.space.id).views[0]).toMatchObject({ id: database.view.id, name: 'Results', kind: 'board' })
})

it('creates a member property over the controller and refuses invalid member text', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'People' })
  const page = await controller.createPage({ spaceId: created.space.id, title: 'Tasks', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
  await controller.defineDatabase({ actorId: 'owner', pageId: page.page.id, properties: [{ name: 'Task', type: 'text' }] })
  const added = await controller.addProperty({ actorId: 'owner', pageId: page.page.id, expectedRevision: 0, name: 'Owner', type: 'member' })
  expect(added.count).toBe(2)
  const row = await controller.createPage({ spaceId: created.space.id, title: 'Row', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  const saved = await controller.savePropertyDefinition({ pageId: row.page.id, scope: 'page', actorId: 'owner', expectedRevision: 0,
    name: 'Reviewers', type: 'member', multiple: true })
  if (saved.propertyId === null) throw new Error('definition was not stored')
  const members = JSON.stringify([{ kind: 'human', principal: 'owner' }, { kind: 'agent', resident: 'resident-1' }])
  await expect(controller.setProperty({ pageId: row.page.id, propertyId: saved.propertyId, text: 'oops', actorId: 'owner', expectedText: null }))
    .rejects.toMatchObject({ code: 'property/invalid-value' })
  await controller.setProperty({ pageId: row.page.id, propertyId: saved.propertyId, text: members, actorId: 'owner', expectedText: null })
  const snapshot = space.snapshot(created.space.id)
  expect(snapshot.propertyValues.find(value => value.propertyId === saved.propertyId)?.text).toBe(members)
  expect(snapshot.pageMeta.find(meta => meta.pageId === row.page.id)?.properties).toContainEqual(
    expect.objectContaining({ id: saved.propertyId, type: 'member', multiple: true }))
  expect(page.page.id).not.toBe(row.page.id)
})

it('stores a typed view configuration through saveView and refuses a kind without a registered validator', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Data' })
  const page = await controller.createPage({ spaceId: created.space.id, title: 'Plan', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
  const database = await controller.defineDatabase({ actorId: 'owner', pageId: page.page.id, properties: [{ name: 'Stage', type: 'text' }] })
  const stage = space.snapshot(created.space.id).databases[0]!.properties[0]!.id
  const flat = { filterPropertyId: null, filterEquals: null, sortPropertyId: null }
  const fields = { actorId: 'owner', spaceId: created.space.id, databasePageId: page.page.id, ...flat }
  const saved = await controller.saveView({ ...fields, name: 'Columns', kind: 'board',
    config: { columnBy: stage, wipLimits: { Doing: 3 }, filter: [] } })
  expect(saved.view).toMatchObject({ kind: 'board', config: { columnBy: stage, wipLimits: { Doing: 3 }, filter: [] } })
  expect(space.snapshot(created.space.id).views.find(view => view.id === saved.view.id)?.config).toEqual(saved.view.config)
  await expect(controller.saveView({ ...fields, name: 'Columns', viewId: saved.view.id, kind: 'board',
    config: { columnBy: 'missing', wipLimits: {}, filter: [] } })).rejects.toMatchObject({ code: 'view/invalid-config' })
  await expect(controller.saveView({ ...fields, name: 'Map', kind: 'mind-map' })).rejects.toMatchObject({ code: 'view/unknown-kind' })
  expect(database.view.kind).toBe('table')
  expect(space.snapshot(created.space.id).views).toHaveLength(2)
})


it('refuses form rule bindings on generic saveView while preserving ordinary view fields', async () => {
  const { controller, space } = await boot()
  const { space: created } = await controller.createSpace({ title: 'Forms' })
  const { page } = await controller.createPage({
    spaceId: created.id, title: 'Responses', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain',
  })
  await controller.defineDatabase({ actorId: 'owner', pageId: page.id, properties: [{ name: 'Note', type: 'text' }] })
  const base = {
    spaceId: created.id, databasePageId: page.id, kind: 'form', name: 'Response',
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
  }
  const config = { fields: [], submitter: 'members', onSubmit: ['other'] }
  const stored = await space.saveView({ ...base, config }, undefined, 'owner')
  const edit = { ...base, viewId: stored.id, name: 'Renamed', actorId: 'owner' }
  await expect(controller.saveView({ ...edit, config })).rejects.toMatchObject({ code: 'space/forbidden' })
  await expect(controller.saveView({ ...edit, config: null })).resolves.toMatchObject({ view: { name: 'Renamed', config } })
  await expect(controller.saveView({ ...base, actorId: 'owner' })).resolves.toMatchObject({ view: { config: null } })
})

it('binds edit, move, and restore confirmation to the displayed head and payload', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Confirmed changes' })
  await space.updateSettings(created.space.id, created.space.settings.revision, {
    confirm: { ...created.space.settings.confirm, edit: 'confirm', move: 'confirm', restore: 'confirm' },
  })
  const page = await controller.createPage({ spaceId: created.space.id, title: 'Draft', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'original' })
  const request = { pageId: page.page.id, actorId: 'owner', expectedHeadId: page.revision.id, text: 'reviewed' }
  const preview = await controller.saveText(request)
  expect(preview.revision).toBeNull()
  expect(await controller.readBody({ pageId: page.page.id })).toMatchObject({ text: 'original' })
  await expect(controller.saveText({ ...request, text: 'unreviewed', previewId: preview.previewId })).rejects.toMatchObject({ code: 'confirm/required' })
  const saved = await controller.saveText({ ...request, previewId: preview.previewId })
  if (saved.revision === null) throw new Error('the reviewed edit did not commit')
  expect(saved.revision.text).toBe('reviewed')
  const parent = await controller.createPage({ spaceId: created.space.id, title: 'Folder', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
  const move = { pageId: page.page.id, actorId: 'owner', expectedHeadId: saved.revision.id, parentId: parent.page.id }
  const moving = await controller.updatePage(move)
  expect(moving.page).toBeNull()
  expect(space.getPage(page.page.id)?.parentId).toBeNull()
  const moved = await controller.updatePage({ ...move, previewId: moving.previewId })
  expect(moved.page?.parentId).toBe(parent.page.id)
  const restore = { pageId: page.page.id, actorId: 'owner', expectedHeadId: saved.revision.id, revisionId: page.revision.id }
  const restoring = await controller.restore(restore)
  expect(restoring.revision).toBeNull()
  expect(await controller.readBody({ pageId: page.page.id })).toMatchObject({ text: 'reviewed' })
  const restored = await controller.restore({ ...restore, previewId: restoring.previewId })
  expect(restored.revision?.text).toBe('original')
  if (restored.revision === null) throw new Error('the reviewed restore did not commit')
  const conversion = { pageId: page.page.id, expectedHeadId: restored.revision.id, mediaType: 'text/markdown', actorId: 'owner' }
  const converting = await controller.convertPage(conversion)
  expect(converting.revisionId).toBeNull()
  expect(space.getPage(page.page.id)?.headRevisionId).toBe(restored.revision.id)
  const converted = await controller.convertPage({ ...conversion, previewId: converting.previewId })
  expect(converted.previewId).toBeNull()
  expect(space.listRevisions(page.page.id).find(item => item.id === converted.revisionId)?.mediaType).toBe('text/markdown')
})

it('rechecks a revoked authorizer before consuming an edit preview', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Revoked authorization' })
  await space.setMember(created.space.id, 'editor', 'admin')
  await space.updateSettings(created.space.id, created.space.settings.revision, { confirm: { ...created.space.settings.confirm, edit: 'confirm' } })
  const page = await controller.createPage({ spaceId: created.space.id, title: 'Page', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'unchanged' })
  const request = { pageId: page.page.id, actorId: 'editor', expectedHeadId: page.revision.id, text: 'denied' }
  const preview = await controller.saveText(request)
  expect(preview.revision).toBeNull()
  await space.removeMember(created.space.id, 'owner', 'editor')
  await expect(controller.saveText({ ...request, previewId: preview.previewId })).rejects.toThrow()
  expect(await controller.readBody({ pageId: page.page.id })).toMatchObject({ text: 'unchanged' })
})

it('keeps agent settings and edited page instructions on one revision stream', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Agent instructions' })
  const settings = { actorId: 'owner', spaceId: created.space.id, name: 'Analyst', duty: 'Analyze measurements',
    instructions: 'Read the supplied measurements.', modelId: 'orsus-official/deepseek-flash',
    toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' as const } }
  const first = (await controller.upsertAgent(settings)).agent
  const original = space.getPage(first.pageId)!.headRevisionId
  const changed = await controller.editBlocks({ pageId: first.pageId, expectedHeadId: original, authorId: 'owner',
    blocks: [{ id: 'instructions', type: 'paragraph', text: 'Check every measurement before reporting.' }] })
  expect(changed.previewId).toBeNull()
  expect(space.getAgent(first.id)).toMatchObject({ instructions: 'Check every measurement before reporting.', instructionsRevision: 2 })
  const saved = (await controller.upsertAgent({ ...settings, agentId: first.id,
    instructions: 'Check every measurement before reporting.', duty: 'Check and report measurements' })).agent
  expect(saved.instructionsRevision).toBe(2)
  expect(space.listRevisions(first.pageId)).toHaveLength(2)
  const third = (await controller.upsertAgent({ ...settings, agentId: first.id, instructions: 'Preserve all original units.' })).agent
  expect(third.instructionsRevision).toBe(3)
  expect(await controller.readBody({ pageId: first.pageId })).toMatchObject({ text: 'Preserve all original units.' })
  await expect(controller.saveText({ pageId: first.pageId, expectedHeadId: original, actorId: 'owner', text: 'stale' }))
    .rejects.toMatchObject({ name: 'SpaceRevisionConflictError' })
  expect(space.getAgent(first.id)?.instructions).toBe('Preserve all original units.')
  await controller.restore({ pageId: first.pageId, expectedHeadId: space.getPage(first.pageId)!.headRevisionId,
    revisionId: original, actorId: 'owner' })
  expect(space.getAgent(first.id)).toMatchObject({ instructions: settings.instructions, instructionsRevision: 4 })
})

it('compares the displayed title even when a concurrent rename leaves the body head unchanged', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Names' })
  const { page, revision } = await controller.createPage({ spaceId: created.space.id, title: 'Original', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const request = { pageId: page.id, actorId: 'owner', expectedHeadId: revision.id, expectedTitle: 'Original' }
  const results = await Promise.allSettled([
    controller.updatePage({ ...request, title: 'First' }), controller.updatePage({ ...request, title: 'Second' }),
  ])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
  expect(space.getPage(page.id)).toMatchObject({ title: 'First', headRevisionId: revision.id })
})

it('keeps agent page titles, member names, and principals consistent across competing rename paths', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Names' })
  const settings = { actorId: 'owner', spaceId: created.space.id, name: 'Analyst', duty: 'Analyze', instructions: '', modelId: 'provider/model',
    toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' as const } }
  const agent = (await controller.upsertAgent(settings)).agent
  const head = space.getPage(agent.pageId)!.headRevisionId
  await controller.updatePage({ pageId: agent.pageId, actorId: 'owner', expectedHeadId: head,
    expectedTitle: 'Analyst', title: 'Reviewer' })
  expect(space.getAgent(agent.id)?.name).toBe('Reviewer')
  expect(space.snapshot(created.space.id).principals.find(principal => principal.id === agent.id)?.displayName).toBe('Reviewer')
  await expect(controller.upsertAgent({ ...settings, agentId: agent.id })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  await controller.upsertAgent({ ...settings, agentId: agent.id, expectedName: 'Reviewer', name: 'Researcher' })
  expect(space.getPage(agent.pageId)).toMatchObject({ title: 'Researcher', headRevisionId: head })
  const results = await Promise.allSettled([
    controller.updatePage({ pageId: agent.pageId, actorId: 'owner', expectedHeadId: head, expectedTitle: 'Researcher', title: 'Editor' }),
    controller.upsertAgent({ ...settings, agentId: agent.id, expectedName: 'Researcher', name: 'Writer' }),
  ])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
  const snapshot = space.snapshot(created.space.id)
  const name = snapshot.pages.find(page => page.id === agent.pageId)!.title
  expect(snapshot.agents.find(member => member.id === agent.id)?.name).toBe(name)
  expect(snapshot.principals.find(principal => principal.id === agent.id)?.displayName).toBe(name)
})


it('keeps conversation grants separate from templates, mentions, and task sessions', async () => {
  const { space, controller } = await boot()
  const created = await space.createSpace('Scoped conversations')
  const member = await space.upsertAgent({ spaceId: created.id, name: 'Collaborator', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'danger-full-access', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const fields = { spaceId: created.id, aiMemberId: member.id, authorizedBy: 'owner', runId: null,
    readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false,
    followReferences: false, toolPreset: 'danger-full-access', maxTokens: null, instruction: null }
  const template = await space.bindWorkSet(fields)
  const conversation = await space.bindWorkSet({ ...fields, sessionId: 'private-conversation', purpose: 'conversation' })
  const mention = await space.bindWorkSet({ ...fields, sessionId: 'comment-session', purpose: 'mention' })
  expect(new Set([template.id, conversation.id, mention.id]).size).toBe(3)
  expect(space.latestWorkSet(member.id, 'owner')?.id).toBe(template.id)
  expect(space.getSessionWorkSet('private-conversation')?.id).toBe(conversation.id)
  expect(space.getAgentConversation(member.id, 'owner')).toBe('private-conversation')
  expect(space.getAgentConversation(member.id, 'guest')).toBeNull()
  expect(space.getSessionWorkSet('legacy-session')).toBeUndefined()
  await space.stampAssignment('private-conversation', member.id, 0)
  const guest = await space.inviteMember(created.id, 'owner', 'Guest collaborator', 'guest', 'conversation-test-password')
  const grant = { pageId: member.pageId, granteePrincipalId: guest.principalId, actions: ['read', 'comment'] as const,
    expiresAt: null, actorId: 'owner' }
  const previewId = await space.share({ ...grant, previewId: null })
  await space.share({ ...grant, previewId })
  const privateGuest = await space.bindWorkSet({ ...fields, authorizedBy: guest.principalId,
    sessionId: 'guest-conversation', purpose: 'conversation' })
  await space.stampAssignment('guest-conversation', member.id, 0)
  expect((await controller.bindings({ actorId: 'owner' })).bindings.map(item => item.sessionId))
    .toEqual(['private-conversation', 'comment-session'])
  expect((await controller.bindings({ actorId: guest.principalId })).bindings).toEqual([{
    sessionId: 'guest-conversation', agentId: member.id, pageId: member.pageId, purpose: 'conversation',
    spaceId: created.id, name: member.name, avatar: member.avatar,
    identityHistory: [{ seqFrom: 0, agent: { id: member.id, name: member.name, avatar: member.avatar } }],
    location: { spaceTitle: created.title, project: null, pages: [], incomplete: false },
  }])
  const privateMember = await space.upsertAgent({ spaceId: created.id, name: 'Private historical agent', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'emoji', value: '🔒' } })
  await space.stampAssignment('guest-conversation', privateMember.id, 10)
  await space.stampAssignment('guest-conversation', member.id, 20)
  const history = (await controller.bindings({ actorId: guest.principalId })).bindings[0]!.identityHistory
  expect(history).toEqual([
    { seqFrom: 0, agent: { id: member.id, name: member.name, avatar: member.avatar } },
    { seqFrom: 10, agent: null },
    { seqFrom: 20, agent: { id: member.id, name: member.name, avatar: member.avatar } },
  ])
  expect(JSON.stringify(history)).not.toContain(privateMember.name)
  expect(JSON.stringify(history)).not.toContain(privateMember.id)
  expect((await controller.bindings({ actorId: 'unshared-person' })).bindings).toEqual([])
  const guestSnapshot = space.snapshot(created.id, guest.principalId)
  expect(guestSnapshot.workSets.map(item => item.id)).toEqual([privateGuest.id])
  expect(guestSnapshot.agents[0]?.sessionId).toBe('guest-conversation')
  expect(guestSnapshot.assignments.map(item => ({ sessionId: item.sessionId, seqFrom: item.seqFrom }))).toEqual([
    { sessionId: 'guest-conversation', seqFrom: 0 }, { sessionId: 'guest-conversation', seqFrom: 20 },
  ])
  expect(space.snapshot(created.id).assignments.map(item => item.sessionId)).toEqual(['private-conversation'])

  const task = await space.createPage({ spaceId: created.id, title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  await space.transitionTask(task.page.id, 'queued', 'owner')
  const run = await space.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id,
    readablePageIds: [], toolPreset: 'danger-full-access', hold: true })
  await expect(space.attachRunSession(run.run.id, 'guest-conversation')).rejects.toThrow('another person')
  await space.attachRunSession(run.run.id, 'private-conversation')
  await space.attachAgentSession(member.id, 'private-conversation')
  expect(space.taskSessions(member.id, 'owner')).toContainEqual({ sessionId: 'private-conversation', activeRunId: run.run.id })
  const taskGrant = { ...grant, pageId: task.page.id, actions: ['read'] as const }
  const taskPreview = await space.share({ ...taskGrant, previewId: null })
  await space.share({ ...taskGrant, previewId: taskPreview })
  const shared = space.snapshot(created.id, guest.principalId)
  expect(shared.runs.find(item => item.id === run.run.id)?.sessionId).toBeNull()
  expect(shared.pages.find(item => item.id === task.page.id)?.sessionId).toBeNull()
  expect((await controller.bindings({ actorId: guest.principalId })).bindings.map(item => item.sessionId)).toEqual(['guest-conversation'])
})

it('creates an assigned task and its initial agreement through one repeatable page request', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Task agreements' })
  const agent = await controller.upsertAgent({ actorId: 'owner', spaceId: created.space.id, name: 'Analyst', duty: 'Compare results',
    instructions: 'Read the supplied pages.', modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true,
    avatar: { kind: 'monogram' } })
  const request = { spaceId: created.space.id, actorId: 'owner', kind: 'task' as const, bodyKind: 'prose' as const,
    title: 'Compare results', mediaType: 'text/plain', text: 'Compare results', assigneeAgentId: agent.agent.id,
    taskAgreement: { requestId: 'assigned-task', objective: 'Compare results', acceptanceCriteria: 'Cite all inputs' } }
  const first = await controller.createPage(request)
  const retry = await controller.createPage(request)
  expect(retry.page.id).toBe(first.page.id)
  expect(first.page.assigneeAgentId).toBe(agent.agent.id)
  expect(space.snapshot(created.space.id).taskMeta).toEqual([expect.objectContaining({
    pageId: first.page.id, revision: 1, objective: 'Compare results', acceptanceCriteria: 'Cite all inputs',
  })])
  const { taskAgreement: _, ...incomplete } = request
  await expect(controller.createPage(incomplete)).rejects.toThrow('requires an initial agreement')
  expect(space.snapshot(created.space.id).pages.filter(page => page.kind === 'task')).toHaveLength(1)
})

it('publishes a task with its human assignee, due time, and priority and preserves its retry identity', async () => {
  const { controller, space } = await boot()
  const { space: created } = await controller.createSpace({ title: 'Human task agreements' })
  const human = await space.inviteMember(created.id, null, 'Reviewer', 'member', 'secret')
  const guest = await space.inviteMember(created.id, null, 'Guest', 'guest', 'secret')
  const request = { spaceId: created.id, actorId: 'owner', kind: 'task' as const, bodyKind: 'prose' as const,
    title: 'Compare results', mediaType: 'text/plain', text: 'Cite both measurements',
    taskAgreement: { requestId: 'human-task', ownerPersonId: human.principalId, objective: 'Cite both measurements',
      acceptanceCriteria: '', dueAt: '2026-11-25T00:00:00.000Z', priority: 3 } }
  const { page } = await controller.createPage(request)
  expect(page.dueAt).toBe(request.taskAgreement.dueAt)
  expect(page.status).toBe('queued')
  const snapshot = space.snapshot(created.id, human.principalId)
  expect(snapshot.pages.find(item => item.id === page.id)?.title).toBe('Compare results')
  expect(snapshot.taskMeta.find(item => item.pageId === page.id)).toMatchObject({
    objective: 'Cite both measurements', ownerPrincipalId: human.principalId, priority: 3, revision: 1,
  })
  await expect(controller.createPage(request)).resolves.toMatchObject({ page: { id: page.id } })
  await expect(controller.createPage({ ...request, taskAgreement: { ...request.taskAgreement, priority: 4 } }))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  await expect(controller.createPage({ ...request, taskAgreement: { ...request.taskAgreement,
    requestId: 'guest-task', ownerPersonId: guest.principalId } })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(controller.createPage({ ...request, taskAgreement: { ...request.taskAgreement,
    requestId: 'unparseable-due', dueAt: 'next Wednesday' } })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(space.snapshot(created.id, 'owner').pages.filter(item => item.kind === 'task')).toHaveLength(1)
})

it('retains work-in-progress limits in Space settings and rejects stale changes', async () => {
  const { controller } = await boot()
  const { space } = await controller.createSpace({ title: 'Work board limits' })
  const original = space.settings.revision
  const boardWipLimits = { todo: null, active: 2, review: 1, done: null }
  const result = await controller.updateSettings({ spaceId: space.id, expectedRevision: original, boardWipLimits })
  await expect(controller.snapshot({ spaceId: space.id })).resolves.toMatchObject({
    space: { settings: { revision: result.revision, boardWipLimits } },
  })
  await expect(controller.updateSettings({
    spaceId: space.id, expectedRevision: original, boardWipLimits: { ...boardWipLimits, active: 3 },
  })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  await expect(controller.updateSettings({
    spaceId: space.id, expectedRevision: result.revision, boardWipLimits: { ...boardWipLimits, review: 0 },
  })).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(controller.snapshot({ spaceId: space.id })).resolves.toMatchObject({ space: { settings: { boardWipLimits } } })
})

it('creates database columns and the first view in the same visible page request', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Database creation' })
  const request = { spaceId: created.space.id, actorId: 'owner', kind: 'organization' as const,
    bodyKind: 'prose' as const, title: 'Results', mediaType: 'text/plain', databaseDefinition: {
      requestId: 'database-creation', properties: [{ name: 'Reading', type: 'number' as const }], viewName: 'Results table',
    } }
  const first = await controller.createPage(request)
  const repeated = await controller.createPage(request)
  expect(repeated.page.id).toBe(first.page.id)
  expect(first.page.organizationRole).toBe('database')
  const snapshot = space.snapshot(created.space.id)
  expect(snapshot.databases).toEqual([expect.objectContaining({ pageId: first.page.id })])
  expect(snapshot.views).toEqual([expect.objectContaining({ databasePageId: first.page.id, name: 'Results table' })])
})


it('keeps a member identity across credential changes and enforces its current membership role', async () => {
  const { controller, space } = await boot()
  const { space: created } = await controller.createSpace({ title: 'Membership administration' })
  const spaceId = created.id
  const password = 'original-fixture-password'
  const replacement = 'replacement-fixture-password'
  const { member: owner } = await controller.inviteMember({ spaceId, actorId: null, name: 'Workspace owner', role: 'owner', password })
  const { member } = await controller.inviteMember({ spaceId, actorId: owner.principalId, name: 'Reviewer', role: 'member', password })
  const { member: guest } = await controller.inviteMember({ spaceId, actorId: owner.principalId, name: 'Observer', role: 'guest', password })
  const signedIn = await controller.login({ spaceId, name: member.name, password })
  expect(controller.whoami({ token: signedIn.token })).toEqual({ member: { spaceId, principalId: member.principalId,
    role: 'member', name: 'Reviewer' } })
  expect(controller.whoami({ token: 'unused-fixture-token' })).toEqual({ member: null })

  await expect(controller.inviteMember({ spaceId, actorId: signedIn.principalId, name: 'Uninvited', role: 'guest', password }))
    .rejects.toMatchObject({ code: 'forbidden' })
  await expect(controller.login({ spaceId, name: 'Uninvited', password })).rejects.toMatchObject({ code: 'not-member' })
  const rename = { spaceId, principalId: member.principalId }
  await expect(controller.setDisplayName({ ...rename, displayName: '  ' })).rejects.toThrow('a member needs a name')
  expect(space.getPrincipal(member.principalId)?.displayName).toBe('Reviewer')
  expect(await controller.setDisplayName({ ...rename, displayName: '  Review lead  ' })).toEqual({ stored: true })
  expect(space.getPrincipal(member.principalId)?.displayName).toBe('Review lead')
  expect(controller.whoami({ token: signedIn.token }).member).toMatchObject({ principalId: member.principalId, name: 'Review lead' })
  await expect(controller.login({ spaceId, name: 'Reviewer', password })).rejects.toMatchObject({ code: 'not-member' })

  await expect(controller.resetPassword({ ...rename, actorId: guest.principalId, password: replacement }))
    .rejects.toMatchObject({ code: 'forbidden' })
  await expect(controller.login({ spaceId, name: 'Review lead', password: replacement })).rejects.toThrow('password does not match')
  expect(await controller.resetPassword({ ...rename, actorId: owner.principalId, password: replacement })).toEqual({ stored: true })
  await expect(controller.login({ spaceId, name: 'Review lead', password })).rejects.toThrow('password does not match')
  const renewed = await controller.login({ spaceId, name: 'Review lead', password: replacement })
  expect(renewed).toMatchObject({ principalId: member.principalId, name: 'Review lead' })

  const removeGuest = { spaceId, actorId: renewed.principalId, principalId: guest.principalId }
  await expect(controller.removeMember(removeGuest)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(space.listMembers(spaceId)).toContainEqual(expect.objectContaining({ principalId: guest.principalId, status: 'active' }))
  expect(await controller.setRole({ spaceId, actorId: owner.principalId, principalId: member.principalId, role: 'admin' }))
    .toEqual({ principalId: member.principalId })
  await expect(controller.setRole({ ...removeGuest, role: 'admin' })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(await controller.removeMember(removeGuest)).toEqual({ principalId: guest.principalId })
  await expect(controller.removeMember({ ...removeGuest, principalId: owner.principalId }))
    .rejects.toMatchObject({ code: 'forbidden', message: 'a space keeps one owner' })
  await expect(controller.removeMember({ spaceId, actorId: guest.principalId, principalId: member.principalId }))
    .rejects.toMatchObject({ code: 'space/not-member' })
  expect(Object.fromEntries(space.listMembers(spaceId).map(({ principalId, role }) => [principalId, role])))
    .toEqual({ [owner.principalId]: 'owner', [member.principalId]: 'admin' })
})

it('keeps a newer settings policy intact after a stale save and applies it to organization moves', async () => {
  const { controller, space } = await boot()
  const { space: created } = await controller.createSpace({ title: 'Organization policy' })
  const spaceId = created.id
  const { member: admin } = await controller.inviteMember({ spaceId, actorId: null, name: 'Administrator', role: 'admin',
    password: 'administrator-fixture-password' })
  const organization = (title: string) => controller.createPage({ spaceId, title, kind: 'organization', bodyKind: 'prose',
    mediaType: 'text/plain' })
  const page = await organization('Research')
  const parent = await organization('Departments')
  const before = created.settings
  const settings = {
    orgStructureMinRole: 'owner' as const, memberCanReadInherited: false, memberCanWriteOwn: false, agentMayStartRuns: true,
    confirm: { ...before.confirm, move: 'confirm' as const },
    residency: 'EU', inputUsdPerMillion: 2.5, outputUsdPerMillion: 7.5, auditEnabled: false,
    samlMetadataUrl: 'https://identity.example.test/metadata', scimEndpoint: 'https://identity.example.test/scim',
    directoryUrl: 'https://identity.example.test/directory',
  }
  const saved = await controller.updateSettings({ spaceId, expectedRevision: before.revision, ...settings })
  expect(saved.revision).toBe(before.revision + 1)
  await expect(controller.updateSettings({ spaceId, expectedRevision: before.revision, orgStructureMinRole: 'admin',
    inputUsdPerMillion: 0 })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(space.getSpace(spaceId)?.settings).toEqual({ ...before, ...settings, revision: saved.revision })

  const move = { pageId: page.page.id, parentId: parent.page.id, expectedHeadId: page.revision.id, actorId: admin.principalId }
  await expect(controller.updatePage(move)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(space.getPage(page.page.id)?.parentId).toBeNull()
  expect(space.snapshot(spaceId).previews).toEqual([])

  const relaxed = await controller.updateSettings({ spaceId, expectedRevision: saved.revision, orgStructureMinRole: 'admin' })
  expect(relaxed.revision).toBe(saved.revision + 1)
  expect(space.getSpace(spaceId)?.settings).toEqual({ ...before, ...settings, orgStructureMinRole: 'admin', revision: relaxed.revision })
  const pending = await controller.updatePage(move)
  expect(pending).toMatchObject({ page: null, previewId: expect.any(String) as string })
  expect(space.getPage(page.page.id)?.parentId).toBeNull()
  await controller.updatePage({ ...move, previewId: pending.previewId })
  expect(space.getPage(page.page.id)?.parentId).toBe(parent.page.id)
})

it('authorizes ordinary page creation without a retry id against the actor and destination', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Create permissions' })
  const spaceId = created.space.id
  const guest = await space.inviteMember(spaceId, 'owner', 'Guest', 'guest', 'creation-test-password')
  const firstMember = await space.inviteMember(spaceId, 'owner', 'Writer', 'member', 'creation-test-password')
  const otherMember = await space.inviteMember(spaceId, 'owner', 'Other writer', 'member', 'creation-test-password')
  const fields = { spaceId, kind: 'content' as const, bodyKind: 'prose' as const, mediaType: 'text/plain' }
  const trusted = await controller.createPage({ ...fields, title: 'Host page' })
  const parent = await controller.createPage({ ...fields, title: 'Writer folder', actorId: firstMember.principalId })
  const before = space.snapshot(spaceId)
  await expect(controller.createPage({ ...fields, title: 'Guest root', actorId: guest.principalId }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(controller.createPage({ ...fields, title: 'Unknown root', actorId: 'not-a-member' }))
    .rejects.toMatchObject({ code: 'space/not-member' })
  await expect(controller.createPage({ ...fields, title: 'Other writer child', parentId: parent.page.id, actorId: otherMember.principalId }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  const denied = space.snapshot(spaceId)
  expect(denied.pages).toHaveLength(before.pages.length)
  expect(denied.revisions).toHaveLength(before.revisions.length)
  expect(denied.receipts.filter(receipt => receipt.operation === 'create-page' && receipt.status === 'denied')).toHaveLength(3)
  const child = await controller.createPage({ ...fields, title: 'Own child', parentId: parent.page.id, actorId: firstMember.principalId })
  expect(child.page.createdBy).toBe(firstMember.principalId)
  const grant = { pageId: parent.page.id, actorId: 'owner', granteePrincipalId: otherMember.principalId,
    actions: ['read', 'write'] as const, expiresAt: null }
  const previewId = await space.share({ ...grant, previewId: null })
  await space.share({ ...grant, previewId })
  const shared = await controller.createPage({ ...fields, title: 'Authorized child', parentId: parent.page.id, actorId: otherMember.principalId })
  expect(shared.page.parentId).toBe(parent.page.id)
  await space.removeMember(spaceId, 'owner', otherMember.principalId)
  await expect(controller.createPage({ ...fields, title: 'Removed writer child', parentId: parent.page.id, actorId: otherMember.principalId }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  const settings = space.getSpace(spaceId)!.settings
  await space.updateSettings(spaceId, settings.revision, { memberCanWriteOwn: false })
  await expect(controller.createPage({ ...fields, title: 'Disabled member root', actorId: firstMember.principalId }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect((await controller.createPage({ ...fields, title: 'Host child', parentId: trusted.page.id })).page.parentId).toBe(trusted.page.id)
})


it('uploads discussion attachments with comment access and reads only the pinned authorized revision', async () => {
  const { controller, space } = await boot()
  const created = await controller.createSpace({ title: 'Discussions' })
  const member = await space.inviteMember(created.space.id, 'owner', 'Commenter', 'guest', 'comment-test-password')
  const page = await controller.createPage({ spaceId: created.space.id, title: 'Source', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Original text' })
  const grant = { pageId: page.page.id, actorId: 'owner', granteePrincipalId: member.principalId,
    actions: ['read', 'comment'] as const, expiresAt: null }
  const previewId = await space.share({ ...grant, previewId: null })
  await space.share({ ...grant, previewId })
  const input = { pageId: page.page.id, actorId: member.principalId, fileName: 'evidence.txt',
    mediaType: 'text/plain', data: Buffer.from('Original attachment').toString('base64') }
  const attachment = await controller.uploadCommentAttachment(input)
  expect(space.getPage(attachment.pageId)?.parentId).toBe(page.page.id)
  await expect(controller.uploadCommentAttachment({ ...input, actorId: 'uninvited' })).rejects.toThrow()
  await expect(controller.createPage({ spaceId: created.space.id, parentId: page.page.id, actorId: member.principalId,
    title: 'Not an attachment', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })).rejects.toThrow()
  const comment = await controller.addComment({ pageId: page.page.id, revisionId: page.revision.id,
    anchor: '', anchorUnit: 'none', body: '', authorId: member.principalId, attachments: [attachment] })
  expect(comment.comment.attachments).toEqual([{ pageId: attachment.pageId, revisionId: attachment.revisionId }])
  await controller.saveText({ pageId: attachment.pageId, expectedHeadId: attachment.revisionId, actorId: 'owner', text: 'New attachment' })
  expect(await controller.readCommentAttachment({ ...attachment, actorId: member.principalId }))
    .toMatchObject({ kind: 'text', text: 'Original attachment' })
  await expect(controller.readCommentAttachment({ ...attachment, actorId: 'uninvited' })).rejects.toThrow('authorized')
  const edited = await controller.editBlocks({ pageId: page.page.id, expectedHeadId: page.revision.id,
    authorId: 'owner', blocks: [{ id: 'first', type: 'paragraph', text: '**First**' },
      { id: 'second', type: 'paragraph', text: 'Second' }] })
  if (edited.revisionId === null) throw new Error('edit requires confirmation')
  const selection = { quote: 'First\n\nSecond', ranges: [{ blockId: 'first', start: 0, end: 5 }, { blockId: 'second', start: 0, end: 6 }] }
  const selected = { pageId: page.page.id, revisionId: edited.revisionId, authorId: member.principalId,
    anchor: 'first', anchorUnit: 'block' as const, body: 'Review this', selection }
  expect((await controller.addComment(selected)).comment.selection).toEqual(selection)
  await expect(controller.addComment({ ...selected, selection: { ...selection, quote: 'Different text' } }))
    .rejects.toThrow('does not match')
  await space.removeMember(created.space.id, 'owner', member.principalId)
  await expect(controller.readCommentAttachment({ ...attachment, actorId: member.principalId })).rejects.toThrow('authorized')
})


it('browses and edits linked sources without materializing pages and rejects stale source saves', async () => {
  const { ctx, root, controller, space } = await boot()
  const folder = join(root, 'linked')
  await mkdir(join(folder, 'nested'), { recursive: true })
  await writeFile(join(folder, 'notes.md'), 'Initial source')
  await writeFile(join(folder, 'nested', 'inside.txt'), 'Nested source')
  await writeFile(join(root, 'outside.txt'), 'Private outside source')
  await symlink(join(root, 'outside.txt'), join(folder, 'escape.txt'))
  const workspace = await ctx.workspaceRegistry.create(folder, 'Linked project')
  const created = await controller.createSpace({ title: 'Linked sources', mountWorkspaceId: workspace.id })
  const request = { spaceId: created.space.id, mountId: null, relativePath: '', actorId: 'owner' }
  const listing = await controller.browseProject(request)
  expect(listing.truncated).toBe(false)
  expect(listing.entries.map(entry => [entry.name, entry.kind])).toEqual([
    ['escape.txt', 'other'], ['nested', 'directory'], ['notes.md', 'file'],
  ])
  expect((await controller.browseProject({ ...request, relativePath: 'nested' })).entries)
    .toMatchObject([{ relativePath: 'nested/inside.txt', kind: 'file' }])
  await expect(controller.browseProject({ ...request, relativePath: 'gone' }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path', details: { reason: 'missing' } })
  const source = { ...request, relativePath: 'notes.md' }
  const loaded = await controller.readProject(source)
  expect(loaded).toMatchObject({ writable: true, body: { kind: 'text', text: 'Initial source' } })
  const edits = ['First edit', 'Second edit']
  const saves = await Promise.allSettled(edits.map(text =>
    controller.saveProject({ ...source, expectedDigest: loaded.digest, text }),
  ))
  const rejected = saves.filter(save => save.status === 'rejected')
  expect(rejected).toHaveLength(1)
  expect(rejected[0]).toMatchObject({ reason: { code: 'space-project/conflict' } })
  const winningIndex = saves.findIndex(save => save.status === 'fulfilled')
  expect(await readFile(join(folder, 'notes.md'), 'utf8')).toBe(edits[winningIndex])
  const fresh = await controller.readProject(source)
  expect(saves[winningIndex]).toMatchObject({ value: { digest: fresh.digest } })
  await writeFile(join(folder, 'notes.md'), 'External editor change')
  await expect(controller.saveProject({ ...source, expectedDigest: fresh.digest, text: 'Overwrite external' }))
    .rejects.toMatchObject({ code: 'space-project/conflict' })
  expect(await readFile(join(folder, 'notes.md'), 'utf8')).toBe('External editor change')
  await expect(controller.readProject({ ...request, relativePath: 'escape.txt' }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path' })
  await expect(controller.readProject({ ...request, relativePath: 'nested' }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path' })
  await expect(controller.saveProject({ ...request, relativePath: '../outside.txt', expectedDigest: fresh.digest, text: 'Escape' }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path' })
  expect(await readFile(join(root, 'outside.txt'), 'utf8')).toBe('Private outside source')
  expect(space.snapshot(created.space.id).pages).toHaveLength(0)
  expect(space.snapshot(created.space.id).revisions).toHaveLength(0)
})

it('refuses every project write that reaches Git metadata, directly, by alias, or through a link', async () => {
  const { ctx, root, controller, space } = await boot()
  const folder = join(root, 'repository')
  await mkdir(join(folder, '.git'), { recursive: true })
  await mkdir(join(folder, 'nested', '.GIT'), { recursive: true })
  await writeFile(join(folder, '.git', 'config'), 'original')
  await writeFile(join(folder, 'nested', '.GIT', 'config'), 'original')
  await writeFile(join(folder, '.gitignore'), 'original')
  await symlink(join(folder, '.git'), join(folder, 'metadata'))
  await symlink(join(folder, '.git', 'config'), join(folder, 'settings.txt'))
  const workspace = await ctx.workspaceRegistry.create(folder, 'Repository')
  const created = await controller.createSpace({ title: 'Repository protection', mountWorkspaceId: workspace.id })
  const request = { spaceId: created.space.id, mountId: null, actorId: 'owner' }
  const { digest } = await controller.readProject({ ...request, relativePath: '.gitignore' })
  for (const relativePath of ['.git/config', '.GIT/config', '.g\u200cit/config', 'git~1/config', '.git./config',
    '.git::$INDEX_ALLOCATION/config', 'nested/../.git/config', 'nested/.GIT/config', 'metadata/config', 'settings.txt']) {
    await expect(controller.saveProject({ ...request, relativePath, expectedDigest: digest, text: 'changed' }), relativePath)
      .rejects.toMatchObject({ code: 'space-project/invalid-path', details: { relativePath, reason: 'repository-metadata' } })
  }
  for (const relativePath of ['.git/config', 'metadata/config', 'settings.txt']) {
    await expect(controller.readProject({ ...request, relativePath })).resolves.toMatchObject({ writable: false })
    const adopted = await controller.adopt({ spaceId: created.space.id, relativePath, title: relativePath, actorId: 'owner' })
    await expect(controller.saveMount({ pageId: adopted.page.id, expectedHeadId: adopted.revision.id, actorId: 'owner', text: 'changed' }))
      .rejects.toMatchObject({ code: 'space-project/invalid-path' })
    await expect(controller.restore({ pageId: adopted.page.id, revisionId: adopted.revision.id,
      expectedHeadId: adopted.revision.id, actorId: 'owner' })).rejects.toMatchObject({ code: 'space-project/invalid-path' })
  }
  expect(await readFile(join(folder, '.git', 'config'), 'utf8')).toBe('original')
  expect(await readFile(join(folder, 'nested', '.GIT', 'config'), 'utf8')).toBe('original')
  await expect(controller.saveProject({ ...request, relativePath: '.gitignore', expectedDigest: digest, text: 'dist' }))
    .resolves.toMatchObject({ byteSize: 4 })
  expect(space.snapshot(created.space.id).revisions).toHaveLength(3)
})

it('authorizes each linked-project operation against membership and the serving mount', async () => {
  const { ctx, root, controller, space } = await boot()
  const folder = join(root, 'linked')
  await mkdir(folder)
  await writeFile(join(folder, 'source.txt'), 'Protected source')
  const workspace = await ctx.workspaceRegistry.create(folder, 'Linked project')
  const created = await controller.createSpace({ title: 'Project permissions', mountWorkspaceId: workspace.id })
  const member = await space.inviteMember(created.space.id, 'owner', 'Member', 'member', 'project-password')
  const admin = await space.inviteMember(created.space.id, 'owner', 'Admin', 'admin', 'project-password')
  const request = { spaceId: created.space.id, mountId: null, relativePath: 'source.txt', actorId: admin.principalId }
  const loaded = await controller.readProject(request)
  await expect(controller.browseProject({ ...request, relativePath: '', actorId: member.principalId }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  await expect(controller.readProject({ ...request, actorId: 'outsider' }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  await space.removeMember(created.space.id, 'owner', admin.principalId)
  await expect(controller.saveProject({ ...request, expectedDigest: loaded.digest, text: 'Denied' }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  const mount = space.snapshot(created.space.id).mounts[0]!
  await space.detachMount(mount.id)
  await expect(controller.readProject({ ...request, actorId: 'owner' })).rejects.toMatchObject({ code: 'space-project/forbidden' })
  await space.attachMount(created.space.id, workspace.id, null, null, `${hostname()}-other`)
  await expect(controller.readProject({ ...request, actorId: 'owner' })).rejects.toMatchObject({ code: 'space-project/forbidden' })
  expect(await readFile(join(folder, 'source.txt'), 'utf8')).toBe('Protected source')
})


it('applies project display limits and serializes native and adopted file saves together', async () => {
  const { ctx, root, controller, space } = await boot({ maxInlineBytes: 32, projectListLimit: 1 })
  const folder = join(root, 'bounded')
  await mkdir(folder)
  await writeFile(join(folder, 'a.txt'), 'Original')
  await writeFile(join(folder, 'b.bin'), Buffer.alloc(33, 0xff))
  const workspace = await ctx.workspaceRegistry.create(folder, 'Bounded project')
  const created = await controller.createSpace({ title: 'Bounded files', mountWorkspaceId: workspace.id })
  const request = { spaceId: created.space.id, mountId: null, relativePath: '', actorId: 'owner' }
  expect(await controller.browseProject(request)).toMatchObject({ truncated: true, entries: [{ name: 'a.txt' }] })
  const large = await controller.readProject({ ...request, relativePath: 'b.bin' })
  expect(large).toMatchObject({ body: { kind: 'unavailable', reason: 'too-large' }, byteSize: 33, writable: false })
  const loaded = await controller.readProject({ ...request, relativePath: 'a.txt' })
  await expect(controller.saveProject({ ...request, relativePath: 'a.txt', expectedDigest: loaded.digest, text: 'x'.repeat(33) }))
    .rejects.toMatchObject({ code: 'space-project/too-large' })
  const adopted = await controller.adopt({ spaceId: created.space.id, relativePath: 'a.txt', title: 'Explicit source', actorId: 'owner' })
  const writes = await Promise.allSettled([
    controller.saveProject({ ...request, relativePath: 'a.txt', expectedDigest: loaded.digest, text: 'Project edit' }),
    controller.saveMount({ pageId: adopted.page.id, expectedHeadId: adopted.revision.id, actorId: 'owner', text: 'Page edit' }),
  ])
  expect(writes.filter(write => write.status === 'fulfilled')).toHaveLength(1)
  expect(writes.filter(write => write.status === 'rejected')).toHaveLength(1)
  expect(['Project edit', 'Page edit']).toContain(await readFile(join(folder, 'a.txt'), 'utf8'))
  expect(space.snapshot(created.space.id).pages).toHaveLength(1)
  const member = await space.inviteMember(created.space.id, 'owner', 'Member', 'member', 'project-password')
  await expect(controller.project({ spaceId: created.space.id, actorId: member.principalId }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  await expect(controller.adopt({ spaceId: created.space.id, actorId: member.principalId, relativePath: 'a.txt', title: 'Unauthorized' }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
})

it('commits human mentions as idempotent tasks and retains a visible AI dispatch failure without fabricating execution', async () => {
  const { ctx, space } = await boot()
  const workspace = await space.createSpace('Teams')
  const human = await space.inviteMember(workspace.id, null, 'Reviewer', 'member', 'secret')
  const team = ctx.teamController
  await team.saveHuman({ spaceId: workspace.id, actorId: 'owner', principalId: human.principalId, responsibility: 'Check results', displayName: 'Senior reviewer', avatar: { kind: 'emoji', value: '🔬' } })
  const request = { spaceId: workspace.id, actorId: 'owner', requestId: 'send-human', targetPrincipalId: human.principalId,
    text: '@Reviewer Check the measured result.', attachments: [{ type: 'image' as const, mediaType: 'image/png' as const, data: 'AA==', name: 'measurement.png' }] }
  const [sent, duplicate] = await Promise.all([team.sendMessage(request), team.sendMessage(request)])
  expect(sent).toMatchObject({ state: 'sent', runId: null, text: request.text })
  expect(duplicate).toEqual(sent)
  expect(sent.attachmentPageIds).toHaveLength(1)
  expect(await ctx.spaceController.readBody({ pageId: sent.attachmentPageIds[0]! })).toMatchObject({ kind: 'bytes', mediaType: 'image/png', data: 'AA==' })
  const overview = team.overview({ spaceId: workspace.id, actorId: 'owner' })
  expect(overview.members[0]).toMatchObject({ id: human.principalId, kind: 'human', responsibility: 'Check results',
    name: 'Senior reviewer', avatar: { kind: 'emoji', value: '🔬' } })
  expect(overview.groups.find(group => group.group === 'notStarted')?.total).toBe(1)
  const ai = await space.upsertAgent({ spaceId: workspace.id, name: 'Analyst', duty: '', instructions: '', modelId: 'provider/model',
    toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const failedRequest = { ...request, requestId: 'send-ai', targetPrincipalId: ai.id, text: '@Analyst Analyze this result.' }
  const failed = await team.sendMessage(failedRequest)
  expect(failed).toMatchObject({ state: 'failed', runId: null })
  expect(failed.error).toContain('requires the session')
  expect(failed.taskPageId).not.toBeNull()
  expect((await team.sendMessage(failedRequest)).id).toBe(failed.id)
  expect(space.snapshot(workspace.id).runs).toEqual([])
  expect(space.snapshot(workspace.id).pages.filter(page => page.kind === 'task')).toHaveLength(2)
})

it('guards a human role description against concurrent saves without changing the existing responsibility', async () => {
  const { ctx, space } = await boot()
  const workspace = await space.createSpace('Member descriptions')
  const human = await space.inviteMember(workspace.id, null, 'Reviewer', 'member', 'fixture-password')
  const peer = await space.inviteMember(workspace.id, null, 'Contributor', 'member', 'fixture-password')
  const team = ctx.teamController
  const request = { spaceId: workspace.id, principalId: human.principalId }
  await team.saveHuman({ ...request, actorId: 'owner', responsibility: 'Check results', collaboratorIds: [peer.principalId] })
  await team.saveHuman({ ...request, actorId: human.principalId, roleDescription: 'Independent review', expectedRoleDescription: '' })
  await expect(team.saveHuman({ ...request, actorId: peer.principalId, roleDescription: 'Another person’s draft',
    expectedRoleDescription: 'Independent review' })).rejects.toMatchObject({ code: 'page/forbidden' })
  const guard = { ...request, actorId: 'owner', expectedRoleDescription: 'Independent review' }
  const first = { ...guard, roleDescription: 'Review published results' }
  const [saved, stale] = await Promise.allSettled([team.saveHuman(first), team.saveHuman({ ...guard, roleDescription: 'Stale draft' })])
  expect(saved).toMatchObject({ status: 'fulfilled', value: { principalId: human.principalId } })
  expect(stale).toMatchObject({ status: 'rejected', reason: { code: 'teams/member-description-conflict' } })
  await expect(team.saveHuman(first)).resolves.toEqual({ principalId: human.principalId })
  expect(space.snapshot(workspace.id).members.find(member => member.principalId === human.principalId)).toMatchObject({
    responsibility: 'Check results', roleDescription: 'Review published results', collaboratorIds: [peer.principalId],
  })
  await team.saveHuman({ ...guard, roleDescription: '', expectedRoleDescription: 'Review published results' })
  expect(space.snapshot(workspace.id).members.find(member => member.principalId === human.principalId)?.roleDescription).toBe('')
  await Promise.allSettled([
    space.removeMember(workspace.id, 'owner', human.principalId),
    team.saveHuman({ ...guard, roleDescription: 'Concurrent removal', expectedRoleDescription: '' }),
  ])
  expect(space.listMembers(workspace.id).some(member => member.principalId === human.principalId)).toBe(false)
})

it('projects exact human task actions beyond initial pages and completes manual work without a Session', async () => {
  const { ctx, space } = await boot({ teamPageLimit: 1 })
  const workspace = await space.createSpace('Manual work')
  const human = await space.inviteMember(workspace.id, null, 'Reviewer', 'member', 'secret')
  const sends = await Promise.all(['Verify the measurement.', 'Check the source.'].map((text, index) =>
    ctx.teamController.sendMessage({ spaceId: workspace.id, actorId: 'owner', requestId: `manual-api-${index}`,
      targetPrincipalId: human.principalId, text })))
  const queue = ctx.teamController.overview({ spaceId: workspace.id, actorId: human.principalId })
    .groups.find(group => group.group === 'notStarted')
  expect(queue).toMatchObject({ total: 2, items: [expect.objectContaining({ humanActions: ['start'] })] })
  const pageId = sends.find(send => send.taskPageId !== queue?.items[0]?.id)!.taskPageId!
  const request = { spaceId: workspace.id, actorId: human.principalId, pageId }
  const projectedActions = async (actorId: string) =>
    (await ctx.spaceController.snapshot({ spaceId: workspace.id, actorId })).taskMeta.find(meta => meta.pageId === pageId)?.humanActions
  await expect(projectedActions(human.principalId)).resolves.toEqual(['start'])
  await expect(projectedActions('owner')).resolves.toEqual([])
  expect(ctx.teamController.task(request).task).toMatchObject({ human: true, humanActions: ['start'], activeRunCount: 0 })
  await ctx.teamController.humanTask({ pageId, actorId: human.principalId, action: 'start' })
  await expect(projectedActions(human.principalId)).resolves.toEqual(['submit'])
  expect(ctx.teamController.task(request).task).toMatchObject({ group: 'inProgress', humanActions: ['submit'], runIds: [] })
  await ctx.teamController.humanTask({ pageId, actorId: human.principalId, action: 'submit', note: 'Checked the source measurements.' })
  await expect(projectedActions('owner')).resolves.toEqual(['accept'])
  await expect(projectedActions(human.principalId)).resolves.toEqual([])
  expect(ctx.teamController.task({ ...request, actorId: 'owner' }).task).toMatchObject({ group: 'needsAttention', humanActions: ['accept'],
    humanSubmission: { submittedBy: human.principalId, note: 'Checked the source measurements.' } })
  await expect(ctx.teamController.humanTask({ pageId, actorId: human.principalId, action: 'accept', note: 'Accept my own task' })).rejects.toMatchObject({ code: 'page/forbidden' })
  await ctx.teamController.humanTask({ pageId, actorId: 'owner', action: 'accept', note: 'Verified the submitted check independently.' })
  const accepted = ctx.teamController.task({ ...request, actorId: 'owner' }).task
  expect(accepted).toMatchObject({ group: 'recentComplete', status: 'done', runIds: [] })
  expect(typeof accepted?.acceptedAt).toBe('string')
  expect(space.snapshot(workspace.id).runs).toEqual([])
  const other = await space.createSpace('Different space')
  expect(ctx.teamController.task({ ...request, spaceId: other.id, actorId: 'owner' }).task).toBeNull()
})

it('applies live conversation attention only to its current task attempt after an accepted task is reopened', async () => {
  const { ctx, space } = await boot()
  await ctx.plugin(AgentRegistry)
  const workspace = await space.createSpace('Current runtime attention')
  const member = await space.upsertAgent({ spaceId: workspace.id, name: 'Analyst', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const session = Session.create(SessionId('continued-task-attention'))
  const unsupported = (): never => { throw new Error('this read-only runtime fixture cannot drive a turn') }
  const agent: Agent = { id: session.id, session, ctx, status: 'idle', options: {},
    inbox: { nextTurn: [], nextStep: [], clear: unsupported, append: unsupported, prepend: unsupported,
      replace: unsupported, remove: unsupported, splice: unsupported },
    send: unsupported, followup: unsupported, steer: unsupported, inject: unsupported, cancel: unsupported,
    runMaintenance: unsupported, whenIdle: async () => {} }
  await ctx.agents.register(agent)
  const createTask = async (title: string) => {
    const task = await space.createPage({ spaceId: workspace.id, title, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await space.transitionTask(task.page.id, 'queued', 'owner')
    return task.page.id
  }
  const firstTask = await createTask('Accepted task')
  const first = await space.startRun({ taskPageId: firstTask, ownerPrincipalId: member.id,
    readablePageIds: [], toolPreset: 'write', hold: true })
  await space.attachRunSession(first.run.id, session.id)
  await space.activateRun(first.run.id)
  await space.submitRun(first.run.id)
  await space.acceptRun(first.run.id, 'owner', 'First result verified')
  await space.reopenTask(firstTask, 'Check a later source')
  const secondTask = await createTask('Current task')
  const second = await space.startRun({ taskPageId: secondTask, ownerPrincipalId: member.id,
    readablePageIds: [], toolPreset: 'write', sessionId: session.id, hold: true })
  await space.attachRunSession(second.run.id, session.id)
  await space.activateRun(second.run.id)
  session.append('approval/asked', { id: ApprovalRequestId('current-task-review'), toolName: 'bash', reason: 'Review current command' })
  expect(() => ctx.teamController.task({ spaceId: workspace.id, actorId: 'owner', pageId: secondTask }))
    .toThrow('Teams native attention requires its session projection')
  await ctx.plugin(SessionProjectionRegistry)

  expect(ctx.teamController.task({ spaceId: workspace.id, actorId: 'owner', pageId: secondTask }).task)
    .toMatchObject({ group: 'needsAttention', stage: 'Review current command' })
  expect(ctx.teamController.task({ spaceId: workspace.id, actorId: 'owner', pageId: firstTask }).task)
    .toMatchObject({ status: 'queued', group: 'notStarted', stage: null, attentionAt: null })
  const projections = ctx.sessionProjections
  const currentTask = () => ctx.teamController.task({ spaceId: workspace.id, actorId: 'owner', pageId: secondTask }).task
  session.append('approval/decided', { id: ApprovalRequestId('current-task-review'), outcome: 'allowed-once' })
  expect(currentTask()).toMatchObject({ group: 'inProgress', attentionAt: null })
  const beforeQuestion = currentTask()
  if (!beforeQuestion) throw new Error('Expected the current Teams task')
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/header', { header: { config: { provider: 'test', model: 'test' } }, reason: 'initial' })
  const callId = ToolCallId('teams-question')
  const question = session.append('tool/call', { turn: 1, step: 1, callId, name: 'ask_user_question', arguments: '{}' })
  const approval = session.append('approval/asked', { id: ApprovalRequestId('later-review'), toolName: 'bash', reason: 'Later review' })
  const expected = [
    { at: new Date(approval.time).toISOString(), detail: 'Later review' },
    { at: new Date(question.time).toISOString(), detail: null },
  ].toSorted((left, right) => left.at.localeCompare(right.at))[0]
  if (!expected) throw new Error('Expected pending native attention items')
  expect(currentTask()).toMatchObject({ group: 'needsAttention', attentionAt: expected.at, stage: expected.detail ?? beforeQuestion.stage })
  const checkpoint = projections.checkpoint(session)
  const restore = () => projections.restore(checkpoint, session.snapshotEvents(), SessionLogOffset(0),
    session.header, session.inheritedEventCount).checkpoint['teamsAttention']?.val
  expect(restore()).toEqual(projections.stateOf(session, 'teamsAttention'))
  session.append('tool/result', { turn: 1, step: 1,
    message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'Answer recorded' }], isError: false }),
  }, { surfaceOp: 'append' })
  expect(currentTask()).toMatchObject({ group: 'needsAttention', stage: 'Later review' })
  session.append('approval/decided', { id: ApprovalRequestId('later-review'), outcome: 'allowed-once' })
  expect(currentTask()).toMatchObject({ group: 'inProgress', attentionAt: null })
  expect(projections.stateOf(session, 'teamsAttention')).toEqual({ approvals: [], questions: [],
    questionTimes: [{ callId, at: new Date(question.time).toISOString() }] })
  expect(restore()).toEqual(projections.stateOf(session, 'teamsAttention'))
  await ctx.fiber.dispose()
  expect(projections.stateOf(session, 'teamsAttention')).toBeUndefined()

})


it('preserves Teams permission failure identity when current membership is revoked', async () => {
  const { ctx, space } = await boot()
  const workspace = await space.createSpace('Restricted member reads')
  const member = await space.inviteMember(workspace.id, null, 'Member', 'member', 'secret')
  expect(ctx.teamController.overview({ spaceId: workspace.id, actorId: member.principalId }).members).toHaveLength(1)
  await space.removeMember(workspace.id, 'owner', member.principalId)
  expect(() => ctx.teamController.overview({ spaceId: workspace.id, actorId: member.principalId })).toThrow(expect.objectContaining({ code: 'teams/forbidden' }))
})

it('requires the current human actor and live page write permission when saving AI settings', async () => {
  const { controller, space } = await boot()
  const workspace = await space.createSpace('Settings authority')
  const request = { actorId: 'owner', spaceId: workspace.id, name: 'Analyst', duty: 'Original duty', instructions: 'Original instructions',
    modelId: 'provider/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' as const } }
  const created = (await controller.upsertAgent(request)).agent
  const editor = await space.inviteMember(workspace.id, null, 'Editor', 'member', 'secret')
  const guest = await space.inviteMember(workspace.id, null, 'Viewer', 'guest', 'secret')
  const grant = async (principalId: string) => {
    const input = { pageId: created.pageId, actorId: 'owner', granteePrincipalId: principalId,
      actions: ['read' as const, 'write' as const], expiresAt: null, previewId: null }
    const previewId = await space.share(input)
    if (previewId !== null) await space.share({ ...input, previewId })
  }
  await expect(controller.upsertAgent({ ...request, agentId: created.id, actorId: editor.principalId, duty: 'Denied duty' }))
    .rejects.toMatchObject({ code: 'teams/forbidden' })
  await grant(editor.principalId)
  const edited = await controller.upsertAgent({ ...request, agentId: created.id, actorId: editor.principalId,
    duty: 'Reviewed duty', instructions: 'Reviewed instructions' })
  expect(edited.agent.duty).toBe('Reviewed duty')
  expect(space.listRevisions(created.pageId).at(-1)?.authorPrincipalId).toBe(editor.principalId)
  await grant(guest.principalId)
  await expect(controller.upsertAgent({ ...request, agentId: created.id, actorId: guest.principalId, duty: 'Guest duty' }))
    .rejects.toMatchObject({ code: 'teams/forbidden' })
  await space.revoke(created.pageId, editor.principalId)
  await expect(controller.upsertAgent({ ...request, agentId: created.id, actorId: editor.principalId, duty: 'Revoked duty' }))
    .rejects.toMatchObject({ code: 'teams/forbidden' })
  await space.removeMember(workspace.id, 'owner', editor.principalId)
  await expect(controller.upsertAgent({ ...request, agentId: created.id, actorId: editor.principalId, duty: 'Removed duty' }))
    .rejects.toMatchObject({ code: 'teams/forbidden' })
  expect(space.getAgent(created.id)?.duty).toBe('Reviewed duty')
  expect((await controller.upsertAgent({ ...request, agentId: created.id, duty: 'Owner duty' })).agent.duty).toBe('Owner duty')
})

it('commits logical projects, formal plans, and task associations through trusted local-owner operations', async () => {
  const { space, controller } = await boot()
  const workspace = await space.createSpace('Project operations')
  const { project } = await controller.applyProject({ spaceId: workspace.id, action: 'create', requestId: 'logical-project',
    project: { title: 'Logical research', description: 'Check the original measurements' } })
  const { plan } = await controller.applyStructuredPlan({ ownerPageId: project.projectId, expectedRevision: 0,
    requestId: 'formal-project-plan', action: 'create_draft', plan: { goal: 'Check measurements', phases: [],
      milestones: [{ id: 'evidence', title: 'Evidence checked', phaseId: null, acceptance: ['Compare original data'], taskIds: [] }],
      acceptanceRules: [], taskBlueprints: [] } })
  expect(plan.versions[0]?.createdBy).toBe('owner')
  const task = await space.createPage({ spaceId: workspace.id, kind: 'task', title: 'Verify observations',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const { relations } = await controller.relateTask({ taskPageId: task.page.id, expectedRevision: 0,
    requestId: 'logical-task-project', projectIds: [project.projectId], primaryProjectId: project.projectId })
  expect(relations.projectIds).toEqual([project.projectId])
  const snapshot = await controller.snapshot({ spaceId: workspace.id })
  expect(snapshot.projects.find(item => item.projectId === project.projectId)?.taskIds).toEqual([task.page.id])
  expect(snapshot.mounts).toEqual([])
  expect(snapshot.runs).toEqual([])
  await expect(controller.applyProject({ spaceId: workspace.id, action: 'update', projectId: project.projectId,
    requestId: 'stale-project-update', expectedRevision: 0, project: { description: 'Stale change' } })).rejects.toThrow()
})

it('rejects external project callers before resolving their requested page', async () => {
  const { ctx, space } = await boot()
  const workspace = await space.createSpace('Private projects')
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = {
    request: { namespace: 'space', method: 'applyProject', args: {} }, service: 'spaceController', signal,
    uplink: <In>(): AsyncIterable<In> => ({
      [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }),
    }),
    peer: { id: 'project-test-peer' as PeerId, ctx, principal: { kind: 'space-project-test-guest' },
      signal, interactions: 'none', dispose: async () => {} },
  }
  const external = ctx.extend({ invocation }).spaceController
  await expect(external.applyProject({ spaceId: workspace.id, action: 'create', requestId: 'denied-project',
    project: { title: 'Denied project' } })).rejects.toMatchObject({ code: 'space/forbidden' })
  await expect(external.applyStructuredPlan({ ownerPageId: 'unavailable-page', expectedRevision: 0,
    requestId: 'denied-plan', action: 'activate' })).rejects.toMatchObject({ code: 'space/forbidden' })
  await expect(external.relateTask({ taskPageId: 'unavailable-task', expectedRevision: 0,
    requestId: 'denied-relations', projectIds: [] })).rejects.toMatchObject({ code: 'space/forbidden' })
  await expect(external.graphOverview({ spaceId: workspace.id, projectId: 'unavailable-project' }))
    .rejects.toMatchObject({ code: 'data/forbidden' })
  expect(() => external.taskOutputHistory({ taskId: 'unavailable-task', actorId: 'owner' }))
    .toThrow(expect.objectContaining({ code: 'space/forbidden', message: 'History browsing requires the local product session.' }))
  expect(space.listProjects(workspace.id, 'owner')).toEqual([])
})

it('reads graph projections without rebuilding workspace snapshots for each permission check', async () => {
  const { space, controller } = await boot()
  const workspace = await space.createSpace('Graph workload')
  const { project } = await controller.applyProject({ spaceId: workspace.id, action: 'create', requestId: 'graph-workload',
    project: { title: 'Research graph' } })
  for (let index = 0; index < 8; index++) {
    const task = await space.createPage({ spaceId: workspace.id, parentId: project.projectId, kind: 'task',
      title: `Task ${index}`, bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    await controller.relateTask({ taskPageId: task.page.id, expectedRevision: 0, requestId: `graph-task-${index}`,
      projectIds: [project.projectId], primaryProjectId: project.projectId })
  }
  const snapshot = vi.spyOn(space, 'snapshot')
  const graph = await controller.graphOverview({ spaceId: workspace.id, projectId: project.projectId })
  expect(graph.nodes.filter(node => node.kind === 'task')).toHaveLength(8)
  // The initial projection and post-persistence freshness check each read one snapshot.
  expect(snapshot).toHaveBeenCalledTimes(2)
  snapshot.mockRestore()
  await space.setArchived(workspace.id, true)
  await expect(controller.graphOverview({ spaceId: workspace.id, projectId: project.projectId }))
    .rejects.toMatchObject({ code: 'data/forbidden' })
})

it('returns the stored activity origin through the activity remote only after a registered reader accepts the viewer', async () => {
  const { ctx, space } = await boot()
  const workspace = await space.createSpace('Origin activity')
  const origin = { kind: 'resident-ledger' as const, entryId: 'ledger-1', sessionId: 'session-1', eventId: 'event-3' }
  await space.recordTeamActivity(workspace.id, 'owner', 'resident-action', null, 'Agent action', origin)
  const read = () => ctx.teamController.activity({ spaceId: workspace.id, actorId: 'owner' }).items
    .find(item => item.action === 'resident-action')
  expect(read()).not.toHaveProperty('origin')
  const dispose = space.registerActivityOriginAccess((seen, viewer) => seen.entryId === 'ledger-1' && viewer.spaceId === workspace.id)
  expect(read()?.origin).toEqual(origin)
  dispose()
  expect(read()).not.toHaveProperty('origin')
})

it('creates linked-project files without overwriting, adopting, or leaving the root', async () => {
  const { ctx, root, controller, space } = await boot({ maxInlineBytes: 32 })
  const folder = join(root, 'creatable')
  await mkdir(join(folder, 'area'), { recursive: true })
  await writeFile(join(folder, 'existing.md'), 'Existing source')
  await mkdir(join(root, 'private'))
  await symlink(join(root, 'private'), join(folder, 'escape'))
  const workspace = await ctx.workspaceRegistry.create(folder, 'Creatable project')
  const created = await controller.createSpace({ title: 'Project creation', mountWorkspaceId: workspace.id })
  const request = { spaceId: created.space.id, mountId: null, actorId: 'owner' }
  const saved = await controller.createProjectFile({ ...request, relativePath: 'area/new.md', text: 'Created 源' })
  const loaded = await controller.readProject({ ...request, relativePath: 'area/new.md' })
  expect(saved).toEqual({ digest: loaded.digest, byteSize: Buffer.byteLength('Created 源') })
  expect(loaded).toMatchObject({ writable: true, body: { kind: 'text', text: 'Created 源' } })
  await expect(controller.saveProject({ ...request, relativePath: 'area/new.md', expectedDigest: saved.digest, text: 'Edited' }))
    .resolves.toMatchObject({ byteSize: 6 })
  await expect(controller.createProjectFile({ ...request, relativePath: 'empty.md', text: '' })).resolves.toMatchObject({ byteSize: 0 })
  const rejections = [
    ['existing.md', 'Overwrite', 'space-project/exists'],
    ['../outside.md', 'Escape', 'space-project/invalid-path'],
    [join(root, 'absolute.md'), 'Escape', 'space-project/invalid-path'],
    ['escape/leak.md', 'Escape', 'space-project/invalid-path'],
    ['.git/hooks/pre-commit', 'hook', 'space-project/invalid-path'],
    ['absent/new.md', 'Orphan', 'space-project/missing-parent'],
    ['large.md', 'x'.repeat(33), 'space-project/too-large'],
    ['binary.md', 'a\0b', 'space-project/not-text'],
    ['picture.png', 'text', 'space-project/not-text'],
    ['escape.md', 'a\u001bb', 'space-project/not-text'],
    ['surrogate.md', 'a\ud800b', 'space-project/not-text'],
    ['surrogate\ud800.md', 'text', 'space-project/invalid-path'],
    ['.g\u200cit/commondir', 'text', 'space-project/invalid-path'],
  ] as const
  for (const [relativePath, text, code] of rejections) {
    await expect(controller.createProjectFile({ ...request, relativePath, text })).rejects.toMatchObject({ code,
      details: code === 'space-project/too-large' ? { relativePath, limit: 32 }
        : relativePath.includes('git') ? { relativePath, reason: 'repository-metadata' } : { relativePath } })
  }
  await expect(controller.createProjectFile({ ...request, relativePath: 'limit.md', text: 'x'.repeat(32) }))
    .resolves.toMatchObject({ byteSize: 32 })
  const texts = ['First', 'Second', 'Third']
  const raced = await Promise.allSettled(texts.map(text => controller.createProjectFile({ ...request, relativePath: 'race.md', text })))
  const winners = raced.flatMap((result, index) => result.status === 'fulfilled' ? [index] : [])
  expect(winners).toHaveLength(1)
  expect(await readFile(join(folder, 'race.md'), 'utf8')).toBe(texts[winners[0]!])
  expect(raced.filter(result => result.status === 'rejected').map(result => (result.reason as { code: string }).code))
    .toEqual(['space-project/exists', 'space-project/exists'])
  expect(await readFile(join(folder, 'existing.md'), 'utf8')).toBe('Existing source')
  expect(await readdir(join(root, 'private'))).toEqual([])
  expect((await readdir(folder)).sort()).toEqual(['area', 'empty.md', 'escape', 'existing.md', 'limit.md', 'race.md'])
  expect(space.snapshot(created.space.id).pages).toHaveLength(0)
  expect(space.snapshot(created.space.id).revisions).toHaveLength(0)
})

it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('reports a refused file creation as a typed failure', async () => {
  const { ctx, root, controller } = await boot()
  const folder = join(root, 'read-only')
  await mkdir(join(folder, 'locked'), { recursive: true })
  const workspace = await ctx.workspaceRegistry.create(folder, 'Read-only project')
  const created = await controller.createSpace({ title: 'Read-only creation', mountWorkspaceId: workspace.id })
  await chmod(join(folder, 'locked'), 0o500)
  try {
    await expect(controller.createProjectFile({ spaceId: created.space.id, mountId: null, actorId: 'owner',
      relativePath: 'locked/new.md', text: 'Denied' }))
      .rejects.toMatchObject({ code: 'space-project/create-failed', details: { relativePath: 'locked/new.md', outcome: 'absent' } })
  } finally { await chmod(join(folder, 'locked'), 0o700) }
})

it('authorizes file creation like a save, including a mount that changes while the creation is queued', async () => {
  const { ctx, root, controller, space } = await boot()
  const folder = join(root, 'guarded')
  await mkdir(folder)
  const workspace = await ctx.workspaceRegistry.create(folder, 'Guarded project')
  const created = await controller.createSpace({ title: 'Creation permissions', mountWorkspaceId: workspace.id })
  const member = await space.inviteMember(created.space.id, 'owner', 'Member', 'member', 'project-password')
  const admin = await space.inviteMember(created.space.id, 'owner', 'Admin', 'admin', 'project-password')
  const request = { spaceId: created.space.id, mountId: null, text: 'Denied' }
  for (const actorId of [member.principalId, 'outsider']) {
    await expect(controller.createProjectFile({ ...request, actorId, relativePath: 'denied.md' }))
      .rejects.toMatchObject({ code: 'space-project/forbidden', details: { spaceId: created.space.id, mountId: null } })
  }
  // Revoke after the admission check, so only the recheck immediately before publication can refuse.
  const assertWriter = space.assertMountWriter.bind(space)
  const writer = vi.spyOn(space, 'assertMountWriter')
    .mockImplementationOnce(assertWriter)
    .mockImplementationOnce(() => { throw new Error('writer lease moved') })
  await expect(controller.createProjectFile({ ...request, actorId: admin.principalId, relativePath: 'revoked.md' }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  expect(writer).toHaveBeenCalledTimes(2)
  writer.mockRestore()
  await space.removeMember(created.space.id, 'owner', admin.principalId)
  await expect(controller.createProjectFile({ ...request, actorId: admin.principalId, relativePath: 'removed.md' }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  const mount = space.snapshot(created.space.id).mounts[0]!
  await space.detachMount(mount.id)
  await expect(controller.createProjectFile({ ...request, actorId: 'owner', relativePath: 'detached.md' }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  await space.attachMount(created.space.id, workspace.id, null, null, `${hostname()}-other`)
  await expect(controller.createProjectFile({ ...request, actorId: 'owner', relativePath: 'remote.md' }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  expect(await readdir(folder)).toEqual([])
})

it('refuses a creation whose linked directory changes before publication', async () => {
  const { ctx, root, controller } = await boot()
  const first = join(root, 'first'), second = join(root, 'second')
  await mkdir(first)
  await mkdir(second)
  const one = await ctx.workspaceRegistry.create(first, 'First')
  const two = await ctx.workspaceRegistry.create(second, 'Second')
  const created = await controller.createSpace({ title: 'Switched project', mountWorkspaceId: one.id })
  const lookup = vi.spyOn(ctx.workspaceRegistry, 'get').mockReturnValueOnce(one).mockReturnValueOnce(two)
  await expect(controller.createProjectFile({ spaceId: created.space.id, mountId: null, actorId: 'owner',
    relativePath: 'switched.md', text: 'Misdirected' }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path', details: { relativePath: 'switched.md' } })
  expect(lookup).toHaveBeenCalledTimes(2)
  lookup.mockRestore()
  expect(await readdir(first)).toEqual([])
  expect(await readdir(second)).toEqual([])
})

it('reports a leftover staged file and an unconfirmed creation when a directory moves during it', async () => {
  const { ctx, root, controller, space } = await boot()
  const folder = join(root, 'moving'), outside = join(root, 'outside')
  await mkdir(join(folder, 'area'), { recursive: true })
  await mkdir(join(folder, 'notes'))
  await mkdir(outside)
  const workspace = await ctx.workspaceRegistry.create(folder, 'Moving project')
  const created = await controller.createSpace({ title: 'Moving directories', mountWorkspaceId: workspace.id })
  const request = { spaceId: created.space.id, mountId: null, actorId: 'owner', text: 'Moving' }
  const warn = vi.spyOn(controller['ctx'].logger, 'warn'), report = vi.spyOn(controller['ctx'].logger, 'error')
  const swap = (name: string) => {
    renameSync(join(folder, name), join(root, `moved-${name}`))
    symlinkSync(outside, join(folder, name))
  }
  const assertWriter = space.assertMountWriter.bind(space)
  const writer = vi.spyOn(space, 'assertMountWriter')
    .mockImplementationOnce(assertWriter)
    .mockImplementationOnce((mountId, hostId) => { assertWriter(mountId, hostId); swap('area') })
  await expect(controller.createProjectFile({ ...request, relativePath: 'area/a.md' }))
    .rejects.toMatchObject({ code: 'space-project/missing-parent', details: { relativePath: 'area/a.md' } })
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('.orsus-create-'))
  expect(report).not.toHaveBeenCalled()
  writer.mockRestore()
  publication.afterLink = () => { swap('notes') }
  await expect(controller.createProjectFile({ ...request, relativePath: 'notes/a.md' }))
    .rejects.toMatchObject({ code: 'space-project/create-failed', details: { relativePath: 'notes/a.md', outcome: 'unknown' } })
  expect(report).toHaveBeenCalledWith(expect.stringContaining('notes/a.md'), expect.anything())
  expect(await readFile(join(root, 'moved-notes', 'a.md'), 'utf8')).toBe('Moving')
  expect(await readdir(outside)).toEqual([])
})

it('records the local owner on task edits and assignments and refuses links no installed feature can confirm', async () => {
  const { space, controller } = await boot()
  const target = await space.createSpace('Attribution')
  const owner = await space.inviteMember(target.id, null, 'Ada', 'owner', 'password-ada')
  const person = await space.inviteMember(target.id, owner.principalId, 'Grace', 'member', 'password-grace')
  const { page } = await space.createPage({ spaceId: target.id, title: 'Check totals', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', actorId: owner.principalId })
  const saved = await controller.saveTask({ pageId: page.id, expectedRevision: 1, objective: 'Check every total' })
  const assigned = await controller.assignTask({ pageId: page.id, assigneePrincipalId: person.principalId,
    expectedRevision: saved.revision, expectedHeadId: space.getPage(page.id)!.headRevisionId })
  expect(assigned.previewId).toBeNull()
  expect(space.teamActivity({ spaceId: target.id, actorId: owner.principalId, limit: 50, cursor: null }).items
    .filter(item => item.action.startsWith('task-')).map(item => [item.action, item.actorId]).sort())
    .toEqual([['task-agreement', owner.principalId], ['task-assigned', owner.principalId]])
  await expect(controller.applyProject({ spaceId: target.id, requestId: 'linked', action: 'create',
    project: { title: 'Linked', teamId: ProjectTeamId('circle:research') } }))
    .rejects.toMatchObject({ code: 'space-project-link/unverifiable', details: { link: 'team', linkId: 'circle:research' } })
})

it('runs a directory agent in its dedicated Session with page tools that close when the run is submitted', async () => {
  const { ctx, root, controller, space } = await boot({ autoReview: false }, true)
  const { space: created } = await controller.createSpace({ title: 'Directory runs' })
  const page = (title: string, text: string, kind: 'content' | 'task' = 'content') =>
    controller.createPage({ spaceId: created.id, title, kind, bodyKind: 'prose', mediaType: 'text/plain', text })
  const anchor = await page('Scout persona', 'Charter')
  const outside = await page('Unrelated', 'Secret measurements')
  const task = await page('Survey', 'Survey notes', 'task')
  const adapter = new MockAdapter([
    toolCallResponse('list', 'space_list', {}),
    toolCallResponse('read', 'space_read', { page_id: task.page.id }),
    toolCallResponse('outside', 'space_read', { page_id: outside.page.id }),
    toolCallResponse('write', 'space_write', { page_id: task.page.id, expected_head_id: task.revision.id, text: 'Checked survey' }),
    toolCallResponse('submit', 'space_run_status', { phase: 'submitted', message: 'Checked the survey.' }),
    textResponse('Done'),
  ])
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter))
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } },
    defaultPreset: 'workspace-write' })
  await ctx.plugin(AgentLoop, { agents: [] })
  createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const grants: { tools: string[][]; open: () => boolean; withdrawn: boolean }[] = []
  ctx.effect(() => space.registerAgentDirectory({
    list: spaceId => spaceId === created.id ? [{ id: 'scout', name: 'Scout', pageId: anchor.page.id, status: 'active' }] : [],
    runs: {
      openSession: async (_agentId, runId) => {
        const id = SessionId(`scout-run-${runId}`)
        if (ctx.agents.get(id) === undefined) await ctx.agentLoop.create(id, { provider: 'fixture', model: 'fixture' }, { cwd: root })
        return id
      },
      canWork: () => true,
      grantTools: ({ tools, open }) => {
        const grant = { tools: tools.map(item => [item.definition.name, item.effect]), open, withdrawn: false }
        grants.push(grant)
        return { withdraw: () => { grant.withdrawn = true }, refusal: () => undefined }
      },
    },
  }))
  await space.assignTask(task.page.id, 1, 'scout', 'owner')
  await controller.saveTask({ pageId: task.page.id,
    expectedRevision: space.snapshot(created.id).taskMeta.find(meta => meta.pageId === task.page.id)!.revision,
    objective: 'Check the survey', acceptanceCriteria: 'Save the checked survey' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: 'owner' })
  const start = () => controller.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'scout', actorId: 'owner',
    readablePageIds: [], toolPreset: 'workspace-write' })
  await expect(controller.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'scout', actorId: 'owner',
    readablePageIds: [], toolPreset: 'workspace-write', sessionId: 'chat' }))
    .rejects.toMatchObject({ code: 'space/directory-run-refused', details: { reason: 'widening' } })
  const { run } = await start()
  const sessionId = SessionId(`scout-run-${run.id}`)
  expect(run.sessionId).toBe(sessionId)
  await expect.poll(() => space.getRun(run.id).phase, { timeout: 3_000 }).toBe('submitted')
  const agent = ctx.agents.get(sessionId)!
  await agent.whenIdle()
  const results = agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result'
    ? [{ id: String(event.data.message.toolCallId), error: event.data.message.isError === true }] : [])
  expect(results).toEqual([
    { id: 'list', error: false }, { id: 'read', error: false }, { id: 'outside', error: true },
    { id: 'write', error: false }, { id: 'submit', error: false },
  ])
  expect(JSON.stringify(adapter.requests)).toContain('outside the current authorized')
  expect(JSON.stringify(adapter.requests)).not.toContain('Secret measurements')
  expect(space.getRun(run.id)).toMatchObject({ assigneeSource: 'directory', outputRevisionIds: [space.getPage(task.page.id)!.headRevisionId] })
  expect(adapter.requests[0]!.tools?.map(tool => tool.name).filter(name => name.startsWith('space_')).sort())
    .toEqual(['space_list', 'space_read', 'space_run_status', 'space_write'])
  expect(grants).toHaveLength(1)
  expect(grants[0]!.tools).toEqual([['space_list', 'read'], ['space_read', 'read'], ['space_write', 'write'],
    ['space_run_status', 'write']])
  expect(grants[0]!.open()).toBe(false)
  await expect.poll(() => grants[0]!.withdrawn).toBe(true)
  expect(ctx.tools.get('space_read', agent)).toBeUndefined()
  const other = await ctx.agentLoop.create(SessionId('scout-chat'), { provider: 'fixture', model: 'fixture' }, { cwd: root })
  expect(ctx.tools.get('space_read', other)).toBeUndefined()
})

it('closes a directory run on pause and fails the one a Host restart interrupted', async () => {
  const first = await boot({ autoReview: false }, true)
  const { ctx, root, controller, space } = first
  const { space: created } = await controller.createSpace({ title: 'Interrupted runs' })
  const page = (title: string, kind: 'content' | 'task' = 'content') =>
    controller.createPage({ spaceId: created.id, title, kind, bodyKind: 'prose', mediaType: 'text/plain', text: title })
  const anchor = await page('Scout persona')
  const task = await page('Survey', 'task')
  const adapter = new MockAdapter(['hang', 'hang'])
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter))
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } },
    defaultPreset: 'workspace-write' })
  await ctx.plugin(AgentLoop, { agents: [] })
  createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const grants: (() => boolean)[] = []
  ctx.effect(() => space.registerAgentDirectory({
    list: spaceId => spaceId === created.id ? [{ id: 'scout', name: 'Scout', pageId: anchor.page.id, status: 'active' }] : [],
    runs: {
      openSession: async (_agentId, runId) => {
        const id = SessionId(`scout-run-${runId}`)
        if (ctx.agents.get(id) === undefined) await ctx.agentLoop.create(id, { provider: 'fixture', model: 'fixture' }, { cwd: root })
        return id
      },
      canWork: () => true,
      grantTools: ({ open }) => { grants.push(open); return { withdraw: () => {}, refusal: () => undefined } },
    },
  }))
  await space.assignTask(task.page.id, 1, 'scout', 'owner')
  await controller.saveTask({ pageId: task.page.id,
    expectedRevision: space.snapshot(created.id).taskMeta.find(meta => meta.pageId === task.page.id)!.revision,
    objective: 'Check the survey', acceptanceCriteria: 'Save the checked survey' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: 'owner' })
  const { run } = await controller.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'scout', actorId: 'owner',
    readablePageIds: [], toolPreset: 'workspace-write' })
  await expect.poll(() => adapter.requests.length).toBe(1)
  expect(grants[0]!()).toBe(true)
  await controller.transitionTask({ pageId: task.page.id, status: 'paused', actorId: 'owner' })
  expect(grants[0]!()).toBe(false)
  await ctx.agents.get(SessionId(`scout-run-${run.id}`))!.whenIdle()
  await controller.transitionTask({ pageId: task.page.id, status: 'running', actorId: 'owner' })
  await expect.poll(() => adapter.requests.length).toBe(2)
  expect(grants[0]!()).toBe(true)

  await ctx.fiber.dispose()
  resources.splice(resources.findIndex(item => item.ctx === ctx), 1)
  const second = await boot({ autoReview: false }, true, root)
  await expect.poll(() => second.space.getRun(run.id)).toMatchObject({ phase: 'failed',
    failure: { code: 'directory-run-interrupted' } })
})

/** Start a directory run whose model script is built from the task page, with an optional owner restriction. */
async function interruptedWrite(script: (task: { id: string; head: string }) => ConstructorParameters<typeof MockAdapter>[0]) {
  const { ctx, root, controller, space } = await boot({ autoReview: false }, true)
  const { space: created } = await controller.createSpace({ title: 'Revoked runs' })
  const page = (title: string, kind: 'content' | 'task' = 'content') =>
    controller.createPage({ spaceId: created.id, title, kind, bodyKind: 'prose', mediaType: 'text/plain', text: title })
  const anchor = await page('Scout persona')
  const task = await page('Survey', 'task')
  const adapter = new MockAdapter(script({ id: task.page.id, head: task.revision.id }))
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter))
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } },
    defaultPreset: 'workspace-write' })
  await ctx.plugin(AgentLoop, { agents: [] })
  createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  const owner: { refusal?: string } = {}
  ctx.effect(() => space.registerAgentDirectory({
    list: spaceId => spaceId === created.id ? [{ id: 'scout', name: 'Scout', pageId: anchor.page.id, status: 'active' }] : [],
    runs: {
      openSession: async (_agentId, runId) => {
        const id = SessionId(`scout-run-${runId}`)
        if (ctx.agents.get(id) === undefined) await ctx.agentLoop.create(id, { provider: 'fixture', model: 'fixture' }, { cwd: root })
        return id
      },
      canWork: () => true,
      grantTools: () => ({ withdraw: () => {}, refusal: () => owner.refusal }),
    },
  }))
  await space.assignTask(task.page.id, 1, 'scout', 'owner')
  await controller.saveTask({ pageId: task.page.id,
    expectedRevision: space.snapshot(created.id).taskMeta.find(meta => meta.pageId === task.page.id)!.revision,
    objective: 'Check the survey', acceptanceCriteria: 'Save the checked survey' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: 'owner' })
  const start = () => controller.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'scout', actorId: 'owner',
    readablePageIds: [], toolPreset: 'workspace-write' })
  return { ctx, controller, space, adapter, owner, start, taskId: task.page.id, head: task.revision.id }
}

const writeCall = (task: { id: string; head: string }) =>
  toolCallResponse('write', 'space_write', { page_id: task.id, expected_head_id: task.head, text: 'Late write' })

it('stores nothing when a directory run is paused while its write is under way', async () => {
  const run = await interruptedWrite(task => [writeCall(task), textResponse('Done')])
  const preview = run.space.previewOperation.bind(run.space)
  // The pause lands after the tool checked the run and before the write is committed.
  vi.spyOn(run.space, 'previewOperation').mockImplementation(async (input) => {
    const result = await preview(input)
    if (input.op === 'edit') await run.space.setRunPhase(run.space.snapshot(run.space.getPage(run.taskId)!.spaceId)
      .runs[0]!.id, 'paused', null, null)
    return result
  })
  const started = await run.start()
  await expect.poll(() => run.space.getRun(started.run.id).phase).toBe('paused')
  await run.ctx.agents.get(SessionId(`scout-run-${started.run.id}`))!.whenIdle()
  expect(run.space.getPage(run.taskId)!.headRevisionId).toBe(run.head)
  expect(run.space.getRun(started.run.id)).toMatchObject({ phase: 'paused', outputRevisionIds: [] })
})

it('stores nothing when the owner restricts the agent while its write is under way', async () => {
  const run = await interruptedWrite(task => [writeCall(task), textResponse('Done')])
  const preview = run.space.previewOperation.bind(run.space)
  vi.spyOn(run.space, 'previewOperation').mockImplementation(async (input) => {
    const result = await preview(input)
    if (input.op === 'edit') run.owner.refusal = 'A cap was installed.'
    return result
  })
  const started = await run.start()
  await expect.poll(() => JSON.stringify(run.adapter.requests.at(-1)?.messages)).toContain('A cap was installed.')
  expect(run.space.getPage(run.taskId)!.headRevisionId).toBe(run.head)
  expect(run.space.getRun(started.run.id).outputRevisionIds).toEqual([])
})

it('does not let a status report undo a pause queued ahead of it', async () => {
  const run = await interruptedWrite(() => [
    toolCallResponse('report', 'space_run_status', { phase: 'running', message: 'Still working' }), textResponse('Done')])
  const setPhase = run.space.setRunPhase.bind(run.space)
  let paused: Promise<unknown> | undefined
  vi.spyOn(run.space, 'setRunPhase').mockImplementation((id, phase, label, failure, preconditions) => {
    if (label === 'Still working') paused = setPhase(id, 'paused', null, null)
    return setPhase(id, phase, label, failure, preconditions)
  })
  const started = await run.start()
  await expect.poll(() => paused).toBeDefined()
  await paused
  await run.ctx.agents.get(SessionId(`scout-run-${started.run.id}`))!.whenIdle()
  expect(run.space.getRun(started.run.id)).toMatchObject({ phase: 'paused', stageLabel: null })
})

it('undoes a Home capture through the teams Remote and refuses once the task changed', async () => {
  const { ctx, space } = await boot()
  const workspace = await space.createSpace('Capture undo')
  const owner = (await space.inviteMember(workspace.id, null, 'Ada', 'owner', 'secret')).principalId
  const capture = (requestId: string, title: string) => ctx.spaceController.createPage({ spaceId: workspace.id, actorId: owner,
    title, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', inboxProjectTitle: 'Inbox',
    taskAgreement: { requestId, objective: title, acceptanceCriteria: '', ownerPersonId: owner } })
  const rows = () => ctx.teamController.activity({ spaceId: workspace.id, actorId: owner }).items
  const first = await capture('capture-1', 'Call the dentist')
  const row = rows().find(item => item.action === 'capture-task')!
  expect(row).toMatchObject({ detail: 'Call the dentist', kind: 'routine', source: 'ui', undoable: true })
  const request = { spaceId: workspace.id, actorId: owner, activityId: row.id, requestId: 'undo-capture-1' }
  await expect(ctx.teamController.undoActivity(request)).resolves.toMatchObject({ activityId: row.id })
  expect(space.getPage(first.page.id)?.lifecycle).toBe('trashed')
  await expect(ctx.teamController.undoActivity(request)).resolves.toMatchObject({ activityId: row.id })
  const second = await capture('capture-2', 'Book the flight')
  const edited = rows().find(item => item.detail === 'Book the flight')!
  await space.updatePage(second.page.id, { title: 'Book the other flight' })
  await expect(ctx.teamController.undoActivity({ ...request, activityId: edited.id, requestId: 'undo-capture-2' }))
    .rejects.toMatchObject({ code: 'activity/changed-since' })
  expect(space.getPage(second.page.id)?.lifecycle).toBe('active')
})

it('auto-mounts distinct root workspaces for active Spaces and exposes spaceWorkspaces and spaceSessions in bindings', async () => {
  const { ctx, root, space, controller } = await boot()
  const prevOrsusHome = process.env['ORSUS_HOME']
  process.env['ORSUS_HOME'] = root
  try {
    ctx.provide('workspaceDomain' as never, {} as never)
    const { space: spaceA } = await controller.createSpace({ title: 'Test' })
    expect(spaceA.mountWorkspaceId).toBeTruthy()

    const rawSpaceB = await space.createSpace('Personal')
    expect(rawSpaceB.mountWorkspaceId).toBeNull()
    const snapB = await controller.snapshot({ spaceId: rawSpaceB.id })
    expect(snapB.space.mountWorkspaceId).toBeTruthy()
    expect(snapB.space.mountWorkspaceId).not.toBe(spaceA.mountWorkspaceId)

    await ctx.spaceRoot.bindSession(spaceA.id, 'sess-test-1')
    await ctx.spaceRoot.bindSession(rawSpaceB.id, 'sess-personal-1')

    const result = await controller.bindings({ actorId: 'owner' })
    expect(result.spaceWorkspaces?.[spaceA.id]).toContain(spaceA.mountWorkspaceId)
    expect(result.spaceWorkspaces?.[rawSpaceB.id]).toContain(snapB.space.mountWorkspaceId)
    expect(result.spaceSessions?.[spaceA.id]).toEqual(['sess-test-1'])
    expect(result.spaceSessions?.[rawSpaceB.id]).toEqual(['sess-personal-1'])
  } finally {
    if (prevOrsusHome === undefined) delete process.env['ORSUS_HOME']
    else process.env['ORSUS_HOME'] = prevOrsusHome
  }
})
