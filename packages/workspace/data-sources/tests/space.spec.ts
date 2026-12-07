import { createHash } from 'node:crypto'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import SpaceRegistry, { pageMutationRevision, SpaceStateError } from '@moonweaveai/cantilune-space'
import type { DataAccess, DataReference, DataTarget } from '@moonweaveai/cantilune-data-tree'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { structuredPlan } from '@moonweaveai/cantilune-space/types'
import { spaceAdapter, spaceRetentionRoots } from '../src/space.ts'

async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Data sources')
  const adapter = spaceAdapter(ctx)
  const access: DataAccess = { actorId: 'owner', scopes: [{ sourceKind: 'space', scopeId: space.id }] }
  const target = (objectId: string): DataTarget => ({ sourceKind: 'space', scopeId: space.id, objectId })
  const ref = (objectId: string, versionId?: string): DataReference => ({ target: target(objectId), selection: versionId === undefined ? { mode: 'current' } : { mode: 'pinned', versionId } })
  const create = async (title: string, text = title) => registry.createPage({ spaceId: space.id, title, kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text, actorId: 'owner' })
  return { ctx, registry, adapter, access, target, ref, create }
}

it('creates, edits and restores exact page revisions with stable identities', async () => {
  const { registry, adapter, access, target, ref } = await fixture()
  const created = await adapter.apply!(access, { operationId: 'create', type: 'create', target: target('root'), name: 'Page', content: 'first' }, 'create')
  expect(created.status).toBe('complete')
  const id = created.object!.target.objectId
  const first = created.object!.version.versionId
  expect(await adapter.apply!(access, { operationId: 'edit', type: 'edit', target: target(id), expectedVersion: first, content: 'second' }, 'edit')).toMatchObject({ status: 'complete' })
  expect(await adapter.read(access, ref(id, first), { offset: 0, maxBytes: 100 })).toMatchObject({ status: 'resolved', value: { content: Buffer.from('first').toString('base64') } })
  expect(await adapter.apply!(access, { operationId: 'restore', type: 'restore', target: target(id), expectedVersion: registry.getPage(id)!.headRevisionId, restoreVersionId: first }, 'restore')).toMatchObject({ status: 'complete' })
  expect(registry.resolveReadableRevision(id, 'owner')!.text).toBe('first')
  expect(registry.resolveReadableRevision(id, 'owner')!.blocks).toMatchObject([{ type: 'paragraph', text: 'first' }])
  expect(registry.getPage(id)!.headRevisionId).not.toBe(first)
  expect(await adapter.history(access, target(id), { limit: 1 })).toMatchObject({ status: 'resolved', value: { items: [{ availability: 'readable' }], completeness: 'complete' } })
})

it('compares complete metadata before rename, move and delete', async () => {
  const { registry, adapter, access, target, create, ref } = await fixture()
  const original = await create('Original')
  const destination = await create('Destination')
  const id = original.page.id
  expect(await adapter.apply!(access, { operationId: 'rename', type: 'rename', target: target(id), expectedVersion: original.revision.id, name: 'Renamed' }, 'missing')).toMatchObject({ status: 'failed', failure: { status: 'conflict' } })
  expect(await adapter.apply!(access, { operationId: 'rename', type: 'rename', target: target(id), expectedVersion: original.revision.id, expectedStateRevision: pageMutationRevision(original.page), name: 'Renamed' }, 'rename')).toMatchObject({ status: 'complete' })
  expect(await adapter.stat(access, ref(id))).toMatchObject({ status: 'resolved', value: { target: target(id), name: 'Renamed' } })
  expect(await adapter.apply!(access, { operationId: 'move', type: 'move', target: target(id), expectedVersion: original.revision.id, expectedStateRevision: pageMutationRevision(original.page), destination: target(destination.page.id) }, 'stale')).toMatchObject({ status: 'failed', failure: { status: 'conflict' } })
  expect(await adapter.apply!(access, { operationId: 'move', type: 'move', target: target(id), expectedVersion: original.revision.id, expectedStateRevision: pageMutationRevision(registry.getPage(id)!), destination: target(destination.page.id) }, 'move')).toMatchObject({ status: 'complete' })
  expect(registry.getPage(id)!.parentId).toBe(destination.page.id)
  expect(await adapter.apply!(access, { operationId: 'delete', type: 'delete', target: target(id), expectedVersion: original.revision.id, expectedStateRevision: pageMutationRevision(registry.getPage(id)!) }, 'delete')).toMatchObject({ status: 'complete' })
  expect(registry.getPage(id)!.lifecycle).toBe('trashed')
})

