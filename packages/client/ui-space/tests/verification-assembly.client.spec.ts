// @vitest-environment jsdom
/** Verification records and project execution feedback in the mounted Teams panel. */
import { expect, onTestFinished, vi } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { RemoteError, usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import PermissionPresets from '@moonweaveai/dsh-permission-presets'
import SessionStore from '@moonweaveai/dsh-session'
import { structuredPlan } from '@moonweaveai/dsh-space/types'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp }, { mount: true })

test('opens retained verification history on demand while showing a refused project execution read', async ({ mock, start }) => {
  const host = await api({ revisionPageLimit: 1 })
  onTestFinished(host.dispose)
  const { space: registry, ctx: { teamController, spaceController } } = host
  const space = await registry.createSpace('Verification work')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
    action: 'create', project: { title: 'Instrument checks' } })
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Verifier', duty: 'Verify calibration', instructions: '',
    modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'plan',
    action: 'create_draft', expectedRevision: 0, plan: structuredPlan.parse({ goal: 'Verify calibration', phases: [],
      milestones: [{ id: 'calibration', title: 'Calibration', taskIds: [], acceptance: ['Check measurement units'] }] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'activate',
    action: 'activate', expectedRevision: draft.revision })
  const spec = { planVersion: 1, assigneeAgentId: agent.id, policyScope: 'fixture-policy', inputs: [], dependencies: [],
    sourceEvidence: [], sourceDigest: 'source-v1', deliveryBaselineId: null, instruction: 'Check measurement units',
    agreement: { objective: 'Check calibration', acceptanceCriteria: ['Units recorded'], expectedOutputs: ['Calibration report'] } }
  const allocation = { projectId: project.projectId, milestoneId: 'calibration', projectRunId: 'verification-execution',
    actorId: 'owner', title: 'Calibration checks', maxAttempts: 2 }
  const older = await registry.ensureVerificationCase({ ...allocation, requestId: 'first', spec }, () => {})
  const latest = await registry.ensureVerificationCase({ ...allocation, requestId: 'latest',
    spec: { ...spec, agreement: { ...spec.agreement, acceptanceCriteria: ['Units and tolerances recorded'] } },
  }, () => {})
  expect(latest.caseId).not.toBe(older.caseId)
  const firstPage = registry.verificationHistory(latest.targetId, 'owner', { limit: 1 })
  const nextCursor = firstPage.nextCursor
  if (nextCursor === null) throw new Error('The two retained cases must have a continuation cursor')
  const firstLabel = firstPage.items[0]?.id === latest.caseId ? 'verification.currentCase' : 'verification.historicalCase'
  const secondLabel = firstLabel === 'verification.currentCase' ? 'verification.historicalCase' : 'verification.currentCase'

  const targets = vi.fn((request: Parameters<typeof spaceController.verificationTargets>[0]) => ({
    ok: true, value: spaceController.verificationTargets(request),
  }))
  const history = vi.fn((request: Parameters<typeof spaceController.verificationHistory>[0]) => ({
    ok: true, value: spaceController.verificationHistory(request),
  }))
  const denied = 'Project execution details require local product access.'
  const projectState = vi.fn().mockResolvedValue({
    ok: false, error: new RemoteError('space/forbidden', denied, {}),
  })
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [space] } }, 'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': host.api.snapshot, 'space/readBody': host.api.readBody, 'space/nativeProjectState': projectState,
    'teams/overview': (request: Parameters<typeof teamController.overview>[0]) => ({
      ok: true, value: teamController.overview(request),
    }),
    'space/verificationTargets': targets, 'space/verificationHistory': history,
  } })

  const { container } = await start()
  if (container === undefined) throw new Error('The Teams panel requires the mounted Web shell')
  const web = within(container)
  fireEvent.click((await web.findAllByRole('button', { name: en['teams.panel'] }, { timeout: 5000 }))[0]!)
  fireEvent.click(await web.findByRole('tab', { name: en['workbench.projects'] }, { timeout: 5000 }))
  fireEvent.click(await web.findByRole('button', { name: /^Instrument checks/u }, { timeout: 5000 }))
  const section = await web.findByRole('region', { name: en['verification.history'] }, { timeout: 5000 })
  const verification = within(section)
  const milestone = await verification.findByText('calibration · Calibration checks', {}, { timeout: 5000 })
  expect(targets).toHaveBeenCalledWith({ projectId: project.projectId, actorId: 'owner' })
  expect(history).not.toHaveBeenCalled()

  const execution = await web.findByRole('region', { name: en['native.automaticVerification'] }, { timeout: 5000 })
  expect((await within(execution).findByRole('alert', {}, { timeout: 5000 })).textContent).toContain(denied)
  expect(projectState).toHaveBeenCalledWith({ projectId: project.projectId })

  fireEvent.click(milestone)
  expect(await verification.findByText(en[firstLabel], {}, { timeout: 5000 })).toBeDefined()
  expect(history).toHaveBeenCalledWith({ targetId: latest.targetId, actorId: 'owner' })
  fireEvent.click(await verification.findByRole('button', { name: en['verification.older'] }, { timeout: 5000 }))
  expect(await verification.findByText(en[secondLabel], {}, { timeout: 5000 })).toBeDefined()
  expect(history).toHaveBeenCalledWith({ targetId: latest.targetId, actorId: 'owner', cursor: nextCursor })
}, 60_000)


