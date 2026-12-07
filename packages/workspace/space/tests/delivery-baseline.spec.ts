/** Delivery versions retain independently selected candidate and acceptance history across restart. */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import { afterEach, expect, it } from 'vitest'
import Storage from '@moonweaveai/cantilune-storage'
import * as Sqlite from '@moonweaveai/cantilune-storage-sqlite'
import * as Domain from '@moonweaveai/cantilune-storage-domain'
import SpaceRegistry, { spaceDomainSpec } from '../src/index.ts'
import { structuredPlan } from '../src/workstreams.ts'
import { DeliveryBaselineId, deliveryEvidenceDigest } from '../src/delivery-baseline.ts'
import { deliveryBaselineRecord, projectDeliveryRefs } from '../src/delivery-baseline-records.ts'

const contexts: Context[] = [], roots = new Set<string>()
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots) await rm(root, { recursive: true, force: true })
  roots.clear()
})

async function boot(root: string) {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SpaceRegistry)
  return ctx
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-delivery-baseline-')); roots.add(root)
  const ctx = await boot(root), registry = ctx.spaceRegistry
  const space = await registry.createSpace('Versioned delivery')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project', action: 'create',
    project: { title: 'Independent report' } })
  const producer = await registry.upsertAgent({ spaceId: space.id, name: 'Researcher', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const plan = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'plan',
    expectedRevision: 0, action: 'create_draft', plan: structuredPlan.parse({ goal: 'Independently checked output',
      phases: [], milestones: [], acceptanceRules: ['Every required result has exact evidence'] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'activate',
    expectedRevision: plan.revision, action: 'activate' })
  const acceptedTask = async (title: string, inputs: readonly { pageId: string; revisionId: string }[] = [],
    baselineId?: DeliveryBaselineId) => {
    const task = await registry.createPage({ spaceId: space.id, title, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.updatePage(task.page.id, { assigneeAgentId: producer.id })
    await registry.saveTask(task.page.id, 1, { objective: `Produce ${title}`, acceptanceCriteria: 'Result supports its stated claim',
      expectedOutputs: ['Evidence report'] })
    await registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: `relate-${title}`, expectedRevision: 0,
      projectIds: [project.projectId], primaryProjectId: project.projectId })
    if (baselineId !== undefined) await registry.bindDeliveryVerification(baselineId, task.page.id, 'owner')
    await registry.transitionTask(task.page.id, 'queued', 'owner')
    const started = await registry.startRun({ taskPageId: task.page.id, actorId: 'owner', ownerPrincipalId: producer.id,
      toolPreset: 'write', readablePageIds: [task.page.id, ...inputs.map(pin => pin.pageId)], inputRevisionIds: [...inputs] })
    const output = await registry.createPage({ spaceId: space.id, title: `${title} output`, kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: `Checked ${title} result` })
    await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
      revisionId: output.revision.id, version: 'v1', evidence: 'Independently checked exact result and current requirements.' }])
    await registry.submitRun(started.run.id)
    const acceptance = await registry.acceptRun(started.run.id, 'owner', 'Independently checked the result and all required sources.')
    return { task, output, run: registry.getRun(started.run.id), acceptance }
  }
  const business = await acceptedTask('Business')
  return { root, ctx, registry, space, project, business, acceptedTask }
}

it('captures one canonical candidate and retains a separately accepted baseline through content edits and restart', async () => {
  const { registry, ctx, root, project, business, acceptedTask } = await fixture()
  const candidate = await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])
  const refs = registry.deliveryBaselineState(project.projectId, 'owner').refs
  expect(await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id, business.task.page.id])).toEqual(candidate)
  expect(registry.deliveryBaselineState(project.projectId, 'owner').refs).toEqual(refs)
  const report = await acceptedTask('Final report', [{ pageId: business.output.page.id, revisionId: business.output.revision.id }], candidate.id)
  const accepted = await registry.acceptDeliveryBaseline(candidate.id, report.task.page.id, 'owner')
  const state = registry.deliveryBaselineState(project.projectId, 'owner')
  expect(state.candidate?.id).toBe(candidate.id)
  expect(state.accepted).toEqual(accepted)
  expect(state.baselines).toHaveLength(1)
  expect(state.acceptances).toHaveLength(1)
  expect(await registry.acceptDeliveryBaseline(candidate.id, report.task.page.id, 'owner')).toEqual(accepted)
  expect(registry.deliveryBaselineState(project.projectId, 'owner').refs).toEqual(state.refs)
  await registry.appendRevision(business.output.page.id, business.output.revision.id, { text: 'Unaccepted working edit' })
  expect(await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])).toEqual(candidate)
  expect(registry.getTaskWorkingCopyDrift(business.task.page.id, 'owner')).toMatchObject({
    changed: true, outputPageIds: [business.output.page.id],
  })
  expect(registry.deliveryBaselineState(project.projectId, 'owner').accepted).toEqual(accepted)
  await ctx.fiber.dispose()
  const restored = (await boot(root)).spaceRegistry
  expect(restored.deliveryBaselineState(project.projectId, 'owner')).toEqual(state)
})

