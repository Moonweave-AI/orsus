/** Selected task evidence stays immutable through shared-page edits, retries, and native receipt recovery. */
import { createHash } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { TaskEvidenceCandidateId, type RunArtifactRecord, type TaskEvidenceCandidate,
  type TaskEvidenceInputBinding } from '../src/index.ts'
import { acceptanceRecord, taskMetaRecord, type RevisionRecord } from '../src/spec.ts'
import { makeTaskEvidenceCandidate, taskEvidenceCandidateRecord, type TaskEvidenceCandidateSelection } from '../src/task-candidate.ts'
import { structuredPlan } from '../src/workstreams.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

async function boot(pool = new MemoryMediaPool()) {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility); ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  return { ctx, registry: ctx.spaceRegistry, pool }
}

function selected(registry: SpaceRegistry, taskId: string): TaskEvidenceCandidate {
  const candidate = registry.getTaskEvidenceCandidate(taskId, 'owner')
  if (candidate === undefined) throw new Error('Submitted evidence must have an immutable selection')
  return candidate
}

function artifactAt(artifact: RunArtifactRecord, revision: RevisionRecord & { id: string }): RunArtifactRecord {
  return { ...artifact, revisionId: revision.id, version: revision.id, mediaType: revision.mediaType,
    digest: revision.digest ?? (revision.text === null ? null : createHash('sha256').update(revision.text).digest('hex')) }
}

async function task(registry: SpaceRegistry, spaceId: string, title: string, outputPageId: string,
  pins: readonly { pageId: string; revisionId: string }[] = [], inputBindings?: readonly TaskEvidenceInputBinding[], sessionId?: string) {
  const page = await registry.createPage({ spaceId, title, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.saveTask(page.page.id, 1, { objective: title, acceptanceCriteria: 'Exact selected evidence supports the claim', outputPageId })
  await registry.transitionTask(page.page.id, 'queued', 'owner')
  const started = await registry.startRun({ taskPageId: page.page.id, ownerPrincipalId: 'worker', toolPreset: 'write',
    readablePageIds: [...new Set(pins.map(pin => pin.pageId))], inputRevisionIds: pins,
    ...(sessionId === undefined ? {} : { hold: true }),
    ...(inputBindings === undefined ? {} : { inputBindings }) })
  if (sessionId !== undefined) {
    await registry.attachRunSession(started.run.id, sessionId)
    await registry.activateRun(started.run.id)
  }
  return { taskId: page.page.id, runId: started.run.id }
}

async function register(registry: SpaceRegistry, runId: string, pageId: string, revisionId: string) {
  await registry.registerRunArtifacts(runId, 'owner', [{ kind: 'page', pageId, revisionId, version: revisionId,
    evidence: 'Independent reviewer must inspect this exact retained output' }])
}

async function approveSuccessor(registry: SpaceRegistry, taskId: string, runId: string, ruleId: string,
  candidate: TaskEvidenceCandidate) {
  const agreement = registry.snapshot(registry.getRun(runId).spaceId).taskMeta.find(item => item.pageId === taskId)
  if (agreement === undefined) throw new Error('The task agreement must be retained')
  const previous = registry.getAcceptanceDecision(runId)
  if (previous === undefined) throw new Error('Successor approval needs its original independent receipt')
  await registry.saveTask(taskId, agreement.revision, { acceptanceRuleId: ruleId })
  registry.registerAcceptanceBaseline((_run, decision) => decision.ruleId === ruleId ? decision.reviewedInputs : undefined)
  return registry.revalidateRunAcceptance(runId, 'owner', 'Independently inspected the selected exact evidence', ruleId, {
    candidateId: candidate.id, artifacts: candidate.artifacts, reviewInputPins: candidate.inputPins,
    expectedAcceptanceDecisionId: previous.id,
  })
}

it('serializes competing run controls and keeps the revision on a denied reservation', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Run control')
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const { runId } = await task(registry, space.id, 'Producer', output.page.id)
  const initial = registry.getRun(runId)
  const denied = new Error('write authority was revoked')
  await expect(registry.reserveRunControl(runId, {
    expectedRevision: initial.revision,
    authorize: () => { throw denied },
  })).rejects.toBe(denied)
  expect(registry.getRun(runId)).toEqual(initial)

  const attempts = await Promise.allSettled([
    registry.reserveRunControl(runId, { expectedRevision: initial.revision }),
    registry.reserveRunControl(runId, { expectedRevision: initial.revision }),
  ])
  expect(attempts).toEqual(expect.arrayContaining([
    expect.objectContaining({ status: 'fulfilled', value: expect.objectContaining({ revision: initial.revision + 1 }) as object }),
    expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ code: 'page/revision-conflict' }) as object }),
  ]))
  expect(registry.getRun(runId)).toEqual({ ...initial, revision: initial.revision + 1 })
})

it('publishes submission, task state and canonical evidence together, with no cache publication on failure', async () => {
  const { registry, pool, ctx } = await boot(), space = await registry.createSpace('Atomic selected submission')
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Result' })
  const attempt = await task(registry, space.id, 'Producer', output.page.id)
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  pool.beforeBatch = async (mutations) => {
    if (!mutations.some(item => item.operation === 'put' && item.table === 'task_evidence_candidates')) return
    delete pool.beforeBatch
    throw new Error('injected candidate write failure')
  }
  await expect(registry.submitRun(attempt.runId)).rejects.toThrow('injected candidate write failure')
  expect(registry.getRun(attempt.runId).phase).toBe('running')
  expect(registry.getPage(attempt.taskId)?.status).toBe('running')
  expect(registry.getTaskEvidenceCandidate(attempt.taskId, 'owner')).toBeUndefined()
  expect(pool.media.get('space')?.tables.get('task_evidence_candidates')?.size ?? 0).toBe(0)
  await registry.submitRun(attempt.runId)
  const candidate = selected(registry, attempt.taskId)
  expect(candidate.artifacts).toMatchObject([{ revisionId: output.revision.id }])
  const { id, createdAt, ...evidence } = candidate
  expect(makeTaskEvidenceCandidate(evidence, '2099-01-01T00:00:00.000Z').id).toBe(id)
  expect(makeTaskEvidenceCandidate(candidate, createdAt).id).toBe(id)
  const before = registry.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.revision
  let selectedEvents = 0
  ctx.on('space/changed', (event) => {
    if (event.reason === 'task-evidence-selected' || event.reason === 'run-submitted') selectedEvents += 1
  })
  expect(await registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: id })).toEqual(candidate)
  await registry.submitRun(attempt.runId)
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.revision).toBe(before)
  expect(selectedEvents).toBe(0)
})

it('CAS-selects working evidence before review and rejects old approval without modifying historical receipts', async () => {
  const { registry, pool } = await boot(), space = await registry.createSpace('Review selection CAS')
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'First' })
  const attempt = await task(registry, space.id, 'Producer', output.page.id)
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  await registry.submitRun(attempt.runId)
  const original = selected(registry, attempt.taskId)
  const receipt = await registry.acceptRun(attempt.runId, 'owner', 'Independently verified first result')
  const next = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Explicit working revision' })
  const artifact = original.artifacts[0]
  if (artifact === undefined) throw new Error('The selected output is required')
  pool.beforeBatch = async (mutations) => {
    if (!mutations.some(item => item.operation === 'put' && item.table === 'task_evidence_candidates')) return
    delete pool.beforeBatch
    throw new Error('injected candidate write failure')
  }
  await expect(registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: original.id,
    artifacts: [artifactAt(artifact, next)] })).rejects.toThrow('injected candidate write failure')
  expect(selected(registry, attempt.taskId)).toEqual(original)
  const candidate = await registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: original.id,
    artifacts: [artifactAt(artifact, next)] })
  expect(candidate.id).not.toBe(original.id)
  await expect(registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: original.id }))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  const meta = registry.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)
  if (meta === undefined) throw new Error('The task agreement is required')
  await registry.saveTask(attempt.taskId, meta.revision, { acceptanceRuleId: 'old-review' })
  await expect(registry.revalidateRunAcceptance(attempt.runId, 'owner', 'Old review did not inspect new evidence', 'old-review', {
    candidateId: original.id, artifacts: original.artifacts, reviewInputPins: original.inputPins, expectedAcceptanceDecisionId: receipt.id,
  })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(registry.getAcceptanceDecision(attempt.runId)).toEqual(receipt)
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.currentAcceptance)
    .toEqual({ current: false, reason: 'artifact_changed' })
  await registry.appendRevision(output.page.id, next.id, { text: 'Later unselected working bytes' })
  await approveSuccessor(registry, attempt.taskId, attempt.runId, 'new-review', candidate)
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.currentAcceptance?.current).toBe(true)
  expect(registry.getTaskWorkingCopyDrift(attempt.taskId, 'owner')).toMatchObject({ changed: true, outputPageIds: [output.page.id] })
  expect(registry.getTaskEvidenceCandidate(attempt.taskId, 'owner', original.id)).toEqual(original)
})

