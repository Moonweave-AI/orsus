// @vitest-environment jsdom
/** Teams message routing and Session context selection through the assembled Client. */
import { expect, onTestFinished, vi } from 'vitest'
import type { ConversationSendRequest } from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import { RemoteError, usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import { createClientTest, type ClientTestFixtures, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import { SessionId } from '@moonweaveai/orsus-session/types'
import type { TeamDispatchRecord, TeamMessageRequest } from '@moonweaveai/orsus-space/types'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'
import type { SpaceInjected } from '../src/client/index.ts'
import { getHookSnapshot, injectedActions, injectedFunction } from './space-injection.client.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/orsus-client-ui-space']) })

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
  // Whole reads without a cursor, so one mock sees every read.
  const snapshots = vi.fn((request: Parameters<typeof host.api.snapshot>[0]) => host.api.snapshot({ ...request, track: false }))
  mock.load({ unary: {
    'space/listSpaces': ok({ spaces: [space] }), 'space/watchMount': ok({ changed: 0 }),
    'space/snapshot': snapshots, 'space/readBody': host.api.readBody,
    'space/pageRevision': host.api.pageRevision,
    'space/bindings': ok({ bindings: [], managedSessionIds: ['managed-run'], executionSessionIds: ['managed-run'] }),
  } })
  return { host, space, reader, task, snapshots }
}

async function readyTeam(start: ClientTestFixtures['start'], spaceId: string | null) {
  const client = await start()
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  if (panel === undefined) throw new Error('Space panel injection missing')
  const snapshot = getHookSnapshot(panel.hooks, 'space')
  await expect.poll(snapshot).toMatchObject({ status: 'ready', bindingsReady: true, spaceId })
  return { client, panel, snapshot }
}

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
    ]) as object[] },
  })
  expect(serializeAttachments).toHaveBeenCalledTimes(2)
}, 60_000)

test('publishes authorized human task changes', async ({ mock, start }) => {
  const { host, space, reader, snapshots } = await teamFixture(mock)
  const dispatch = await host.space.reserveTeamDispatch({ spaceId: space.id, actorId: 'owner', requestId: 'manual-review',
    targetPrincipalId: reader.principalId, text: 'Independently check the source' })
  const taskId = await host.space.prepareTeamTask(dispatch.id)
  const advance = vi.fn(async (request: Parameters<typeof host.space.advanceHumanTask>[0]):
  Promise<RemoteResult<{ pageId: string }>> => {
    await host.space.advanceHumanTask(request)
    return ok({ pageId: request.pageId })
  })
  mock.load({ unary: { 'teams/humanTask': advance, 'space/login': host.api.login } })
  const { panel, snapshot } = await readyTeam(start, space.id)
  const humanTask = injectedFunction<SpaceInjected, 'humanTask'>(panel, 'humanTask')
  const actions = injectedActions(panel, 'login')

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
  ]) as object[] } })
  await humanTask(taskId, 'submit', 'Measurements verified')
  expect(advance).toHaveBeenLastCalledWith({
    pageId: taskId, actorId: reader.principalId, action: 'submit', note: 'Measurements verified',
  })
  expect(snapshot()).toMatchObject({ snapshot: { pages: expect.arrayContaining([
    expect.objectContaining({ id: taskId, status: 'review' }),
  ]) as object[] } })
}, 60_000)