it('observes a current delivered project after archive without admitting execution or hiding later source changes', async () => {
  const { registry, project, business, acceptedTask, space } = await fixture()
  const baseline = await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])
  const report = await acceptedTask('Final report', [{ pageId: business.output.page.id, revisionId: business.output.revision.id }], baseline.id)
  const receipt = await registry.acceptDeliveryBaseline(baseline.id, report.task.page.id, 'owner')
  await registry.applyProject({ spaceId: space.id, projectId: project.projectId, actorId: 'owner', requestId: 'archive-delivered',
    action: 'archive', expectedRevision: registry.projectOverview(project.projectId, 'owner').revision })
  expect(registry.currentDeliveryAcceptance(project.projectId, 'owner')).toEqual(receipt)
  await expect(registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])).rejects.toMatchObject({ code: 'page/revision-conflict' })
  const meta = registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.task.page.id)
  if (meta === undefined) throw new Error('The retained source agreement is available')
  await registry.saveTask(business.task.page.id, meta.revision, { acceptanceCriteria: 'A newly required independent check' })
  expect(registry.currentDeliveryAcceptance(project.projectId, 'owner')).toBeNull()
  expect(registry.deliveryBaselineState(project.projectId, 'owner').accepted).toEqual(receipt)
})

it('rejects source drift and a final report that did not verify the exact accepted output', async () => {
  const { registry, project, business, acceptedTask } = await fixture()
  const candidate = await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])
  const unrelated = await acceptedTask('Unrelated report', [], candidate.id)
  await expect(registry.acceptDeliveryBaseline(candidate.id, unrelated.task.page.id, 'owner')).rejects.toThrow('every exact accepted business output')
  expect(registry.deliveryBaselineState(project.projectId, 'owner').accepted).toBeNull()
  const report = await acceptedTask('Exact final report', [{ pageId: business.output.page.id, revisionId: business.output.revision.id }], candidate.id)
  const agreement = registry.snapshot(candidate.spaceId).taskMeta.find(item => item.pageId === business.task.page.id)
  if (agreement === undefined) throw new Error('The task agreement is required')
  await registry.saveTask(business.task.page.id, agreement.revision, { acceptanceCriteria: 'A newer requirement must be independently verified' })
  await expect(registry.acceptDeliveryBaseline(candidate.id, report.task.page.id, 'owner')).rejects.toThrow('current independent acceptance')
  expect(registry.deliveryBaselineState(project.projectId, 'owner').acceptances).toEqual([])
})

it('rechecks queued authority before atomically publishing candidate and accepted selections', async () => {
  const { registry, project, business, acceptedTask } = await fixture()
  const deny = () => { throw new Error('Current execution authority was revoked') }
  await expect(registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id], deny)).rejects.toThrow('revoked')
  expect(registry.deliveryBaselineState(project.projectId, 'owner').candidate).toBeNull()
  const candidate = await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])
  const report = await acceptedTask('Authorized final report', [{ pageId: business.output.page.id, revisionId: business.output.revision.id }], candidate.id)
  await expect(registry.acceptDeliveryBaseline(candidate.id, report.task.page.id, 'owner', deny)).rejects.toThrow('revoked')
  expect(registry.deliveryBaselineState(project.projectId, 'owner').acceptances).toEqual([])
})