it('keeps shared-page outputs and frozen feedback accepted while following only explicitly accepted producer contributions', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Shared page contributions')
  const shared = await registry.createPage({ spaceId: space.id, title: 'Shared', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'T4 contribution' })
  const feedbackOutput = await registry.createPage({ spaceId: space.id, title: 'T1 output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'T1 fix' })
  const t4 = await task(registry, space.id, 'T4', shared.page.id)
  await register(registry, t4.runId, shared.page.id, shared.revision.id); await registry.submitRun(t4.runId)
  await registry.acceptRun(t4.runId, 'owner', 'Independently verified T4 contribution')
  const t1 = await task(registry, space.id, 'T1 frozen feedback', feedbackOutput.page.id,
    [{ pageId: shared.page.id, revisionId: shared.revision.id }])
  await register(registry, t1.runId, feedbackOutput.page.id, feedbackOutput.revision.id); await registry.submitRun(t1.runId)
  await registry.acceptRun(t1.runId, 'owner', 'Independently verified fixed feedback evidence')
  const source = selected(registry, t4.taskId).artifacts[0]
  if (source === undefined) throw new Error('T4 contribution must be retained')
  const t5 = await task(registry, space.id, 'T5 integration', shared.page.id,
    [{ pageId: shared.page.id, revisionId: shared.revision.id }], [{ kind: 'task-output', producerTaskId: t4.taskId,
      pageId: source.pageId, revisionId: source.revisionId, digest: source.digest, mediaType: source.mediaType }])
  const integrated = await registry.appendRevision(shared.page.id, shared.revision.id, { text: 'T5 integrated contribution' })
  await register(registry, t5.runId, shared.page.id, integrated.id); await registry.submitRun(t5.runId)
  await registry.acceptRun(t5.runId, 'owner', 'Independently verified T5 contribution against accepted T4')
  const current = (taskId: string) => registry.snapshot(space.id).taskMeta.find(item => item.pageId === taskId)?.currentAcceptance
  expect([t1, t4, t5].map(item => current(item.taskId)?.current)).toEqual([true, true, true])
  expect(registry.getTaskWorkingCopyDrift(t1.taskId, 'owner')).toMatchObject({ inputPageIds: [shared.page.id] })
  expect(registry.getTaskWorkingCopyDrift(t4.taskId, 'owner')).toMatchObject({ outputPageIds: [shared.page.id] })
  expect(selected(registry, t4.taskId).artifacts[0]?.revisionId).toBe(shared.revision.id)
  expect(selected(registry, t5.taskId).artifacts[0]?.revisionId).toBe(integrated.id)
  const newer = await registry.appendRevision(shared.page.id, integrated.id, { text: 'New independently selected T4 contribution' })
  const originalT4 = selected(registry, t4.taskId)
  const newT4 = await registry.selectTaskEvidenceCandidate(t4.runId, 'owner', { expectedCandidateId: originalT4.id,
    artifacts: [artifactAt(source, newer)] })
  expect(current(t5.taskId)?.current).toBe(true)
  await approveSuccessor(registry, t4.taskId, t4.runId, 'new-t4-review', newT4)
  expect(current(t1.taskId)?.current).toBe(true)
  expect(current(t5.taskId)).toEqual({ current: false, reason: 'recheck_required' })
  const oldT5 = selected(registry, t5.taskId)
  const refreshed = await registry.refreshTaskEvidenceDependencies(t5.runId, 'owner', { expectedCandidateId: oldT5.id })
  expect(refreshed.artifacts).toEqual(oldT5.artifacts)
  expect(refreshed.inputPins[0]?.revisionId).toBe(newer.id)
  expect(current(t5.taskId)).toEqual({ current: false, reason: 'recheck_required' })
  await approveSuccessor(registry, t5.taskId, t5.runId, 'new-t5-review', refreshed)
  expect([t1, t4, t5].map(item => current(item.taskId)?.current)).toEqual([true, true, true])
  await approveSuccessor(registry, t4.taskId, t4.runId, 'same-t4-content-new-review', newT4)
  expect(current(t5.taskId)?.current).toBe(true)
  const equivalent = await registry.appendRevision(shared.page.id, newer.id, { text: newer.text })
  const identicalT4 = await registry.selectTaskEvidenceCandidate(t4.runId, 'owner', { expectedCandidateId: newT4.id,
    artifacts: [artifactAt(source, equivalent)] })
  await approveSuccessor(registry, t4.taskId, t4.runId, 'identical-t4-content-new-version', identicalT4)
  expect(current(t5.taskId)?.current).toBe(true)
})

it('repairs digest-bearing legacy candidate identity only from native proof and keeps it stable across another restart', async () => {
  const { registry, pool, ctx } = await boot(), space = await registry.createSpace('Legacy native approval')
  const source = await registry.createPage({ spaceId: space.id, title: 'Feedback', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Reviewed feedback' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Reviewed output' })
  const attempt = await task(registry, space.id, 'Legacy', output.page.id, [{ pageId: source.page.id, revisionId: source.revision.id }])
  await register(registry, attempt.runId, output.page.id, output.revision.id); await registry.submitRun(attempt.runId)
  const receipt = await registry.acceptRun(attempt.runId, 'owner', 'Original independent native conclusion')
  const original = selected(registry, attempt.taskId)
  const originalRun = registry.getRun(attempt.runId)
  const baseline = [...original.inputPins.map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId, digest: 'native-source-proof' })),
    { pageId: output.page.id, revisionId: output.revision.id, digest: 'native-output-context-proof' }]
  const legacyEvidence = { taskId: attempt.taskId, runId: attempt.runId, requirementDigest: original.requirementDigest,
    artifacts: original.artifacts, inputPins: baseline.map(pin => ({ ...pin, anchor: null })), inputBindings: [] }
  const serialized = JSON.stringify(legacyEvidence, (_key, value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)
  const legacyId = TaskEvidenceCandidateId(createHash('sha256').update(serialized).digest('hex'))
  const legacyCandidate = { ...legacyEvidence, createdAt: original.createdAt }
  const normalized = makeTaskEvidenceCandidate(legacyEvidence, original.createdAt)
  expect(normalized.id).not.toBe(legacyId)
  expect(makeTaskEvidenceCandidate(taskEvidenceCandidateRecord.parse(normalized), normalized.createdAt).id).toBe(normalized.id)
  await ctx.fiber.dispose()
  const medium = pool.media.get('space'), metaRows = medium?.tables.get('task_meta'), acceptances = medium?.tables.get('acceptances')
  if (metaRows === undefined || acceptances === undefined) throw new Error('Retained native approval must be durable')
  const { candidateId: _candidateId, ...meta } = taskMetaRecord.parse(metaRows.get(attempt.taskId))
  metaRows.set(attempt.taskId, { ...meta, candidateId: legacyId,
    acceptedBy: 'automation:legacy-review', acceptanceRuleId: 'legacy-review' })
  const sparse = acceptanceRecord.parse({ runId: attempt.runId, acceptedBy: 'automation:legacy-review', acceptedAt: receipt.acceptedAt,
    basis: receipt.basis, ruleId: 'legacy-review' })
  acceptances.set(receipt.id, sparse); medium?.tables.get('task_evidence_candidates')?.clear()
  medium?.tables.get('task_evidence_candidates')?.set(legacyId, legacyCandidate)
  const restoredContext = await boot(pool), restored = restoredContext.registry
  await restored.appendRevision(source.page.id, source.revision.id, { text: 'Later shared feedback bytes' })
  const current = () => restored.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.currentAcceptance
  expect(current()).toEqual({ current: false, reason: 'evidence_missing' })
  const selection = { expectedCandidateId: legacyId, expectedAcceptanceDecisionId: receipt.id }
  expect(await restored.adoptAcceptedTaskEvidenceCandidate(attempt.runId, 'owner', selection)).toBeUndefined()
  expect(current()?.current).toBe(false)
  const proof: Parameters<SpaceRegistry['registerAcceptanceBaseline']>[0] = (run, decision, agreement) => {
    if (decision.ruleId !== 'legacy-review' || run.id !== original.runId || agreement.acceptanceCriteria !== meta.acceptanceCriteria
      || JSON.stringify(run.artifacts) !== JSON.stringify(originalRun.artifacts)) return undefined
    return baseline
  }
  restored.registerAcceptanceBaseline(proof)
  const adopted = await restored.adoptAcceptedTaskEvidenceCandidate(attempt.runId, 'owner', selection)
  expect(adopted?.id).not.toBe(legacyId)
  expect(adopted?.inputPins).toEqual(baseline.map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId, anchor: null })))
  expect(current()).toEqual({ current: true, reason: null })
  expect(restored.getAcceptanceDecision(attempt.runId)).toEqual({ id: receipt.id, ...sparse })
  expect(restored.getRun(attempt.runId).endedAt).toBe(receipt.acceptedAt)
  expect(restored.snapshot(space.id).acceptances).toHaveLength(1)
  expect(pool.media.get('space')?.tables.get('task_evidence_candidates')?.get(legacyId)).toEqual(legacyCandidate)
  await restoredContext.ctx.fiber.dispose()
  const restarted = (await boot(pool)).registry
  restarted.registerAcceptanceBaseline(proof)
  expect(selected(restarted, attempt.taskId)).toEqual(adopted)
  expect(restarted.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.currentAcceptance)
    .toEqual({ current: true, reason: null })
})

it('serializes competing candidate selections and publishes exactly one successor', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Concurrent selection')
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Original' })
  const attempt = await task(registry, space.id, 'Concurrent producer', output.page.id)
  await register(registry, attempt.runId, output.page.id, output.revision.id); await registry.submitRun(attempt.runId)
  const original = selected(registry, attempt.taskId), artifact = original.artifacts[0]
  if (artifact === undefined) throw new Error('The original artifact is required')
  const first = await registry.appendRevision(output.page.id, output.revision.id, { text: 'First selection' })
  const second = await registry.appendRevision(output.page.id, first.id, { text: 'Second selection' })
  const results = await Promise.allSettled([
    registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: original.id, artifacts: [artifactAt(artifact, first)] }),
    registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: original.id, artifacts: [artifactAt(artifact, second)] }),
  ])
  expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
  expect(selected(registry, attempt.taskId).artifacts[0]?.revisionId).toBe(first.id)
  expect(registry.getTaskEvidenceCandidate(attempt.taskId, 'owner', original.id)).toEqual(original)
})

it('refuses changes to submitted evidence that cannot identify the exact outputs and inputs', async () => {
  const { ctx, registry, pool } = await boot(), space = await registry.createSpace('Candidate evidence refusals')
  const createEvidence = (spaceId: string, title: string) => registry.createPage({ spaceId, title, kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: title })
  const source = await createEvidence(space.id, 'Independently reviewed source')
  const report = await createEvidence(space.id, 'Submitted report')
  const alternative = await createEvidence(space.id, 'Other report destination')
  const otherSpace = await registry.createSpace('Other evidence')
  const foreign = await createEvidence(otherSpace.id, 'Foreign source')
  const producer = await task(registry, space.id, 'Produce source', source.page.id)
  await register(registry, producer.runId, source.page.id, source.revision.id)
  await registry.submitRun(producer.runId)
  const producerDecision = await registry.acceptRun(producer.runId, 'owner', 'Checked exact source')
  const acceptedSource = selected(registry, producer.taskId).artifacts[0]
  if (acceptedSource === undefined) throw new Error('The accepted source is required')
  const sourcePin = { pageId: source.page.id, revisionId: source.revision.id }
  const binding = { ...sourcePin, kind: 'task-output', producerTaskId: producer.taskId,
    digest: acceptedSource.digest, mediaType: acceptedSource.mediaType } satisfies TaskEvidenceInputBinding
  const attempt = await task(registry, space.id, 'Write report', report.page.id, [sourcePin], [binding])
  await register(registry, attempt.runId, report.page.id, report.revision.id)
  await registry.submitRun(attempt.runId)
  const original = selected(registry, attempt.taskId), artifact = original.artifacts[0]
  if (artifact === undefined) throw new Error('The submitted report is required')
  const laterSource = await registry.appendRevision(source.page.id, source.revision.id, { text: 'Unreviewed replacement' })
  const unreviewedPin = { pageId: source.page.id, revisionId: laterSource.id }
  const unreviewedArtifact = artifactAt(acceptedSource, laterSource)
  const base = { expectedCandidateId: original.id }
  const refusals: readonly [TaskEvidenceCandidateSelection, string, string][] = [
    [{ ...base, artifacts: [artifactAt({ ...artifact, pageId: alternative.page.id }, alternative.revision)] },
      'page/revision-conflict', 'exact submitted output destinations'],
    [{ ...base, artifacts: [{ ...artifact, digest: unreviewedArtifact.digest }] },
      'page/revision-conflict', 'retained digest does not match'],
    [{ ...base, inputPins: [] }, 'page/revision-conflict', 'every submitted input page'],
    [{ ...base, inputPins: [sourcePin, { pageId: foreign.page.id, revisionId: foreign.revision.id }] },
      'page/revision-conflict', 'exact candidate input is unavailable'],
    [{ ...base, inputPins: [unreviewedPin], inputBindings: [{ ...binding, ...unreviewedPin, digest: unreviewedArtifact.digest }] },
      'dependency', 'exact available accepted producer artifact'],
  ]
  const retained = (reader: SpaceRegistry) => ({
    candidate: selected(reader, attempt.taskId),
    run: reader.getRun(attempt.runId),
    task: reader.getPage(attempt.taskId),
    references: reader.listReferences(space.id, 'owner', { fromPageId: attempt.taskId, history: true }),
    decision: reader.getAcceptanceDecision(attempt.runId),
  })
  const submitted = retained(registry)
  for (const [selection, code, message] of refusals) {
    await expect(registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', selection))
      .rejects.toMatchObject({ code, message: expect.stringContaining(message) as string })
    expect(retained(registry)).toEqual(submitted)
  }

  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(retained(restored)).toEqual(submitted)
  expect(restored.getAcceptanceDecision(producer.runId)).toEqual(producerDecision)
  const decision = await restored.acceptRun(attempt.runId, 'owner', 'Reviewed the original report and source')
  expect(decision).toMatchObject({ candidateId: original.id, artifacts: original.artifacts, reviewedInputs: [sourcePin] })
})

it('refuses rework when a task page is in review but its producer attempt is still running', async () => {
  const { ctx, registry, pool } = await boot(), space = await registry.createSpace('Active producer rework')
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Retained producer output' })
  const sessionId = 'active-producer'
  const attempt = await task(registry, space.id, 'Produce result', output.page.id, [], undefined, sessionId)
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  await registry.transitionTask(attempt.taskId, 'review', 'owner')
  const retained = (reader: SpaceRegistry) => ({
    task: reader.getPage(attempt.taskId),
    run: reader.getRun(attempt.runId),
    output: reader.getPage(output.page.id),
    revisions: reader.listRevisions(output.page.id),
    references: reader.listReferences(space.id, 'owner', { fromPageId: attempt.taskId, history: true }),
    candidate: reader.getTaskEvidenceCandidate(attempt.taskId, 'owner'),
  })
  const before = retained(registry)
  expect(before.task?.status).toBe('review')
  expect(before.run).toMatchObject({ phase: 'running', endedAt: null, sessionId, artifacts: [{ revisionId: output.revision.id }] })
  expect(before.candidate).toBeUndefined()
  await expect(registry.reworkTask(attempt.taskId, 'owner'))
    .rejects.toMatchObject({ code: 'illegal-transition', message: 'the current attempt must finish before rework' })
  expect(retained(registry)).toEqual(before)

  await ctx.fiber.dispose()
  expect(retained((await boot(pool)).registry)).toEqual(before)
})

it('allows rework only after submission and refuses more artifacts on the closed attempt', async () => {
  const { ctx, registry, pool } = await boot(), space = await registry.createSpace('Evidence rework')
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'First attempt' })
  const attempt = await task(registry, space.id, 'Produce result', output.page.id)
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  const running = registry.getRun(attempt.runId)
  await expect(registry.reworkTask(attempt.taskId, 'owner'))
    .rejects.toMatchObject({ code: 'illegal-transition', message: expect.stringContaining('only a failed or submitted task') as string })
  await expect(registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: null }))
    .rejects.toMatchObject({ code: 'illegal-transition', message: expect.stringContaining('Only submitted task evidence') as string })
  expect(registry.getRun(attempt.runId)).toEqual(running)
  expect(registry.getPage(attempt.taskId)?.status).toBe('running')
  expect(registry.getTaskEvidenceCandidate(attempt.taskId, 'owner')).toBeUndefined()

  await registry.submitRun(attempt.runId)
  const original = selected(registry, attempt.taskId)
  expect(await registry.reworkTask(attempt.taskId, 'owner')).toMatchObject({ status: 'rework' })
  const closed = registry.getRun(attempt.runId)
  expect(closed).toMatchObject({ phase: 'submitted', endedAt: expect.any(String) as string })
  const newOutput = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Working revision for the next attempt' })
  const artifact = { kind: 'page', pageId: output.page.id, revisionId: newOutput.id, version: newOutput.id,
    evidence: 'A new report version' } as const
  expect(() => { registry.validateRunArtifacts(attempt.runId, 'owner', [artifact]) })
    .toThrow('a closed attempt cannot receive candidate artifacts')
  await expect(registry.registerRunArtifacts(attempt.runId, 'owner', [artifact]))
    .rejects.toMatchObject({ code: 'illegal-transition', message: 'a closed attempt cannot receive candidate artifacts' })
  expect(registry.getRun(attempt.runId)).toEqual(closed)

  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(restored.getRun(attempt.runId)).toEqual(closed)
  expect(restored.getPage(attempt.taskId)?.status).toBe('rework')
  expect(restored.getTaskEvidenceCandidate(attempt.taskId, 'owner', original.id)).toEqual(original)
  expect(restored.getAcceptanceDecision(attempt.runId)).toBeUndefined()
})

