/** Verification allocation, retained case budgets and history survive independent project executions. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import * as Sqlite from '@moonweaveai/cantilune-storage-sqlite'
import * as Domain from '@moonweaveai/cantilune-storage-domain'
import { afterEach, expect, it, vi } from 'vitest'
import SpaceRegistry, { acceptanceRequirementDigest, currentRunArtifacts, type EnsureVerificationCase } from '../src/index.ts'
import { structuredPlan } from '../src/workstreams.ts'
import { verificationCaseSpec } from '../src/verification-records.ts'
import { SqliteKvUnit } from '../../../storage/storage-sqlite/src/unit.ts'

const contexts: Context[] = [], roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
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
  const root = await mkdtemp(join(tmpdir(), 'cantilune-verification-')); roots.push(root)
  const ctx = await boot(root), registry = ctx.spaceRegistry, space = await registry.createSpace('Verification')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'create', requestId: 'project',
    project: { title: 'Stable milestones' } })
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Verifier', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const business = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Business', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.updatePage(business.page.id, { assigneeAgentId: agent.id })
  await registry.saveTask(business.page.id, 1, { objective: 'Produce exact evidence', acceptanceCriteria: 'The result is checked', expectedOutputs: ['Result'] })
  await registry.relateTask({ taskPageId: business.page.id, actorId: 'owner', requestId: 'relation', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId })
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'plan', action: 'create_draft',
    expectedRevision: 0, plan: structuredPlan.parse({ goal: 'Checked delivery', acceptanceRules: [], phases: [],
      milestones: [{ id: 'm1', title: 'Checked stage', taskIds: [business.page.id], acceptance: ['The result is checked'] }] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'activate', action: 'activate', expectedRevision: draft.revision })
  const submit = async (taskId: string, text: string) => {
    const page = registry.getPage(taskId)
    if (page === undefined) throw new Error('The test task is available')
    if (page.status === 'draft' || page.status === 'rework') await registry.transitionTask(taskId, 'queued', 'owner')
    const currentCase = registry.assertVerificationCase('execution-a', taskId, 'owner')
    const admission = currentCase?.spec == null ? null : await registry.reserveVerificationAttempt({ projectRunId: 'execution-a',
      taskId, actorId: 'owner', requestId: `producer:${registry.snapshot(space.id).runs.filter(run => run.taskPageId === taskId).length}` }, () => {})
    const casePins = currentCase?.spec?.inputs ?? []
    const started = await registry.startRun({ taskPageId: taskId, ownerPrincipalId: agent.id, actorId: 'owner', toolPreset: 'write',
      readablePageIds: [taskId, ...casePins.map(pin => pin.pageId)], inputRevisionIds: casePins,
      ...(admission === null ? {} : { verificationAttemptId: admission }) })
    const revision = await registry.appendRevision(taskId, registry.getPage(taskId)?.headRevisionId ?? '', { text }, { authorPrincipalId: 'owner' })
    await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: taskId, revisionId: revision.id,
      version: revision.id, evidence: 'The exact result was checked.' }])
    return { run: await registry.submitRun(started.run.id), revision }
  }
  const produce = async (taskId: string, text: string) => {
    const { run, revision } = await submit(taskId, text)
    const decision = await registry.acceptRun(run.id, 'owner', 'Checked exact report')
    return { run: registry.getRun(run.id), decision, revision }
  }
  const source = await produce(business.page.id, 'Independently accepted result')
  const meta = registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.page.id)
  if (meta === undefined) throw new Error('The source agreement is available')
  const inputs = [...source.run.inputPins, { pageId: business.page.id, revisionId: source.revision.id }]
    .map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId }))
  const input: EnsureVerificationCase = { projectId: project.projectId, milestoneId: 'm1', projectRunId: 'execution-a',
    actorId: 'owner', requestId: 'create', title: 'Stable milestones · Milestone m1', maxAttempts: 2,
    spec: { planVersion: 1, agreement: { objective: 'Verify the stage', acceptanceCriteria: ['Check exact result'], expectedOutputs: ['Report'] },
      assigneeAgentId: agent.id, policyScope: 'policy-v1', inputs,
      dependencies: [{ taskId: business.page.id, requires: 'accepted' }], sourceDigest: 'source-v1', deliveryBaselineId: null,
      instruction: 'Read the retained sources and write the verification report.', sourceEvidence: [{ taskId: business.page.id,
        runId: source.run.id, candidateId: meta.candidateId ?? null, requirementDigest: acceptanceRequirementDigest(meta),
        artifacts: currentRunArtifacts(source.decision.artifacts ?? source.run.artifacts).map(item => ({ pageId: item.pageId,
          revisionId: item.revisionId, digest: item.digest, mediaType: item.mediaType })),
        reviewedInputs: (source.decision.reviewedInputs ?? source.run.inputPins)
          .map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId })) }] } }
  return { root, ctx, registry, space, project, agent, business, input, produce, submit }
}

it('coalesces concurrent project executions into one target page and exact case', async () => {
  const { registry, input, space } = await fixture()
  const [first, second] = await Promise.all([registry.ensureVerificationCase(input, () => {}),
    registry.ensureVerificationCase({ ...input, projectRunId: 'execution-b' }, () => {})])
  expect(second.taskId).toBe(first.taskId)
  expect(second.caseId).toBe(first.caseId)
  expect(registry.verificationTargets(input.projectId, 'owner')).toHaveLength(1)
  expect(registry.snapshot(space.id).pages.filter(page => page.kind === 'task')).toHaveLength(2)
  expect(registry.snapshot(space.id).navigationPageIds).not.toContain(first.taskId)
  expect(await registry.ensureVerificationCase(input, () => {})).toEqual(first)
})

it('closes the assignment notice of a person whose verification task returns to the verifier', async () => {
  const { registry, input, space } = await fixture()
  const { taskId } = await registry.ensureVerificationCase(input, () => {})
  const member = await registry.inviteMember(space.id, 'owner', 'Reader', 'member', 'fixture-password')
  const meta = registry.snapshot(space.id).taskMeta.find(item => item.pageId === taskId)
  await registry.saveTask(taskId, meta?.revision ?? 1, { ownerPrincipalId: member.principalId })
  const assignments = () => registry.listAddressedNotices(space.id, member.principalId).filter(row => row.kind === 'assignment')
  expect(assignments()).toHaveLength(1)
  await registry.ensureVerificationCase({ ...input, projectRunId: 'execution-b' }, () => {})
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === taskId)?.ownerPrincipalId).toBe(input.spec.assigneeAgentId)
  expect(assignments().filter(row => row.archivedAt === null)).toEqual([])
})

it('restores ordered reader visits without exposing verification descendants in ordinary navigation', async () => {
  const { registry, input, ctx, root, space, project, business } = await fixture()
  const reader = await registry.inviteMember(space.id, 'owner', 'Reader', 'member', 'fixture-password')
  const actorId = reader.principalId
  const verification = await registry.ensureVerificationCase(input, () => {})
  const pageInput = { spaceId: space.id, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' } as const
  const appendix = await registry.createPage({ ...pageInput, title: 'Verification appendix', parentId: verification.taskId })
  const attachment = await registry.createPage({ ...pageInput, title: 'Appendix note', parentId: appendix.page.id })
  const privateNote = await registry.createPage({ ...pageInput, title: 'Later private note' })
  const visited = [project.projectId, business.page.id, privateNote.page.id]
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    for (const [index, pageId] of visited.entries()) {
      vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, index)))
      await registry.recordVisit(space.id, pageId, actorId)
    }
  } finally { vi.useRealTimers() }
  await registry.setAudience(privateNote.page.id, 'private', 'owner')

  await ctx.fiber.dispose()
  const restored = (await boot(root)).spaceRegistry
  expect(restored.snapshot(space.id, actorId).recentVisits.map(visit => visit.pageId)).toEqual([business.page.id, project.projectId])
  expect(restored.resolveReadableRevision(attachment.page.id, actorId)?.id).toBe(attachment.revision.id)
  const navigation = restored.ordinaryNavigationPageIds(space.id, actorId)
  expect(navigation).toEqual(expect.arrayContaining([business.page.id, project.projectId]))
  for (const pageId of [verification.taskId, appendix.page.id, attachment.page.id, privateNote.page.id]) {
    expect(navigation).not.toContain(pageId)
  }
})

it('preserves canonical identities through JSON/schema reload and ignores incidental source ordering', async () => {
  const { registry, input, ctx, root } = await fixture()
  const first = await registry.ensureVerificationCase(input, () => {})
  await ctx.fiber.dispose()
  const restored = (await boot(root)).spaceRegistry
  const reloadedSpec = verificationCaseSpec.parse(JSON.parse(JSON.stringify(input.spec)))
  const second = await restored.ensureVerificationCase({ ...input, spec: reloadedSpec }, () => {})
  expect(second).toEqual(first)
  const reordered = await restored.ensureVerificationCase({ ...input, projectRunId: 'execution-b', spec: { ...input.spec,
    inputs: [...input.spec.inputs].reverse(), sourceDigest: 'same-evidence-different-display' } }, () => {})
  expect(reordered.caseId).toBe(first.caseId)
})

it('keeps one report page when requirements change and fences a superseded execution', async () => {
  const { registry, input } = await fixture()
  const first = await registry.ensureVerificationCase(input, () => {})
  const next = await registry.ensureVerificationCase({ ...input, requestId: 'new-criteria', spec: { ...input.spec,
    agreement: { ...input.spec.agreement, acceptanceCriteria: ['Check the corrected criterion'] } } }, () => {})
  expect(next.taskId).toBe(first.taskId)
  expect(next.caseId).not.toBe(first.caseId)
  await expect(registry.ensureVerificationCase({ ...input, projectRunId: 'old-execution' }, () => {})).rejects.toMatchObject({ code: 'task/active-run' })
  expect(registry.verificationHistory(first.targetId, 'owner', { limit: 10 }).items).toHaveLength(2)
})

it('reserves producer budget once across project executions and does not bypass an unknown reservation', async () => {
  const { registry, input } = await fixture()
  const first = await registry.ensureVerificationCase(input, () => {})
  const attempt = await registry.reserveVerificationAttempt({ projectRunId: input.projectRunId, taskId: first.taskId,
    actorId: 'owner', requestId: 'producer-1' }, () => {})
  expect(attempt).not.toBeNull()
  await registry.ensureVerificationCase({ ...input, projectRunId: 'execution-b' }, () => {})
  expect(registry.verificationAttemptCount('execution-b', first.taskId, 'owner')).toBe(1)
  await expect(registry.reserveVerificationAttempt({ projectRunId: 'execution-b', taskId: first.taskId,
    actorId: 'owner', requestId: 'another-producer' }, () => {})).rejects.toMatchObject({ code: 'task/active-run' })
})

it('cancels subscriptions independently and retains exact allocation receipts', async () => {
  const { registry, input } = await fixture()
  const first = await registry.ensureVerificationCase(input, () => {})
  await registry.ensureVerificationCase({ ...input, projectRunId: 'execution-b' }, () => {})
  expect(await registry.cancelVerificationAttachments(input.projectRunId, 'owner', () => {})).toEqual([])
  expect(registry.assertVerificationCase('execution-b', first.taskId, 'owner')?.id).toBe(first.caseId)
  expect(await registry.cancelVerificationAttachments('execution-b', 'owner', () => {})).toEqual([first.taskId])
  expect(registry.verificationAllocationReceipt(input.projectRunId, 'owner', input.requestId)?.state).toBe('cancelled')
})

it('leaves no page, target, attachment or claims after an allocation batch fails', async () => {
  const { registry, input, space } = await fixture()
  const before = registry.snapshot(space.id).pages.map(page => page.id)
  // oxlint-disable-next-line typescript/unbound-method -- the fault interceptor forwards the actual unit receiver with call.
  const original = SqliteKvUnit.prototype.batch
  vi.spyOn(SqliteKvUnit.prototype, 'batch').mockImplementation(function (this: SqliteKvUnit, mutations) {
    if (mutations.some(item => 'table' in item && item.table === 'verification_targets')) return Promise.reject(new Error('durability unavailable'))
    return original.call(this, mutations)
  })
  await expect(registry.ensureVerificationCase(input, () => {})).rejects.toThrow('durability unavailable')
  expect(registry.snapshot(space.id).pages.map(page => page.id)).toEqual(before)
  expect(registry.verificationTargets(input.projectId, 'owner')).toEqual([])
  expect(registry.verificationAllocationReceipt(input.projectRunId, 'owner', input.requestId)).toBeUndefined()
})

it('pins historical case results when a newer case changes the same canonical report page', async () => {
  const { registry, input, produce } = await fixture()
  const first = await registry.ensureVerificationCase(input, () => {})
  const report = await produce(first.taskId, 'Report for the first criterion')
  await registry.ensureVerificationCase({ ...input, requestId: 'changed', spec: { ...input.spec,
    agreement: { ...input.spec.agreement, acceptanceCriteria: ['A different criterion'] } } }, () => {})
  const history = registry.verificationHistory(first.targetId, 'owner', { limit: 10 })
  expect(history.items.find(item => item.id === first.caseId)).toMatchObject({ decisionId: report.decision.id,
    reportRefs: [{ pageId: first.taskId, revisionId: report.revision.id }] })
  expect(history.items.find(item => item.id !== first.caseId)?.reportRefs).toEqual([])
  expect(registry.verificationTargets(input.projectId, 'owner')[0]?.currentCase?.state).toBe('unverified')
})

it('rolls back acceptance when a retained verification case belongs to another task', async () => {
  const { root, ctx, registry, space, input, submit } = await fixture()
  const original = await registry.ensureVerificationCase(input, () => {})
  const other = await registry.ensureVerificationCase({ ...input, milestoneId: null, requestId: 'delivery-case',
    title: 'Separate delivery verification' }, () => {})
  expect(other.taskId).not.toBe(original.taskId)
  expect(other.caseId).not.toBe(original.caseId)
  const { run, revision } = await submit(original.taskId, 'Milestone verification report')
  const candidate = registry.getTaskEvidenceCandidate(original.taskId, 'owner')
  if (candidate === undefined) throw new Error('Expected submitted milestone evidence')

  await ctx.fiber.dispose()
  {
    using database = new DatabaseSync(join(root, 'space.sqlite'))
    const update = database.prepare(`UPDATE u_space_task_meta SET value = json_set(value, '$.verificationCaseId', ?)
      WHERE key = ? AND json_extract(value, '$.verificationCaseId') = ?`)
    expect(update.run(other.caseId, original.taskId, original.caseId).changes).toBe(1)
  }

  const reopened = await boot(root), restored = reopened.spaceRegistry
  restored.assertVerificationTaskCase(original.taskId, 'owner', other.caseId)
  const selection = await restored.selectTaskEvidenceCandidate(run.id, 'owner', { expectedCandidateId: candidate.id })
  expect(selection).toMatchObject({ artifacts: candidate.artifacts, inputPins: candidate.inputPins })
  expect(selection.requirementDigest).not.toBe(candidate.requirementDigest)
  expect(selection.artifacts).toMatchObject([{ pageId: original.taskId, revisionId: revision.id }])
  const readAcceptanceState = () => {
    using database = new DatabaseSync(join(root, 'space.sqlite'), { readOnly: true })
    const tables = ['acceptances', 'acceptance_events', 'verification_results', 'pages', 'runs', 'task_meta',
      'reference_claims', 'receipts', 'audits']
    return tables.map(table => database.prepare(`SELECT key, value FROM u_space_${table} ORDER BY key`).all())
  }
  const before = readAcceptanceState()
  await expect(restored.acceptRun(run.id, 'owner', 'Independently reviewed the exact milestone report', null,
    { candidateId: selection.id, reviewInputPins: selection.inputPins }))
    .rejects.toMatchObject({ code: 'page/revision-conflict', message: 'The reviewed verification case is no longer current.' })
  expect(readAcceptanceState()).toEqual(before)

  await reopened.fiber.dispose()
  const persisted = (await boot(root)).spaceRegistry
  expect(persisted.getAcceptanceDecision(run.id)).toBeUndefined()
  expect(persisted.getRun(run.id)).toEqual(run)
  expect(persisted.getPage(original.taskId)?.status).toBe('review')
  expect(persisted.getTaskEvidenceCandidate(original.taskId, 'owner')).toEqual(selection)
  const taskMeta = persisted.snapshot(space.id).taskMeta.find(meta => meta.pageId === original.taskId)
  expect(taskMeta).toMatchObject({ verificationCaseId: other.caseId, acceptedRunId: null })
  expect(taskMeta?.acceptedDecisionId).toBeUndefined()
  for (const item of [original, other]) {
    const history = persisted.verificationHistory(item.targetId, 'owner', { limit: 10 })
    expect(history.items.find(entry => entry.id === item.caseId)).toMatchObject({ decisionId: null, reportRefs: [] })
  }
  expect(readAcceptanceState()).toEqual(before)
})

it('filters historical verification input and report pins by Space and current page access', async () => {
  const { registry, space, business, input, produce } = await fixture()
  const reader = await registry.inviteMember(space.id, null, 'Reader', 'member', 'test-password')
  const other = await registry.createSpace('Other Space')
  const first = await registry.ensureVerificationCase(input, () => {})
  const report = await produce(first.taskId, 'Checked the supplied evidence')
  const reportPin = { pageId: first.taskId, revisionId: report.revision.id }
  const inputPins = input.spec.inputs.filter(pin => pin.pageId === business.page.id)
  expect(inputPins.length).toBeGreaterThan(0)
  expect(registry.taskEvidenceRetentionPins(space.id, 'owner')).toEqual(expect.arrayContaining([...inputPins, reportPin]))
  expect(registry.taskEvidenceRetentionPins(other.id, 'owner')).toEqual([])

  await registry.setAudience(business.page.id, 'private', 'owner')
  expect(registry.taskEvidenceRetentionPins(space.id, reader.principalId)).toContainEqual(reportPin)
  for (const pin of inputPins) {
    expect(registry.taskEvidenceRetentionPins(space.id, reader.principalId)).not.toContainEqual(pin)
  }
  await registry.setAudience(first.taskId, 'private', 'owner')
  expect(registry.taskEvidenceRetentionPins(space.id, reader.principalId)).not.toContainEqual(reportPin)
  expect(registry.taskEvidenceRetentionPins(space.id, 'owner')).toEqual(expect.arrayContaining([...inputPins, reportPin]))
})

it('keeps spent case budget when another project execution requests a larger allowance', async () => {
  const { registry, input, produce } = await fixture()
  const first = await registry.ensureVerificationCase({ ...input, maxAttempts: 1 }, () => {})
  await produce(first.taskId, 'Checked report')
  await registry.completeVerificationAttachments(input.projectRunId, 'owner', () => {})
  const second = await registry.ensureVerificationCase({ ...input, projectRunId: 'execution-b', maxAttempts: 99 }, () => {})
  expect(second.caseId).toBe(first.caseId)
  expect(registry.verificationAttemptCount('execution-b', first.taskId, 'owner')).toBe(1)
  await registry.reopenTask(first.taskId, 'Explicit report correction; budget remains fixed.', 'owner')
  await expect(registry.reserveVerificationAttempt({ projectRunId: 'execution-b', taskId: first.taskId,
    actorId: 'owner', requestId: 'bypass-old-budget' }, () => {})).rejects.toMatchObject({ code: 'page/forbidden' })
})

it('requires a real producer admission and rechecks changed business requirements before consuming budget', async () => {
  const { registry, input, agent, business, space } = await fixture()
  const first = await registry.ensureVerificationCase(input, () => {})
  await registry.transitionTask(first.taskId, 'queued', 'owner')
  await expect(registry.startRun({ taskPageId: first.taskId, ownerPrincipalId: agent.id, actorId: 'owner',
    readablePageIds: [], toolPreset: 'write' })).rejects.toMatchObject({ code: 'page/forbidden' })
  const meta = registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.page.id)
  if (meta === undefined) throw new Error('The source agreement is retained')
  await registry.saveTask(business.page.id, meta.revision, { acceptanceCriteria: 'A new source obligation' })
  expect(() => { registry.assertVerificationTaskCase(first.taskId, 'owner') }).toThrow('business evidence')
  await expect(registry.reserveVerificationAttempt({ projectRunId: input.projectRunId, taskId: first.taskId,
    actorId: 'owner', requestId: 'stale-source' }, () => {})).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(registry.verificationAttemptCount(input.projectRunId, first.taskId, 'owner')).toBe(0)
})

it('classifies a linked task once and rejects an unlinked task or a different retained execution', async () => {
  const { ctx, registry, root, space, input, business } = await fixture()
  const first = await registry.ensureVerificationCase(input, () => {})
  const second = await registry.ensureVerificationCase({ ...input, projectRunId: 'execution-b' }, () => {})
  const unlinked = await registry.createPage({ spaceId: space.id, title: 'Unlinked task', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const classification = { projectRunId: first.projectRunId, projectId: first.projectId, milestoneId: input.milestoneId,
    kind: 'milestone' as const }
  const taskId = business.page.id
  const changes: string[] = []
  ctx.on('space/changed', (event) => {
    if (event.spaceId === space.id && event.reason === 'verification-classified') changes.push(event.reason)
  })
  const activity = { spaceId: space.id, actorId: 'owner', limit: 100, cursor: null }
  const audits = (target: SpaceRegistry) => target.teamActivity(activity).items
    .filter(item => item.action === 'verification-classified' && item.target?.pageId === taskId)
  const agreement = registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)
  if (agreement === undefined) throw new Error('The existing task agreement is required')

  await registry.markVerificationTask(taskId, classification)
  const classified = registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)
  expect(classified).toMatchObject({ revision: agreement.revision + 1, verificationFor: classification })
  const [audit] = audits(registry)
  expect(audits(registry)).toMatchObject([{ actorId: 'owner', detail: JSON.stringify(classification) }])
  await registry.markVerificationTask(taskId, { ...classification })
  await expect(registry.markVerificationTask(taskId, { ...classification, projectRunId: second.projectRunId }))
    .rejects.toMatchObject({ code: 'page/revision-conflict',
      message: 'This verification task already belongs to another retained execution.' })
  await expect(registry.markVerificationTask(unlinked.page.id, classification))
    .rejects.toMatchObject({ code: 'page/revision-conflict',
      message: 'Generated verification ownership does not match this project task.' })
  expect(changes).toEqual(['verification-classified'])
  expect(audits(registry)).toEqual([audit])
  expect(registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === unlinked.page.id)?.verificationFor).toBeUndefined()
  expect(registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)).toEqual(classified)

  await ctx.fiber.dispose()
  const reopened = await boot(root)
  const replayChange = vi.fn()
  reopened.on('space/changed', replayChange)
  await reopened.spaceRegistry.markVerificationTask(taskId, classification)
  expect(replayChange).not.toHaveBeenCalled()
  expect(audits(reopened.spaceRegistry)).toEqual([audit])
  expect(reopened.spaceRegistry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)).toEqual(classified)
})

it('associates legacy verification history twice and after restart without rewriting task or acceptance data', async () => {
  const { registry, input, business, ctx, root, space } = await fixture()
  await registry.markVerificationTask(business.page.id, { projectRunId: 'legacy-completed', projectId: input.projectId,
    milestoneId: 'm1', kind: 'milestone' })
  const before = registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.page.id)
  if (before?.acceptedRunId == null) throw new Error('The historical independently accepted report is retained')
  const decision = registry.getAcceptanceDecision(before.acceptedRunId)
  const mapping = { projectId: input.projectId, milestoneId: 'm1', projectRunId: 'legacy-completed',
    taskId: business.page.id, planVersion: 1, maxAttempts: 2, actorId: 'owner', state: 'completed' as const }
  await registry.adoptLegacyVerification(mapping)
  await registry.adoptLegacyVerification(mapping)
  const targets = registry.verificationTargets(input.projectId, 'owner')
  expect(targets).toHaveLength(1)
  expect(targets[0]?.currentCase).toMatchObject({ historicallyApproved: true, state: 'approved', decisionId: decision?.id })
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.page.id)).toEqual(before)
  expect(registry.getAcceptanceDecision(before.acceptedRunId)).toEqual(decision)
  await ctx.fiber.dispose()
  const restored = (await boot(root)).spaceRegistry
  await restored.adoptLegacyVerification(mapping)
  expect(restored.verificationTargets(input.projectId, 'owner')).toEqual(targets)
  expect(restored.snapshot(space.id).taskMeta.find(item => item.pageId === business.page.id)).toEqual(before)
  expect(restored.getAcceptanceDecision(before.acceptedRunId)).toEqual(decision)
})

it('keeps a sparse legacy decision without guessing report versions and later fills its exact resolved result', async () => {
  const { registry, input, business, space } = await fixture()
  await registry.markVerificationTask(business.page.id, { projectRunId: 'legacy-sparse', projectId: input.projectId,
    milestoneId: 'm1', kind: 'milestone' })
  const meta = registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.page.id)
  if (meta?.acceptedRunId == null) throw new Error('The original report approval is retained')
  const original = registry.getAcceptanceDecision(meta.acceptedRunId)
  if (original === undefined) throw new Error('The exact receipt is retained')
  const { artifacts: _artifacts, candidateId: _candidateId, ...sparse } = original
  const decision = vi.spyOn(registry, 'getAcceptanceDecision').mockReturnValue({ ...sparse, ruleId: 'legacy-independent' })
  const mapping = { projectId: input.projectId, milestoneId: 'm1', projectRunId: 'legacy-sparse', taskId: business.page.id,
    planVersion: 1, maxAttempts: 2, actorId: 'owner', state: 'completed' as const }
  await registry.adoptLegacyVerification(mapping)
  const target = registry.verificationTargets(input.projectId, 'owner')[0]
  if (target === undefined) throw new Error('The stable target is retained')
  expect(target.currentCase).toMatchObject({ historicallyApproved: true, state: 'blocked', decisionId: original.id, reportRefs: [] })
  expect(registry.verificationHistory(target.id, 'owner', { limit: 5 }).items[0]).toMatchObject({ decisionId: original.id, reportRefs: [] })
  const remove = registry.registerAcceptanceBaseline((_run, accepted) => accepted.ruleId === 'legacy-independent' ? [] : undefined)
  try {
    await registry.adoptLegacyVerification(mapping)
    expect(registry.verificationHistory(target.id, 'owner', { limit: 5 }).items[0]?.reportRefs)
      .toEqual(original.artifacts?.map(artifact => ({ pageId: artifact.pageId, revisionId: artifact.revisionId })))
    expect(registry.verificationTargets(input.projectId, 'owner')).toHaveLength(1)
  } finally { remove(); decision.mockRestore() }
  expect(registry.getAcceptanceDecision(meta.acceptedRunId)).toEqual(original)
})

it('changes a verification executor and its task agreement atomically while retaining the historical producer', async () => {
  const { registry, input, space, agent, produce } = await fixture()
  const first = await registry.ensureVerificationCase(input, () => {})
  const report = await produce(first.taskId, 'The first member verified the retained evidence.')
  const replacement = await registry.upsertAgent({ spaceId: space.id, name: 'Replacement verifier', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const next = await registry.ensureVerificationCase({ ...input, requestId: 'replace-executor',
    spec: { ...input.spec, assigneeAgentId: replacement.id } }, () => {})
  expect(next.taskId).toBe(first.taskId)
  expect(registry.getPage(next.taskId)?.assigneeAgentId).toBe(replacement.id)
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === next.taskId)?.ownerPrincipalId).toBe(replacement.id)
  expect(registry.getRun(report.run.id).ownerPrincipalId).toBe(agent.id)
  expect(registry.getAcceptanceDecision(report.run.id)?.id).toBe(report.decision.id)
})