it('resolves nested block anchors in the selected immutable revision', async () => {
  const { registry, adapter, access, ref, create } = await fixture()
  const created = await create('Blocks')
  const revision = await registry.appendRevision(created.page.id, created.revision.id, { text: 'nested text' }, { blocks: [{ id: 'parent', type: 'toggle', text: 'Group', children: [{ id: 'nested', type: 'paragraph', text: 'nested text' }] }] })
  const selected = { ...ref(created.page.id, revision.id), anchor: { kind: 'block', value: 'nested' } }
  expect(await adapter.stat(access, selected)).toMatchObject({ status: 'resolved' })
  const read = await adapter.read(access, selected, { offset: 0, maxBytes: 1000 })
  expect(read.status).toBe('resolved')
  if (read.status === 'resolved') expect(JSON.parse(Buffer.from(read.value.content, 'base64').toString())).toEqual({ id: 'nested', type: 'paragraph', text: 'nested text' })
  expect(await adapter.stat(access, { ...selected, selection: { mode: 'pinned', versionId: created.revision.id } })).toMatchObject({ status: 'version_unavailable' })
})

it('checks fresh Host permission and repeats authority before a queued write', async () => {
  const { registry, adapter, access, target, ref, create } = await fixture()
  const created = await create('Private')
  const denied = { ...access, authorize: async () => false }
  expect(await adapter.stat(denied, ref(created.page.id))).toMatchObject({ status: 'forbidden' })
  expect(await adapter.history(denied, target(created.page.id), { limit: 10 })).toMatchObject({ status: 'forbidden' })
  expect(await adapter.read(denied, ref(created.page.id), { offset: 0, maxBytes: 10 })).toMatchObject({ status: 'forbidden' })
  let checks = 0
  const commitDenied: DataAccess = { ...access, authorizeSync: () => { if (++checks >= 4) throw new SpaceStateError('page/forbidden', 'revoked at commit') } }
  expect(await adapter.apply!(commitDenied, { operationId: 'edit', type: 'edit', target: target(created.page.id), expectedVersion: created.revision.id, content: 'must not save' }, 'queued')).toMatchObject({ status: 'failed', failure: { status: 'forbidden' } })
  expect(registry.resolveReadableRevision(created.page.id, 'owner')!.text).toBe('Private')
})

it('keeps paginated coverage complete and rejects cursors after hierarchy changes', async () => {
  const { adapter, access, target, create } = await fixture()
  await create('One')
  await create('Two')
  const first = await adapter.list(access, target('root'), { limit: 1 })
  expect(first).toMatchObject({ status: 'resolved', value: { completeness: 'complete' } })
  if (first.status !== 'resolved') return
  expect(['One', 'Two']).toContain(first.value.items[0]?.name)
  const second = await adapter.list(access, target('root'), { limit: 1, cursor: first.value.nextCursor })
  expect(second).toMatchObject({ status: 'resolved', value: { completeness: 'complete' } })
  if (second.status === 'resolved') {
    expect(new Set([...first.value.items, ...second.value.items].map(item => item.name))).toEqual(new Set(['One', 'Two']))
  }
  await create('Three')
  expect(await adapter.list(access, target('root'), { limit: 1, cursor: first.value.nextCursor })).toMatchObject({ status: 'conflict' })
})