it('rejects cycles through selected accepted producer evidence without replacing either selection', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Evidence dependency cycles')
  const aOutput = await registry.createPage({ spaceId: space.id, title: 'A output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'A' })
  const bOutput = await registry.createPage({ spaceId: space.id, title: 'B output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'B' })
  const a = await task(registry, space.id, 'A', aOutput.page.id)
  await register(registry, a.runId, aOutput.page.id, aOutput.revision.id); await registry.submitRun(a.runId)
  await registry.acceptRun(a.runId, 'owner', 'Independently checked A')
  const aCandidate = selected(registry, a.taskId), aArtifact = aCandidate.artifacts[0]
  if (aArtifact === undefined) throw new Error('Accepted A output is required')
  const b = await task(registry, space.id, 'B', bOutput.page.id, [{ pageId: aArtifact.pageId, revisionId: aArtifact.revisionId }],
    [{ kind: 'task-output', producerTaskId: a.taskId, pageId: aArtifact.pageId, revisionId: aArtifact.revisionId,
      digest: aArtifact.digest, mediaType: aArtifact.mediaType }])
  await register(registry, b.runId, bOutput.page.id, bOutput.revision.id); await registry.submitRun(b.runId)
  await registry.acceptRun(b.runId, 'owner', 'Independently checked B against A')
  const bCandidate = selected(registry, b.taskId), bArtifact = bCandidate.artifacts[0]
  if (bArtifact === undefined) throw new Error('Accepted B output is required')
  await expect(registry.selectTaskEvidenceCandidate(a.runId, 'owner', { expectedCandidateId: aCandidate.id,
    inputPins: [{ pageId: bArtifact.pageId, revisionId: bArtifact.revisionId }], inputBindings: [{ kind: 'task-output',
      producerTaskId: b.taskId, pageId: bArtifact.pageId, revisionId: bArtifact.revisionId,
      digest: bArtifact.digest, mediaType: bArtifact.mediaType }] }))
    .rejects.toMatchObject({ code: 'dependency' })
  expect(selected(registry, a.taskId)).toEqual(aCandidate)
  expect(selected(registry, b.taskId)).toEqual(bCandidate)
})

it('redacts inaccessible working-page drift from both snapshot and direct reader projections', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Private selected evidence')
  const viewer = await registry.inviteMember(space.id, null, 'Viewer', 'member', 'test-password')
  const source = await registry.createPage({ spaceId: space.id, title: 'Private source', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Private input' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Private output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Private result' })
  const attempt = await task(registry, space.id, 'Public task', output.page.id, [{ pageId: source.page.id, revisionId: source.revision.id }])
  await register(registry, attempt.runId, output.page.id, output.revision.id); await registry.submitRun(attempt.runId)
  await registry.acceptRun(attempt.runId, 'owner', 'Independently checked private exact evidence')
  await registry.setAudience(source.page.id, 'private', 'owner'); await registry.setAudience(output.page.id, 'private', 'owner')
  await registry.appendRevision(source.page.id, source.revision.id, { text: 'Private changed input' })
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'Private changed output' })
  expect(registry.getTaskWorkingCopyDrift(attempt.taskId, 'owner')).toMatchObject({ changed: true })
  const expected = { candidateId: selected(registry, attempt.taskId).id, changed: false, inputPageIds: [], outputPageIds: [] }
  expect(registry.getTaskWorkingCopyDrift(attempt.taskId, viewer.principalId)).toEqual(expected)
  expect(registry.snapshot(space.id, viewer.principalId).taskMeta.find(item => item.pageId === attempt.taskId)?.workingCopy)
    .toEqual(expected)
  expect(() => registry.getTaskEvidenceCandidate(attempt.taskId, viewer.principalId)).toThrow()
  expect(registry.taskOutputViews(space.id, viewer.principalId)).toEqual([])
  expect(registry.taskOutputHistory(attempt.taskId, viewer.principalId, 5, null)).toEqual({ items: [], nextCursor: null })
})

it('opens selected output versions independently of later heads and pages distinct historical versions', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Exact output navigation')
  const output = await registry.createPage({ spaceId: space.id, title: 'Shared report', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'First reviewed version' })
  const firstTask = await task(registry, space.id, 'First review', output.page.id)
  await register(registry, firstTask.runId, output.page.id, output.revision.id)
  await registry.submitRun(firstTask.runId)
  await registry.acceptRun(firstTask.runId, 'owner', 'Checked the first fixed version')
  const secondRevision = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Later independent review' })
  const secondTask = await task(registry, space.id, 'Second review', output.page.id)
  await register(registry, secondTask.runId, output.page.id, secondRevision.id)
  await registry.submitRun(secondTask.runId)
  expect(registry.snapshot(space.id).taskOutputs).toEqual(expect.arrayContaining([
    expect.objectContaining({ taskId: firstTask.taskId, revisionId: output.revision.id,
      selected: true, accepted: true, workingCopyChanged: true }),
    expect.objectContaining({ taskId: secondTask.taskId, revisionId: secondRevision.id,
      selected: true, accepted: false, workingCopyChanged: false }),
  ]))
  const secondCandidate = selected(registry, secondTask.taskId)
  const originalArtifact = secondCandidate.artifacts[0]!
  const thirdRevision = await registry.appendRevision(output.page.id, secondRevision.id, { text: 'Third retained candidate' })
  const thirdCandidate = await registry.selectTaskEvidenceCandidate(secondTask.runId, 'owner', {
    expectedCandidateId: secondCandidate.id, artifacts: [artifactAt(originalArtifact, thirdRevision)],
  })
  const fourthRevision = await registry.appendRevision(output.page.id, thirdRevision.id, { text: 'Final selected candidate' })
  await registry.selectTaskEvidenceCandidate(secondTask.runId, 'owner', {
    expectedCandidateId: thirdCandidate.id, artifacts: [artifactAt(originalArtifact, fourthRevision)],
  })
  const first = registry.taskOutputHistory(secondTask.taskId, 'owner', 1, null)
  expect(first.items).toHaveLength(1)
  expect(first.nextCursor).not.toBeNull()
  const next = registry.taskOutputHistory(secondTask.taskId, 'owner', 1, first.nextCursor)
  expect(next.items).toHaveLength(1)
  expect(next.nextCursor).toBeNull()
  expect(new Set([...first.items, ...next.items].map(item => item.revisionId))).toEqual(new Set([secondRevision.id, thirdRevision.id]))
  expect(() => registry.taskOutputHistory(secondTask.taskId, 'owner', 1, 'unknown-cursor')).toThrow('Output history changed')
})

it('retains unapproved candidate-only evidence and its ancestors after another candidate is selected', async () => {
  const { registry, ctx, pool } = await boot(), space = await registry.createSpace('Retained candidate history')
  const parent = await registry.createPage({ spaceId: space.id, title: 'Evidence folder', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  const extra = await registry.createPage({ spaceId: space.id, parentId: parent.page.id, title: 'Candidate-only input',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Retained unapproved context' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Submitted result' })
  const disposable = await registry.createPage({ spaceId: space.id, title: 'Disposable', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Unreferenced bytes' })
  const attempt = await task(registry, space.id, 'Retained history', output.page.id)
  await register(registry, attempt.runId, output.page.id, output.revision.id); await registry.submitRun(attempt.runId)
  const original = selected(registry, attempt.taskId)
  const successor = await registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: original.id,
    inputPins: [{ pageId: extra.page.id, revisionId: extra.revision.id }] })
  await registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: successor.id })
  expect(selected(registry, attempt.taskId).id).toBe(original.id)
  expect(registry.taskEvidenceRetentionPins(space.id, 'owner')).toEqual(expect.arrayContaining([
    { pageId: extra.page.id, revisionId: extra.revision.id }, { pageId: output.page.id, revisionId: output.revision.id },
  ]))
  const detached = registry.getTaskEvidenceCandidate(attempt.taskId, 'owner', successor.id)
  if (detached === undefined) throw new Error('Historical selected evidence is retained')
  detached.inputPins.splice(0)
  expect(registry.getTaskEvidenceCandidate(attempt.taskId, 'owner', successor.id)?.inputPins).toHaveLength(1)
  await registry.trashPage(extra.page.id); await registry.trashPage(parent.page.id); await registry.trashPage(disposable.page.id)
  expect(await registry.sweepTrash(space.id, '2099-01-01T00:00:00.000Z')).toBe(1)
  expect(registry.getPage(extra.page.id)?.lifecycle).toBe('trashed')
  expect(registry.getPage(parent.page.id)?.lifecycle).toBe('trashed')
  expect(registry.getPage(disposable.page.id)?.lifecycle).toBe('purged')
  expect(registry.listRevisions(extra.page.id)
    .some(revision => revision.id === extra.revision.id && revision.text === extra.revision.text)).toBe(true)
  await ctx.fiber.dispose()
  const restored = (await boot(pool)).registry
  await restored.untrashPage(parent.page.id); await restored.untrashPage(extra.page.id)
  expect(restored.getTaskEvidenceCandidate(attempt.taskId, 'owner', successor.id)?.inputPins)
    .toEqual([{ pageId: extra.page.id, revisionId: extra.revision.id, anchor: null }])
})