it('requires a fresh final decision for changed business criteria even when every output revision stays identical', async () => {
  const { registry, project, business, acceptedTask, space, ctx, root } = await fixture()
  const candidate = await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])
  const report = await acceptedTask('Original final report', [{ pageId: business.output.page.id,
    revisionId: business.output.revision.id }], candidate.id)
  const originalDelivery = await registry.acceptDeliveryBaseline(candidate.id, report.task.page.id, 'owner')
  const agreement = registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.task.page.id)
  if (agreement === undefined) throw new Error('The business agreement is required')
  await registry.saveTask(business.task.page.id, agreement.revision, { acceptanceCriteria: 'Verify the additional current source assumption',
    acceptanceRuleId: 'changed-business-review' })
  const selected = registry.getTaskEvidenceCandidate(business.task.page.id, 'owner')
  if (selected === undefined) throw new Error('The original selected evidence is required')
  const reviewed = await registry.selectTaskEvidenceCandidate(business.run.id, 'owner', { expectedCandidateId: selected.id })
  await registry.revalidateRunAcceptance(business.run.id, 'owner', 'Independently verified the additional requirement.', 'changed-business-review', {
    candidateId: reviewed.id,
    artifacts: business.run.artifacts, expectedAcceptanceDecisionId: business.acceptance.id,
    reviewInputPins: business.run.inputPins.map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId })),
  })
  registry.registerAcceptanceBaseline((_run, decision) => decision.ruleId === 'changed-business-review' ? decision.reviewedInputs : undefined)
  const successor = await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])
  expect(successor.id).not.toBe(candidate.id)
  expect(successor.tasks[0]?.outputs).toEqual(candidate.tasks[0]?.outputs)
  expect(registry.deliveryBaselineState(project.projectId, 'owner').accepted).toEqual(originalDelivery)
  await expect(registry.acceptDeliveryBaseline(successor.id, report.task.page.id, 'owner')).rejects.toThrow('exact delivery baseline')
  await registry.bindDeliveryVerification(successor.id, report.task.page.id, 'owner')
  await expect(registry.acceptDeliveryBaseline(successor.id, report.task.page.id, 'owner')).rejects.toThrow('exact delivery baseline')
  const freshReport = await acceptedTask('New independently checked final report', [{ pageId: business.output.page.id,
    revisionId: business.output.revision.id }], successor.id)
  const newDelivery = await registry.acceptDeliveryBaseline(successor.id, freshReport.task.page.id, 'owner')
  const state = registry.deliveryBaselineState(project.projectId, 'owner')
  expect(state.candidate?.id).toBe(successor.id)
  expect(state.accepted).toEqual(newDelivery)
  expect(state.baselines.map(item => item.id)).toEqual(expect.arrayContaining([candidate.id, successor.id]))
  expect(state.acceptances.map(item => item.id)).toEqual(expect.arrayContaining([originalDelivery.id, newDelivery.id]))
  expect(registry.projectOverview(project.projectId, 'owner').delivery).toMatchObject({
    candidate: { baselineId: successor.id }, accepted: { id: newDelivery.id }, candidateMatchesAccepted: true,
  })
  await ctx.fiber.dispose()
  const restored = (await boot(root)).spaceRegistry
  expect(restored.deliveryBaselineState(project.projectId, 'owner')).toEqual(state)
})

it('reuses the selected delivery version when a new independent receipt approves the same business candidate', async () => {
  const { registry, project, business, space, acceptedTask } = await fixture()
  const baseline = await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])
  const candidate = registry.getTaskEvidenceCandidate(business.task.page.id, 'owner')
  const meta = registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.task.page.id)
  if (candidate === undefined || meta === undefined) throw new Error('The selected business evidence is required')
  expect(baseline.tasks[0]?.candidateId).toBe(candidate.id)
  await registry.saveTask(business.task.page.id, meta.revision, { acceptanceRuleId: 'same-business-evidence' })
  registry.registerAcceptanceBaseline((_run, decision) => decision.ruleId === 'same-business-evidence' ? decision.reviewedInputs : undefined)
  const decision = await registry.revalidateRunAcceptance(business.run.id, 'owner', 'Independently verified the unchanged selected evidence again.',
    'same-business-evidence', { candidateId: candidate.id, artifacts: candidate.artifacts,
      reviewInputPins: candidate.inputPins, expectedAcceptanceDecisionId: business.acceptance.id })
  expect(decision.id).not.toBe(business.acceptance.id)
  expect(await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])).toEqual(baseline)
  expect(registry.deliveryBaselineState(project.projectId, 'owner').baselines).toHaveLength(1)
  const report = await acceptedTask('Final report after equivalent review', [{ pageId: business.output.page.id,
    revisionId: business.output.revision.id }], baseline.id)
  expect((await registry.acceptDeliveryBaseline(baseline.id, report.task.page.id, 'owner')).baselineId).toBe(baseline.id)
})