it('refuses ledger edits of mounted files and reports digest-only revisions as metadata-only', async () => {
  const { registry, adapter, access, target } = await fixture()
  const spaceId = access.scopes[0]!.scopeId
  const mounted = await registry.createPage({ spaceId, title: 'Mounted', kind: 'content', bodyKind: 'mount-file', mediaType: 'text/plain', digest: 'observed', mountRelativePath: 'file.txt', actorId: 'owner' })
  expect(await adapter.apply!(access, { operationId: 'edit', type: 'edit', target: target(mounted.page.id), expectedVersion: mounted.revision.id, content: 'must not write' }, 'mounted')).toMatchObject({ status: 'failed', failure: { status: 'unsupported' } })
  expect(await adapter.history(access, target(mounted.page.id), { limit: 10 })).toMatchObject({ status: 'resolved', value: { items: [{ availability: 'metadata-only' }] } })
})

it('uses an explicit trusted review selection while preserving exact requested versions', async () => {
  const { registry, adapter, access, ref, create } = await fixture()
  const created = await create('Reviewed', 'baseline')
  const later = await registry.appendRevision(created.page.id, created.revision.id, { text: 'later' })
  const selected: DataAccess = { ...access,
    selectVersion: (_target, preferred) => preferred === undefined || preferred === created.revision.id ? created.revision.id : undefined }
  expect(await adapter.stat(selected, ref(created.page.id))).toMatchObject({ status: 'resolved', value: { version: { versionId: created.revision.id } } })
  expect(await adapter.read(selected, ref(created.page.id, created.revision.id), { offset: 0, maxBytes: 100 })).toMatchObject({ status: 'resolved', value: { content: Buffer.from('baseline').toString('base64') } })
  expect(await adapter.stat(selected, ref(created.page.id, later.id))).toMatchObject({ status: 'version_unavailable' })
})