it('sweeps expired unretained trash by Space while keeping accepted run output revisions', async () => {
  const { registry, ctx, pool } = await boot()
  const space = await registry.createSpace('Run retention')
  const other = await registry.createSpace('Other Space')
  const prose = { bodyKind: 'prose', mediaType: 'text/plain' } as const
  const folder = await registry.createPage({ ...prose, spaceId: space.id, title: 'Run folder', kind: 'content' })
  const output = await registry.createPage({ ...prose, spaceId: space.id, parentId: folder.page.id, title: 'Run result', kind: 'content' })
  const disposable = await registry.createPage({ ...prose, spaceId: space.id, title: 'Discarded notes', kind: 'content', text: 'Disposable' })
  const unrelated = await registry.createPage({ ...prose, spaceId: other.id, title: 'Other discarded notes', kind: 'content' })
  const task = await registry.createPage({ ...prose, spaceId: space.id, title: 'Finish result', kind: 'task' })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const { run } = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'worker',
    readablePageIds: [], writablePageIds: [output.page.id], toolPreset: 'write' })
  const written = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Result produced during run' })
  await registry.appendOutput(run.id, written.id)
  await registry.submitRun(run.id)
  const receipt = await registry.acceptRun(run.id, 'owner', 'Independently reviewed the run')
  expect(receipt.artifacts).toEqual([])
  expect(registry.getRun(run.id).outputRevisionIds).toEqual([written.id])

  const trashedOutput = await registry.trashPage(output.page.id)
  const trashedFolder = await registry.trashPage(folder.page.id)
  const trashedUnrelated = await registry.trashPage(unrelated.page.id)
  const trashed = await registry.trashPage(disposable.page.id)
  const { trashedAt } = trashed
  if (trashedAt === null) throw new Error('Trash must record its start time')
  const disposableAt = Date.parse(trashedAt)
  const otherTrashTimes = [trashedOutput, trashedFolder, trashedUnrelated].map((page) => {
    if (page.trashedAt === null) throw new Error('Trash must record its start time')
    return Date.parse(page.trashedAt)
  })
  const retentionMs = 30 * 24 * 60 * 60 * 1000
  expect(await registry.sweepTrash(space.id, new Date(disposableAt + retentionMs).toISOString())).toBe(0)
  const allExpiredAt = Math.max(disposableAt, ...otherTrashTimes) + retentionMs + 1
  expect(await registry.sweepTrash(space.id, new Date(allExpiredAt).toISOString())).toBe(1)
  expect(registry.getPage(disposable.page.id)?.lifecycle).toBe('purged')
  expect(registry.getPage(unrelated.page.id)?.lifecycle).toBe('trashed')

  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(restored.getPage(folder.page.id)?.lifecycle).toBe('trashed')
  expect(restored.getPage(output.page.id)?.lifecycle).toBe('trashed')
  expect(restored.listRevisions(output.page.id)).toContainEqual(expect.objectContaining({ id: written.id, text: written.text }))
  expect(restored.listRevisions(disposable.page.id)).toContainEqual(expect.objectContaining({ id: disposable.revision.id, text: null }))
  expect(restored.getAcceptanceDecision(run.id)?.id).toBe(receipt.id)
})

