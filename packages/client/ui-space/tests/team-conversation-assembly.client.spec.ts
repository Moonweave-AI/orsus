// @vitest-environment jsdom
/** Teams message routing and Session context selection through the assembled Client. */
import { expect, onTestFinished, vi } from 'vitest'
import type { SpaceProjectExecutionState, SpaceReviewState } from '@moonweaveai/dsh-api-space-controller/types'
import type { ConversationSendRequest, SubmitOutcome } from '@moonweaveai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar-right/client'
import { RemoteError, usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, type ClientTestFixtures, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import { SessionId } from '@moonweaveai/dsh-session/types'
import type { TeamDispatchRecord, TeamMessageRequest } from '@moonweaveai/dsh-space/types'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/dsh-client-ui-space']) })

function ok<T>(value: T) { return { ok: true as const, value } }

function refusal(message: string) {
  return { ok: false as const, error: new RemoteError('gateway/internal', message, {}) }
}

async function teamFixture(mock: ClientTestFixtures['mock']) {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Research Team')
  const reader = await host.space.inviteMember(space.id, null, 'Ada', 'member', 'fixture-ada')
  const task = await host.space.createPage({ spaceId: space.id, title: 'Review the baseline', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Baseline data' })
  const snapshots = vi.fn(host.api.snapshot)
  mock.load({ unary: {
    'space/listSpaces': ok({ spaces: [space] }), 'space/watchMount': ok({ changed: 0 }),
    'space/snapshot': snapshots, 'space/readBody': host.api.readBody,
    'space/bindings': ok({ bindings: [], managedSessionIds: ['managed-run'], executionSessionIds: ['managed-run'] }),
  } })
  return { host, space, reader, task, snapshots }
}

async function readyTeam(start: ClientTestFixtures['start'], spaceId: string | null) {
  const client = await start()
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  if (panel === undefined) throw new Error('Space panel injection missing')
  const hooks = panel.hooks
  if (typeof hooks !== 'object' || hooks === null || !('space' in hooks)) throw new Error('Space screen hook missing')
  const store = hooks.space
  if (typeof store !== 'object' || store === null || !('getSnapshot' in store) || typeof store.getSnapshot !== 'function') {
    throw new Error('Space screen snapshot missing')
  }
  const read = store.getSnapshot
  const snapshot = (): unknown => read()
  await expect.poll(snapshot).toMatchObject({ status: 'ready', bindingsReady: true, spaceId })
  return { client, panel, snapshot }
}

test('prepares the selected Teams context before ordinary Send and delegates unrelated Sessions', async ({ mock, start }) => {
  const { space, task } = await teamFixture(mock)
  const source = SessionId('team-assistant')
  const select = vi.fn().mockResolvedValue(ok({ spaceId: space.id, projectId: null, pageId: task.page.id }))
  mock.unary('space/selectConversationContext', select)
  const { client } = await readyTeam(start, space.id)
  const { ctx } = client
  const next = vi.fn<() => Promise<SubmitOutcome>>().mockResolvedValue({ kind: 'success' })

  await expect(ctx.waterfall('conversation/before-send', source, next)).resolves.toEqual({ kind: 'success' })
  expect(next).toHaveBeenCalledOnce()
  expect(select).not.toHaveBeenCalled()

  ctx.layout.selectPanel('teams' as MainPanelId)
  await ctx.serial('sidebar-right/assistant-selecting', source)
  const location = { sessionId: source, spaceId: space.id, projectId: null, pageId: task.page.id }
  expect(select).toHaveBeenCalledExactlyOnceWith(location)
  ctx.layout.selectPanel(null)

  const pending = Promise.withResolvers<ReturnType<typeof ok>>()
  select.mockReturnValueOnce(pending.promise)
  const preparing = ctx.waterfall('conversation/before-send', source, next)
  await expect.poll(() => select.mock.calls.length).toBe(2)
  expect(next).toHaveBeenCalledOnce()
  pending.resolve(ok({ spaceId: space.id, projectId: null, pageId: task.page.id }))
  await expect(preparing).resolves.toEqual({ kind: 'success' })
  expect(next).toHaveBeenCalledTimes(2)
  expect(select).toHaveBeenLastCalledWith(location)

  await ctx.waterfall('conversation/before-send', SessionId('unrelated-work'), next)
  expect(select).toHaveBeenCalledTimes(2)
  expect(next).toHaveBeenCalledTimes(3)

  ctx.layout.selectPanel('teams' as MainPanelId)
  await ctx.waterfall('conversation/before-send', SessionId('managed-run'), next)
  expect(select).toHaveBeenCalledTimes(2)
  expect(next).toHaveBeenCalledTimes(4)

  select.mockResolvedValueOnce(refusal('Context permission was revoked'))
  await expect(ctx.waterfall('conversation/before-send', source, next)).rejects.toThrow('Context permission was revoked')
  expect(next).toHaveBeenCalledTimes(4)
}, 60_000)

test('routes member Sends, reuses the request ID on retry, and refreshes the new task', async ({ mock, start }) => {
  const { host, space, reader } = await teamFixture(mock)
  const send = vi.fn(async (request: TeamMessageRequest): Promise<RemoteResult<TeamDispatchRecord & { id: string }>> => {
    const dispatch = await host.space.reserveTeamDispatch(request)
    await host.space.prepareTeamTask(dispatch.id)
    await host.space.updateTeamDispatch(dispatch.id, { state: 'sent' })
    return ok(host.space.getTeamDispatch(dispatch.id))
  })
  mock.unary('teams/sendMessage', send)
  const { client, snapshot } = await readyTeam(start, space.id)
  const serializeAttachments = vi.fn().mockResolvedValue([])
  const request: ConversationSendRequest = {
    sessionId: SessionId('authored-session'), text: '@Ada Verify the latest measurement',
    attachmentCount: 0, serializeAttachments, mode: 'queue', signal: undefined,
  }
  const route = (message: ConversationSendRequest) => client.ctx.bail('conversation/send-route', message)
  expect(route({ ...request, text: 'Ordinary conversation' })).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
  expect(serializeAttachments).not.toHaveBeenCalled()

  send.mockResolvedValueOnce(refusal('Teams is temporarily unavailable'))
  await expect(route(request)).rejects.toThrow('Teams is temporarily unavailable')
  const first = send.mock.calls[0]?.[0]
  expect(first).toMatchObject({
    spaceId: space.id, actorId: 'owner', targetPrincipalId: reader.principalId, sourceSessionId: request.sessionId,
    text: request.text, attachments: [],
  })
  expect(host.space.snapshot(space.id).pages.some(page => page.title === request.text)).toBe(false)
  await expect(route(request)).resolves.toEqual({ kind: 'success', text: en['teams.mention.sent'] })
  expect(send.mock.calls).toEqual([[first], [first]])
  await expect.poll(snapshot).toMatchObject({
    snapshot: { pages: expect.arrayContaining([
      expect.objectContaining({ title: request.text, kind: 'task', status: 'queued' }),
    ]) },
  })
  expect(serializeAttachments).toHaveBeenCalledTimes(2)
}, 60_000)

test('refuses to save a responsibility before a Space is selected', async ({ mock, start }) => {
  const { panel } = await readyTeam(start, null)
  const { saveHumanResponsibility } = panel
  if (typeof saveHumanResponsibility !== 'function') throw new Error('Space panel did not inject people editing')
  await expect(saveHumanResponsibility('owner', 'Verify measured inputs')).rejects.toThrow(en['teams.chooseSpace'])
  expect(mock.log.requests('teams/saveHuman')).toEqual([])
}, 60_000)

test('refuses stale people edits and publishes authorized team changes', async ({ mock, start }) => {
  const { host, space, reader, snapshots } = await teamFixture(mock)
  const dispatch = await host.space.reserveTeamDispatch({ spaceId: space.id, actorId: 'owner', requestId: 'manual-review',
    targetPrincipalId: reader.principalId, text: 'Independently check the source' })
  const taskId = await host.space.prepareTeamTask(dispatch.id)
  const save = vi.fn(async (request: {
    spaceId: string
    actorId: string
    principalId: string
    responsibility: string
    roleDescription?: string
  }): Promise<RemoteResult<{ principalId: string }>> => {
    await host.space.setMemberResponsibility(request.spaceId, request.principalId, request.responsibility, request.actorId, request)
    return ok({ principalId: request.principalId })
  })
  const advance = vi.fn(async (request: Parameters<typeof host.space.advanceHumanTask>[0]):
  Promise<RemoteResult<{ pageId: string }>> => {
    await host.space.advanceHumanTask(request)
    return ok({ pageId: request.pageId })
  })
  mock.load({ unary: { 'teams/saveHuman': save, 'teams/humanTask': advance, 'space/login': host.api.login } })
  const { panel, snapshot } = await readyTeam(start, space.id)
  const { saveHumanResponsibility, humanTask, actions } = panel
  if (typeof saveHumanResponsibility !== 'function' || typeof humanTask !== 'function'
    || typeof actions !== 'object' || actions === null || !('login' in actions) || typeof actions.login !== 'function') {
    throw new Error('Space panel did not inject Teams commands')
  }

  const settled = snapshots.mock.calls.length
  const responsibility = 'Independently verify measured inputs'
  const options = { roleDescription: 'Evidence reviewer' }
  const scope = { spaceId: space.id, actorId: 'owner' }
  await expect(saveHumanResponsibility(reader.principalId, responsibility, options, { ...scope, spaceId: 'other-space' }))
    .rejects.toThrow(en['teams.editDenied'])
  await expect(saveHumanResponsibility(reader.principalId, responsibility, options, { ...scope, actorId: reader.principalId }))
    .rejects.toThrow(en['teams.editDenied'])
  expect(save).not.toHaveBeenCalled()
  save.mockResolvedValueOnce(refusal('People edit refused'))
  await expect(saveHumanResponsibility(reader.principalId, responsibility, options, scope))
    .rejects.toThrow('People edit refused')
  expect(snapshots).toHaveBeenCalledTimes(settled)
  await saveHumanResponsibility(reader.principalId, responsibility, options, scope)
  expect(save).toHaveBeenLastCalledWith({ ...scope, principalId: reader.principalId, responsibility, ...options })
  expect(snapshot()).toMatchObject({ snapshot: { members: expect.arrayContaining([
    expect.objectContaining({ principalId: reader.principalId, responsibility, ...options }),
  ]) } })

  await actions.login(reader.name, 'fixture-ada')
  const signedIn = snapshots.mock.calls.length
  advance.mockResolvedValueOnce(refusal('Task action refused'))
  await expect(humanTask(taskId, 'start')).rejects.toThrow('Task action refused')
  expect(snapshots).toHaveBeenCalledTimes(signedIn)
  expect(host.space.getPage(taskId)?.status).toBe('queued')
  await humanTask(taskId, 'start')
  expect(advance).toHaveBeenLastCalledWith({ pageId: taskId, actorId: reader.principalId, action: 'start' })
  expect(snapshot()).toMatchObject({ snapshot: { pages: expect.arrayContaining([
    expect.objectContaining({ id: taskId, status: 'running' }),
  ]) } })
  await humanTask(taskId, 'submit', 'Measurements verified')
  expect(advance).toHaveBeenLastCalledWith({
    pageId: taskId, actorId: reader.principalId, action: 'submit', note: 'Measurements verified',
  })
  expect(snapshot()).toMatchObject({ snapshot: { pages: expect.arrayContaining([
    expect.objectContaining({ id: taskId, status: 'review' }),
  ]) } })
}, 60_000)

test('preserves native command identities and navigates to the selected Space page', async ({ mock, start }) => {
  const { host, space, task, snapshots } = await teamFixture(mock)
  const page = await host.space.createPage({ spaceId: space.id, title: 'Selected evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Evidence from the selected page' })
  const review = vi.fn().mockResolvedValue(ok<SpaceReviewState>({
    automatic: null, submitted: true, reviewerIds: ['independent-reviewer'], items: [],
  }))
  const control = vi.fn().mockResolvedValue(ok<SpaceProjectExecutionState>({
    automatic: null, reviewerIds: [], deliveryIds: [], items: [],
  }))
  mock.load({ unary: {
    'space/requestNativeReview': review, 'space/controlNativeProject': control,
    'space/visitPage': host.api.visitPage, 'space/cite': host.api.cite, 'space/setCursor': host.api.setCursor,
  } })
  const { client, panel, snapshot } = await readyTeam(start, space.id)
  const { requestNativeReview, controlNativeProject, openPage, navigate } = panel
  if (typeof requestNativeReview !== 'function' || typeof controlNativeProject !== 'function'
    || typeof openPage !== 'function' || typeof navigate !== 'function') {
    throw new Error('Space navigation and native commands missing')
  }

  const reviewRequest = { taskId: task.page.id, reviewerAgentId: 'independent-reviewer', requestId: 'review-confirm',
    evidence: 'selected', expectedCandidateId: 'selected-evidence' }
  const pauseRequest = { projectId: 'project', projectRunId: 'running-project', expectedRevision: 7,
    requestId: 'pause-confirm', action: 'pause' }
  const settled = snapshots.mock.calls.length
  review.mockResolvedValueOnce(refusal('Review evidence changed'))
  control.mockResolvedValueOnce(refusal('Project execution changed'))
  await expect(requestNativeReview(reviewRequest)).rejects.toThrow('Review evidence changed')
  await expect(controlNativeProject(pauseRequest)).rejects.toThrow('Project execution changed')
  expect(snapshots).toHaveBeenCalledTimes(settled)

  await requestNativeReview(reviewRequest)
  await controlNativeProject(pauseRequest)
  expect(review.mock.calls).toEqual([[reviewRequest], [reviewRequest]])
  expect(control.mock.calls).toEqual([[pauseRequest], [pauseRequest]])
  expect(snapshots).toHaveBeenCalledTimes(settled + 2)

  client.ctx.layout.selectPanel('teams' as MainPanelId)
  navigate('tasks')
  expect(snapshot()).toMatchObject({ contentNavigation: { destination: 'home' } })
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('spaces')
  navigate('mounts')
  expect(snapshot()).toMatchObject({ contentNavigation: { destination: 'mounts' } })
  openPage(page.page.id)
  await expect.poll(snapshot).toMatchObject({ view: 'page', pageId: page.page.id,
    body: { kind: 'text', text: 'Evidence from the selected page' },
  })
}, 60_000)