test('shows independent review for a persisted submission without starting a reviewer Session', async ({ mock, start }) => {
  const host = await api({ autoReview: false })
  onTestFinished(host.dispose)
  const { space: registry, ctx } = host
  await ctx.plugin(SessionStore)
  const sessions = ctx.get('sessions')
  if (!(sessions instanceof SessionStore)) throw new Error('The isolated Host did not mount Session storage')
  ctx.provide('shell', { sandboxMode: 'read-only' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'read-only': { sandbox: 'read-only', approval: 'ask' } } })
  const space = await registry.createSpace('Independent review')
  const profile = { duty: 'Check the measurements', instructions: '', modelId: 'fixture/model', toolPreset: 'read-only',
    mayOwnTasks: true, avatar: { kind: 'monogram' as const } }
  const producer = await registry.upsertAgent({ ...profile, spaceId: space.id, name: 'Report author' })
  const reviewer = await registry.upsertAgent({ ...profile, spaceId: space.id, name: 'Independent reviewer' })
  const task = await registry.createPage({ spaceId: space.id, title: 'Review measured values', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Result is 3 ms.', assigneeAgentId: producer.id })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const started = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: producer.id,
    readablePageIds: [], toolPreset: profile.toolPreset })
  await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: task.page.id,
    revisionId: task.revision.id, version: task.revision.id, evidence: 'A retained report with units.' }])
  await registry.submitRun(started.run.id, null, 'The measured value is ready for review.')
  const { spaceController, teamController } = ctx
  const review = vi.fn((request: Parameters<typeof spaceController.nativeReviewState>[0]) => ({
    ok: true, value: spaceController.nativeReviewState(request),
  }))
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [space] } }, 'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': host.api.snapshot, 'space/readBody': host.api.readBody, 'space/nativeReviewState': review,
    'teams/overview': (request: Parameters<typeof teamController.overview>[0]) => ({
      ok: true, value: teamController.overview(request),
    }),
    'teams/tasks': (request: Parameters<typeof teamController.tasks>[0]) => ({ ok: true, value: teamController.tasks(request) }),
    'teams/task': (request: Parameters<typeof teamController.task>[0]) => ({ ok: true, value: teamController.task(request) }),
  } })

  const { container } = await start()
  if (container === undefined) throw new Error('The Teams panel requires the mounted Web shell')
  const web = within(container)
  fireEvent.click((await web.findAllByRole('button', { name: en['teams.panel'] }, { timeout: 5000 }))[0]!)
  fireEvent.click(await web.findByRole('tab', { name: en['teams.tasks'] }, { timeout: 5000 }))
  fireEvent.click(await web.findByRole('button', { name: task.page.title }, { timeout: 5000 }))
  const drawer = within(await screen.findByRole('dialog', { name: task.page.title }, { timeout: 5000 }))
  fireEvent.click(await drawer.findByRole('tab', { name: en['work.page.taskPlanRun'] }, { timeout: 5000 }))
  const panel = await drawer.findByRole('region', { name: en['native.review'] }, { timeout: 5000 })
  const state = await within(panel).findByRole('status', {}, { timeout: 5000 })
  expect(state.textContent).toContain(en['native.review.waiting'])
  expect(review).toHaveBeenCalledWith({ taskId: task.page.id })
  expect(review.mock.results.at(-1)?.value).toMatchObject({
    ok: true, value: { submitted: true, reviewerIds: [reviewer.id], items: [] },
  })
  expect(registry.getRun(started.run.id)).toMatchObject({ phase: 'submitted', endedAt: null })
  expect(mock.log.requests('space/requestNativeReview')).toEqual([])
  expect(sessions.list()).toEqual([])
}, 60_000)

