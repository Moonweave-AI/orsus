// @vitest-environment jsdom
/** Teams message routing and Session context selection through the assembled Client. */
import { expect, onTestFinished, vi } from 'vitest'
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
  const snapshot = vi.fn(() => ok(host.space.snapshot(space.id)))
  mock.load({ unary: {
    'space/listSpaces': ok({ spaces: [space] }), 'space/watchMount': ok({ changed: 0 }),
    'space/snapshot': snapshot, 'space/readBody': host.api.readBody,
    'space/bindings': ok({ bindings: [], managedSessionIds: ['managed-run'], executionSessionIds: ['managed-run'] }),
  } })
  return { host, space, reader, task }
}

async function readyTeam(start: ClientTestFixtures['start'], spaceId: string) {
  const client = await start()
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  const hooks = panel?.hooks
  if (typeof hooks !== 'object' || hooks === null || !('space' in hooks)) throw new Error('Space screen hook missing')
  const store = hooks.space
  if (typeof store !== 'object' || store === null || !('getSnapshot' in store) || typeof store.getSnapshot !== 'function') {
    throw new Error('Space screen snapshot missing')
  }
  const read = store.getSnapshot
  const snapshot = (): unknown => read()
  await expect.poll(snapshot).toMatchObject({ status: 'ready', bindingsReady: true, spaceId })
  return { client, snapshot }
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