it('sweeps each Space independently while retaining reviewed and observed evidence in both', async () => {
  const { registry, ctx, pool } = await boot()
  const local = await registry.createSpace('Local evidence')
  const foreign = await registry.createSpace('Other Space evidence')
  const submitted = async (spaceId: string, name: string, ruleId: string | null) => {
    const content = { spaceId, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const folder = await registry.createPage({ ...content, title: 'Evidence folder' })
    const observedText = `${name}: exact observed bytes`
    const observed = await registry.createPage({ ...content, title: 'Observed source', parentId: folder.page.id, text: observedText })
    const input = await registry.createPage({ ...content, title: 'Declared source', text: `${name}: exact declared bytes` })
    const output = await registry.createPage({ ...content, title: 'Reviewed output', text: `${name}: exact output bytes` })
    const disposable = await registry.createPage({ ...content, title: 'Unreferenced draft', text: `${name}: temporary bytes` })
    const pin = { pageId: input.page.id, revisionId: input.revision.id }
    const sessionId = `${name}-producer`
    const attempt = await task(registry, spaceId, 'Produce evidence', output.page.id, [pin], undefined, sessionId)
    if (ruleId !== null) {
      const agreement = registry.snapshot(spaceId).taskMeta.find(item => item.pageId === attempt.taskId)
      if (agreement === undefined) throw new Error('The producer agreement is required')
      await registry.saveTask(attempt.taskId, agreement.revision, { acceptanceRuleId: ruleId })
    }
    const reference = { target: { sourceKind: 'space', scopeId: spaceId, objectId: observed.page.id },
      selection: { mode: 'pinned' as const, versionId: observed.revision.id } }
    const readId = await registry.recordTaskEvidenceRead({ runId: attempt.runId, sessionId, toolCallId: 'read-source',
      toolName: 'contentRead', readIndex: 0, reference, digest: createHash('sha256').update(observedText).digest('hex'),
      range: null, truncated: false, availability: 'readable', retention: 'source' })
    await register(registry, attempt.runId, output.page.id, output.revision.id)
    await registry.submitRun(attempt.runId)
    const candidate = selected(registry, attempt.taskId)
    const receipt = await registry.acceptRun(attempt.runId, 'owner', 'Independently checked the exact input and output',
      ruleId, { candidateId: candidate.id, reviewInputPins: [pin] })
    expect(receipt).toMatchObject({ reviewedInputs: [pin],
      artifacts: [expect.objectContaining({ pageId: output.page.id, revisionId: output.revision.id })] })
    expect(candidate.observedReadIds).toEqual([readId])
    const reads = registry.getTaskEvidenceReads(attempt.runId, 'owner')
    expect(reads).toMatchObject([{ id: readId, reference }])
    for (const { page } of [observed, input, output, folder, disposable]) await registry.trashPage(page.id)
    return { attempt, candidate, receipt, reads, folder, observed, input, output, disposable, run: registry.getRun(attempt.runId) }
  }
  const first = await submitted(local.id, 'local', null)
  const second = await submitted(foreign.id, 'foreign', 'legacy-review')
  const assertRetained = (reader: SpaceRegistry, evidence: Awaited<ReturnType<typeof submitted>>) => {
    for (const { page, revision } of [evidence.folder, evidence.observed, evidence.input, evidence.output]) {
      expect(reader.getPage(page.id)?.lifecycle).toBe('trashed')
      expect(reader.listRevisions(page.id)).toContainEqual(revision)
    }
    expect(selected(reader, evidence.attempt.taskId)).toEqual(evidence.candidate)
    expect(reader.getTaskEvidenceReads(evidence.attempt.runId, 'owner')).toEqual(evidence.reads)
    expect(reader.getRun(evidence.attempt.runId)).toEqual(evidence.run)
  }
  const expiry = '2099-01-01T00:00:00.000Z'
  expect(await registry.sweepTrash(local.id, expiry)).toBe(1)
  expect(registry.getPage(first.disposable.page.id)?.lifecycle).toBe('purged')
  expect(registry.getPage(second.disposable.page.id)?.lifecycle).toBe('trashed')
  expect(registry.listRevisions(second.disposable.page.id)).toContainEqual(second.disposable.revision)
  assertRetained(registry, first)
  assertRetained(registry, second)
  expect(registry.getAcceptanceDecision(first.attempt.runId)).toEqual(first.receipt)
  expect(registry.getAcceptanceDecision(second.attempt.runId)).toEqual(second.receipt)

  await ctx.fiber.dispose()
  const acceptances = pool.media.get('space')?.tables.get('acceptances')
  if (acceptances === undefined) throw new Error('Both acceptance receipts must be retained')
  const { id, runId, acceptedBy, acceptedAt, basis, ruleId } = second.receipt
  const sparse = acceptanceRecord.parse({ runId, acceptedBy, acceptedAt, basis, ruleId })
  acceptances.set(id, sparse)
  const { registry: restored } = await boot(pool)
  expect(await restored.sweepTrash(foreign.id, expiry)).toBe(1)
  for (const evidence of [first, second]) {
    expect(restored.getPage(evidence.disposable.page.id)?.lifecycle).toBe('purged')
    expect(restored.listRevisions(evidence.disposable.page.id)).toContainEqual(expect.objectContaining({
      id: evidence.disposable.revision.id, text: null,
    }))
    assertRetained(restored, evidence)
  }
  expect(restored.getAcceptanceDecision(first.attempt.runId)).toEqual(first.receipt)
  expect(restored.getAcceptanceDecision(second.attempt.runId)).toEqual({ id, ...sparse })
})

it('withholds observed evidence pins after the reader loses access to the source or task', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Retention access')
  const source = await registry.createPage({ spaceId: space.id, title: 'Observed input',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Observed evidence' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Output',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Reviewed output' })
  const attempt = await task(registry, space.id, 'Review evidence', output.page.id, [], undefined, 'producer-session')
  const reference = { target: { sourceKind: 'space', scopeId: space.id, objectId: source.page.id },
    selection: { mode: 'pinned' as const, versionId: source.revision.id } }
  await registry.recordTaskEvidenceRead({ runId: attempt.runId, sessionId: 'producer-session', toolCallId: 'call-1',
    toolName: 'contentRead', readIndex: 0, reference, digest: createHash('sha256').update('Observed evidence').digest('hex'),
    range: null, truncated: false, availability: 'readable', retention: 'source' })
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  await registry.submitRun(attempt.runId)
  await registry.setMember(space.id, 'reviewer', 'member')
  const sourcePin = { pageId: source.page.id, revisionId: source.revision.id }
  const outputPin = { pageId: output.page.id, revisionId: output.revision.id }
  expect(registry.taskEvidenceReadReferences(space.id, 'reviewer')).toEqual([reference])
  expect(registry.taskEvidenceRetentionPins(space.id, 'reviewer')).toEqual(expect.arrayContaining([sourcePin, outputPin]))

  await registry.setAudience(source.page.id, 'private', 'owner')
  expect(registry.taskEvidenceReadReferences(space.id, 'reviewer')).toEqual([])
  expect(registry.taskEvidenceRetentionPins(space.id, 'reviewer')).toEqual([outputPin])
  await registry.setAudience(attempt.taskId, 'private', 'owner')
  expect(registry.taskEvidenceRetentionPins(space.id, 'reviewer')).toEqual([])
  expect(registry.taskEvidenceRetentionPins(space.id, 'owner')).toEqual(expect.arrayContaining([sourcePin, outputPin]))
})

it('replays anchored producer observations and filters each run by current source access', async () => {
  const { registry, ctx, pool } = await boot(), space = await registry.createSpace('Anchored observations')
  const viewer = await registry.inviteMember(space.id, 'owner', 'Reviewer', 'member', 'reviewer-fixture-password')
  const create = (title: string, text: string) => registry.createPage({ spaceId: space.id, title,
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text })
  const block = { id: 'measured-value', type: 'paragraph', text: 'Pressure was steady' } as const
  const alternate = { id: 'calibration', type: 'paragraph', text: 'Calibration was current' } as const
  const source = await registry.createPage({ spaceId: space.id, title: 'Restricted source', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', blocks: [block, alternate] })
  const publicSource = await create('Shared source', 'The chamber was sealed')
  const output = await create('First result', 'Pressure report')
  const otherOutput = await create('Second result', 'Chamber report')
  const sessionId = 'anchored-producer', otherSessionId = 'other-producer'
  const attempt = await task(registry, space.id, 'Pressure investigation', output.page.id, [], undefined, sessionId)
  const other = await task(registry, space.id, 'Chamber investigation', otherOutput.page.id, [], undefined, otherSessionId)
  const reference = { target: { sourceKind: 'space', scopeId: space.id, objectId: source.page.id },
    selection: { mode: 'pinned' as const, versionId: source.revision.id }, anchor: { kind: 'block', value: block.id } }
  const read = { runId: attempt.runId, sessionId, toolCallId: 'read-measurement', toolName: 'dataObjectRead', readIndex: 0,
    reference, digest: source.revision.digest, range: { unit: 'bytes', start: 0, end: Buffer.byteLength(JSON.stringify(block)) },
    truncated: false, availability: 'readable' as const, retention: 'source' as const }
  const { anchor: _anchor, ...wholePage } = reference
  const publicReference = { ...wholePage, target: { ...wholePage.target, objectId: publicSource.page.id },
    selection: { ...wholePage.selection, versionId: publicSource.revision.id } }
  const id = await registry.recordTaskEvidenceRead(read)
  const otherId = await registry.recordTaskEvidenceRead({ ...read, runId: other.runId, sessionId: otherSessionId,
    reference: publicReference, digest: publicSource.revision.digest,
    range: { unit: 'bytes', start: 0, end: Buffer.byteLength(publicSource.revision.text ?? '') } })
  await expect(registry.recordTaskEvidenceRead({ ...read, reference: { ...reference, anchor: { kind: 'block', value: alternate.id } } }))
    .rejects.toMatchObject({
      code: 'page/revision-conflict', message: 'This producer tool read already identifies different returned evidence.',
    })
  await registry.editBlocks(source.page.id, source.revision.id, [{ ...block, text: 'Later reading' }, alternate], 'owner')
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  await registry.submitRun(attempt.runId)
  await register(registry, other.runId, otherOutput.page.id, otherOutput.revision.id)
  await registry.submitRun(other.runId)
  const candidate = selected(registry, attempt.taskId), otherCandidate = selected(registry, other.taskId)
  expect(candidate.observedReadIds).toEqual([id])
  expect(otherCandidate.observedReadIds).toEqual([otherId])
  expect(registry.getTaskEvidenceCandidate(attempt.taskId, 'owner', otherCandidate.id)).toBeUndefined()
  const original = registry.getTaskEvidenceReads(attempt.runId, 'owner')
  expect(original).toMatchObject([{ id, reference, digest: read.digest, range: read.range }])
  expect(registry.getTaskEvidenceReads(attempt.runId, viewer.principalId)).toEqual(original)

  await registry.setAudience(source.page.id, 'private', 'owner')
  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(await restored.recordTaskEvidenceRead(read)).toBe(id)
  expect(restored.getTaskEvidenceReads(attempt.runId, 'owner')).toEqual(original)
  expect(restored.getTaskEvidenceReads(attempt.runId, viewer.principalId)).toEqual([])
  expect(restored.getTaskEvidenceReads(other.runId, viewer.principalId)).toMatchObject([{ id: otherId, reference: publicReference }])
  expect(restored.taskEvidenceReadReferences(space.id, viewer.principalId)).toEqual([publicReference])
  const ownerReferences = restored.taskEvidenceReadReferences(space.id, 'owner')
  expect(ownerReferences).toHaveLength(2)
  expect(ownerReferences).toEqual(expect.arrayContaining([reference, publicReference]))
  expect(restored.getTaskEvidenceCandidate(attempt.taskId, viewer.principalId)?.id).toBe(candidate.id)
  expect(restored.getAcceptanceDecision(attempt.runId)).toBeUndefined()
})

it('freezes actual producer read identities separately from declared inputs and keeps public historical values detached', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Actual producer reads')
  const source = await registry.createPage({ spaceId: space.id, title: 'Actual source', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Secret source bytes are not duplicated in observation metadata' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Result' })
  const attempt = await task(registry, space.id, 'Actual reads', output.page.id, [], undefined, 'producer-session')
  const read = { runId: attempt.runId, sessionId: 'producer-session', toolCallId: 'call-1', toolName: 'contentRead', readIndex: 0,
    reference: { target: { sourceKind: 'space', scopeId: space.id, objectId: source.page.id },
      selection: { mode: 'pinned' as const, versionId: source.revision.id } },
    digest: createHash('sha256').update(source.revision.text ?? '').digest('hex'), range: { unit: 'chars', start: 0, end: 6 },
    truncated: true, availability: 'readable' as const, retention: 'source' as const }
  const id = await registry.recordTaskEvidenceRead(read)
  expect(await registry.recordTaskEvidenceRead(read)).toBe(id)
  await expect(registry.recordTaskEvidenceRead({ ...read, digest: 'different' })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  await expect(registry.recordTaskEvidenceRead({ ...read, sessionId: 'reviewer-session', toolCallId: 'reviewer-call' }))
    .rejects.toMatchObject({ code: 'illegal-transition' })
  expect(registry.getTaskEvidenceCandidate(attempt.taskId, 'owner')).toBeUndefined()
  const observations = registry.getTaskEvidenceReads(attempt.runId, 'owner')
  expect(observations).toMatchObject([{ id, range: read.range, reference: read.reference, truncated: true, retention: 'source' }])
  expect(JSON.stringify(observations)).not.toContain(source.revision.text)
  await register(registry, attempt.runId, output.page.id, output.revision.id); await registry.submitRun(attempt.runId)
  const candidate = selected(registry, attempt.taskId)
  expect(candidate.inputPins).toEqual([])
  expect(candidate.observedReadIds).toEqual([id])
  expect(registry.taskEvidenceReadReferences(space.id, 'owner')).toEqual([read.reference])
  expect(registry.taskEvidenceRetentionPins(space.id, 'owner')).toContainEqual({ pageId: source.page.id, revisionId: source.revision.id })
  await registry.appendRevision(source.page.id, source.revision.id, { text: 'Later working source' })
  const receipt = await registry.acceptRun(attempt.runId, 'owner', 'Independently verified selected output and actual source evidence')
  expect(registry.getTaskWorkingCopyDrift(attempt.taskId, 'owner')?.inputPageIds).toEqual([source.page.id])
  receipt.artifacts?.splice(0)
  registry.getAcceptanceDecision(attempt.runId)?.artifacts?.splice(0)
  registry.snapshot(space.id).acceptances[0]?.artifacts?.splice(0)
  registry.getRun(attempt.runId).artifacts.splice(0)
  registry.snapshot(space.id).runs[0]?.artifacts.splice(0)
  expect(registry.getAcceptanceDecision(attempt.runId)?.artifacts).toHaveLength(1)
  expect(registry.getRun(attempt.runId).artifacts).toHaveLength(1)
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.currentAcceptance?.current).toBe(true)
  expect(await registry.recordTaskEvidenceRead(read)).toBe(id)
  await expect(registry.recordTaskEvidenceRead({ ...read, toolCallId: 'after-submit' })).rejects.toMatchObject({ code: 'illegal-transition' })

  const disposable = await registry.createPage({ spaceId: space.id, title: 'Unreferenced notes', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Temporary bytes' })
  await registry.trashPage(source.page.id)
  await registry.trashPage(output.page.id)
  await registry.trashPage(disposable.page.id)
  expect(await registry.sweepTrash(space.id, '2099-01-01T00:00:00.000Z')).toBe(1)
  expect(registry.getPage(disposable.page.id)?.lifecycle).toBe('purged')
  expect(registry.getPage(source.page.id)?.lifecycle).toBe('trashed')
  expect(registry.getPage(output.page.id)?.lifecycle).toBe('trashed')
  expect(registry.listRevisions(source.page.id)).toContainEqual(expect.objectContaining({
    id: source.revision.id, text: source.revision.text,
  }))
  expect(registry.getAcceptanceDecision(attempt.runId)?.artifacts).toContainEqual(expect.objectContaining({
    pageId: output.page.id, revisionId: output.revision.id,
  }))
})

it('records exact Space reads only from the attached active producer with current source access', async () => {
  const { registry, ctx, pool } = await boot()
  const space = await registry.createSpace('Producer Space')
  const other = await registry.createSpace('Other Space')
  const member = await registry.inviteMember(space.id, null, 'Producer authorizer', 'member', 'fixture-password')
  const worker = await registry.upsertAgent({ spaceId: space.id, name: 'Producer', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const prose = { bodyKind: 'prose', mediaType: 'text/plain' } as const
  const taskPage = await registry.createPage({ ...prose, spaceId: space.id, title: 'Read evidence', kind: 'task',
    actorId: member.principalId, assigneeAgentId: worker.id })
  const source = await registry.createPage({ ...prose, spaceId: space.id, title: 'Source', kind: 'content', text: 'Exact source bytes' })
  const hidden = await registry.createPage({ ...prose, spaceId: space.id, title: 'Private source', kind: 'content', text: 'Private bytes' })
  const foreign = await registry.createPage({ ...prose, spaceId: other.id, title: 'Foreign source',
    kind: 'content', text: 'Foreign bytes' })
  await registry.setMember(other.id, member.principalId, 'member')
  await registry.setAudience(hidden.page.id, 'private', 'owner')
  await registry.transitionTask(taskPage.page.id, 'queued', member.principalId)
  const { run } = await registry.startRun({ taskPageId: taskPage.page.id, ownerPrincipalId: worker.id,
    actorId: member.principalId, readablePageIds: [source.page.id], toolPreset: 'read', hold: true })
  const sessionId = 'space-read-producer'
  await registry.attachRunSession(run.id, sessionId)
  const request = { runId: run.id, sessionId, toolCallId: 'read-source', toolName: 'contentRead', readIndex: 0,
    reference: { target: { sourceKind: 'space', scopeId: space.id, objectId: source.page.id },
      selection: { mode: 'pinned' as const, versionId: source.revision.id } },
    digest: createHash('sha256').update('Exact source bytes').digest('hex'), range: null, truncated: false,
    availability: 'readable' as const, retention: 'source' as const }
  await expect(registry.recordTaskEvidenceRead(request)).rejects.toMatchObject({ code: 'illegal-transition' })
  await registry.activateRun(run.id)
  await expect(registry.recordTaskEvidenceRead({ ...request, sessionId: 'different-session' }))
    .rejects.toMatchObject({ code: 'illegal-transition' })
  await expect(registry.recordTaskEvidenceRead({ ...request, reference: { ...request.reference, selection: { mode: 'current' } } }))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  const wrongTarget = { code: 'page/forbidden', message: 'The observed Space revision does not belong to this authorized producer.' }
  await expect(registry.recordTaskEvidenceRead({ ...request, reference: { ...request.reference,
    selection: { mode: 'pinned', versionId: hidden.revision.id } } })).rejects.toMatchObject(wrongTarget)
  expect(registry.resolveReadableRevision(foreign.page.id, member.principalId, foreign.revision.id)?.id).toBe(foreign.revision.id)
  const foreignDigest = createHash('sha256').update('Foreign bytes').digest('hex')
  await expect(registry.recordTaskEvidenceRead({ ...request, digest: foreignDigest, reference: {
    target: { sourceKind: 'space', scopeId: other.id, objectId: foreign.page.id },
    selection: { mode: 'pinned', versionId: foreign.revision.id },
  } })).rejects.toMatchObject(wrongTarget)
  const privateDigest = createHash('sha256').update('Private bytes').digest('hex')
  await expect(registry.recordTaskEvidenceRead({ ...request, digest: privateDigest, reference: {
    target: { sourceKind: 'space', scopeId: space.id, objectId: hidden.page.id },
    selection: { mode: 'pinned', versionId: hidden.revision.id },
  } })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.getTaskEvidenceReads(run.id, 'owner')).toEqual([])

  const first = await registry.recordTaskEvidenceRead(request)
  await registry.setRunPhase(run.id, 'waiting', null, null)
  const waiting = await registry.recordTaskEvidenceRead({ ...request, toolCallId: 'finished-while-waiting' })
  await registry.setRunPhase(run.id, 'running', null, null)
  await registry.setRunPhase(run.id, 'paused', null, null)
  const paused = await registry.recordTaskEvidenceRead({ ...request, toolCallId: 'finished-while-paused' })
  await registry.setRunPhase(run.id, 'cancelled', null, null)
  await expect(registry.recordTaskEvidenceRead({ ...request, toolCallId: 'after-cancellation' }))
    .rejects.toMatchObject({ code: 'illegal-transition' })
  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(await restored.recordTaskEvidenceRead(request)).toBe(first)
  expect(restored.getTaskEvidenceReads(run.id, 'owner').map(read => read.id).sort()).toEqual([first, waiting, paused].sort())
})

it('requires the independent reviewer to read the exact observed Space revision before acceptance', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Independent read authority')
  const reviewer = await registry.inviteMember(space.id, null, 'Reviewer', 'member', 'fixture-password')
  const source = await registry.createPage({ spaceId: space.id, title: 'Observed input',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Exact producer source' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Output',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Reviewed output' })
  const sessionId = 'producer-session'
  const attempt = await task(registry, space.id, 'Review an observed source', output.page.id, [], undefined, sessionId)
  await registry.setAudience(source.page.id, 'private', 'owner')
  const later = await registry.appendRevision(source.page.id, source.revision.id, { text: 'Private working revision' })
  const read = await registry.recordTaskEvidenceRead({ runId: attempt.runId, sessionId, toolCallId: 'read-original',
    toolName: 'contentRead', readIndex: 0, reference: { target: { sourceKind: 'space', scopeId: space.id, objectId: source.page.id },
      selection: { mode: 'pinned', versionId: source.revision.id } },
    digest: createHash('sha256').update('Exact producer source').digest('hex'), range: null,
    truncated: false, availability: 'readable', retention: 'source' })
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  const submitted = await registry.submitRun(attempt.runId)
  const taskAccess = { pageId: attempt.taskId, actorId: 'owner', granteePrincipalId: reviewer.principalId,
    actions: ['read', 'write'] as const, expiresAt: null, previewId: null }
  await registry.share({ ...taskAccess, previewId: await registry.share(taskAccess) })
  const basis = 'Independent review of the submitted result'
  const candidate = selected(registry, attempt.taskId)
  expect(candidate.observedReadIds).toEqual([read])
  expect(candidate.inputPins).toEqual([])
  await expect(registry.acceptRun(attempt.runId, reviewer.principalId, basis))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.getAcceptanceDecision(attempt.runId)).toBeUndefined()
  expect(registry.getRun(attempt.runId)).toEqual(submitted)

  const sourceAccess = { ...taskAccess, pageId: source.page.id, actions: ['read'] as const, pinRevisionId: source.revision.id }
  await registry.share({ ...sourceAccess, previewId: await registry.share(sourceAccess) })
  expect(registry.resolveReadableRevision(source.page.id, reviewer.principalId, later.id)).toBeUndefined()
  const accepted = await registry.acceptRun(attempt.runId, reviewer.principalId, basis)
  expect(accepted).toMatchObject({ acceptedBy: reviewer.principalId, candidateId: candidate.id })
})

it('preserves original observed retention while requiring an exact successful capture before durable acceptance', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Observed generic data')
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Result' })
  const attempt = await task(registry, space.id, 'Captured actual source', output.page.id, [], undefined, 'producer-session')
  const bytes = 'Measured file bytes'
  const digest = createHash('sha256').update(bytes).digest('hex')
  const observation = { runId: attempt.runId, sessionId: 'producer-session', toolCallId: 'data-call', toolName: 'dataObjectRead', readIndex: 0,
    reference: { target: { sourceKind: 'filesystem', scopeId: 'trusted-mount', objectId: 'file-identity' },
      selection: { mode: 'pinned' as const, versionId: digest } }, digest,
    range: { unit: 'bytes', start: 0, end: Buffer.byteLength(bytes) }, truncated: false,
    availability: 'readable' as const, retention: 'observed' as const }
  const id = await registry.recordTaskEvidenceRead(observation)
  const original = registry.getTaskEvidenceReads(attempt.runId, 'owner')
  const capture = { versionId: digest, availability: 'readable' as const, retention: 'retained' as const }
  await expect(registry.recordTaskEvidenceRead({ ...observation, capture }))
    .rejects.toMatchObject({ code: 'page/revision-conflict',
      message: 'The original read has no durable capture; read the retained version in a new tool call to preserve both observations.' })
  expect(await registry.recordTaskEvidenceRead(observation)).toBe(id)
  expect(registry.getTaskEvidenceReads(attempt.runId, 'owner')).toEqual(original)

  const captured = { ...observation, toolCallId: 'captured-data-call', capture }
  const capturedId = await registry.recordTaskEvidenceRead(captured)
  expect(capturedId).not.toBe(id)
  expect(await registry.recordTaskEvidenceRead({ ...observation, toolCallId: captured.toolCallId, retention: 'retained' })).toBe(capturedId)
  expect(registry.getTaskEvidenceReads(attempt.runId, 'owner')).toMatchObject([
    { id, retention: 'observed' }, { id: capturedId, retention: 'observed', capture },
  ])
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  await registry.submitRun(attempt.runId)
  expect(selected(registry, attempt.taskId).observedReadIds).toEqual([id, capturedId].sort())
  await registry.acceptRun(attempt.runId, 'owner', 'Independently checked the retained exact source and output')
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.currentAcceptance?.current).toBe(true)
  const blocked = await task(registry, space.id, 'Uncaptured source', output.page.id, [], undefined, 'another-producer')
  await registry.recordTaskEvidenceRead({ ...observation, runId: blocked.runId, sessionId: 'another-producer', toolCallId: 'uncaptured-call' })
  await register(registry, blocked.runId, output.page.id, output.revision.id); await registry.submitRun(blocked.runId)
  await expect(registry.acceptRun(blocked.runId, 'owner', 'Cannot claim observed bytes were retained')).rejects.toThrow('must be retained')
  expect(registry.getAcceptanceDecision(blocked.runId)).toBeUndefined()
})

it('rechecks declared producer completeness after a queued dependency edit before selecting refreshed evidence', async () => {
  const { registry, pool } = await boot(), space = await registry.createSpace('Queued dependency evidence')
  const outputs = await Promise.all(['A', 'B', 'C'].map(title => registry.createPage({ spaceId: space.id, title,
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: `${title} result` })))
  const aOutput = outputs[0], bOutput = outputs[1], cOutput = outputs[2]
  if (aOutput === undefined || bOutput === undefined || cOutput === undefined) throw new Error('Three distinct outputs are required')
  const a = await task(registry, space.id, 'A', aOutput.page.id), b = await task(registry, space.id, 'B', bOutput.page.id)
  for (const [attempt, output] of [[a, aOutput], [b, bOutput]] as const) {
    await register(registry, attempt.runId, output.page.id, output.revision.id); await registry.submitRun(attempt.runId)
    await registry.acceptRun(attempt.runId, 'owner', 'Independent producer evidence')
  }
  const source = selected(registry, a.taskId).artifacts[0]
  if (source === undefined) throw new Error('A accepted artifact is required')
  const c = await task(registry, space.id, 'C', cOutput.page.id, [{ pageId: source.pageId, revisionId: source.revisionId }],
    [{ kind: 'task-output', producerTaskId: a.taskId, pageId: source.pageId, revisionId: source.revisionId,
      digest: source.digest, mediaType: source.mediaType }])
  await register(registry, c.runId, cOutput.page.id, cOutput.revision.id); await registry.submitRun(c.runId)
  await registry.relateTask({ taskPageId: c.taskId, actorId: 'owner', requestId: 'original-producer', expectedRevision: 0,
    dependencies: [{ taskId: a.taskId, requires: 'accepted' }] })
  const original = selected(registry, c.taskId), aCandidate = selected(registry, a.taskId)
  let release = () => {}, entered = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve }), started = new Promise<void>((resolve) => { entered = resolve })
  pool.beforeBatch = async (mutations) => {
    if (!mutations.some(item => item.operation === 'put' && item.table === 'task_evidence_candidates')) return
    delete pool.beforeBatch; entered(); await gate
  }
  const holding = registry.selectTaskEvidenceCandidate(a.runId, 'owner', { expectedCandidateId: aCandidate.id,
    inputPins: [{ pageId: bOutput.page.id, revisionId: bOutput.revision.id }] })
  await started
  const changing = registry.relateTask({ taskPageId: c.taskId, actorId: 'owner', requestId: 'new-producer', expectedRevision: 1,
    dependencies: [{ taskId: a.taskId, requires: 'accepted' }, { taskId: b.taskId, requires: 'accepted' }] })
  const rejected = expect(registry.refreshTaskEvidenceDependencies(c.runId, 'owner', { expectedCandidateId: original.id }))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  release()
  await Promise.all([holding, changing, rejected])
  expect(selected(registry, c.taskId)).toEqual(original)
})

it('refreshes phase prerequisites only from independently accepted outputs and preserves the selected evidence on retry', async () => {
  const { ctx, registry, pool } = await boot(), space = await registry.createSpace('Phase evidence refresh')
  const createOutput = (title: string) => registry.createPage({ spaceId: space.id, title, kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: title })
  const measurements = await createOutput('Measurements'), method = await createOutput('Method')
  const checks = await createOutput('Independent checks'), report = await createOutput('Final report')
  const background = await createOutput('Pinned background')
  const research = await task(registry, space.id, 'Collect measurements', measurements.page.id)
  await register(registry, research.runId, measurements.page.id, measurements.revision.id)
  await register(registry, research.runId, method.page.id, method.revision.id)
  await registry.submitRun(research.runId)
  const researchDecision = await registry.acceptRun(research.runId, 'owner', 'Reviewed the measurements and method')
  const verification = await task(registry, space.id, 'Check measurements', checks.page.id)
  await register(registry, verification.runId, checks.page.id, checks.revision.id)
  await registry.submitRun(verification.runId)
  const integration = await task(registry, space.id, 'Integrate findings', report.page.id,
    [{ pageId: background.page.id, revisionId: background.revision.id }])
  await register(registry, integration.runId, report.page.id, report.revision.id)
  await registry.submitRun(integration.runId)
  const original = selected(registry, integration.taskId)

  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'create', requestId: 'evidence-project',
    project: { title: 'Reviewed findings' } })
  for (const { taskId } of [research, verification, integration]) {
    await registry.relateTask({ taskPageId: taskId, actorId: 'owner', requestId: `map:${taskId}`, expectedRevision: 0,
      projectIds: [project.projectId], primaryProjectId: project.projectId })
  }
  const plan = structuredPlan.parse({ goal: 'Publish independently checked findings', phases: [
    { id: 'research', title: 'Gather and verify', taskIds: [research.taskId, verification.taskId] },
    { id: 'report', title: 'Report', taskIds: [integration.taskId], dependsOn: ['research'] },
  ] })
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'draft',
    action: 'create_draft', expectedRevision: 0, plan })
  const refresh = (candidate: TaskEvidenceCandidate) => registry.refreshTaskEvidenceDependencies(integration.runId, 'owner',
    { expectedCandidateId: candidate.id })
  expect(await refresh(original)).toEqual(original)
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'activate',
    action: 'activate', expectedRevision: draft.revision })

  expect(() => refresh(original)).toThrow('no available independent accepted artifact')
  expect(selected(registry, integration.taskId)).toEqual(original)
  const verificationDecision = await registry.acceptRun(verification.runId, 'owner', 'Reviewed the independent checks')
  const refreshed = await refresh(original)
  expect(refreshed.id).not.toBe(original.id)
  expect(refreshed.artifacts).toEqual(original.artifacts)
  expect(refreshed.inputBindings).toHaveLength(3)
  const contributions = [[research, measurements], [research, method], [verification, checks]] as const
  expect(refreshed.inputBindings).toEqual(expect.arrayContaining(contributions.map(([producer, output]) =>
    expect.objectContaining({ kind: 'task-output', producerTaskId: producer.taskId,
      pageId: output.page.id, revisionId: output.revision.id }) as object)))
  expect(refreshed.inputPins).toHaveLength(4)
  expect(refreshed.inputPins).toEqual(expect.arrayContaining([measurements, method, checks, background].map(output =>
    expect.objectContaining({ pageId: output.page.id, revisionId: output.revision.id }) as object)))
  expect(() => refresh(original)).toThrow('Read the selected task evidence')
  expect(await refresh(refreshed)).toEqual(refreshed)

  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(selected(restored, integration.taskId)).toEqual(refreshed)
  expect(restored.getTaskEvidenceCandidate(integration.taskId, 'owner', original.id)).toEqual(original)
  expect(restored.getAcceptanceDecision(research.runId)).toEqual(researchDecision)
  expect(restored.getAcceptanceDecision(verification.runId)).toEqual(verificationDecision)
  expect(restored.getAcceptanceDecision(integration.runId)).toBeUndefined()
  await expect(restored.refreshTaskEvidenceDependencies(integration.runId, 'owner', { expectedCandidateId: refreshed.id }))
    .resolves.toEqual(refreshed)
})

