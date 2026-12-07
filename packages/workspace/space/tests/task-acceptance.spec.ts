import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'
import { acceptanceRecord, revisionRecord } from '../src/spec.ts'
import { currentTaskAcceptance, historicalTaskAcceptance, taskWorkingCopyDrift, taskEvidenceBindingMatches,
  type TaskAcceptanceInput } from '../src/task-acceptance.ts'
import { taskEvidenceCandidateRecord } from '../src/task-candidate.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  const pool = new MemoryMediaPool()
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Version acceptance')
  const task = await registry.createPage({ spaceId: space.id, title: 'Review task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  const source = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Exact source bytes' })
  const output = await registry.createPage({ spaceId: space.id, title: 'Result', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Exact result bytes' })
  await registry.saveTask(task.page.id, 1, { outputPageId: output.page.id })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const run = (await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: 'owner', toolPreset: 'write', readablePageIds: [source.page.id] })).run
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id, revisionId: output.revision.id,
    version: 'reviewed', evidence: 'Independent exact-version evidence' }])
  await registry.submitRun(run.id)
  const receipt = await registry.acceptRun(run.id, 'owner', 'The exact retained result satisfies the task')
  const snapshot = registry.snapshot(space.id)
  const page = snapshot.pages.find(item => item.id === task.page.id)
  const meta = snapshot.taskMeta.find(item => item.pageId === task.page.id)
  if (page === undefined || meta === undefined) throw new Error('The accepted task must remain available')
  const receipts = new Map(snapshot.acceptances.map(item => [item.id, item]))
  const revisions = pool.media.get('space')?.tables.get('revisions')
  if (revisions === undefined) throw new Error('Retained revisions must be available')
  const input: TaskAcceptanceInput = { page, meta, runs: snapshot.runs, ownerKind: 'local-user',
    acceptance: id => receipts.get(id), getPage: id => registry.getPage(id),
    revision: (id) => { const raw = revisions.get(id); return raw === undefined ? undefined : revisionRecord.parse(raw) },
    readableRevision: (pageId, revisionId) => registry.resolveReadableRevision(pageId, 'owner', revisionId) }
  const candidates = pool.media.get('space')?.tables.get('task_evidence_candidates')
  if (candidates === undefined) throw new Error('Selected task evidence must be retained')
  const selectedInput: TaskAcceptanceInput = { ...input, candidate: (id) => {
    const raw = candidates.get(id)
    return raw === undefined ? undefined : taskEvidenceCandidateRecord.parse(raw)
  } }
  return { registry, space, source, output, run, receipt, input: selectedInput, meta, receipts }
}

describe('historical acceptance', () => {
  it('retains selected acceptance and its receipt when a working output changes', async () => {
    const { registry, output, input, receipt } = await fixture()
    await registry.appendRevision(output.page.id, output.revision.id, { text: 'Different result' })
    expect(currentTaskAcceptance(input)).toEqual({ current: true, reason: null })
    expect(taskWorkingCopyDrift(input)).toMatchObject({ changed: true, outputPageIds: [output.page.id], inputPageIds: [] })
    expect(historicalTaskAcceptance(input)).toEqual({ accepted: true, acceptedAt: receipt.acceptedAt,
      acceptedBy: receipt.acceptedBy, decisionId: receipt.id })
  })

  it('keeps an unambiguous original receipt after reopening without granting current completion', async () => {
    const { input, meta, receipt } = await fixture()
    const reopened: TaskAcceptanceInput = { ...input, page: { ...input.page, status: 'queued' },
      meta: { ...meta, acceptedRunId: null, acceptedDecisionId: null, acceptedAt: null, acceptedBy: null } }
    expect(historicalTaskAcceptance(reopened)).toMatchObject({ accepted: true, decisionId: receipt.id })
    expect(currentTaskAcceptance(reopened)).toEqual({ current: false, reason: null })
  })

  it('requires a selected association to match metadata and a complete acyclic receipt chain', async () => {
    const { input, meta, receipt, receipts } = await fixture()
    const successor = acceptanceRecord.parse({ ...receipt, acceptedAt: '2099-01-01T00:00:00.000Z', previousAcceptanceId: receipt.id })
    receipts.set('review-next', { id: 'review-next', ...successor })
    const selected: TaskAcceptanceInput = { ...input, meta: { ...meta, acceptedDecisionId: 'review-next', acceptedAt: successor.acceptedAt } }
    expect(historicalTaskAcceptance(selected)).toMatchObject({ accepted: true, decisionId: 'review-next' })
    expect(historicalTaskAcceptance({ ...selected, meta: { ...selected.meta!, acceptedBy: 'unrelated' } }).accepted).toBe(false)
    receipts.set('review-next', { id: 'review-next', ...successor, previousAcceptanceId: 'review-next' })
    expect(historicalTaskAcceptance(selected).accepted).toBe(false)
    receipts.delete('review-next')
    expect(historicalTaskAcceptance(selected).accepted).toBe(false)
  })

  it('does not choose among competing historical originals after their association was cleared', async () => {
    const { input, meta, receipt, receipts } = await fixture()
    const run = input.runs[0]!
    receipts.set('other-run', { ...receipt, id: 'other-run', runId: 'other-run' })
    expect(historicalTaskAcceptance({ ...input, runs: [...input.runs, { ...run, id: 'other-run' }],
      meta: { ...meta, acceptedRunId: null, acceptedDecisionId: null, acceptedAt: null, acceptedBy: null } }).accepted).toBe(false)
  })
})