test('accepts a submitted human task as the Space owner from Teams', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const { space: registry, ctx: { teamController } } = host
  const space = await registry.createSpace('Manual review')
  const worker = await registry.inviteMember(space.id, null, 'Field reviewer', 'member', 'fixture-reviewer')
  const title = 'Verify the manual reading'
  const dispatch = await teamController.sendMessage({ spaceId: space.id, actorId: 'owner', requestId: 'manual-review',
    targetPrincipalId: worker.principalId, text: title })
  const pageId = dispatch.taskPageId
  if (pageId == null) throw new Error('The manual assignment did not create a task')
  await teamController.humanTask({ pageId, actorId: worker.principalId, action: 'start' })
  await teamController.humanTask({ pageId, actorId: worker.principalId, action: 'submit', note: 'The reading was 3 ms.' })
  let closing = false
  const advance = vi.fn(async (request: Parameters<typeof teamController.humanTask>[0]) => {
    if (closing) return { ok: false as const, error: new RemoteError('gateway/internal', 'The test Host is closing', {}) }
    return { ok: true as const, value: await teamController.humanTask(request) }
  })
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [space] } }, 'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': host.api.snapshot, 'space/readBody': host.api.readBody, 'space/bindings': host.api.bindings,
    'teams/overview': (request: Parameters<typeof teamController.overview>[0]) => ({
      ok: true, value: teamController.overview(request),
    }),
    'teams/tasks': (request: Parameters<typeof teamController.tasks>[0]) => ({ ok: true, value: teamController.tasks(request) }),
    'teams/task': (request: Parameters<typeof teamController.task>[0]) => ({ ok: true, value: teamController.task(request) }),
    'teams/humanTask': advance,
  } })
  const client = await start()
  const { container } = client
  if (container === undefined) throw new Error('The Teams panel requires the mounted Web shell')
  const web = within(container)
  fireEvent.click((await web.findAllByRole('button', { name: en['teams.panel'] }, { timeout: 5000 }))[0]!)
  fireEvent.click(await web.findByRole('tab', { name: en['teams.tasks'] }, { timeout: 5000 }))
  fireEvent.click(await web.findByRole('button', { name: title }, { timeout: 5000 }))
  const drawer = within(await screen.findByRole('dialog', { name: title }, { timeout: 5000 }))
  const basis = await drawer.findByRole('textbox', { name: en['run.basis'] }, { timeout: 5000 })
  const accept = drawer.getByRole('button', { name: en['run.accept'] })
  expect(accept).toHaveProperty('disabled', true)
  const note = 'Checked the source measurement independently.'
  fireEvent.change(basis, { target: { value: note } })
  try {
    fireEvent.click(accept)
    await expect.poll(() => advance.mock.calls, { timeout: 5000 }).toEqual([[{ pageId, actorId: 'owner', action: 'accept', note }]])
    const result = advance.mock.results[0]
    if (result?.type !== 'return') throw new Error('The Host did not start the acceptance operation')
    await expect(result.value).resolves.toEqual({ ok: true, value: { pageId } })

    const snapshot = registry.snapshot(space.id)
    expect(snapshot.pages.find(page => page.id === pageId)?.status).toBe('done')
    expect(snapshot.taskMeta.find(meta => meta.pageId === pageId)?.humanTask?.acceptance).toMatchObject({ acceptedBy: 'owner', note })
    const activity = registry.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 20, cursor: null }).items
    expect(activity).toContainEqual(expect.objectContaining({
      actorId: 'owner', action: 'human-task-accept', detail: note, target: expect.objectContaining({ pageId }) as object,
    }))
    expect(snapshot.runs).toEqual([])
    expect(mock.log.requests('session/create')).toEqual([])
  } finally {
    closing = true
    await Promise.allSettled(advance.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []))
    await client.flush()
  }
}, 60_000)