it('commits only the exact reviewed evidence and replays the same acceptance without changing history', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Acceptance authority')
  const source = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Reviewed input' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Reviewed output' })
  const { taskId, runId } = await task(registry, space.id, 'Reviewed attempt', output.page.id,
    [{ pageId: source.page.id, revisionId: source.revision.id }])
  await register(registry, runId, output.page.id, output.revision.id)
  await registry.submitRun(runId)
  const candidate = selected(registry, taskId)
  const submitted = registry.getRun(runId)
  const basis = 'Independently reviewed the selected input and output'
  await expect(registry.acceptRun(runId, 'owner', basis, null, { candidateId: candidate.id, reviewInputPins: [] }))
    .rejects.toMatchObject({ code: 'page/revision-conflict',
      message: 'Independent acceptance must identify the exact selected candidate input revisions.' })
  expect(registry.getRun(runId)).toEqual(submitted)
  expect(registry.getAcceptanceDecision(runId)).toBeUndefined()
  const reviewInputPins = candidate.inputPins.map(({ pageId, revisionId }) => ({ pageId, revisionId }))
  const preconditions = { candidateId: candidate.id, reviewInputPins }
  const original = await registry.acceptRun(runId, 'owner', basis, null, preconditions)
  const ended = registry.getRun(runId)
  expect(await registry.acceptRun(runId, 'owner', basis, null, preconditions)).toEqual(original)

  const agreement = registry.snapshot(space.id).taskMeta.find(item => item.pageId === taskId)
  if (agreement === undefined) throw new Error('The reviewed agreement must be retained')
  const ruleId = 'independent-recheck'
  await registry.saveTask(taskId, agreement.revision, { acceptanceRuleId: ruleId })
  const recheck = { ...preconditions, artifacts: candidate.artifacts, expectedAcceptanceDecisionId: original.id }
  const conclusion = 'Independent recheck confirmed the retained evidence'
  await expect(registry.revalidateRunAcceptance(runId, 'owner', conclusion, ruleId, {
    ...recheck, expectedAcceptanceDecisionId: 'superseded-receipt',
  })).rejects.toMatchObject({ code: 'page/revision-conflict',
    message: 'The previously accepted execution or decision changed.' })
  await expect(registry.revalidateRunAcceptance(runId, 'owner', conclusion, ruleId, { ...recheck, artifacts: [] }))
    .rejects.toMatchObject({ code: 'page/revision-conflict',
      message: 'The reviewed output evidence differs from the selected task candidate.' })
  expect(registry.getAcceptanceDecision(runId)).toEqual(original)

  const successor = await registry.revalidateRunAcceptance(runId, 'owner', conclusion, ruleId, recheck)
  expect(successor).toMatchObject({ previousAcceptanceId: original.id, candidateId: candidate.id })
  expect(await registry.revalidateRunAcceptance(runId, 'owner', conclusion, ruleId, recheck)).toEqual(successor)
  for (const changed of [{ artifacts: [] }, { reviewInputPins: [] }]) {
    await expect(registry.revalidateRunAcceptance(runId, 'owner', conclusion, ruleId, { ...recheck, ...changed }))
      .rejects.toMatchObject({ code: 'page/revision-conflict',
        message: 'This acceptance already identifies a different decision.' })
  }
  expect(registry.getRun(runId)).toEqual(ended)
  expect(registry.getAcceptanceDecision(runId)).toEqual(successor)
  expect(registry.snapshot(space.id).acceptances).toEqual(expect.arrayContaining([original, successor]))
})