describe('selected-evidence acceptance applicability', () => {
  it('keeps acceptance current for a new readable prose revision with identical bytes and blocks', async () => {
    const { registry, output, input } = await fixture()
    const next = await registry.appendRevision(output.page.id, output.revision.id, { text: output.revision.text })
    expect(next.id).not.toBe(output.revision.id)
    expect(currentTaskAcceptance(input)).toEqual({ current: true, reason: null })
    expect(currentTaskAcceptance({ ...input, readableRevision: () => undefined })).toEqual({ current: false, reason: 'evidence_missing' })
  })

  it('keeps a frozen reviewed input separate from its mutable working head', async () => {
    const { registry, source, input, meta } = await fixture()
    await registry.appendRevision(source.page.id, source.revision.id, { text: 'Different subsequent feedback' })
    const changed: TaskAcceptanceInput = { ...input, meta: { ...meta, recheckRequired: true } }
    expect(currentTaskAcceptance(changed)).toEqual({ current: true, reason: null })
    expect(currentTaskAcceptance({ ...changed, readableRevision: () => undefined })).toEqual({ current: false, reason: 'evidence_missing' })
  })

  it.each(['content', 'media-type', 'body-kind', 'digest', 'blocks'] as const)('keeps selected evidence distinct from changed %s working versions', async (change) => {
    const { registry, output, input } = await fixture()
    const next = await registry.appendRevision(output.page.id, output.revision.id,
      { text: change === 'content' ? 'Changed bytes' : output.revision.text })
    const read = input.readableRevision!
    const changed: TaskAcceptanceInput = { ...input,
      getPage: (id) => { const page = input.getPage(id); return page === undefined || change !== 'body-kind' ? page : { ...page, bodyKind: 'file' } },
      readableRevision: (pageId, revisionId) => {
        const revision = read(pageId, revisionId)
        if (revision === undefined || revisionId !== next.id) return revision
        if (change === 'media-type') return { ...revision, mediaType: 'application/json' }
        if (change === 'digest') return { ...revision, digest: '0'.repeat(64) }
        if (change === 'blocks') return { ...revision, blocks: [{ id: 'changed', type: 'paragraph', text: 'Changed block content' }] }
        return revision
      } }
    expect(currentTaskAcceptance(changed)).toEqual({ current: true, reason: null })
    expect(taskWorkingCopyDrift(changed)).toMatchObject({ changed: true, outputPageIds: [output.page.id] })
  })

  it('never substitutes content equality for the native reviewer authority resolver', async () => {
    const { input, meta, receipt } = await fixture()
    const native: TaskAcceptanceInput = { ...input, meta: { ...meta, acceptanceRuleId: 'independent-rule' },
      acceptance: () => ({ ...receipt, ruleId: 'independent-rule' }) }
    expect(currentTaskAcceptance(native)).toEqual({ current: false, reason: 'recheck_required' })
    expect(currentTaskAcceptance({ ...native, reviewedInputs: () => null })).toEqual({ current: false, reason: 'recheck_required' })
    expect(currentTaskAcceptance({ ...native, reviewedInputs: () => receipt.reviewedInputs ?? [] }))
      .toEqual({ current: true, reason: null })
  })
})

describe('upstream content equivalence', () => {
  it.each(['identical', 'content', 'media-type', 'body-kind', 'digest', 'blocks', 'file'] as const)(
    'allows only exact readable prose when the accepted producer version has %s evidence', async (change) => {
      const { registry, output, input, receipt } = await fixture()
      const artifact = receipt.artifacts?.[0]
      const read = input.readableRevision
      if (artifact === undefined || read === undefined) throw new Error('The retained output and current reader are required')
      const next = await registry.appendRevision(output.page.id, output.revision.id,
        { text: change === 'content' ? 'Different producer bytes' : output.revision.text })
      const changed: TaskAcceptanceInput = { ...input,
        getPage: (id) => {
          const page = input.getPage(id)
          return page === undefined || change !== 'body-kind' ? page : { ...page, bodyKind: 'file' }
        },
        readableRevision: (pageId, revisionId) => {
          const revision = read(pageId, revisionId)
          if (revision === undefined || revisionId !== next.id) return revision
          if (change === 'media-type') return { ...revision, mediaType: 'application/json' }
          if (change === 'digest') return { ...revision, digest: '0'.repeat(64) }
          if (change === 'blocks') return { ...revision, blocks: [{ id: 'changed', type: 'paragraph', text: 'Changed block' }] }
          if (change === 'file') return { ...revision, fileName: 'unverified.txt' }
          return revision
        } }
      const binding = { kind: 'task-output' as const, producerTaskId: 'producer', pageId: artifact.pageId,
        revisionId: artifact.revisionId, digest: artifact.digest, mediaType: artifact.mediaType }
      const successor = { ...artifact, revisionId: next.id }
      expect(taskEvidenceBindingMatches(changed, binding, successor)).toBe(change === 'identical')
      expect(taskEvidenceBindingMatches({ ...changed, readableRevision: () => undefined }, binding, successor)).toBe(false)
    })
})