it('keeps immutable delivery history and selectors detached from returned capture, acceptance and state values', async () => {
  const { registry, project, business, acceptedTask } = await fixture()
  const baseline = await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])
  const original = structuredClone(baseline)
  baseline.businessTaskIds.splice(0)
  baseline.tasks[0]?.outputs.splice(0)
  expect(registry.deliveryBaselineState(project.projectId, 'owner').candidate).toEqual(original)
  const report = await acceptedTask('Detached final report', [{ pageId: business.output.page.id,
    revisionId: business.output.revision.id }], original.id)
  const accepted = await registry.acceptDeliveryBaseline(original.id, report.task.page.id, 'owner')
  const receipt = structuredClone(accepted)
  accepted.outputs.splice(0)
  const state = registry.deliveryBaselineState(project.projectId, 'owner')
  expect(state.accepted).toEqual(receipt)
  state.baselines[0]?.tasks.splice(0)
  state.accepted?.outputs.splice(0)
  if (state.refs !== null) state.refs.candidateBaselineId = null
  const restored = registry.deliveryBaselineState(project.projectId, 'owner')
  expect(restored.candidate).toEqual(original)
  expect(restored.accepted).toEqual(receipt)
  expect(restored.refs?.candidateBaselineId).toBe(original.id)
})

it('round-trips delivery evidence digests and reuses the explicitly selected equivalent historical identity after restart', async () => {
  const { registry, project, business, ctx, root } = await fixture()
  const baseline = await registry.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])
  const durable = deliveryBaselineRecord.parse(JSON.parse(JSON.stringify(baseline)))
  expect(deliveryEvidenceDigest(baseline)).toBe(deliveryEvidenceDigest(durable))
  const { createdAt: _createdAt, ...oldEvidence } = durable
  const legacyPayload = { ...oldEvidence, tasks: oldEvidence.tasks.map(({ decisionId: _decisionId, ...task }) => task) }
  const legacyId = DeliveryBaselineId(createHash('sha256').update(JSON.stringify(legacyPayload)).digest('hex'))
  expect(legacyId).not.toBe(baseline.id)
  await ctx.fiber.dispose()
  const backend = new Sqlite.SqliteStorageBackend(new Sqlite.Config({ path: join(root, 'space.sqlite'), journalMode: 'wal' }))
  const unit = await backend.kv.open({ name: spaceDomainSpec.name, version: spaceDomainSpec.version,
    tables: Object.keys(spaceDomainSpec.tables), hasGlobal: false })
  try {
    const snapshot = await unit.loadAll(), refs = projectDeliveryRefs.parse(snapshot.tables.project_delivery_refs?.[project.projectId])
    if (unit.batch === undefined) throw new Error('The production SQLite fixture supports atomic batch preparation')
    await unit.batch([{ operation: 'put', table: 'delivery_baselines', key: legacyId, value: durable },
      { operation: 'put', table: 'project_delivery_refs', key: project.projectId, value: { ...refs, candidateBaselineId: legacyId } }])
  } finally {
    await unit.close(); await backend.close()
  }
  const restored = (await boot(root)).spaceRegistry
  const before = restored.deliveryBaselineState(project.projectId, 'owner')
  expect((await restored.captureDeliveryBaseline(project.projectId, 'owner', [business.task.page.id])).id).toBe(legacyId)
  expect(restored.deliveryBaselineState(project.projectId, 'owner')).toEqual(before)
  expect(before.baselines.map(row => row.id).sort()).toEqual([baseline.id, legacyId].sort())
  const report = await restored.createPage({ spaceId: baseline.spaceId, title: 'Report', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  await restored.saveTask(report.page.id, 1, { objective: 'Verify the selected retained delivery version' })
  await restored.relateTask({ taskPageId: report.page.id, actorId: 'owner', requestId: 'report-retained-baseline', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId })
  await restored.bindDeliveryVerification(legacyId, report.page.id, 'owner')
  expect(restored.snapshot(baseline.spaceId).taskMeta.find(row => row.pageId === report.page.id)?.deliveryBaselineId).toBe(legacyId)
})