it('keeps a native run owner from accepting it and reuses the authorized reviewer identity across decisions', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Independent acceptance')
  const worker = await registry.upsertAgent({ spaceId: space.id, name: 'Worker', duty: 'Produce evidence', instructions: '',
    modelId: 'provider/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const source = await registry.createPage({ spaceId: space.id, title: 'Shared input', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Retained source' })
  const ruleId = 'independent-review'
  const submit = async (title: string) => {
    const page = await registry.createPage({ spaceId: space.id, title, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.saveTask(page.page.id, 1, { acceptanceRuleId: ruleId })
    await registry.transitionTask(page.page.id, 'queued', 'owner')
    const started = await registry.startRun({ taskPageId: page.page.id, ownerPrincipalId: worker.id,
      readablePageIds: [source.page.id], toolPreset: 'write' })
    await register(registry, started.run.id, page.page.id, page.revision.id)
    const run = await registry.submitRun(started.run.id)
    const candidate = selected(registry, page.page.id)
    const preconditions = { candidateId: candidate.id,
      reviewInputPins: candidate.inputPins.map(({ pageId, revisionId }) => ({ pageId, revisionId })) }
    return { run, taskId: page.page.id, candidate, preconditions }
  }
  const first = await submit('First reviewed task')
  expect(registry.getPage(first.taskId)?.assigneeAgentId).toBeNull()
  await expect(registry.acceptRun(first.run.id, worker.id, 'My result', ruleId, first.preconditions))
    .rejects.toMatchObject({ code: 'self-accept', message: 'the agent who owns this run cannot accept it' })
  await expect(registry.revalidateRunAcceptance(first.run.id, 'owner', 'Recheck without prior approval', ruleId, {
    ...first.preconditions, artifacts: first.candidate.artifacts, expectedAcceptanceDecisionId: null,
  })).rejects.toMatchObject({ code: 'page/revision-conflict',
    message: 'The previously accepted execution or decision changed.' })
  expect(registry.getRun(first.run.id)).toEqual(first.run)
  expect(registry.getPage(first.taskId)?.status).toBe('review')
  expect(registry.getAcceptanceDecision(first.run.id)).toBeUndefined()
  expect(registry.getPrincipal(`automation:${ruleId}`)).toBeUndefined()

  const accepted = await registry.acceptRun(first.run.id, 'owner', 'First result verified', ruleId, first.preconditions)
  expect(accepted).toMatchObject({ id: first.run.id, reviewedInputs: first.preconditions.reviewInputPins })
  const reviewer = registry.getPrincipal(accepted.acceptedBy)
  expect(reviewer).toMatchObject({ kind: 'automation', displayName: ruleId })
  const second = await submit('Second reviewed task')
  const next = await registry.acceptRun(second.run.id, 'owner', 'Second result verified', ruleId, second.preconditions)
  expect(next).toMatchObject({ id: second.run.id, acceptedBy: accepted.acceptedBy,
    reviewedInputs: second.preconditions.reviewInputPins })
  expect(registry.getPrincipal(next.acceptedBy)).toEqual(reviewer)
  expect(registry.getAcceptanceDecision(first.run.id)).toEqual(accepted)
})

it('declines native evidence adoption for a manual decision and for changed reviewed requirements', async () => {
  const { ctx, registry, pool } = await boot(), space = await registry.createSpace('Retained review requirements')
  const output = await registry.createPage({ spaceId: space.id, title: 'Report', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Reviewed report' })
  const attempt = await task(registry, space.id, 'Review report', output.page.id)
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  await registry.submitRun(attempt.runId)
  const candidate = selected(registry, attempt.taskId)
  const manual = await registry.acceptRun(attempt.runId, 'owner', 'Manually checked the exact report')
  let baselineReads = 0
  registry.registerAcceptanceBaseline((_run, decision) => {
    baselineReads++
    return decision.reviewedInputs
  })
  const retained = (reader: SpaceRegistry) => ({
    candidate: selected(reader, attempt.taskId),
    run: reader.getRun(attempt.runId),
    decisions: reader.snapshot(space.id).acceptances,
    references: reader.listReferences(space.id, 'owner', { fromPageId: attempt.taskId, history: true }),
  })
  const beforeManual = retained(registry)
  baselineReads = 0
  expect(manual.ruleId).toBeNull()
  await expect(registry.adoptAcceptedTaskEvidenceCandidate(attempt.runId, 'owner',
    { expectedCandidateId: candidate.id, expectedAcceptanceDecisionId: manual.id })).resolves.toBeUndefined()
  expect(baselineReads).toBe(0)
  expect(retained(registry)).toEqual(beforeManual)

  const reviewed = await approveSuccessor(registry, attempt.taskId, attempt.runId, 'independent-review', candidate)
  const agreement = registry.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)
  if (agreement === undefined) throw new Error('The reviewed task agreement is required')
  await registry.saveTask(attempt.taskId, agreement.revision, { acceptanceCriteria: 'Check the newly required source.' })
  const beforeChanged = retained(registry)
  baselineReads = 0
  await expect(registry.adoptAcceptedTaskEvidenceCandidate(attempt.runId, 'owner',
    { expectedCandidateId: candidate.id, expectedAcceptanceDecisionId: reviewed.id })).resolves.toBeUndefined()
  expect(baselineReads).toBe(0)
  expect(retained(registry)).toEqual(beforeChanged)

  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(retained(restored)).toEqual(beforeChanged)
  expect(restored.getAcceptanceDecision(attempt.runId)).toEqual(reviewed)
  expect(restored.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.currentAcceptance)
    .toEqual({ current: false, reason: 'recheck_required' })
})

it('adopts only the selected successor decision and its reviewed inputs without changing either historical receipt', async () => {
  const { registry, pool, ctx } = await boot(), space = await registry.createSpace('Selected successor adoption')
  const source = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Original reviewed input' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Retained output' })
  const attempt = await task(registry, space.id, 'Successor approval', output.page.id,
    [{ pageId: source.page.id, revisionId: source.revision.id }])
  await register(registry, attempt.runId, output.page.id, output.revision.id); await registry.submitRun(attempt.runId)
  const first = selected(registry, attempt.taskId)
  const original = await registry.acceptRun(attempt.runId, 'owner', 'Original independent approval')
  const updated = await registry.appendRevision(source.page.id, source.revision.id, { text: 'Different independently reviewed successor input' })
  const second = await registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: first.id,
    artifacts: first.artifacts, inputPins: [{ pageId: source.page.id, revisionId: updated.id }] })
  const successor = await approveSuccessor(registry, attempt.taskId, attempt.runId, 'selected-successor-review', second)
  expect(successor.reviewedInputs).not.toEqual(original.reviewedInputs)
  await ctx.fiber.dispose()
  const medium = pool.media.get('space'), metadata = medium?.tables.get('task_meta'), decisions = medium?.tables.get('acceptances')
  if (metadata === undefined || decisions === undefined) throw new Error('Both historical decisions and their task selector are required')
  const { candidateId: _candidate, ...meta } = taskMetaRecord.parse(metadata.get(attempt.taskId))
  metadata.set(attempt.taskId, meta)
  for (const decision of [original, successor]) {
    const { candidateId: _candidateId, ...legacy } = acceptanceRecord.parse(decisions.get(decision.id))
    decisions.set(decision.id, legacy)
  }
  medium?.tables.get('task_evidence_candidates')?.clear()
  const historicalOriginal = structuredClone(decisions.get(original.id)), historicalSuccessor = structuredClone(decisions.get(successor.id))
  const restored = (await boot(pool)).registry
  restored.registerAcceptanceBaseline((_run, decision) => decision.ruleId === successor.ruleId ? decision.reviewedInputs : undefined)
  expect(restored.getAcceptanceDecision(attempt.runId)).toMatchObject({ id: successor.id, reviewedInputs: successor.reviewedInputs })
  await expect(restored.adoptAcceptedTaskEvidenceCandidate(attempt.runId, 'owner', {
    expectedCandidateId: null, expectedAcceptanceDecisionId: original.id,
  })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  const adopted = await restored.adoptAcceptedTaskEvidenceCandidate(attempt.runId, 'owner', {
    expectedCandidateId: null, expectedAcceptanceDecisionId: successor.id,
  })
  expect(adopted?.id).toBe(second.id)
  expect(adopted?.inputPins).toEqual(second.inputPins)
  expect(restored.getRun(attempt.runId).inputPins).toEqual([{ pageId: source.page.id, revisionId: source.revision.id, anchor: null }])
  expect(restored.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)?.currentAcceptance?.current).toBe(true)
  const retained = pool.media.get('space')?.tables.get('acceptances')
  expect(retained?.get(original.id)).toEqual(historicalOriginal)
  expect(retained?.get(successor.id)).toEqual(historicalSuccessor)
})

