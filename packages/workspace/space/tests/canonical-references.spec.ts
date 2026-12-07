/** Canonical identities retain independent claims, immutable evidence ownership and exact source occurrences. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'
import { spaceDomainSpec } from '../src/spec.ts'
import { spaceReferenceMigration } from '../src/reference-migration.ts'
import { canonicalReference } from '../src/reference-ledger.ts'
import { contentReferenceLink } from '../src/references.ts'
import { VerificationCaseId, VerificationTargetId, verificationTargetRecord } from '../src/verification-records.ts'
import { referenceClaimRecord, referenceRelationRecord } from '../src/reference-spec.ts'
import type { ReferenceOwner } from '../src/reference-spec.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

async function boot(pool = new MemoryMediaPool()) {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility); ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  return { ctx, registry: ctx.spaceRegistry, pool, facility }
}

async function fixture() {
  const test = await boot(), space = await test.registry.createSpace('Canonical reference facts')
  const source = await test.registry.createPage({ spaceId: space.id, title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  const output = await test.registry.createPage({ spaceId: space.id, title: 'Shared document', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Retained original output' })
  const request = { fromPageId: source.page.id, fromSpaceId: space.id, actorId: 'owner', kind: 'output' as const, mode: 'retain' as const,
    references: [{ toPageId: output.page.id, toSpaceId: space.id, pin: output.revision.id, anchor: null }] }
  return { ...test, space, source, output, request }
}

it('stores one canonical edge for concurrent identical writes and retains independent declaration owners', async () => {
  const { ctx, registry, pool, space, source, request } = await fixture()
  let changes = 0
  ctx.on('space/changed', ({ reason }) => { if (reason.startsWith('reference-')) changes += 1 })
  const [first, duplicate] = await Promise.all([registry.writeReferences(request), registry.writeReferences(request)])
  expect(first[0]?.id).toBe(duplicate[0]?.id)
  expect(changes).toBe(1)
  const target = request.references[0]
  if (target === undefined) throw new Error('The exact target is supplied')
  const manual = await registry.addReference({ fromPageId: source.page.id, fromSpaceId: space.id,
    ...target, kind: 'output', createdBy: 'owner' })
  expect(manual.relationId).toBe(first[0]?.relationId)
  expect(manual.id).not.toBe(first[0]?.id)
  const [view] = registry.listReferences(space.id, 'owner', { fromPageId: source.page.id })
  expect(view?.claims).toHaveLength(2)
  expect(pool.media.get('space')?.tables.get('reference_relations')?.size).toBe(1)
  await registry.writeReferences({ ...request, mode: 'replace', references: [] })
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id })[0]?.claims.map(claim => claim.id)).toEqual([manual.id])
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true })[0]?.claims).toHaveLength(2)
})

it('keeps head, exact revisions, roles and opaque anchors distinct across canonical schema round trips', async () => {
  const { registry, space, source, output, request } = await fixture()
  const next = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Different working version' })
  await registry.writeReferences({ ...request, references: [
    { toPageId: output.page.id, toSpaceId: space.id, pin: 'head', anchor: null },
    ...[output.revision.id, next.id].map(pin => ({ toPageId: output.page.id, toSpaceId: space.id, pin, anchor: null })),
    ...['block', ' block'].map(anchor => ({ toPageId: output.page.id, toSpaceId: space.id, pin: next.id, anchor })),
  ] })
  await registry.writeReferences({ ...request, kind: 'input' })
  const views = registry.listReferences(space.id, 'owner', { fromPageId: source.page.id })
  expect(views).toHaveLength(6)
  expect(new Set(views.map(view => view.relationId)).size).toBe(6)
  for (const view of views) {
    const reloaded = referenceRelationRecord.parse(JSON.parse(JSON.stringify(view)))
    expect(canonicalReference(reloaded).id).toBe(view.relationId)
  }
})

it('retains exact revision and block pins and rejects a replacement batch with an invalid target', async () => {
  const { ctx, registry, pool, space, source, output, request } = await fixture()
  const revision = await registry.appendRevision(output.page.id, output.revision.id, {}, {
    blocks: [{ id: 'excerpt', type: 'paragraph', text: 'Exact evidence' }],
  })
  const pinned = { toPageId: output.page.id, toSpaceId: space.id, pin: revision.id }
  const block = { ...pinned, anchor: 'excerpt', anchorKind: 'block' as const }
  const range = { ...pinned, anchor: JSON.stringify({ unit: 'char', start: 0, end: 5 }), anchorKind: 'content' as const }
  const selected = await registry.writeReferences({ ...request, references: [block, range] })
  expect(selected).toHaveLength(2)
  expect(selected).toEqual(expect.arrayContaining([
    expect.objectContaining({ pin: revision.id, anchorKind: 'block', anchor: 'excerpt' }),
    expect.objectContaining({ pin: revision.id, anchorKind: 'content', anchor: range.anchor }),
  ]))

  const replacement = { ...request, mode: 'replace' as const }
  const before = registry.getPage(source.page.id)
  const history = () => registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true })
  const original = history()
  for (const [target, code, message] of [
    [{ ...block, anchor: 'absent' }, 'page/not-found', 'The reference block is unavailable in the selected revision.'],
    [{ ...block, anchor: null }, 'page/not-found', 'The reference block is unavailable in the selected revision.'],
    [{ ...range, anchor: '{' }, 'page/forbidden', 'The exact content anchor is malformed.'],
    [{ ...range, anchor: null }, 'page/forbidden', 'The exact content anchor is malformed.'],
    [{ ...range, anchor: '{}' }, 'page/forbidden', 'A content anchor requires a valid exact revision selection.'],
    [{ ...range, pin: 'head' }, 'page/forbidden', 'A content anchor requires a valid exact revision selection.'],
    [{ ...range, toSpaceId: 'other-space' }, 'page/forbidden',
      'A requested reference target revision is unavailable to the current actor.'],
  ] as const) {
    await expect(registry.writeReferences({ ...replacement, references: [range, target] }))
      .rejects.toMatchObject({ code, message })
  }
  await expect(registry.writeReferences({ ...replacement, fromSpaceId: 'other-space', references: [range] }))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'The reference source belongs to another space.' })
  expect(registry.getPage(source.page.id)).toEqual(before)
  expect(history()).toEqual(original)
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id })).toHaveLength(2)

  const explicit = await registry.addReference({ ...block, fromPageId: source.page.id, fromSpaceId: space.id,
    kind: 'cite', createdBy: 'owner' })
  expect(explicit).toMatchObject({ anchorKind: 'block', anchor: 'excerpt', pin: revision.id,
    claims: [{ owner: { kind: 'declaration', group: 'manual', scopeId: 'owner', principalId: 'owner' }, retractedAt: null }] })
  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  const restoredHistory = restored.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true })
  expect(restoredHistory).toHaveLength(3)
  expect(restoredHistory).toEqual(expect.arrayContaining([...original, explicit]))
})

it('limits execution declarations to their authorized source and selected input revision', async () => {
  const { registry, space, source, output, request } = await fixture()
  const selection = await registry.appendRevision(output.page.id, output.revision.id, {}, {
    blocks: [{ id: 'notes', type: 'toggle', text: 'Notes',
      children: [{ id: 'excerpt', type: 'paragraph', text: 'Exact excerpt' }] }],
  })
  const later = await registry.appendRevision(output.page.id, selection.id, { text: 'Unselected working copy' })
  await registry.transitionTask(source.page.id, 'queued', 'owner')
  const { workSet } = await registry.startRun({ taskPageId: source.page.id, ownerPrincipalId: 'worker', actorId: 'owner',
    readablePageIds: [output.page.id], inputRevisionIds: [{ pageId: output.page.id, revisionId: selection.id }], toolPreset: 'write' })
  const owner = { kind: 'declaration' as const, group: 'task-input' as const, principalId: 'owner', scopeId: workSet.id }
  const target = { toPageId: output.page.id, toSpaceId: space.id, pin: selection.id, anchor: 'excerpt', anchorKind: 'block' as const }
  const write = { ...request, kind: 'input' as const, owner, references: [target] }
  const saved = await registry.writeReferences(write)
  expect(saved).toMatchObject([{ pin: selection.id, anchor: 'excerpt', claims: [{ owner }] }])
  await expect(registry.writeReferences({ ...write, fromPageId: output.page.id }))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'the page is outside the current authorized execution scope' })
  await expect(registry.writeReferences({ ...write, mode: 'replace', references: [{ ...target, pin: later.id, anchor: null, anchorKind: null }] }))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'The target is outside the declaration delegation.' })
  const admin = await registry.inviteMember(space.id, null, 'Another administrator', 'admin', 'test-password')
  await expect(registry.writeReferences({ ...write, actorId: admin.principalId, owner: { ...owner, principalId: admin.principalId } }))
    .rejects.toMatchObject({ code: 'page/forbidden', message: 'The declaration delegation is unavailable.' })
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true }))
    .toMatchObject([{ pin: selection.id, claims: [{ owner, retractedAt: null }] }])
})

it('retains a head declaration during replacement until its author can read the old target again', async () => {
  const { ctx, registry, pool, space, source, output, request } = await fixture()
  const member = await registry.inviteMember(space.id, null, 'Declaration author', 'member', 'test-password')
  const share = { pageId: source.page.id, actorId: 'owner', granteePrincipalId: member.principalId,
    actions: ['read', 'write'] as const, expiresAt: null, previewId: null }
  await registry.share({ ...share, previewId: await registry.share(share) })
  const declaration = { ...request, actorId: member.principalId, kind: 'cite' as const,
    references: ['head', output.revision.id].map(pin => ({ toPageId: output.page.id, toSpaceId: space.id, pin, anchor: null })) }
  const saved = await registry.writeReferences(declaration)
  expect(saved.map(view => view.pin)).toEqual(['head', output.revision.id])
  await registry.setAudience(output.page.id, 'private', 'owner')

  const destination = await registry.createPage({ spaceId: space.id, title: 'Visible substitute', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Newly referenced result' })
  const replace = { ...declaration, mode: 'replace' as const,
    references: [{ toPageId: destination.page.id, toSpaceId: space.id, pin: destination.revision.id, anchor: null }] }
  const [substitute] = await registry.writeReferences(replace)
  if (substitute === undefined) throw new Error('The replacement declaration must be retained')
  expect(registry.listReferences(space.id, member.principalId, { fromPageId: source.page.id })).toEqual([substitute])
  const ownerView = registry.listReferences(space.id, 'owner', { fromPageId: source.page.id })
  expect(ownerView).toHaveLength(3)
  for (const { id, pin } of saved) {
    expect(ownerView.find(view => view.id === id)).toMatchObject({
      pin, claims: [{ id, owner: { principalId: member.principalId }, retractedAt: null }],
    })
  }

  const before = registry.getPage(source.page.id)
  const receipts = registry.listReceipts(space.id)
  for (let retry = 0; retry < 2; retry += 1) {
    expect(await registry.uncite('missing-claim-id', member.principalId)).toBe(false)
  }
  expect(registry.getPage(source.page.id)).toEqual(before)
  expect(registry.listReceipts(space.id)).toEqual(receipts)
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id })).toEqual(ownerView)

  await registry.setAudience(output.page.id, 'space', 'owner')
  expect(await registry.writeReferences(replace)).toEqual([substitute])
  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(restored.listReferences(space.id, 'owner', { fromPageId: source.page.id })).toEqual([substitute])
  const history = restored.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true })
  expect(history).toHaveLength(3)
  for (const { id, pin } of saved) {
    expect(history.find(view => view.id === id)).toMatchObject({
      pin, claims: [{ id, retractedBy: member.principalId, retractedAt: expect.any(String) as string }],
    })
  }
})

it('requires page read access for nested content links and page buttons and write access for task buttons', async () => {
  const { registry, space, source, output } = await fixture()
  const member = await registry.inviteMember(space.id, null, 'Block author', 'member', 'test-password')
  const document = await registry.createPage({ spaceId: space.id, actorId: member.principalId, title: 'Author document',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Previous revision' })
  await registry.setAudience(output.page.id, 'private', 'owner')
  const link = { id: 'link', type: 'linkedContent' as const, url: contentReferenceLink({ type: 'page', spaceId: space.id,
    pageId: output.page.id, revisionId: output.revision.id }), label: 'Exact output', display: 'reference' as const, width: 'full' as const }
  const open = { id: 'open', type: 'button' as const, label: 'Open output', action: { kind: 'open-page' as const, pageId: output.page.id } }
  const start = { id: 'start', type: 'button' as const, label: 'Start work', action: { kind: 'start-task' as const, taskPageId: source.page.id } }
  const nested = [{ id: 'details', type: 'toggle' as const, text: 'Details', children: [link] }]
  const edit = (blocks: Parameters<SpaceRegistry['editBlocks']>[2]) =>
    registry.editBlocks(document.page.id, document.revision.id, blocks, member.principalId)
  await expect(edit(nested)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(edit([open])).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(edit([start])).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.listRevisions(document.page.id)).toEqual([document.revision])
  expect(registry.listReferences(space.id, 'owner', { fromPageId: document.page.id, history: true })).toEqual([])

  await registry.setAudience(output.page.id, 'space', 'owner')
  const share = { pageId: source.page.id, actorId: 'owner', granteePrincipalId: member.principalId,
    actions: ['read', 'write'] as const, expiresAt: null, previewId: null }
  await registry.share({ ...share, previewId: await registry.share(share) })
  const revised = await edit([...nested, open, start])
  expect(revised.blocks).toEqual([...nested, open, start])
  expect(registry.listReferences(space.id, 'owner', { fromPageId: document.page.id })).toMatchObject([
    { toPageId: output.page.id, pin: output.revision.id, claims: [{ occurrence: { sourceRevisionId: revised.id } }] },
  ])
})

it('accepts a content link to a session without a page access check', async () => {
  const { registry, space } = await fixture()
  const document = await registry.createPage({ spaceId: space.id, actorId: 'owner', title: 'Session link',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Previous revision' })
  const link = { id: 'session', type: 'linkedContent' as const, url: contentReferenceLink({ type: 'session', sessionId: 'session-1' }),
    label: 'Session', display: 'reference' as const, width: 'full' as const }
  const revised = await registry.editBlocks(document.page.id, document.revision.id, [link], 'owner')
  expect(revised.blocks).toEqual([link])
})

it('keeps an active run’s evidence claim through refused replacement and closure', async () => {
  const { registry, space, source, request } = await fixture()
  await registry.transitionTask(source.page.id, 'queued', 'owner')
  const { run } = await registry.startRun({ taskPageId: source.page.id, ownerPrincipalId: 'worker', actorId: 'owner',
    readablePageIds: [], toolPreset: 'write' })
  const owner = { kind: 'run' as const, runId: run.id, taskId: source.page.id, role: 'artifact' as const }
  const [claim] = await registry.writeReferences({ ...request, owner })
  expect(claim?.claims).toEqual([expect.objectContaining({ owner })])
  await expect(registry.writeReferences({ ...request, owner: { ...owner, taskId: 'another-task' } }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.writeReferences({ ...request, owner, mode: 'replace' }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  await registry.setRunPhase(run.id, 'failed', null, { code: 'stopped', message: 'Worker stopped' })
  await expect(registry.writeReferences({ ...request, owner })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true }))
    .toEqual([expect.objectContaining({ claims: [expect.objectContaining({ owner, retractedAt: null })] })])
})

it('retains each exact body occurrence and groups backlinks once while older source revisions remain history', async () => {
  const { registry, space, source, output } = await fixture()
  const linked = `First [[${output.page.id}]], repeated [[${output.page.id}]].`
  const first = await registry.appendRevision(source.page.id, source.revision.id, { text: linked })
  const [relation] = registry.listReferences(space.id, 'owner', { fromPageId: source.page.id })
  expect(relation?.claims).toHaveLength(2)
  expect(relation?.claims.map(claim => claim.occurrence?.offset).sort((a, b) => (a ?? -1) - (b ?? -1)))
    .toEqual([linked.indexOf('[['), linked.lastIndexOf('[[')])
  expect(registry.backlinks(output.page.id)).toEqual([source.page.id])
  expect(registry.referenceSources(output.page.id, 'owner')).toMatchObject([{ fromPageId: source.page.id, claimCount: 2, versionCount: 1 }])
  await expect(registry.uncite(relation?.id ?? '', 'owner')).rejects.toMatchObject({ code: 'page/forbidden' })
  await registry.appendRevision(source.page.id, first.id, { text: `Now one [[${output.page.id}]].` })
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id })[0]?.claims).toHaveLength(1)
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true })[0]?.claims).toHaveLength(3)
})

async function acceptTwice(test: Awaited<ReturnType<typeof fixture>>) {
  const { registry, space, source, output } = test
  await registry.saveTask(source.page.id, 1, { objective: 'Retain exact output', acceptanceCriteria: 'Inspect its retained bytes', outputPageId: output.page.id })
  await registry.transitionTask(source.page.id, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: source.page.id, ownerPrincipalId: 'owner', actorId: 'owner',
    readablePageIds: [], toolPreset: 'write' })).run
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id, revisionId: output.revision.id,
    version: output.revision.id, evidence: 'Exact independently inspected bytes' }])
  await registry.submitRun(run.id)
  const first = await registry.acceptRun(run.id, 'owner', 'First independent inspection')
  const candidate = registry.getTaskEvidenceCandidate(source.page.id, 'owner')
  if (candidate === undefined) throw new Error('The selected immutable candidate is retained')
  const meta = registry.snapshot(space.id).taskMeta.find(item => item.pageId === source.page.id)
  if (meta === undefined) throw new Error('The task agreement is retained')
  await registry.saveTask(source.page.id, meta.revision, { acceptanceRuleId: 'review-successor' })
  registry.registerAcceptanceBaseline((_run, decision) => decision.ruleId === 'review-successor' ? decision.reviewedInputs : undefined)
  const second = await registry.revalidateRunAcceptance(run.id, 'owner', 'Successor independently inspected the same exact bytes', 'review-successor', {
    candidateId: candidate.id, artifacts: candidate.artifacts, reviewInputPins: candidate.inputPins, expectedAcceptanceDecisionId: first.id,
  })
  return { run, first, second }
}

it('shares one relation across registration, acceptance and reacceptance without allowing declaration replacement to delete their claims', async () => {
  const test = await fixture(), { run, first, second } = await acceptTwice(test)
  const { registry, space, source, request } = test
  const history = registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, kind: 'output', history: true })
  expect(history).toHaveLength(1)
  expect(history[0]?.claims).toHaveLength(3)
  const protectedClaim = history[0]?.claims.find(claim => claim.owner.kind === 'acceptance' && claim.owner.decisionId === first.id)
  if (protectedClaim === undefined) throw new Error('The predecessor decision assertion is retained')
  expect(protectedClaim.current).toBe(false)
  expect(history[0]?.claims.find(claim => claim.owner.kind === 'acceptance' && claim.owner.decisionId === second.id)?.current).toBe(true)
  await registry.writeReferences({ ...request, mode: 'replace', references: [] })
  await expect(registry.uncite(protectedClaim.id, 'owner')).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true })[0]?.claims).toHaveLength(3)
  expect(registry.getAcceptanceDecision(run.id)?.id).toBe(second.id)
})

it('limits replacement to the authenticated declaration scope and filters inaccessible versions before source counts', async () => {
  const { registry, space, source, output, request } = await fixture()
  const member = await registry.inviteMember(space.id, null, 'Member author', 'member', 'test-password')
  const share = { pageId: source.page.id, actorId: 'owner', granteePrincipalId: member.principalId,
    actions: ['read', 'write'] as const, expiresAt: null, previewId: null }
  await registry.share({ ...share, previewId: await registry.share(share) })
  await registry.writeReferences(request)
  const owner: Extract<ReferenceOwner, { kind: 'declaration' }> = { kind: 'declaration', group: 'task-output',
    scopeId: member.principalId, principalId: member.principalId }
  const own = await registry.writeReferences({ ...request, actorId: member.principalId, owner })
  await registry.writeReferences({ ...request, actorId: member.principalId, owner, mode: 'replace', references: [] })
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id })[0]?.claims).toHaveLength(1)
  expect(registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true })[0]?.claims.find(claim => claim.id === own[0]?.id)?.retractedAt)
    .not.toBeNull()
  await expect(registry.writeReferences({ ...request, actorId: member.principalId,
    owner: { kind: 'declaration', group: 'task-output', scopeId: 'owner', principalId: 'owner' } })).rejects.toMatchObject({ code: 'page/forbidden' })
  await registry.setAudience(output.page.id, 'private', 'owner')
  expect(registry.referenceSources(output.page.id, 'owner')[0]?.claimCount).toBe(1)
  expect(registry.listReferences(space.id, member.principalId, { fromPageId: source.page.id, history: true })).toEqual([])
})

it('migrates duplicate old rows to individual aliased claims, retains approval history and fences old formats', async () => {
  const test = await fixture(), { run, first, second } = await acceptTwice(test)
  const { pool, ctx, space, source, output } = test
  await ctx.fiber.dispose()
  const medium = pool.media.get('space')
  if (medium === undefined) throw new Error('The predecessor medium is retained')
  const row = { fromPageId: source.page.id, fromSpaceId: space.id, toPageId: output.page.id, toSpaceId: space.id,
    kind: 'output', pin: output.revision.id, anchor: null, createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'owner' }
  const legacy = new Map([['legacy-random', row], [`${first.id}:${output.page.id}`, row], [`${second.id}:${output.page.id}`, row]])
  medium.tables.set('references', legacy)
  for (const table of ['reference_relations', 'reference_claims', 'reference_aliases', 'reference_migrations']) medium.tables.delete(table)
  pool.versions.set('space', 1)
  const receipts = structuredClone(medium.tables.get('acceptances')), tasks = structuredClone(medium.tables.get('task_meta'))
  const restored = await boot(pool)
  expect(pool.versions.get('space')).toBe(2)
  expect(pool.media.get('space')?.tables.get('references')).toEqual(legacy)
  expect(pool.media.get('space')?.tables.get('acceptances')).toEqual(receipts)
  expect(pool.media.get('space')?.tables.get('task_meta')).toEqual(tasks)
  const views = restored.registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true })
  expect(views).toHaveLength(1)
  expect(views[0]?.claims.flatMap(claim => claim.legacyIds).sort()).toEqual([...legacy.keys()].sort())
  await expect(restored.registry.uncite(`${first.id}:${output.page.id}`, 'owner')).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(restored.registry.uncite('legacy-random', 'owner')).resolves.toBe(true)
  expect(restored.registry.getAcceptanceDecision(run.id)?.id).toBe(second.id)
  expect(pool.media.get('space')?.tables.get('references')).toEqual(legacy)
  await restored.ctx.fiber.dispose()
  const backend = new MemoryStorageBackend(pool)
  await expect(backend.kv.open({ name: 'space', version: 1, tables: ['references'], hasGlobal: false }))
    .rejects.toMatchObject({ code: 'version-mismatch' })
  const again = await boot(pool)
  expect(again.registry.listReferences(space.id, 'owner', { fromPageId: source.page.id, history: true })[0]?.claims).toHaveLength(views[0]?.claims.length ?? 0)
})

it('keeps all old rows and the predecessor stamp on migration failure, then retries atomically', async () => {
  const test = await fixture(), { pool, ctx } = test
  await ctx.fiber.dispose()
  const medium = pool.media.get('space')
  if (medium === undefined) throw new Error('The predecessor is retained')
  pool.versions.set('space', 1)
  for (const table of ['reference_relations', 'reference_claims', 'reference_aliases', 'reference_migrations']) medium.tables.delete(table)
  const before = structuredClone(medium.tables)
  const holder = new Context(); contexts.push(holder)
  await holder.plugin(Storage)
  holder.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(holder, { backend: 'memory', routes: {} })
  pool.failNextWrites = 1
  await expect(facility.open(spaceDomainSpec, spaceReferenceMigration)).rejects.toThrow('injected write failure')
  expect(pool.versions.get('space')).toBe(1)
  expect(medium.tables).toEqual(before)
  const restored = await facility.open(spaceDomainSpec, spaceReferenceMigration)
  expect(pool.versions.get('space')).toBe(2)
  await restored.close()
})

it('keeps proven obsolete verification sources and their children in history without retracting their declarations', async () => {
  const test = await fixture(), { registry, facility, space, source, output, request } = test
  const child = await registry.createPage({ spaceId: space.id, parentId: source.page.id, title: 'Retained report appendix',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.writeReferences(request)
  await registry.addReference({ fromPageId: child.page.id, fromSpaceId: space.id, toPageId: output.page.id,
    toSpaceId: space.id, pin: output.revision.id, kind: 'cite', anchor: null, createdBy: 'owner' })
  const domain = facility.get('space')
  if (domain === undefined) throw new Error('The Space domain is open')
  const targetId = VerificationTargetId('proven-target'), caseId = VerificationCaseId('historical-case')
  await domain.table('verification_targets').put(targetId, { projectId: source.page.id, spaceId: space.id, kind: 'delivery',
    milestoneId: null, pageId: source.page.id, currentCaseId: caseId, createdAt: source.page.createdAt })
  await domain.table('verification_aliases').put(source.page.id, { targetId, caseId, projectRunId: 'retained-project-run', planVersion: 1 })
  expect(registry.referenceSources(output.page.id, 'owner')).toHaveLength(2)
  const target = verificationTargetRecord.parse(domain.table('verification_targets').get(targetId))
  await domain.table('verification_targets').put(targetId, { ...target,
    currentCaseId: VerificationCaseId('selected-successor-case') })
  expect(registry.referenceSources(output.page.id, 'owner')).toEqual([])
  const history = registry.referenceSources(output.page.id, 'owner', { history: true })
  expect(history).toHaveLength(2)
  const claims = history.flatMap(group => group.relations.flatMap(relation => relation.claims))
  expect(claims.every(claim => !claim.current && claim.retractedAt === null)).toBe(true)
  const selectedCaseId = VerificationCaseId('selected-successor-case')
  await domain.table('verification_cases').put(selectedCaseId, { targetId, taskId: source.page.id, spec: null,
    legacyPlanVersion: 2, legacyDecisionId: null, maxAttempts: 2, createdAt: source.page.createdAt })
  const relation = canonicalReference({ fromPageId: source.page.id, fromSpaceId: space.id, toPageId: output.page.id,
    toSpaceId: space.id, kind: 'output', pin: output.revision.id, anchor: null, anchorKind: null })
  await domain.table('reference_claims').put('precise-case-claim', referenceClaimRecord.parse({ relationId: relation.id,
    owner: { kind: 'verification-case', caseId: selectedCaseId, taskId: source.page.id },
    createdAt: source.page.createdAt, createdBy: 'owner' }))
  expect(registry.referenceSources(output.page.id, 'owner')[0]?.relations[0]?.claims.map(claim => claim.owner.kind))
    .toEqual(['verification-case'])
  await acceptTwice(test)
  const currentClaims = registry.referenceSources(output.page.id, 'owner').flatMap(group => group.relations.flatMap(row => row.claims))
  expect(new Set(currentClaims.map(claim => claim.owner.kind))).toEqual(new Set(['run', 'acceptance', 'verification-case']))
  expect(currentClaims.every(claim => claim.current)).toBe(true)
})