it('retains historical successor and delivery pins after heads advance and ordinary references are removed', async () => {
  const { ctx, registry, adapter, access, create, ref } = await fixture()
  const spaceId = access.scopes[0]!.scopeId
  const project = await registry.applyProject({ spaceId, actorId: 'owner', action: 'create', requestId: 'retention-project',
    project: { title: 'Versioned evidence' } })
  const plan = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'retention-plan',
    expectedRevision: 0, action: 'create_draft', plan: structuredPlan.parse({ goal: 'Retain exact evidence',
      phases: [], milestones: [], acceptanceRules: ['Exact evidence remains available'] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'retention-plan-active',
    expectedRevision: plan.revision, action: 'activate' })
  const task = await registry.createPage({ spaceId, title: 'Retained business task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.saveTask(task.page.id, 1, { objective: 'Produce retained evidence', acceptanceCriteria: 'Check exact sources', expectedOutputs: ['Report'] })
  await registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: 'retention-association', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId })
  const worker = await registry.upsertAgent({ spaceId, name: 'Evidence producer', duty: '', instructions: '', modelId: 'fixture/model',
    toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await registry.updatePage(task.page.id, { assigneeAgentId: worker.id })
  const parent = await create('Retained evidence parent')
  const source = await registry.createPage({ spaceId, parentId: parent.page.id, title: 'Original source', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Source one' })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const started = await registry.startRun({ taskPageId: task.page.id, actorId: 'owner', ownerPrincipalId: worker.id,
    toolPreset: 'write', readablePageIds: [task.page.id, source.page.id] })
  const output = await registry.upload({ spaceId, parentId: parent.page.id, fileName: 'report.bin', mediaType: 'application/octet-stream',
    data: Buffer.from('Report one').toString('base64'), authorId: 'owner' })
  await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'file', pageId: output.page.id,
    revisionId: output.revision.id, version: 'one', evidence: 'Original sources and report independently checked.' }])
  await registry.submitRun(started.run.id)
  await registry.acceptRun(started.run.id, 'owner', 'Independently checked original evidence.')
  await registry.captureDeliveryBaseline(project.projectId, 'owner', [task.page.id])
  ctx.effect(() => registry.registerAcceptanceBaseline((_run, decision) =>
    decision.ruleId?.startsWith('retention-review:') ? decision.reviewedInputs : undefined))
  const successor = async (label: string) => {
    const input = await registry.appendRevision(source.page.id, registry.getPage(source.page.id)!.headRevisionId, { text: `Source ${label}` })
    const bytes = Buffer.from(`Report ${label}`), digest = createHash('sha256').update(bytes).digest('hex')
    const blobId = await registry.putBlob('application/octet-stream', bytes.toString('base64'))
    const revision = await registry.appendRevision(output.page.id, registry.getPage(output.page.id)!.headRevisionId,
      { text: null, digest }, { blobId, fileName: 'report.bin', byteSize: bytes.length })
    const previous = registry.getAcceptanceDecision(started.run.id)!
    const agreement = registry.snapshot(spaceId).taskMeta.find(item => item.pageId === task.page.id)!
    const ruleId = `retention-review:${label}`
    await registry.saveTask(task.page.id, agreement.revision, { acceptanceRuleId: ruleId })
    const run = registry.getRun(started.run.id)
    const artifacts = run.artifacts.map(item => ({ ...item, revisionId: revision.id, version: label, digest }))
    const reviewInputPins = run.inputPins.map(pin => ({ pageId: pin.pageId,
      revisionId: registry.resolveReadableRevision(pin.pageId, 'owner')!.id }))
    const candidate = await registry.selectTaskEvidenceCandidate(run.id, 'owner', {
      expectedCandidateId: registry.getTaskEvidenceCandidate(task.page.id, 'owner')!.id, artifacts, inputPins: reviewInputPins })
    await registry.revalidateRunAcceptance(run.id, 'owner', `Independently checked ${label}.`, ruleId, {
      candidateId: candidate.id, expectedAcceptanceDecisionId: previous.id, artifacts, reviewInputPins })
    await registry.captureDeliveryBaseline(project.projectId, 'owner', [task.page.id])
    return { input, revision, blobId }
  }
  const older = await successor('two')
  await successor('three')
  const candidateOnly = await registry.createPage({ spaceId, parentId: parent.page.id, title: 'Unapproved candidate-only source',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Evidence retained only by an old unapproved candidate.' })
  const selected = registry.getTaskEvidenceCandidate(task.page.id, 'owner')!
  const unapproved = await registry.selectTaskEvidenceCandidate(started.run.id, 'owner', { expectedCandidateId: selected.id,
    artifacts: selected.artifacts,
    inputPins: [...selected.inputPins, { pageId: candidateOnly.page.id, revisionId: candidateOnly.revision.id }] })
  await registry.selectTaskEvidenceCandidate(started.run.id, 'owner', { expectedCandidateId: unapproved.id,
    artifacts: selected.artifacts, inputPins: selected.inputPins })
  await registry.appendRevision(candidateOnly.page.id, candidateOnly.revision.id, { text: 'Later working evidence.' })
  await registry.appendRevision(source.page.id, registry.getPage(source.page.id)!.headRevisionId, { text: 'Unaccepted source four' })
  await registry.appendRevision(output.page.id, registry.getPage(output.page.id)!.headRevisionId,
    { text: null, digest: 'unaccepted-four' })
  await registry.addReference({ fromPageId: task.page.id, fromSpaceId: spaceId, toPageId: source.page.id, toSpaceId: spaceId,
    kind: 'cite', pin: older.input.id, anchor: null, createdBy: 'owner' })
  const claims = registry.snapshot(spaceId).references.flatMap(reference => reference.claims)
  expect(claims.some(claim => claim.canRetract)).toBe(true)
  expect(claims.some(claim => !claim.canRetract)).toBe(true)
  for (const claim of claims) {
    if (claim.canRetract) expect(await registry.uncite(claim.id, 'owner')).toBe(true)
    else await expect(registry.uncite(claim.id, 'owner')).rejects.toMatchObject({ code: 'page/forbidden' })
  }
  expect(registry.snapshot(spaceId).references.flatMap(reference => reference.claims).every(claim => !claim.canRetract)).toBe(true)
  expect(registry.snapshot(spaceId).revisions.some(item => item.id === older.input.id)).toBe(false)
  expect(registry.snapshot(spaceId).revisions.some(item => item.id === candidateOnly.revision.id)).toBe(false)
  const roots = await spaceRetentionRoots(ctx)(access)
  expect(roots).toContainEqual({ target: { sourceKind: 'space', scopeId: spaceId, objectId: candidateOnly.page.id },
    selection: { mode: 'pinned', versionId: candidateOnly.revision.id } })
  expect(roots).toContainEqual({ target: { sourceKind: 'space', scopeId: spaceId, objectId: source.page.id },
    selection: { mode: 'pinned', versionId: older.input.id } })
  expect(roots).toContainEqual({ target: { sourceKind: 'space', scopeId: spaceId, objectId: output.page.id },
    selection: { mode: 'pinned', versionId: older.revision.id } })
  expect(registry.deliveryRetentionPins(spaceId, 'owner')).toContainEqual({ pageId: source.page.id, revisionId: older.input.id })
  expect(registry.getBlob(older.blobId)?.data).toBe(Buffer.from('Report two').toString('base64'))
  await registry.setMember(spaceId, 'retention-guest', 'guest')
  for (const [pageId, pinRevisionId] of [[project.projectId, registry.getPage(project.projectId)!.headRevisionId],
    [task.page.id, task.revision.id], [source.page.id, registry.getPage(source.page.id)!.headRevisionId],
    [output.page.id, older.revision.id]]) {
    const request = { pageId: pageId!, actorId: 'owner', granteePrincipalId: 'retention-guest', actions: ['read'] as const,
      expiresAt: null, pinRevisionId: pinRevisionId!, previewId: null }
    const previewId = await registry.share(request)
    await registry.share({ ...request, previewId })
  }
  const guestRoots = await spaceRetentionRoots(ctx)({ ...access, actorId: 'retention-guest' })
  expect(guestRoots.some(item => item.selection.mode === 'pinned' && item.selection.versionId === older.input.id)).toBe(false)
  expect(guestRoots.some(item => item.selection.mode === 'pinned' && item.selection.versionId === candidateOnly.revision.id)).toBe(false)
  expect(guestRoots.some(item => item.selection.mode === 'pinned' && item.selection.versionId === older.revision.id)).toBe(true)
  const unrelated = await create('Expired unrelated trash')
  await registry.trashPage(source.page.id)
  await registry.trashPage(output.page.id)
  await registry.trashPage(candidateOnly.page.id)
  await registry.trashPage(parent.page.id)
  await registry.trashPage(unrelated.page.id)
  expect(await registry.sweepTrash(spaceId, new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString())).toBe(1)
  expect(registry.getPage(unrelated.page.id)?.lifecycle).toBe('purged')
  expect(registry.getPage(parent.page.id)?.lifecycle).toBe('trashed')
  expect(registry.getPage(source.page.id)?.lifecycle).toBe('trashed')
  expect(registry.getPage(candidateOnly.page.id)?.lifecycle).toBe('trashed')
  expect(registry.getPage(output.page.id)?.lifecycle).toBe('trashed')
  expect(registry.getBlob(older.blobId)).toBeDefined()
  await registry.purgePage(output.page.id)
  expect(registry.resolveReadableRevision(output.page.id, 'owner', older.revision.id)?.blobId).toBeNull()
  expect(await adapter.read(access, ref(output.page.id, older.revision.id), { offset: 0, maxBytes: 100 }))
    .toMatchObject({ status: 'version_unavailable' })
})
