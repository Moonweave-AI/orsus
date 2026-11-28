/** A person's run of a directory agent reaches only the task's pages, and only while the run executes. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { type SpaceDirectoryAgent, type SpaceDirectoryRunHost } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

const runs: SpaceDirectoryRunHost = {
  openSession: (_agentId, runId) => Promise.resolve(`resident-${runId}`),
  grantTools: () => () => {},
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
  const unregister = registry.registerAgentDirectory({
    list: spaceId => spaceId === space.id ? [{ id: 'scout', name: 'Scout', pageId: anchor, status }] : [],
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
  return { registry, space, owner, person, task, input, outside, anchor, request, start, unregister, options: trusted,
    setStatus: (next: SpaceDirectoryAgent['status']) => { status = next } }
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