it('replays producer reads after JSON omits optional undefined metadata without changing the first observation', async () => {
  const { registry, pool, ctx } = await boot(), space = await registry.createSpace('JSON read replay')
  const output = await registry.createPage({ spaceId: space.id, title: 'Read target', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Retained source' })
  const attempt = await task(registry, space.id, 'Read replay', output.page.id, [], undefined, 'read-replay-session')
  const request = { runId: attempt.runId, sessionId: 'read-replay-session', toolCallId: 'read-replay-call', toolName: 'contentRead', readIndex: 0,
    reference: { target: { sourceKind: 'space', scopeId: space.id, objectId: output.page.id },
      selection: { mode: 'pinned' as const, versionId: output.revision.id }, anchor: undefined },
    digest: 'retained-proof', range: null, truncated: false, availability: 'readable' as const, retention: 'source' as const,
    capture: undefined }
  const id = await registry.recordTaskEvidenceRead(request)
  const original = registry.getTaskEvidenceReads(attempt.runId, 'owner')[0]
  expect(original).toBeDefined()
  expect(Object.hasOwn(original ?? {}, 'capture')).toBe(false)
  expect(Object.hasOwn(original?.reference ?? {}, 'anchor')).toBe(false)
  await ctx.fiber.dispose()
  const restored = (await boot(pool)).registry
  const { capture: _capture, ...withoutCapture } = request
  const { anchor: _anchor, ...withoutAnchor } = request.reference
  expect(await restored.recordTaskEvidenceRead({ ...withoutCapture, reference: withoutAnchor })).toBe(id)
  expect(await restored.recordTaskEvidenceRead(request)).toBe(id)
  expect(restored.getTaskEvidenceReads(attempt.runId, 'owner')).toEqual([original])
})

it('does not disclose current output selection through a grant pinned to an earlier task revision', async () => {
  const { registry } = await boot(), space = await registry.createSpace('Pinned task access')
  const output = await registry.createPage({ spaceId: space.id, title: 'Public report', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Evidence' })
  const attempt = await task(registry, space.id, 'Restricted task', output.page.id)
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  await registry.submitRun(attempt.runId)
  const previous = registry.getPage(attempt.taskId)!.headRevisionId
  await registry.appendRevision(attempt.taskId, previous, { text: 'New task details' })
  await registry.setMember(space.id, 'pinned-reader', 'guest')
  await registry.updatePage(attempt.taskId, { aclMode: 'restrict' })
  const share = { pageId: attempt.taskId, actorId: 'owner', granteePrincipalId: 'pinned-reader',
    actions: ['read' as const], pinRevisionId: previous, expiresAt: null, previewId: null }
  const previewId = await registry.share(share)
  if (previewId !== null) await registry.share({ ...share, previewId })
  expect(registry.resolveReadableRevision(attempt.taskId, 'pinned-reader')?.id).toBe(previous)
  expect(registry.taskOutputViews(space.id, 'pinned-reader')).toEqual([])
  expect(() => registry.taskOutputHistory(attempt.taskId, 'pinned-reader', 5, null))
    .toThrow('the page grant does not allow that')
})

async function sparseLegacyProducer() {
  const { registry, ctx, pool } = await boot(), space = await registry.createSpace('Legacy output history')
  const output = await registry.createPage({ spaceId: space.id, title: 'Report', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Draft' })
  const source = await registry.createPage({ spaceId: space.id, title: 'Reviewed source', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Exact source evidence' })
  const sourcePin = { pageId: source.page.id, revisionId: source.revision.id }
  const attempt = await task(registry, space.id, 'Producer', output.page.id, [sourcePin])
  const agreement = registry.snapshot(space.id).taskMeta.find(item => item.pageId === attempt.taskId)
  if (agreement === undefined) throw new Error('The producer agreement is required')
  const ruleId = 'legacy-review'
  await registry.saveTask(attempt.taskId, agreement.revision, { acceptanceRuleId: ruleId })
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  const reviewed = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Reviewed version' })
  await register(registry, attempt.runId, output.page.id, reviewed.id)
  await registry.submitRun(attempt.runId)
  const candidate = selected(registry, attempt.taskId)
  const receipt = await registry.acceptRun(attempt.runId, 'owner', 'Reviewed the final submitted version', ruleId,
    { candidateId: candidate.id, reviewInputPins: [sourcePin] })
  const working = await registry.appendRevision(output.page.id, reviewed.id, { text: 'Later selected work' })
  const workingCandidate = await registry.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: candidate.id,
    artifacts: candidate.artifacts.map(artifact => artifactAt(artifact, working)) })
  await ctx.fiber.dispose()
  const acceptances = pool.media.get('space')?.tables.get('acceptances')
  if (acceptances === undefined) throw new Error('An acceptance receipt is required')
  const sparse = acceptanceRecord.parse({ runId: receipt.runId, acceptedAt: receipt.acceptedAt,
    acceptedBy: receipt.acceptedBy, basis: receipt.basis, ruleId: receipt.ruleId })
  acceptances.set(receipt.id, sparse)
  const retainedDecision = { id: receipt.id, ...sparse }
  const resolveBaseline: Parameters<SpaceRegistry['registerAcceptanceBaseline']>[0] = (run, decision, meta) =>
    run.id === attempt.runId && decision.ruleId === ruleId && decision.acceptedAt === receipt.acceptedAt
      && meta.acceptanceCriteria === agreement.acceptanceCriteria ? [sourcePin] : undefined
  return { ...await boot(pool), space, output, reviewed, working, attempt, workingCandidate, retainedDecision, resolveBaseline }
}

it('does not approve every accumulated output version from a sparse legacy run receipt', async () => {
  const { registry: restored, attempt, output, reviewed, resolveBaseline } = await sparseLegacyProducer()
  restored.registerAcceptanceBaseline(resolveBaseline)
  const versions = restored.taskOutputHistory(attempt.taskId, 'owner', 10, null).items
  expect(versions.find(item => item.revisionId === output.revision.id)?.accepted).toBe(false)
  expect(versions.find(item => item.revisionId === reviewed.id)?.accepted).toBe(true)
})

it('refreshes downstream evidence from a sparse receipt only after its exact reviewed pins are resolved', async () => {
  const { ctx, pool, registry, space, output, reviewed, working, attempt, workingCandidate, retainedDecision, resolveBaseline }
    = await sparseLegacyProducer()
  const report = await registry.createPage({ spaceId: space.id, title: 'Downstream report', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Independent downstream work' })
  const consumer = await task(registry, space.id, 'Reuse reviewed output', report.page.id)
  await register(registry, consumer.runId, report.page.id, report.revision.id)
  await registry.submitRun(consumer.runId)
  const original = selected(registry, consumer.taskId)
  await registry.relateTask({ taskPageId: consumer.taskId, actorId: 'owner', requestId: 'use-accepted-producer', expectedRevision: 0,
    dependencies: [{ taskId: attempt.taskId, requires: 'accepted' }] })
  const refresh = () => registry.refreshTaskEvidenceDependencies(consumer.runId, 'owner', { expectedCandidateId: original.id })
  expect(refresh).toThrow('no available independent accepted artifact')
  expect(selected(registry, consumer.taskId)).toEqual(original)
  expect(registry.getAcceptanceDecision(attempt.runId)).toEqual(retainedDecision)

  registry.registerAcceptanceBaseline(resolveBaseline)
  const refreshed = await refresh()
  expect(refreshed.id).not.toBe(original.id)
  expect(refreshed.artifacts).toEqual(original.artifacts)
  expect(refreshed.inputPins).toEqual([{ pageId: output.page.id, revisionId: reviewed.id, anchor: null }])
  expect(refreshed.inputBindings).toEqual([expect.objectContaining({ kind: 'task-output', producerTaskId: attempt.taskId,
    pageId: output.page.id, revisionId: reviewed.id })])
  expect(registry.getPage(output.page.id)?.headRevisionId).toBe(working.id)
  expect(selected(registry, attempt.taskId)).toEqual(workingCandidate)
  expect(registry.getAcceptanceDecision(attempt.runId)).toEqual(retainedDecision)

  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(selected(restored, consumer.taskId)).toEqual(refreshed)
  expect(restored.getTaskEvidenceCandidate(consumer.taskId, 'owner', original.id)).toEqual(original)
  expect(restored.getAcceptanceDecision(attempt.runId)).toEqual(retainedDecision)
  expect(restored.getAcceptanceDecision(consumer.runId)).toBeUndefined()
})

async function submittedAttempt() {
  const { registry, pool, ctx } = await boot(), space = await registry.createSpace('Stored selection')
  const output = await registry.createPage({ spaceId: space.id, title: 'Output', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Retained output' })
  const attempt = await task(registry, space.id, 'Producer', output.page.id)
  await register(registry, attempt.runId, output.page.id, output.revision.id)
  await registry.submitRun(attempt.runId)
  return { registry, pool, ctx, space, attempt, candidate: selected(registry, attempt.taskId) }
}

it.each(['no task agreement row', 'an agreement without a selector'])('selects evidence over stored data with %s', async (stored) => {
  const { pool, ctx, attempt, candidate } = await submittedAttempt()
  await ctx.fiber.dispose()
  const rows = pool.media.get('space')?.tables.get('task_meta')
  if (rows === undefined) throw new Error('The task agreement table is required')
  if (stored === 'no task agreement row') rows.delete(attempt.taskId)
  else {
    const { candidateId: _candidateId, ...meta } = taskMetaRecord.parse(rows.get(attempt.taskId))
    rows.set(attempt.taskId, meta)
  }
  const restored = (await boot(pool)).registry
  await expect(restored.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: candidate.id }))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  const next = await restored.selectTaskEvidenceCandidate(attempt.runId, 'owner', { expectedCandidateId: null,
    artifacts: candidate.artifacts })
  expect(next.artifacts).toEqual(candidate.artifacts)
  expect(selected(restored, attempt.taskId).id).toBe(next.id)
})

it('adopts nothing when the stored receipt names different evidence than it reconstructs', async () => {
  const { registry, pool, ctx, attempt, candidate } = await submittedAttempt()
  const receipt = await registry.acceptRun(attempt.runId, 'owner', 'Independent approval')
  const reviewed = await approveSuccessor(registry, attempt.taskId, attempt.runId, 'independent-review', candidate)
  expect(reviewed.id).not.toBe(receipt.id)
  await ctx.fiber.dispose()
  const decisions = pool.media.get('space')?.tables.get('acceptances')
  if (decisions === undefined) throw new Error('The historical decisions are required')
  decisions.set(reviewed.id, { ...acceptanceRecord.parse(decisions.get(reviewed.id)), candidateId: 'f'.repeat(64) })
  const restored = (await boot(pool)).registry
  restored.registerAcceptanceBaseline((_run, decision) => decision.reviewedInputs)
  const before = selected(restored, attempt.taskId)
  await expect(restored.adoptAcceptedTaskEvidenceCandidate(attempt.runId, 'owner',
    { expectedCandidateId: before.id, expectedAcceptanceDecisionId: reviewed.id })).resolves.toBeUndefined()
  expect(selected(restored, attempt.taskId)).toEqual(before)
})
