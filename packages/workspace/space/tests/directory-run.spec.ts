/** A person's run of a directory agent reaches only the task's pages, and only while the run executes. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { type SpaceDirectoryAgent, type SpaceDirectoryRunHost } from '../src/index.ts'
import { contentReferenceLink } from '../src/references.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

const runs: SpaceDirectoryRunHost = {
  openSession: (_agentId, runId) => Promise.resolve(`resident-${runId}`),
  canWork: () => true,
  grantTools: () => ({ withdraw: () => {}, refusal: () => undefined }),
}

async function setup(host: SpaceDirectoryRunHost | null = runs) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Runs')
  const owner = await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')
  const person = await registry.inviteMember(space.id, owner.principalId, 'Grace', 'admin', 'password-grace')
  const page = async (title: string, kind: 'content' | 'task' = 'content') => (await registry.createPage({ spaceId: space.id,
    title, kind, bodyKind: 'prose', mediaType: 'text/markdown', text: title, actorId: owner.principalId })).page.id
  const anchor = await page('Scout persona')
  let status: SpaceDirectoryAgent['status'] = 'active'
  let anchorPage = anchor
  const unregister = registry.registerAgentDirectory({
    list: spaceId => spaceId === space.id ? [{ id: 'scout', name: 'Scout', pageId: anchorPage, status }] : [],
    ...(host === null ? {} : { runs: host }),
  })
  const task = await page('Survey', 'task')
  const input = await page('Source')
  const outside = await page('Unrelated')
  await registry.assignTask(task, 1, 'scout', owner.principalId)
  const request = (previewId: string | null, actorId = person.principalId) => ({ pageId: task, actorId,
    expectedHeadId: registry.getPage(task)?.headRevisionId ?? '', previewId, toolPreset: 'default',
    instruction: 'Survey the source', inputPageIds: [input], sessionId: null })
  const trusted = { personStartsDirectoryRun: true }
  const start = async (actorId = person.principalId) => {
    const preview = await registry.prepareRecordRun(request(null, actorId), trusted)
    const started = await registry.prepareRecordRun(request(preview.previewId, actorId), trusted)
    if (started.run === null) throw new Error('the run was not started')
    await registry.attachRunSession(started.run.id, `resident-${started.run.id}`)
    await registry.activateRun(started.run.id)
    return started
  }
  return { ctx, registry, space, owner, person, task, input, outside, anchor, request, start, unregister, options: trusted,
    setStatus: (next: SpaceDirectoryAgent['status']) => { status = next },
    setAnchor: (next: string) => { anchorPage = next } }
}

it('previews and grants exactly the task page and the confirmed inputs', async () => {
  const { registry, task, input, outside, request, start, options } = await setup()
  const preview = await registry.prepareRecordRun(request(null), options)
  expect(preview.review.pageAccess).toEqual({
    readable: [{ pageId: task, title: 'Survey' }, { pageId: input, title: 'Source' }],
    writable: [{ pageId: task, title: 'Survey' }],
  })
  const { run, workSet } = await start()
  expect(run).toMatchObject({ assigneeSource: 'directory', ownerPrincipalId: 'scout' })
  expect(workSet).toMatchObject({ aiMemberId: null, spaceReadable: false, spaceWritable: false, executionRootPageId: null,
    includeChildren: false, followReferences: false, readablePageIds: [input], writablePageIds: [task] })
  expect(registry.listWorkSetPages(workSet.id, null).map(item => [item.pageId, item.writable]).sort())
    .toEqual([[task, true], [input, false]].sort())
  expect(() => { registry.assertWorkSetPage(workSet.id, task, 'write') }).not.toThrow()
  expect(() => { registry.assertWorkSetPage(workSet.id, input, 'read') }).not.toThrow()
  expect(() => { registry.assertWorkSetPage(workSet.id, input, 'write') }).toThrow('outside the current authorized')
  for (const action of ['read', 'write'] as const) {
    expect(() => { registry.assertWorkSetPage(workSet.id, outside, action) }).toThrow('outside the current authorized')
  }
  expect(() => registry.createWorkSetPage(workSet.id, task, 'Child', 'text')).toThrow('cannot create')
  expect(() => registry.uploadWorkSetFile(workSet.id, task, { fileName: 'a.txt', mediaType: 'text/plain', data: '' }))
    .toThrow('cannot create')
})

it('does not widen the grant when a candidate artifact names a page outside the work set', async () => {
  const { registry, person, outside, start } = await setup()
  const { run, workSet } = await start()
  const revisionId = registry.getPage(outside)?.headRevisionId ?? ''
  await registry.registerRunArtifacts(run.id, person.principalId,
    [{ kind: 'page', pageId: outside, revisionId, version: revisionId, evidence: 'noted' }])
  expect(() => { registry.assertWorkSetPage(workSet.id, outside, 'read') }).toThrow('outside the current authorized')
})

it('adds a declared output destination to the writable pages and voids a preview that omitted it', async () => {
  const { registry, owner, task, outside, request, options } = await setup()
  const preview = await registry.prepareRecordRun(request(null, owner.principalId), options)
  const revision = registry.snapshot(registry.getPage(task)?.spaceId ?? '', owner.principalId)
    .taskMeta.find(item => item.pageId === task)?.revision ?? 1
  await registry.saveTask(task, revision, { outputPageId: outside })
  await expect(registry.prepareRecordRun(request(preview.previewId, owner.principalId), options)).rejects.toThrow()
  const next = await registry.prepareRecordRun(request(null, owner.principalId), options)
  expect(next.review.pageAccess?.writable.map(item => item.pageId)).toEqual([task, outside])
})

it.each(['paused', 'waiting', 'failed', 'cancelled', 'submitted'] as const)('ends access when the run is %s', async (phase) => {
  const { registry, task, start } = await setup()
  const { run, workSet } = await start()
  if (phase === 'submitted') await registry.submitRun(run.id)
  else await registry.setRunPhase(run.id, phase, null, phase === 'failed' ? { code: 'test', message: 'failed' } : null)
  expect(() => { registry.assertWorkSetPage(workSet.id, task, 'read') }).toThrow('the run is not running')
  expect(() => { registry.assertDirectoryRunOpen(run.id) }).toThrow('the run is not running')
})

it('ends access while the agent is paused, archived, or its directory is gone', async () => {
  const { registry, task, start, setStatus, unregister } = await setup()
  const { workSet } = await start()
  for (const status of ['paused', 'archived'] as const) {
    setStatus(status)
    expect(() => { registry.assertWorkSetPage(workSet.id, task, 'read') }).toThrow('paused, archived, or unavailable')
  }
  setStatus('active')
  expect(() => { registry.assertWorkSetPage(workSet.id, task, 'read') }).not.toThrow()
  unregister()
  expect(() => { registry.assertWorkSetPage(workSet.id, task, 'read') }).toThrow('paused, archived, or unavailable')
})

it('tells a removed member apart from one who was never here', async () => {
  const { registry, space, owner, person } = await setup()
  expect(registry.hasLeftSpace(space.id, person.principalId)).toBe(false)
  expect(registry.hasLeftSpace(space.id, 'nobody')).toBe(false)
  await registry.removeMember(space.id, owner.principalId, person.principalId)
  expect(registry.hasLeftSpace(space.id, person.principalId)).toBe(true)
  await registry.setMember(space.id, person.principalId, 'member')
  expect(registry.hasLeftSpace(space.id, person.principalId)).toBe(false)
})

it('intersects every use with the authorizer’s current access', async () => {
  const { registry, space, owner, person, input, task, start } = await setup()
  const { workSet } = await start()
  await registry.setAudience(input, 'private', owner.principalId)
  expect(() => { registry.assertWorkSetPage(workSet.id, input, 'read') }).toThrow('outside the current authorized')
  expect(() => { registry.assertWorkSetPage(workSet.id, task, 'read') }).not.toThrow()
  await registry.removeMember(space.id, owner.principalId, person.principalId)
  expect(() => { registry.assertWorkSetPage(workSet.id, task, 'read') }).toThrow()
})

it('refuses every request that would reach further than the task', async () => {
  const { registry, owner, person, task, input, request, options } = await setup()
  const refused = { code: 'directory-run/widening' }
  await expect(registry.prepareRecordRun({ ...request(null), sessionId: 'resident-main' }, options)).rejects.toMatchObject(refused)
  await expect(registry.prepareRecordRun({ ...request(null), executionRootPageId: input }, options)).rejects.toMatchObject(refused)
  await expect(registry.prepareRecordRun({ ...request(null), command: { mountId: 'm', command: 'ls' } }, options))
    .rejects.toMatchObject(refused)
  const revision = registry.snapshot(registry.getPage(task)?.spaceId ?? '', owner.principalId)
    .taskMeta.find(item => item.pageId === task)?.revision ?? 1
  await registry.saveTask(task, revision, { objective: 'Survey' })
  await registry.transitionTask(task, 'queued', owner.principalId)
  const direct = { taskPageId: task, ownerPrincipalId: 'scout', actorId: person.principalId, readablePageIds: [],
    toolPreset: 'default' }
  for (const wider of [{ readablePageIds: [input] }, { spaceReadable: true }, { spaceWritable: true },
    { writablePageIds: [input] }, { sessionId: 'resident-main' },
    { executionResource: { projectId: input, bindingId: input, mountId: null, workspaceId: 'workspace' } }]) {
    await expect(registry.startRun({ ...direct, ...wider }, undefined, options)).rejects.toMatchObject(refused)
  }
  expect(registry.snapshot(registry.getPage(task)?.spaceId ?? '', owner.principalId).workSets).toEqual([])
})

it('grants nothing to a start that no person makes through a trusted entry point', async () => {
  const { registry, space, owner, task, request, options } = await setup()
  await expect(registry.prepareRecordRun(request(null))).rejects.toThrow('task runs are not available for this assignee')
  const member = await registry.upsertAgent({ spaceId: space.id, name: 'Builder', duty: '', instructions: 'Build.',
    modelId: 'provider/model', toolPreset: 'default', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await expect(registry.prepareRecordRun(request(null, member.id), options)).rejects.toThrow()
  const revision = registry.snapshot(space.id, owner.principalId).taskMeta.find(item => item.pageId === task)?.revision ?? 1
  await registry.saveTask(task, revision, { objective: 'Survey' })
  await registry.transitionTask(task, 'queued', owner.principalId)
  const direct = { taskPageId: task, ownerPrincipalId: 'scout', readablePageIds: [], toolPreset: 'default' }
  await expect(registry.startRun({ ...direct, actorId: owner.principalId })).rejects.toThrow('task runs are not available')
  await expect(registry.startRun({ ...direct, actorId: member.id }, undefined, options))
    .rejects.toMatchObject({ code: 'directory-run/unavailable' })
})

it('refuses a paused agent and an agent whose directory cannot execute runs', async () => {
  const paused = await setup()
  paused.setStatus('paused')
  await expect(paused.registry.prepareRecordRun(paused.request(null), paused.options))
    .rejects.toMatchObject({ code: 'directory-run/inactive' })
  const unconnected = await setup(null)
  await expect(unconnected.registry.prepareRecordRun(unconnected.request(null), unconnected.options))
    .rejects.toMatchObject({ code: 'directory-run/unavailable' })
  expect(unconnected.registry.directoryAgents(unconnected.space.id, unconnected.owner.principalId))
    .toEqual([expect.objectContaining({ runnable: false })])
})

it('lists only directory runs that were executing as interrupted work', async () => {
  const { registry, start } = await setup()
  const { run } = await start()
  expect(registry.executingDirectoryRuns().map(item => item.id)).toEqual([run.id])
  await registry.setRunPhase(run.id, 'waiting', null, null)
  expect(registry.executingDirectoryRuns()).toEqual([])
})

it('refuses to start an agent whose standing limits cannot read and write pages', async () => {
  const limited = await setup({ ...runs, canWork: () => false })
  await expect(limited.registry.prepareRecordRun(limited.request(null), limited.options))
    .rejects.toMatchObject({ code: 'directory-run/read-only' })
})

it('writes only ordinary text pages, never a persona, file, or database page', async () => {
  const { registry, space, owner, task, anchor, request, options } = await setup()
  const file = (await registry.createPage({ spaceId: space.id, title: 'Binary', kind: 'content', bodyKind: 'file',
    mediaType: 'application/octet-stream', text: null, actorId: owner.principalId })).page.id
  const database = (await registry.createPage({ spaceId: space.id, title: 'Table', kind: 'organization',
    organizationRole: 'database', bodyKind: 'prose', mediaType: 'text/plain', text: 'Rows', actorId: owner.principalId })).page.id
  for (const outputPageId of [anchor, file, database]) {
    const revision = registry.snapshot(space.id, owner.principalId).taskMeta.find(item => item.pageId === task)?.revision ?? 1
    await registry.saveTask(task, revision, { outputPageId })
    await expect(registry.prepareRecordRun(request(null, owner.principalId), options))
      .rejects.toMatchObject({ code: 'directory-run/unwritable' })
  }
})

const text = (runId: string, pageId: string, expectedHeadId: string) => ({ runId, pageId, expectedHeadId, text: 'Changed' })

it('stops writing a page that became a persona page during the run', async () => {
  const { registry, task, start, setAnchor, anchor } = await setup()
  const { run, workSet } = await start()
  const head = registry.getPage(task)?.headRevisionId ?? ''
  setAnchor(task)
  expect(() => { registry.assertWorkSetPage(workSet.id, task, 'write') }).toThrow('outside the current authorized')
  await expect(registry.commitDirectoryRunText(text(run.id, task, head), () => {})).rejects.toThrow('outside the current authorized')
  setAnchor(anchor)
  expect(registry.getPage(task)?.headRevisionId).toBe(head)
})

it('stores the page head and run output together, and nothing when the commit check refuses', async () => {
  const { registry, task, start } = await setup()
  const { run } = await start()
  const head = registry.getPage(task)?.headRevisionId ?? ''
  const history = registry.listRevisions(task).length
  let checks = 0
  // The first check runs when the write leaves the queue; the second runs inside the storage transaction.
  await expect(registry.commitDirectoryRunText(text(run.id, task, head), () => {
    if (++checks === 2) throw new Error('capped')
  })).rejects.toThrow('capped')
  expect(registry.getPage(task)?.headRevisionId).toBe(head)
  expect(registry.listRevisions(task)).toHaveLength(history)
  const saved = await registry.commitDirectoryRunText(text(run.id, task, head), () => {})
  expect(registry.getPage(task)?.headRevisionId).toBe(saved.id)
  expect(registry.getRun(run.id).outputRevisionIds).toEqual([saved.id])
})

it('serializes a write with a cancellation queued before or after it', async () => {
  const { registry, task, start } = await setup()
  const { run } = await start()
  const head = registry.getPage(task)?.headRevisionId ?? ''
  const cancelled = registry.setRunPhase(run.id, 'paused', null, null)
  await expect(registry.commitDirectoryRunText(text(run.id, task, head), () => {})).rejects.toThrow('the run is not running')
  await cancelled
  expect(registry.getPage(task)?.headRevisionId).toBe(head)
  await registry.setRunPhase(run.id, 'running', null, null)
  const order: string[] = []
  const written = registry.commitDirectoryRunText(text(run.id, task, head), () => {}).then(() => { order.push('write') })
  const paused = registry.setRunPhase(run.id, 'paused', null, null).then(() => { order.push('pause') })
  await Promise.all([written, paused])
  expect(order).toEqual(['write', 'pause'])
})

it('closes access when the task is no longer assigned to the run’s agent', async () => {
  const { registry, task, start } = await setup()
  const { run, workSet } = await start()
  const head = registry.getPage(task)?.headRevisionId ?? ''
  await registry.updatePage(task, { assigneeAgentId: null })
  expect(() => { registry.assertDirectoryRunOpen(run.id) }).toThrow('no longer assigned')
  expect(() => { registry.assertWorkSetPage(workSet.id, task, 'read') }).toThrow('no longer assigned')
  await expect(registry.commitDirectoryRunText(text(run.id, task, head), () => {})).rejects.toThrow('no longer assigned')
})

it('refuses to start for an agent the task is not assigned to, and names why an archived agent cannot run', async () => {
  const host = await setup()
  await host.registry.updatePage(host.task, { assigneeAgentId: null })
  const agreement = host.registry.snapshot(host.space.id, host.owner.principalId)
    .taskMeta.find(item => item.pageId === host.task)
  await host.registry.saveTask(host.task, agreement?.revision ?? 1, { objective: 'Survey' })
  await host.registry.transitionTask(host.task, 'queued', host.owner.principalId)
  const direct = { taskPageId: host.task, ownerPrincipalId: 'scout', readablePageIds: [], toolPreset: 'default' }
  await expect(host.registry.startRun({ ...direct, actorId: host.person.principalId }, undefined, host.options))
    .rejects.toThrow('assign this task to the agent before starting its run')
  const archived = await setup()
  archived.setStatus('archived')
  await expect(archived.registry.prepareRecordRun(archived.request(null), archived.options)).rejects.toThrow('this agent is archived')
})

it('starts a trusted run without a named actor on behalf of the owner account', async () => {
  const { registry, task, options } = await setup()
  const revision = registry.snapshot(registry.getPage(task)?.spaceId ?? '', 'owner')
    .taskMeta.find(item => item.pageId === task)?.revision ?? 1
  await registry.saveTask(task, revision, { objective: 'Survey' })
  await registry.transitionTask(task, 'queued', 'owner')
  const started = await registry.startRun(
    { taskPageId: task, ownerPrincipalId: 'scout', readablePageIds: [], toolPreset: 'default' }, undefined, options)
  expect(started.workSet).toMatchObject({ authorizedBy: 'owner', writablePageIds: [task] })
})

it('refuses inputs a directory run cannot reach: another Space, trash, and mounted files', async () => {
  const host = await setup()
  const other = await host.registry.createSpace('Elsewhere')
  const foreign = (await host.registry.createPage({ spaceId: other.id, title: 'Foreign', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Secret' })).page.id
  const mount = await host.registry.attachMount(host.space.id, 'workspace-files', 'Files', null)
  const mounted = (await host.registry.createPage({ spaceId: host.space.id, title: 'Disk notes', kind: 'content',
    bodyKind: 'mount-file', mediaType: 'text/plain', mountId: mount.id, mountRelativePath: 'notes.txt', text: 'On disk' })).page.id
  const withInput = (pageId: string) => host.registry.prepareRecordRun(
    { ...host.request(null, host.owner.principalId), inputPageIds: [pageId] }, host.options)
  await expect(withInput(mounted)).rejects.toThrow("cannot use the mounted file 'Disk notes'")
  await expect(withInput(foreign)).rejects.toMatchObject({ code: 'page/forbidden' })
  const trashed = (await host.registry.createPage({ spaceId: host.space.id, title: 'Old', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Old' })).page.id
  const revision = host.registry.snapshot(host.space.id, 'owner').taskMeta.find(item => item.pageId === host.task)?.revision ?? 1
  await host.registry.saveTask(host.task, revision, { outputPageId: trashed })
  await host.registry.trashPage(trashed)
  await expect(host.registry.prepareRecordRun(host.request(null, host.owner.principalId), host.options)).rejects.toThrow()
})

it('closes a run whose stored task is no longer active', async () => {
  const { ctx, registry, task, start } = await setup()
  const { run } = await start()
  await expect(registry.trashPage(task)).rejects.toThrow('a task with an open run stays in the tree')
  // A stored row can still disagree with the open run, so access is judged from the row itself.
  await ctx.storageDomain.get('space')?.table('pages').update(task, page => ({ ...(page as object), lifecycle: 'trashed' }))
  expect(() => { registry.assertDirectoryRunOpen(run.id) }).toThrow('the run is no longer authorized')
})

it('never restores a trashed page for a directory run', async () => {
  const { registry, input, start } = await setup()
  const { workSet } = await start()
  await registry.trashPage(input)
  expect(() => { registry.assertWorkSetRestorablePage(workSet.id, input) }).toThrow('cannot create, upload, or restore')
})

it('names no run host for an agent that has its own Space record', async () => {
  const { registry, space } = await setup()
  const member = await registry.upsertAgent({ spaceId: space.id, name: 'Builder', duty: '', instructions: 'Build.',
    modelId: 'provider/model', toolPreset: 'default', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  expect(registry.directoryRunHost(space.id, member.id)).toBeUndefined()
  expect(registry.directoryRunHost(space.id, 'scout')).toBeDefined()
  expect(registry.directoryRunHost(space.id, 'unknown')).toBeUndefined()
})

it('refuses a write whose page head moved while the transaction waited', async () => {
  const { ctx, registry, task, input, start } = await setup()
  const { run } = await start()
  const head = registry.getPage(task)?.headRevisionId ?? ''
  const other = registry.getPage(input)?.headRevisionId
  const pages = ctx.storageDomain.get('space')?.table('pages')
  let checks = 0
  let moved: Promise<unknown> | undefined
  // A writer outside the page lock queues its head change ahead of the commit transaction.
  const write = registry.commitDirectoryRunText(text(run.id, task, head), () => {
    if (++checks === 1) moved = pages?.update(task, page => ({ ...(page as object), headRevisionId: other }))
  })
  await expect(write).rejects.toMatchObject({ name: 'SpaceRevisionConflictError', actual: other })
  await moved
  expect(registry.getRun(run.id).outputRevisionIds).toEqual([])
})

describe('links a directory run may write', () => {
  const link = (spaceId: string, pageId: string, revisionId?: string) => contentReferenceLink({ type: 'page', spaceId, pageId,
    ...(revisionId === undefined ? {} : { revisionId }) })

  /** A running directory run whose task page already links an outside page. */
  async function running(existing: (outside: string, spaceId: string) => string = () => 'Survey') {
    const host = await setup()
    const taskHead = () => host.registry.getPage(host.task)?.headRevisionId ?? ''
    await host.registry.appendRevision(host.task, taskHead(), { text: existing(host.outside, host.space.id) },
      { authorPrincipalId: host.owner.principalId })
    const { run } = await host.start()
    const write = (body: string) => host.registry.commitDirectoryRunText(
      { runId: run.id, pageId: host.task, expectedHeadId: taskHead(), text: body }, () => {})
    return { ...host, run, write, taskHead }
  }

  const refusalOf = async (write: Promise<unknown>): Promise<string> => {
    const error: unknown = await write.then(() => undefined, (reason: unknown) => reason)
    expect(error).toMatchObject({ code: 'directory-run/outside-reference' })
    return error instanceof Error ? error.message : ''
  }

  it('refuses a new link outside the run, with one message for another Space, a missing id, and an unreadable page', async () => {
    const host = await running()
    const other = await host.registry.createSpace('Elsewhere')
    const foreign = (await host.registry.createPage({ spaceId: other.id, title: 'Foreign', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Secret' })).page.id
    const head = host.taskHead()
    const missing = '00000000-0000-4000-8000-000000000000'
    const wiki = new Set<string>()
    for (const target of [host.outside, foreign, missing]) wiki.add(await refusalOf(host.write(`See [[${target}]]`)))
    expect([...wiki]).toEqual([expect.stringContaining('[[page]] link')])
    const portable = new Set<string>()
    for (const url of [link(host.space.id, host.outside), link(other.id, foreign), link(host.space.id, missing),
      link(other.id, host.input), link(host.space.id, host.input, host.registry.getPage(host.outside)?.headRevisionId)]) {
      portable.add(await refusalOf(host.write(`[see](${url})`)))
    }
    expect([...portable]).toEqual([expect.stringContaining('workspace page link')])
    for (const id of [host.outside, foreign, missing]) expect([...wiki, ...portable].join()).not.toContain(id)
    expect(host.taskHead()).toBe(head)
    expect(host.registry.getRun(host.run.id).outputRevisionIds).toEqual([])
  })

  it('refuses other and disguised link forms', async () => {
    const host = await running()
    const url = link(host.space.id, host.outside)
    const project = contentReferenceLink({ type: 'project', spaceId: host.space.id, mountId: null, path: 'a.ts', kind: 'file' })
    const conversation = contentReferenceLink({ type: 'session', sessionId: 'another-conversation' })
    for (const body of [`[[${host.outside}#block]]`, `[[ ${host.outside}|name]]`, `https://example.test/page${url}`,
      `[a](${url.replace('-content', '\\-content')})`, `[a](${url.replace('#', '&#35;').replace('=', '&equals;')})`,
      `\\[\\[${host.outside}\\]\\]`, '[a](<#orsus-content={"type":"page","spaceId":"s","pageId":"p"}>)',
      `[a](${project})`, `[a](#orsus-project=space=${host.space.id}&path=a.ts)`, `[a](${conversation})`]) {
      await refusalOf(host.write(body))
    }
    expect(host.registry.getRun(host.run.id).outputRevisionIds).toEqual([])
  })

  it('treats unknown character references as text and refuses a malformed link on an inner line', async () => {
    const host = await running()
    await host.write('Plain &copy; &#x110000; &#1114112; text')
    await refusalOf(host.write('[a](#orsus-content=%7Bbroken)\nnext line'))
    await refusalOf(host.write(`[a](${link(host.space.id, host.outside).replace('#', '&#x23;')})`))
    expect(host.registry.getRun(host.run.id).outputRevisionIds).toHaveLength(1)
  })

  it('judges every link as new when the page head has no text', async () => {
    const host = await running()
    await host.registry.appendRevision(host.task, host.taskHead(), { text: null }, { authorPrincipalId: host.owner.principalId })
    await refusalOf(host.write(`[[${host.outside}]]`))
  })

  it('accepts links to pages of the run', async () => {
    const host = await running()
    const revision = host.registry.getPage(host.input)?.headRevisionId
    await host.write(`[[${host.input}]] [[${host.task}]] [source](${link(host.space.id, host.input, revision)}) `
      + '[web](https://example.test/a) plain text')
    expect(host.registry.getRun(host.run.id).outputRevisionIds).toHaveLength(1)
  })

  it('keeps links the page already holds, without allowing another one beside them', async () => {
    const host = await running((outside, spaceId) => `Old [[${outside}]] and [a](${link(spaceId, outside)})`)
    await host.write(`Rewritten. Still [[${host.outside}]] and [a](${link(host.space.id, host.outside)})`)
    const other = '11111111-1111-4111-8111-111111111111'
    await refusalOf(host.write(`[[${host.outside}]] [[${other}]]`))
    await host.write('Both removed')
    await refusalOf(host.write(`Back again [[${host.outside}]]`))
  })

  it('leaves a person’s writes unchanged', async () => {
    const host = await running()
    await expect(host.registry.appendRevision(host.task, host.taskHead(), { text: `[[${host.outside}]]` },
      { authorPrincipalId: host.owner.principalId })).resolves.toMatchObject({ pageId: host.task })
  })
})

it('lets only an ordinary run restore a trashed page that its grant still covers', async () => {
  const { registry, space, owner, input } = await setup()
  const work = (await registry.createPage({ spaceId: space.id, title: 'Own work', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', actorId: owner.principalId })).page.id
  await registry.transitionTask(work, 'queued', owner.principalId)
  const { workSet } = await registry.startRun({ taskPageId: work, ownerPrincipalId: 'worker', actorId: owner.principalId,
    readablePageIds: [], writablePageIds: [input], toolPreset: 'write' })
  expect(() => { registry.assertWorkSetRestorablePage(workSet.id, input) }).toThrow('the trashed page is outside')
  await registry.trashPage(input)
  expect(() => { registry.assertWorkSetRestorablePage(workSet.id, input) }).not.toThrow()
})

it('lets an active Space directory resident read, create, and write Space pages and databases while keeping outsiders and restricted pages forbidden', async () => {
  const { registry, space, owner, input, setStatus } = await setup()
  const otherSpace = await registry.createSpace('Other Space')
  const foreignPage = (await registry.createPage({
    spaceId: otherSpace.id, title: 'Foreign Secret', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: 'secret',
  })).page.id

  // Active directory resident in this exact spaceId can read, create, and write pages & databases.
  expect(() => { registry.assertPageAction(input, 'scout', 'read') }).not.toThrow()
  const created = await registry.createPage({
    spaceId: space.id, title: 'Resident Note', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown',
    text: 'draft', actorId: 'scout',
  })
  expect(created.page.title).toBe('Resident Note')
  await expect(registry.appendRevision(created.page.id, created.revision.id, { text: 'updated' }, { authorPrincipalId: 'scout' }))
    .resolves.toMatchObject({ pageId: created.page.id })
  const db = await registry.createPage({
    spaceId: space.id, title: 'Resident DB', kind: 'organization', organizationRole: 'database',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'rows', actorId: 'scout',
  })
  expect(db.page.organizationRole).toBe('database')

  // Private pages and explicit restrict ACL remain forbidden to the resident unless granted.
  await registry.setAudience(input, 'private', owner.principalId)
  expect(() => { registry.assertPageAction(input, 'scout', 'read') }).toThrow()

  // Non-space agents, external principals, and pages in another space remain strictly forbidden.
  expect(() => { registry.assertPageAction(foreignPage, 'scout', 'read') }).toThrow()
  await expect(registry.createPage({
    spaceId: otherSpace.id, title: 'Forbidden', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown',
    text: 'nope', actorId: 'scout',
  })).rejects.toThrow()
  expect(() => { registry.assertPageAction(created.page.id, 'outsider-agent', 'read') }).toThrow()

  // Paused/archived directory resident loses Space access immediately.
  setStatus('paused')
  expect(() => { registry.assertPageAction(created.page.id, 'scout', 'read') }).toThrow()
})
