// @vitest-environment jsdom
/** Review surfaces present Host state without starting work on render. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { TaskEvidenceCandidateId } from '@moonweaveai/cantilune-space'
import { ProjectRunId } from '@moonweaveai/cantilune-cantilune-tools'
import type { SpaceReviewState, SpaceProjectExecutionState } from '@moonweaveai/cantilune-api-space-controller/types'
import { SpaceAiReview, SpaceProjectExecution } from '../src/client/SpaceNativeWork.tsx'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { taskComposerFixture } from './space-api.ts'

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => { cleanup(); for (const resource of resources.splice(0)) await resource.host.dispose() })
function t(key: SpaceKey): string { return en[key] }

it('shows automatic admission, reviewer identity, decisions, and the real review conversation without a start action', async () => {
  const fixture = await taskComposerFixture(); resources.push(fixture)
  await fixture.store.refresh()
  const state = fixture.store.getSnapshot()
  const requestNativeReview = vi.fn(async () => {})
  const openSession = vi.fn()
  const data: SpaceReviewState = { submitted: true, reviewerIds: [fixture.agent.id], items: [], automatic: {
    spaceId: fixture.spaceId, taskId: 'submitted-task', sourceRunId: 'submitted-attempt', phase: 'pending', reason: 'Waiting for the selected reviewer to become available.',
    reviewerAgentId: fixture.agent.id, reviewId: null, attemptedReviewerIds: [], updatedAt: '2026-10-27T00:00:00.000Z',
  } }
  const view = (value: SpaceReviewState) => {
    // This surface consumes only the team review resource.
    const useResource = (() => ({ status: 'live', value: { kind: 'review', value }, failure: undefined })) as Parameters<typeof SpaceAiReview>[0]['useResource']
    return <SpaceAiReview taskId="submitted-task" screen={state} actions={createSpaceActions(fixture.store)} t={t}
      useResource={useResource} requestNativeReview={requestNativeReview} openSession={openSession} />
  }
  const rendered = render(view(data))
  expect(screen.getByRole('status').textContent).toContain(en['native.autoReview.pending'])
  expect(within(screen.getByRole('status').parentElement!).getByText(fixture.agent.name)).toBeTruthy()
  expect(screen.getByText('Waiting for the selected reviewer to become available.')).toBeTruthy()
  expect(screen.getByRole('button', { name: en['native.requestReview'] }).closest('details')?.hasAttribute('open')).toBe(false)
  expect(requestNativeReview).not.toHaveBeenCalled()

  const reviewing: SpaceReviewState = { ...data, automatic: null, items: [{ id: 'independent-review',
    reviewerAgentId: fixture.agent.id, reviewerSessionId: 'review-session', phase: 'reviewing', error: null, basis: null, failureCode: null, continuationCount: 0, recoveryPending: false, findings: [] }] }
  rendered.rerender(view(reviewing))
  expect(screen.getByRole('status').textContent).toContain(en['native.review.reviewing'])
  expect(screen.queryByText(en['native.adjustReview'])).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['native.openReview'] }))
  expect(openSession).toHaveBeenCalledWith('review-session')

  rendered.rerender(view({ ...reviewing, submitted: false, automatic: { ...data.automatic!, phase: 'reviewing' },
    items: [{ ...reviewing.items[0]!, phase: 'approved', basis: 'Current evidence checked.' }] }))
  expect(screen.getByRole('status').textContent).toContain(en['native.review.approved'])
  expect(screen.getByRole('status').querySelector('[data-state]')?.getAttribute('data-state')).toBe('done')
  expect(screen.queryByText(en['native.adjustReview'])).toBeNull()
  expect(requestNativeReview).not.toHaveBeenCalled()

  rendered.rerender(view({ ...reviewing, submitted: false, items: [{ ...reviewing.items[0]!, phase: 'changes_requested', basis: 'Measurements need correction.' }] }))
  expect(screen.getByRole('status').textContent).toContain(en['native.review.changes_requested'])
  expect(screen.getByText('Measurements need correction.')).toBeTruthy()
})

it('keeps retained AI reviews for accepted work and hides an empty submission prompt', async () => {
  const fixture = await taskComposerFixture()
  resources.push(fixture)
  const created = await fixture.host.space.createPage({ spaceId: fixture.spaceId, title: 'Manually accepted work', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: '', assigneeAgentId: fixture.agent.id, actorId: 'owner' })
  const taskId = created.page.id
  await fixture.host.space.transitionTask(taskId, 'queued', 'owner')
  const { run } = await fixture.host.space.startRun({ taskPageId: taskId, ownerPrincipalId: fixture.agent.id,
    actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write' })
  await fixture.host.space.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: taskId,
    revisionId: created.revision.id, version: '1', evidence: 'Retained submitted result' }])
  await fixture.host.space.submitRun(run.id, null)
  await fixture.host.space.acceptRun(run.id, 'owner', 'Checked the submitted result')
  await fixture.store.refresh()
  const state = fixture.store.getSnapshot()
  expect(state.snapshot?.taskMeta.find(meta => meta.pageId === taskId)?.currentAcceptance?.current).toBe(true)

  const view = (items: SpaceReviewState['items']) => {
    const value: SpaceReviewState = { submitted: false, reviewerIds: [], automatic: null, items }
    const useResource = (() => ({
      status: 'live', value: { kind: 'review', value }, failure: undefined,
    })) as Parameters<typeof SpaceAiReview>[0]['useResource']
    return <SpaceAiReview taskId={taskId} screen={state} actions={createSpaceActions(fixture.store)} t={t}
      useResource={useResource} requestNativeReview={vi.fn()} openSession={vi.fn()} />
  }
  const rendered = render(view([]))
  expect(screen.queryByRole('region', { name: en['native.review'] })).toBeNull()
  rendered.rerender(view([{ id: 'retained-review', reviewerAgentId: fixture.agent.id, reviewerSessionId: 'prior-review-session',
    phase: 'approved', basis: 'The independent review was retained.', findings: [], failureCode: null,
    continuationCount: 0, recoveryPending: false, error: null }]))
  expect(screen.getByText('The independent review was retained.')).toBeTruthy()
  expect(screen.getByRole('button', { name: en['native.openReview'] })).toBeTruthy()
})

it('keeps an automatic terminal receipt distinct from approval and exposes retained admission errors', async () => {
  const fixture = await taskComposerFixture(); resources.push(fixture)
  await fixture.store.refresh()
  const useResource = (() => ({ status: 'live', value: { kind: 'review', value: {
    submitted: true, reviewerIds: [], items: [], automatic: { spaceId: fixture.spaceId, taskId: 'submitted-task', sourceRunId: 'submitted-attempt', phase: 'settled',
      reason: 'No independent reviewer currently has access to the submission.', reviewerAgentId: null, reviewId: null,
      attemptedReviewerIds: [], updatedAt: '2026-10-27T00:00:00.000Z' },
  } }, failure: undefined })) as Parameters<typeof SpaceAiReview>[0]['useResource']
  const requestNativeReview = vi.fn(async () => {})
  render(<SpaceAiReview taskId="submitted-task" screen={fixture.store.getSnapshot()} actions={createSpaceActions(fixture.store)} t={t}
    useResource={useResource} requestNativeReview={requestNativeReview} openSession={vi.fn()} />)
  expect(screen.getByRole('status').textContent).toContain(en['native.autoReview.settled'])
  expect(screen.queryByText(en['native.review.approved'])).toBeNull()
  expect(screen.getByText('No independent reviewer currently has access to the submission.')).toBeTruthy()
  expect(requestNativeReview).not.toHaveBeenCalled()
})

it('shows recovery and its cause without presenting an older failed receipt as the current review', async () => {
  const fixture = await taskComposerFixture(); resources.push(fixture)
  await fixture.store.refresh()
  const data: SpaceReviewState = { submitted: true, reviewerIds: [fixture.agent.id], automatic: null, items: [{
    id: 'retrying-review', reviewerAgentId: fixture.agent.id, reviewerSessionId: 'retained-review-session',
    phase: 'reviewing', basis: null, findings: [], failureCode: 'provider_error',
    continuationCount: 1, recoveryPending: true, error: 'MALFORMED_RESPONSE: invalid tool JSON',
  }] }
  const view = (value: SpaceReviewState) => {
    // This surface consumes only the team review resource.
    const useResource = (() => ({ status: 'live', value: { kind: 'review', value }, failure: undefined })) as Parameters<typeof SpaceAiReview>[0]['useResource']
    return <SpaceAiReview taskId="submitted-task" screen={fixture.store.getSnapshot()} actions={createSpaceActions(fixture.store)}
      t={t} useResource={useResource} requestNativeReview={vi.fn()} openSession={vi.fn()} />
  }
  const rendered = render(view(data))
  expect(screen.getByRole('status').textContent).toContain(en['native.review.recovering'])
  expect(screen.getByText(en['native.review.failure.provider_error'])).toBeTruthy()
  expect(screen.getByText('MALFORMED_RESPONSE: invalid tool JSON').closest('details')?.hasAttribute('open')).toBe(false)
  expect(screen.queryByText(en['native.review.approved'])).toBeNull()
  rendered.rerender(view({ ...data, items: [{ ...data.items[0]!, recoveryPending: false }] }))
  expect(screen.getByRole('status').textContent).toContain(en['native.review.recovering'])
  rendered.rerender(view({ ...data, items: [{ ...data.items[0]!, phase: 'failed', recoveryPending: false }], automatic: {
    spaceId: fixture.spaceId, taskId: 'submitted-task', sourceRunId: 'submitted-attempt', phase: 'pending',
    reason: 'Waiting for another independent reviewer.', reviewerAgentId: null, reviewId: null,
    attemptedReviewerIds: [fixture.agent.id], updatedAt: '2026-10-27T00:00:00.000Z',
  } }))
  expect(screen.getByRole('status').textContent).toContain(en['native.autoReview.pending'])
  expect(screen.queryByText('MALFORMED_RESPONSE: invalid tool JSON')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: en['native.openReview'] })).toBeNull()
})

it('shows automatic project verification reasons and keeps explicit execution in secondary options', async () => {
  const fixture = await taskComposerFixture(); resources.push(fixture)
  const delivery = await fixture.host.space.upsertAgent({ spaceId: fixture.spaceId, name: 'Verification writer', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await fixture.store.refresh()
  const controlNativeProject = vi.fn(async (_request: Parameters<Parameters<typeof SpaceProjectExecution>[0]['controlNativeProject']>[0]) => {})
  const data: SpaceProjectExecutionState = { reviewerIds: [fixture.agent.id], deliveryIds: [delivery.id], items: [], automatic: {
    spaceId: fixture.spaceId, projectId: fixture.sourceId, planVersion: 2, phase: 'pending',
    reason: 'The mapped business tasks still need independent acceptance.', projectRunId: null, sourceDigest: null,
    updatedAt: '2026-10-27T00:00:00.000Z',
  } }
  const useResource = (() => ({ status: 'live', value: { kind: 'project-execution', value: data }, failure: undefined })) as Parameters<typeof SpaceProjectExecution>[0]['useResource']
  render(<SpaceProjectExecution projectId={fixture.sourceId} screen={fixture.store.getSnapshot()}
    actions={createSpaceActions(fixture.store)}
    t={t} useResource={useResource} controlNativeProject={controlNativeProject} openSession={vi.fn()} />)
  expect(screen.getByRole('status').textContent).toContain(en['native.autoVerification.pending'])
  expect(screen.getByText('The mapped business tasks still need independent acceptance.')).toBeTruthy()
  const start = screen.getByRole('button', { name: en['native.startProject'] })
  expect(start.closest('details')?.hasAttribute('open')).toBe(false)
  expect(controlNativeProject).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(en['native.executionOptions']))
  fireEvent.click(start)
  expect(controlNativeProject.mock.calls[0]?.[0]).toMatchObject({ projectId: fixture.sourceId, action: 'start',
    reviewerAgentId: fixture.agent.id, deliveryAgentId: delivery.id })
})

it('uses the linked verification run for blocked and terminal outcomes without treating settled as delivery', async () => {
  const fixture = await taskComposerFixture(); resources.push(fixture)
  await fixture.store.refresh()
  const controlNativeProject = vi.fn(async (_request: Parameters<Parameters<typeof SpaceProjectExecution>[0]['controlNativeProject']>[0]) => {})
  const id = ProjectRunId('automatic-verification-run')
  const automatic: NonNullable<SpaceProjectExecutionState['automatic']> = { spaceId: fixture.spaceId, projectId: fixture.sourceId,
    planVersion: 2, phase: 'active', reason: null, projectRunId: id, sourceDigest: 'fixed-evidence', updatedAt: '2026-10-27T00:00:00.000Z' }
  const record: SpaceProjectExecutionState['items'][number] = { id, revision: 3, phase: 'blocked', reason: 'The accepted evidence changed.',
    reviewerAgentId: fixture.agent.id, deliveryAgentId: 'verification-writer', deliveryTaskId: null }
  const data: SpaceProjectExecutionState = { reviewerIds: [fixture.agent.id], deliveryIds: [], items: [record], automatic }
  const view = (value: SpaceProjectExecutionState) => {
    // This surface consumes only the team project execution resource.
    const useResource = (() => ({ status: 'live', value: { kind: 'project-execution', value }, failure: undefined })) as Parameters<typeof SpaceProjectExecution>[0]['useResource']
    return <SpaceProjectExecution projectId={fixture.sourceId} screen={fixture.store.getSnapshot()}
      actions={createSpaceActions(fixture.store)}
      t={t} useResource={useResource} controlNativeProject={controlNativeProject} openSession={vi.fn()} />
  }
  const rendered = render(view(data))
  expect(screen.getByRole('status').textContent).toContain(en['native.project.blocked'])
  expect(screen.getByText('The accepted evidence changed.')).toBeTruthy()
  expect(screen.getByRole('button', { name: en['native.resume'] }).closest('details')?.hasAttribute('open')).toBe(false)
  rendered.rerender(view({ ...data, automatic: { ...automatic, phase: 'settled' }, items: [{ ...record, phase: 'cancelled', reason: null }] }))
  expect(screen.getByRole('status').textContent).toContain(en['native.project.cancelled'])
  expect(screen.queryByText(en['native.project.completed'])).toBeNull()
  rendered.rerender(view({ ...data, automatic: { ...automatic, phase: 'settled' }, items: [{ ...record, phase: 'completed', reason: null }] }))
  expect(screen.getByRole('status').textContent).toContain(en['native.project.completed'])
  expect(screen.getByRole('status').querySelector('[data-state]')?.getAttribute('data-state')).toBe('done')
  rendered.rerender(view({ ...data, automatic: { ...automatic, phase: 'pending', reason: 'Updated evidence requires verification.' },
    items: [{ ...record, phase: 'completed', reason: null }] }))
  expect(screen.getByRole('status').textContent).toContain(en['native.autoVerification.pending'])
  expect(screen.getByRole('status').querySelector('[data-state]')?.getAttribute('data-state')).toBe('idle')
  expect(controlNativeProject).not.toHaveBeenCalled()
})

it('shows retained archived delivery as completed without a visible run or despite an older blocked run', async () => {
  const fixture = await taskComposerFixture(); resources.push(fixture)
  await fixture.store.refresh()
  const controlNativeProject = vi.fn(async () => {})
  const automatic: NonNullable<SpaceProjectExecutionState['automatic']> = {
    spaceId: fixture.spaceId, projectId: fixture.sourceId, planVersion: 2, phase: 'completed',
    reason: null, projectRunId: null, sourceDigest: 'retained-delivery-receipt', updatedAt: '2026-10-31T00:00:00.000Z',
  }
  const view = (items: SpaceProjectExecutionState['items']) => {
    const value: SpaceProjectExecutionState = { reviewerIds: [], deliveryIds: [], items, automatic }
    // This surface consumes only the team project execution resource.
    const useResource = (() => ({ status: 'live', value: { kind: 'project-execution', value }, failure: undefined })) as Parameters<typeof SpaceProjectExecution>[0]['useResource']
    return <SpaceProjectExecution projectId={fixture.sourceId} screen={fixture.store.getSnapshot()}
      actions={createSpaceActions(fixture.store)} t={t} useResource={useResource}
      controlNativeProject={controlNativeProject} openSession={vi.fn()} />
  }
  const rendered = render(view([]))
  expect(screen.getByRole('status').textContent).toContain(en['native.project.completed'])
  expect(screen.getByRole('status').querySelector('[data-state]')?.getAttribute('data-state')).toBe('done')
  rendered.rerender(view([{ id: ProjectRunId('older-blocked-run'), revision: 3, phase: 'blocked',
    reason: 'Archived projects cannot admit execution.', reviewerAgentId: fixture.agent.id,
    deliveryAgentId: 'verification-writer', deliveryTaskId: null }]))
  expect(screen.getByRole('status').textContent).toContain(en['native.project.completed'])
  expect(screen.getByRole('status').querySelector('[data-state]')?.getAttribute('data-state')).toBe('done')
  expect(screen.queryByText('Archived projects cannot admit execution.')).toBeNull()
  expect(controlNativeProject).not.toHaveBeenCalled()
})

it('keeps accepted evidence visible and explicitly selects the working copy with the displayed candidate identity', async () => {
  const fixture = await taskComposerFixture(); resources.push(fixture)
  await fixture.store.createPage('task', 'Accepted contribution')
  await fixture.host.space.saveTask(fixture.store.getSnapshot().pageId!, 1, { objective: 'Retain the selected contribution' })
  await fixture.store.refresh()
  const original = fixture.store.getSnapshot()
  const taskId = original.pageId!
  const candidateId = TaskEvidenceCandidateId('selected-accepted-contribution')
  const state = { ...original, snapshot: { ...original.snapshot!, taskMeta: original.snapshot!.taskMeta.map(meta => meta.pageId === taskId
    ? { ...meta, workingCopy: { candidateId, changed: true, outputPageIds: [fixture.sourceId], inputPageIds: [] } } : meta) } }
  const value: SpaceReviewState = { submitted: false, reviewerIds: [fixture.agent.id], automatic: null, items: [{
    id: 'accepted-review', reviewerAgentId: fixture.agent.id, reviewerSessionId: 'accepted-review-session',
    phase: 'approved', basis: 'Accepted the selected report version.', findings: [], failureCode: null,
    criterionSummary: { total: 2, passed: 2, failed: 0, undetermined: 0 },
    continuationCount: 0, recoveryPending: false, error: null,
  }] }
  // The task review resource is the only resource consumed by this surface.
  const useResource = (() => ({ status: 'live', value: { kind: 'review', value }, failure: undefined })) as Parameters<typeof SpaceAiReview>[0]['useResource']
  const requestNativeReview = vi.fn(async (_request: Parameters<Parameters<typeof SpaceAiReview>[0]['requestNativeReview']>[0]) => {})
  render(<SpaceAiReview taskId={taskId} screen={state} actions={createSpaceActions(fixture.store)} t={t}
    useResource={useResource} requestNativeReview={requestNativeReview} openSession={vi.fn()} />)
  expect(screen.getByText('Accepted the selected report version.')).toBeTruthy()
  expect(screen.getByText(en['teams.acceptance.workingCopy'])).toBeTruthy()
  expect(requestNativeReview).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(en['native.adjustReview']))
  fireEvent.click(screen.getByRole('button', { name: en['native.reviewWorkingCopy'] }))
  await waitFor(() => { expect(screen.getByRole('button', { name: en['native.reviewWorkingCopy'] }).hasAttribute('disabled')).toBe(false) })
  expect(requestNativeReview).toHaveBeenCalledWith(expect.objectContaining({ taskId, reviewerAgentId: fixture.agent.id,
    evidence: 'working', expectedCandidateId: candidateId }))
})
