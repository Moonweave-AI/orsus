/** Current Teams task state stays independent of retained execution history. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'
import { teamTaskPage, teamTasks } from '../src/teams.ts'
import { revisionRecord } from '../src/spec.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

async function open(pool: MemoryMediaPool) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return { ctx, registry: ctx.spaceRegistry }
}

async function fixture() {
  const pool = new MemoryMediaPool()
  const { ctx, registry } = await open(pool)
  const space = await registry.createSpace('Review')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await registry.createPage({ spaceId: space.id, title: 'Check evidence', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', assigneeAgentId: agent.id })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const { run } = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: agent.id,
    actorId: 'owner', readablePageIds: [], toolPreset: agent.toolPreset })
  const output = await registry.createPage({ spaceId: space.id, title: 'Evidence report', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Checked source evidence' })
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: '1', evidence: 'Independent source comparison' }])
  const tasks = (includeHistory = false) => teamTasks(registry.snapshot(space.id), new Date().toISOString(), includeHistory)
  const row = () => tasks(true).find(item => item.id === task.page.id)!
  return { ctx, registry, pool, space, taskId: task.page.id, run, output, tasks, row }
}

it('projects accepted task rows as completed while retaining the submitted run and independent acceptance', async () => {
  const { registry, taskId, run, tasks, row } = await fixture()
  await registry.setRunPhase(run.id, 'running', 'Comparing evidence', null)
  expect(row()).toMatchObject({ status: 'running', group: 'inProgress', stage: 'Comparing evidence' })
  await registry.submitRun(run.id)
  const submitted = registry.getRun(run.id)
  expect(row()).toMatchObject({ status: 'review', group: 'needsAttention', stage: submitted.stageLabel })
  const acceptance = await registry.acceptRun(run.id, 'owner', 'Evidence checked independently')
  expect(row()).toMatchObject({ status: 'done', group: 'recentComplete', stage: null,
    activeRunCount: 0, acceptedAt: acceptance.acceptedAt, attentionAt: null })
  expect(teamTaskPage(tasks(), 'recentComplete', 10, null).items).toContainEqual(expect.objectContaining({ id: taskId, stage: null }))
  expect(registry.getRun(run.id)).toMatchObject({ phase: 'submitted', stageLabel: submitted.stageLabel, endedAt: acceptance.acceptedAt })
})

it('does not revive an accepted attempt stage or review attention when the task is reopened', async () => {
  const { registry, taskId, run, space, row } = await fixture()
  await registry.submitRun(run.id)
  await registry.acceptRun(run.id, 'owner', 'First review accepted')
  await registry.reopenTask(taskId, 'Verify an additional source')
  expect(row()).toMatchObject({ status: 'queued', group: 'notStarted', stage: null, acceptedAt: null, attentionAt: null })
  expect(row().historicalAcceptance).toMatchObject({ accepted: true, decisionId: run.id })
  expect(registry.snapshot(space.id).acceptances).toContainEqual(expect.objectContaining({ runId: run.id }))
  expect(registry.getRun(run.id).phase).toBe('submitted')
  expect(registry.getRun(run.id).endedAt).not.toBeNull()
})

it('keeps requested rework separate from the ended submitted attempt and follows the next active attempt', async () => {
  const { registry, taskId, run, row } = await fixture()
  await registry.submitRun(run.id)
  await registry.reworkTask(taskId, 'owner')
  expect(row()).toMatchObject({ status: 'rework', group: 'notStarted', stage: null, attentionAt: null })
  expect(registry.getRun(run.id)).toMatchObject({ phase: 'submitted', stageLabel: 'Rework requested' })
  expect(registry.getRun(run.id).endedAt).not.toBeNull()
  await registry.transitionTask(taskId, 'queued', 'owner')
  const next = await registry.startRun({ taskPageId: taskId, ownerPrincipalId: run.ownerPrincipalId,
    actorId: 'owner', readablePageIds: [], toolPreset: 'write' })
  await registry.setRunPhase(next.run.id, 'running', 'Checking the new source', null)
  expect(row()).toMatchObject({ status: 'running', group: 'inProgress', stage: 'Checking the new source' })
})

it('omits the prior execution stage from cancelled history and from work reopened after failure', async () => {
  const { registry, taskId, run, row } = await fixture()
  await registry.setRunPhase(run.id, 'failed', 'Input unavailable', { code: 'input', message: 'Input unavailable' })
  expect(row()).toMatchObject({ status: 'failed', group: 'needsAttention' })
  await registry.cancelTask(taskId, 'Use a different input', 'owner')
  expect(row()).toMatchObject({ status: 'cancelled', group: 'history', stage: null, attentionAt: null })
  await registry.reopenTask(taskId, 'Input recovered')
  expect(row()).toMatchObject({ status: 'queued', group: 'notStarted', stage: null, attentionAt: null })
})

it('withholds what an activity row quotes while a registered rule says so', async () => {
  const { ctx, registry } = await open(new MemoryMediaPool())
  const space = await registry.createSpace('Quotes')
  const record = async (id: string, extra: object) => {
    await registry.recordActivity({ spaceId: space.id, actorId: 'owner', action: 'send', pageId: null, detail: '',
      ...extra, entity: { kind: 'message', id, label: `Label ${id}` } })
  }
  await record('excerpt', { text: { key: 'act.sent', params: { to: 'Team', excerpt: 'Private words' } } })
  await record('plain', { text: { key: 'act.sent', params: { to: 'Team' } } })
  await record('silent', {})
  const rows = () => new Map(registry.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 10, cursor: null }).items
    .flatMap(item => item.entity === undefined ? [] : [[item.entity.id, { entity: item.entity, text: item.text }] as const]))
  const quoted = rows()
  expect(quoted.get('excerpt')).toEqual({ entity: { kind: 'message', id: 'excerpt', label: 'Label excerpt' },
    text: { key: 'act.sent', params: { to: 'Team', excerpt: 'Private words' } } })

  const asked: unknown[] = []
  const release = registry.registerActivityQuoteRule((entity, viewer) => { asked.push([entity.id, viewer]); return true })
  const withheld = rows()
  expect(asked).toContainEqual(['excerpt', { spaceId: space.id, actorId: 'owner' }])
  expect(withheld.get('excerpt')).toEqual({ entity: { kind: 'message', id: 'excerpt' },
    text: { key: 'act.sent', params: { to: 'Team', excerpt: '' } } })
  expect(withheld.get('plain')).toEqual({ entity: { kind: 'message', id: 'plain' }, text: { key: 'act.sent', params: { to: 'Team' } } })
  expect(withheld.get('silent')).toEqual({ entity: { kind: 'message', id: 'silent' }, text: undefined })

  release()
  expect(rows()).toEqual(quoted)
  const logged = vi.spyOn(ctx.logger, 'error')
  registry.registerActivityQuoteRule(() => { throw new Error('fixture rule failure') })
  expect(rows().get('excerpt')?.entity).toEqual({ kind: 'message', id: 'excerpt' })
  expect(logged).toHaveBeenCalledWith('An activity quote rule failed; the quote is withheld.', expect.any(Error))
})

it('filters private activity before paging over mounted-file and page targets', async () => {
  const pool = new MemoryMediaPool()
  const { ctx, registry } = await open(pool)
  const space = await registry.createSpace('Project activity')
  const reader = await registry.inviteMember(space.id, 'owner', 'Reader', 'member', 'reader-fixture-password')
  const author = await registry.inviteMember(space.id, 'owner', 'Maintainer', 'admin', 'author-fixture-password')
  const mount = await registry.attachMount(space.id, 'activity-project', 'Linked project', null, 'fixture-host')
  const ordinary = await registry.createPage({ spaceId: space.id, title: 'Review notes', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Public notes' })
  const hidden = await registry.createPage({ spaceId: space.id, title: 'Private review notes', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Private notes' })
  await registry.setAudience(hidden.page.id, 'private', 'owner')
  const mounted = await registry.createPage({ spaceId: space.id, title: 'Input source', kind: 'content',
    bodyKind: 'mount-file', mediaType: 'text/plain', mountId: mount.id, mountRelativePath: 'src/input.txt', text: 'Linked input' })
  expect(registry.snapshot(space.id, reader.principalId).pages.map(page => page.id)).toEqual(
    expect.arrayContaining([ordinary.page.id, mounted.page.id]),
  )
  const now = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(now)
    await registry.recordTeamActivity(space.id, author.principalId, 'review-page', ordinary.page.id, 'Reviewed the notes')
    vi.setSystemTime(now + 1)
    await registry.recordTeamActivity(space.id, author.principalId, 'review-private', hidden.page.id, 'Reviewed private notes')
    vi.setSystemTime(now + 2)
    await registry.recordTeamActivity(space.id, author.principalId, 'review-file', mounted.page.id, 'Reviewed the input')
    vi.setSystemTime(now + 3)
    await registry.recordTeamActivity(space.id, 'owner', 'review-page', ordinary.page.id, 'Another member reviewed the notes')
  } finally { vi.useRealTimers() }

  const request = { spaceId: space.id, actorId: reader.principalId, memberId: author.principalId, limit: 1, cursor: null }
  const owner = registry.teamActivity({ ...request, actorId: 'owner', limit: 3 })
  expect(owner.items.map(item => item.action)).toEqual(['review-file', 'review-private', 'review-page'])
  const first = registry.teamActivity(request)
  expect(first.items).toMatchObject([{ actorId: author.principalId, action: 'review-file', detail: 'Reviewed the input',
    target: { pageId: mounted.page.id, title: 'Input source', kind: 'project-file', relativePath: 'src/input.txt' } }])
  expect(first.nextCursor).toBe(owner.items[0]?.id)
  if (first.nextCursor === null) throw new Error('The readable activity did not include a continuation')

  await ctx.fiber.dispose()
  const { registry: restored } = await open(pool)
  expect(restored.teamActivity(request)).toEqual(first)
  const second = restored.teamActivity({ ...request, cursor: first.nextCursor })
  expect(second.items).toMatchObject([{ id: owner.items[2]?.id, actorId: author.principalId, action: 'review-page',
    detail: 'Reviewed the notes', target: { pageId: ordinary.page.id, title: 'Review notes', kind: 'page', relativePath: null } }])
  expect(second.nextCursor).toBeNull()
})

it('exposes an activity origin only to viewers accepted by a registered reader and keeps it after reopening storage', async () => {
  const pool = new MemoryMediaPool()
  const { ctx, registry } = await open(pool)
  const space = await registry.createSpace('Origin activity')
  const reader = await registry.inviteMember(space.id, 'owner', 'Reader', 'member', 'reader-fixture-password')
  const other = await registry.inviteMember(space.id, 'owner', 'Other', 'member', 'other-fixture-password')
  const origin = { kind: 'resident-ledger' as const, entryId: 'ledger-1', sessionId: 'session-1', eventId: 'event-7' }
  await registry.recordTeamActivity(space.id, 'owner', 'resident-action', null, 'Agent action', origin)
  await registry.recordTeamActivity(space.id, 'owner', 'plain-action', null, 'No origin')
  const read = (actorId: string) => registry.teamActivity({ spaceId: space.id, actorId, limit: 10, cursor: null }).items
  expect(read(reader.principalId).every(item => !('origin' in item))).toBe(true)

  const calls: string[] = []
  const dispose = registry.registerActivityOriginAccess((seen, viewer) => {
    calls.push(`${seen.entryId}:${viewer.spaceId === space.id}:${viewer.actorId}`)
    return viewer.actorId === reader.principalId
  })
  expect(read(reader.principalId).find(item => item.action === 'resident-action')?.origin).toEqual(origin)
  expect(read(reader.principalId).find(item => item.action === 'plain-action')).not.toHaveProperty('origin')
  expect(read(other.principalId).every(item => !('origin' in item))).toBe(true)
  expect(calls).toContain(`ledger-1:true:${reader.principalId}`)

  await ctx.fiber.dispose()
  const { registry: restored } = await open(pool)
  const restoredDispose = restored.registerActivityOriginAccess(() => true)
  expect(restored.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 10, cursor: null }).items
    .find(item => item.action === 'resident-action')?.origin).toEqual(origin)
  restoredDispose()
  expect(restored.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 10, cursor: null }).items
    .every(item => !('origin' in item))).toBe(true)
  dispose()
})

it('treats a throwing activity origin reader as a rejection for its row and logs once per read', async () => {
  const { ctx, registry } = await open(new MemoryMediaPool())
  const space = await registry.createSpace('Reader failure')
  const origin = { kind: 'resident-ledger' as const, entryId: 'ledger-1', sessionId: null, eventId: null }
  await registry.recordTeamActivity(space.id, 'owner', 'first', null, 'First', origin)
  await registry.recordTeamActivity(space.id, 'owner', 'second', null, 'Second', { ...origin, entryId: 'ledger-2' })
  await registry.recordTeamActivity(space.id, 'owner', 'plain', null, 'Plain')
  const logged = vi.spyOn(ctx.logger, 'error').mockImplementation(() => undefined)
  const seen: object[] = []
  registry.registerActivityOriginAccess(() => { throw new Error('reader unavailable') })
  registry.registerActivityOriginAccess((candidate) => {
    seen.push(candidate)
    return candidate.entryId === 'ledger-2'
  })
  const items = registry.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 10, cursor: null }).items
  expect(items).toHaveLength(3)
  expect(items.find(item => item.action === 'first')).not.toHaveProperty('origin')
  expect(items.find(item => item.action === 'second')?.origin).toEqual({ ...origin, entryId: 'ledger-2' })
  expect(Object.isFrozen(items.find(item => item.action === 'second')?.origin)).toBe(true)
  expect(Object.isFrozen(seen[0])).toBe(true)
  expect(logged).toHaveBeenCalledTimes(1)
  expect(registry.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 10, cursor: null }).items).toHaveLength(3)
  expect(logged).toHaveBeenCalledTimes(2)
})

it('cancels an authorized draft with no saved agreement and retains its reason after reopening storage', async () => {
  const pool = new MemoryMediaPool()
  const { ctx, registry } = await open(pool)
  const space = await registry.createSpace('Draft tasks')
  const author = await registry.inviteMember(space.id, 'owner', 'Author', 'member', 'author-fixture-password')
  const reader = await registry.inviteMember(space.id, 'owner', 'Reader', 'guest', 'reader-fixture-password')
  const { page } = await registry.createPage({ spaceId: space.id, actorId: author.principalId, title: 'Review the draft',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: 'Unscheduled draft' })
  const meta = () => registry.snapshot(space.id).taskMeta.find(item => item.pageId === page.id)
  expect(meta()).toBeUndefined()
  const authorize = () => { registry.assertPageAction(page.id, author.principalId, 'write') }
  await expect(registry.cancelTask(page.id, '  ', author.principalId, authorize)).rejects.toThrow('cancel needs a reason')
  const reason = 'The draft duplicates existing work.'
  await expect(registry.cancelTask(page.id, reason, reader.principalId,
    () => { registry.assertPageAction(page.id, reader.principalId, 'write') })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.getPage(page.id)).toEqual(page)
  expect(meta()).toBeUndefined()

  const cancelled = await registry.cancelTask(page.id, reason, author.principalId, authorize)
  expect(cancelled).toMatchObject({ id: page.id, headRevisionId: page.headRevisionId, status: 'cancelled' })
  const agreement = meta()
  expect(agreement).toMatchObject({ revision: 2, objective: '', acceptanceCriteria: '', cancelReason: reason })
  expect(registry.snapshot(space.id).runs).toEqual([])
  await ctx.fiber.dispose()
  const { registry: restored } = await open(pool)
  expect(restored.getPage(page.id)).toEqual(cancelled)
  expect(restored.snapshot(space.id).taskMeta.find(item => item.pageId === page.id)).toEqual(agreement)
})

it('shows a manual submission only while review is pending and clears it from the accepted task row', async () => {
  const { registry, space } = await fixture()
  const human = await registry.inviteMember(space.id, null, 'Researcher', 'member', 'secret')
  const dispatch = await registry.reserveTeamDispatch({ spaceId: space.id, actorId: 'owner', targetPrincipalId: human.principalId,
    requestId: 'manual-review', text: 'Review the measurement report' })
  const taskId = await registry.prepareTeamTask(dispatch.id)
  await registry.advanceHumanTask({ pageId: taskId, actorId: human.principalId, action: 'start' })
  await registry.advanceHumanTask({ pageId: taskId, actorId: human.principalId, action: 'submit', note: 'Measurements checked' })
  const row = () => teamTasks(registry.snapshot(space.id), new Date().toISOString()).find(item => item.id === taskId)
  expect(row()).toMatchObject({ status: 'review', group: 'needsAttention', stage: 'Measurements checked' })
  await registry.advanceHumanTask({ pageId: taskId, actorId: 'owner', action: 'accept', note: 'Report verified independently' })
  expect(row()).toMatchObject({ status: 'done', group: 'recentComplete', stage: null })
})

it('retains selected completion and reports later output edits as working-copy drift', async () => {
  const { registry, space, taskId, run, output, row } = await fixture()
  await registry.submitRun(run.id)
  const acceptance = await registry.acceptRun(run.id, 'owner', 'Source report accepted')
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'Changed source report' })
  expect(row()).toMatchObject({ status: 'done', group: 'recentComplete', stage: null,
    acceptedAt: acceptance.acceptedAt, acceptanceReason: null,
    workingCopy: { changed: true, outputPageIds: [output.page.id], inputPageIds: [] } })
  const snapshot = registry.snapshot(space.id)
  expect(snapshot.pages.find(page => page.id === taskId)?.status).toBe('done')
  expect(snapshot.taskMeta.find(meta => meta.pageId === taskId)).toMatchObject({ acceptedAt: acceptance.acceptedAt,
    currentAcceptance: { current: true, reason: null } })
  expect(snapshot.acceptances).toContainEqual(expect.objectContaining({ runId: run.id }))
  expect(snapshot.buckets).toMatchObject({ review: 0, done: 1 })
  expect(snapshot.progress.accepted).toBe(1)
  expect(registry.isTaskDependencySatisfied({ taskId, requires: 'accepted' }, 'owner')).toBe(true)
  expect(acceptance.artifacts).toContainEqual(expect.objectContaining({ revisionId: output.revision.id }))
})

it('shows old completion as needing attention when its pinned task inputs require rechecking', async () => {
  const { registry, space, taskId, run } = await fixture()
  await registry.submitRun(run.id)
  await registry.acceptRun(run.id, 'owner', 'Original inputs accepted')
  const snapshot = registry.snapshot(space.id)
  const meta = snapshot.taskMeta.find(item => item.pageId === taskId)!
  const stale = { ...snapshot, taskMeta: snapshot.taskMeta.map(item => item.pageId === taskId
    ? { ...meta, recheckRequired: true, currentAcceptance: { current: false, reason: 'recheck_required' as const },
      acceptedAt: '2000-01-01T00:00:00.000Z' } : item) }
  const projected = teamTasks(stale, new Date().toISOString())
  expect(projected.find(item => item.id === taskId)).toMatchObject({ status: 'review', group: 'needsAttention', acceptanceReason: 'recheck_required' })
  expect(projected.map(task => task.id)).toContain(taskId)
})

it('retains reviewed output while a fresh attempt can accept a later revision', async () => {
  const { registry, space, taskId, run, output, row } = await fixture()
  await registry.submitRun(run.id)
  await registry.acceptRun(run.id, 'owner', 'Initial report accepted')
  await registry.reopenTask(taskId, 'Check the source')
  const next = (await registry.startRun({ taskPageId: taskId, ownerPrincipalId: run.ownerPrincipalId,
    actorId: 'owner', readablePageIds: [output.page.id], toolPreset: 'write' })).run
  await registry.registerRunArtifacts(next.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: '2', evidence: 'Report checked again' }])
  await registry.submitRun(next.id)
  await registry.acceptRun(next.id, 'owner', 'Pinned report accepted')
  const changed = await registry.appendRevision(output.page.id, output.revision.id, { text: 'New source calculation' })
  expect(row()).toMatchObject({ status: 'done', group: 'recentComplete', acceptanceReason: null,
    workingCopy: { changed: true, outputPageIds: [output.page.id], inputPageIds: [output.page.id] } })
  expect(registry.isTaskDependencySatisfied({ taskId, requires: 'accepted' }, 'owner')).toBe(true)
  await registry.reopenTask(taskId, 'Recheck the new calculation')
  const fresh = (await registry.startRun({ taskPageId: taskId, ownerPrincipalId: run.ownerPrincipalId,
    actorId: 'owner', readablePageIds: [output.page.id], toolPreset: 'write' })).run
  await registry.registerRunArtifacts(fresh.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: changed.id, version: '3', evidence: 'Current source independently checked' }])
  await registry.submitRun(fresh.id)
  await registry.acceptRun(fresh.id, 'owner', 'New calculation accepted')
  expect(row()).toMatchObject({ status: 'done', group: 'recentComplete', acceptanceReason: null })
  expect(registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)?.recheckRequired).toBe(false)
  expect(registry.isTaskDependencySatisfied({ taskId, requires: 'accepted' }, 'owner')).toBe(true)
})

it('accepts only the complete frozen input baseline and rejects replacement working heads', async () => {
  const { registry, space, taskId, run, output, row } = await fixture()
  await registry.submitRun(run.id)
  await registry.acceptRun(run.id, 'owner', 'Initial report accepted')
  const source = await registry.createPage({ spaceId: space.id, title: 'Original calculation', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Original calculation' })
  await registry.reopenTask(taskId, 'Verify current calculation')
  const next = (await registry.startRun({ taskPageId: taskId, ownerPrincipalId: run.ownerPrincipalId,
    actorId: 'owner', readablePageIds: [source.page.id, output.page.id], toolPreset: 'write' })).run
  const changed = await registry.appendRevision(source.page.id, source.revision.id, { text: 'Recomputed calculation' })
  await registry.registerRunArtifacts(next.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: '2', evidence: 'Report compared to the current calculation' }])
  await registry.submitRun(next.id)
  await expect(registry.acceptRun(next.id, 'owner', 'Incomplete baseline', null, {
    reviewInputPins: [{ pageId: output.page.id, revisionId: output.revision.id }],
  })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  await expect(registry.acceptRun(next.id, 'owner', 'Replacement working head', null, {
    reviewInputPins: [{ pageId: source.page.id, revisionId: changed.id },
      { pageId: output.page.id, revisionId: output.revision.id }],
  })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(registry.getPage(taskId)?.status).toBe('review')
  expect(registry.getRun(next.id).endedAt).toBeNull()
  await registry.acceptRun(next.id, 'owner', 'Retained original calculation independently reviewed', null, {
    reviewInputPins: [{ pageId: source.page.id, revisionId: source.revision.id },
      { pageId: output.page.id, revisionId: output.revision.id }],
  })
  expect(registry.getRun(next.id).inputPins).toContainEqual(expect.objectContaining({
    pageId: source.page.id, revisionId: source.revision.id,
  }))
  expect(row()).toMatchObject({ status: 'done', group: 'recentComplete', acceptanceReason: null,
    workingCopy: { changed: true, inputPageIds: [source.page.id], outputPageIds: [] } })
  expect(registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)).toMatchObject({
    recheckRequired: false, currentAcceptance: { current: true, reason: null },
  })
})

it('keeps current acceptance when a page used only by an obsolete attempt changes', async () => {
  const { registry, space, taskId, run, output, row } = await fixture()
  await registry.submitRun(run.id)
  await registry.acceptRun(run.id, 'owner', 'Initial report accepted')
  const source = await registry.createPage({ spaceId: space.id, title: 'Earlier calculation', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Earlier source' })
  for (const includeSource of [true, false]) {
    await registry.reopenTask(taskId, 'Use the selected calculation')
    const next = (await registry.startRun({ taskPageId: taskId, ownerPrincipalId: run.ownerPrincipalId,
      actorId: 'owner', readablePageIds: includeSource ? [source.page.id] : [], toolPreset: 'write' })).run
    await registry.registerRunArtifacts(next.id, 'owner', [{ kind: 'page', pageId: output.page.id,
      revisionId: output.revision.id, version: includeSource ? 'earlier' : 'current', evidence: 'Calculation checked' }])
    await registry.submitRun(next.id)
    await registry.acceptRun(next.id, 'owner', 'Selected calculation accepted')
  }
  await registry.appendRevision(source.page.id, source.revision.id, { text: 'Changed retired source' })
  expect(row()).toMatchObject({ status: 'done', group: 'recentComplete', acceptanceReason: null })
  expect(registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === taskId)?.recheckRequired).toBe(false)
  expect(registry.isTaskDependencySatisfied({ taskId, requires: 'accepted' }, 'owner')).toBe(true)
})

it.each(['missing', 'digest'] as const)('rejects selected completion when its retained output revision is %s', async (change) => {
  const { ctx, registry, pool, space, taskId, run, output } = await fixture()
  await registry.submitRun(run.id)
  const acceptance = await registry.acceptRun(run.id, 'owner', 'Exact retained output independently reviewed')
  await ctx.fiber.dispose()
  const revisions = pool.media.get('space')?.tables.get('revisions')
  if (revisions === undefined) throw new Error('The output revision must be retained')
  if (change === 'missing') revisions.delete(output.revision.id)
  else revisions.set(output.revision.id, { ...revisionRecord.parse(revisions.get(output.revision.id)), digest: '0'.repeat(64) })
  const { registry: restored } = await open(pool)
  const snapshot = restored.snapshot(space.id)
  const row = teamTasks(snapshot, new Date().toISOString()).find(item => item.id === taskId)
  const reason = change === 'missing' ? 'evidence_missing' : 'artifact_changed'
  expect(row).toMatchObject({ status: 'review', group: 'needsAttention', acceptedAt: null, acceptanceReason: reason })
  expect(snapshot.taskMeta.find(meta => meta.pageId === taskId)?.currentAcceptance)
    .toEqual({ current: false, reason })
  expect(restored.isTaskDependencySatisfied({ taskId, requires: 'accepted' }, 'owner')).toBe(false)
  expect(restored.getAcceptanceDecision(acceptance.id)).toMatchObject({ acceptedAt: acceptance.acceptedAt })
})
