// @vitest-environment jsdom
/** Authored content links and reference-picker requests through the assembled Client. */
import { expect, onTestFinished, vi } from 'vitest'
import type {} from '@moonweaveai/dsh-client-ui-chat/client'
import type {} from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-workspace/client'
import type { SpaceReferenceCandidatesValue, SpaceResolveContentReferenceRequest,
  SpaceResolvedContentReference } from '@moonweaveai/dsh-api-space-controller/types'
import { usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, type TestClient, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import { SessionId } from '@moonweaveai/dsh-session/types'
import { contentReferenceLink, type SpaceContentReference } from '@moonweaveai/dsh-space/references'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/dsh-client-ui-space']) })

function ok<T>(value: T) { return { ok: true as const, value } }

function getHookSnapshot(hooks: unknown, name: string): () => unknown {
  if (typeof hooks !== 'object' || hooks === null || !(name in hooks)) {
    throw new Error(`Space did not inject the ${name} hook`)
  }
  const store = (hooks as Record<string, unknown>)[name]
  if (typeof store !== 'object' || store === null || !('getSnapshot' in store) || typeof store.getSnapshot !== 'function') {
    throw new Error(`Space hook ${name} did not expose a snapshot`)
  }
  const getSnapshot = store.getSnapshot
  return () => getSnapshot()
}

function mainPanel({ ctx }: TestClient) {
  const panel = ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  if (panel === undefined) throw new Error('Space main slot did not provide its injection')
  return panel
}

test('routes authored links to an exact Session message, a whole Session, and a pinned page revision', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Reference library')
  const page = await host.space.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Pinned source text' })
  const snapshot = host.space.snapshot(space.id)
  const pageRef: SpaceContentReference = {
    type: 'page', spaceId: space.id, pageId: page.page.id, revisionId: page.revision.id,
  }
  const sessionId = SessionId('source-conversation')
  const conversation: SpaceContentReference = { type: 'session', sessionId }
  const message: SpaceContentReference = { ...conversation, seq: 17 }
  const resolve = vi.fn(async (request: SpaceResolveContentReferenceRequest) => {
    if (request.reference.type === 'session') {
      return ok<SpaceResolvedContentReference>({
        kind: 'session', reference: request.reference, title: 'Source conversation',
        url: contentReferenceLink(request.reference),
        spaceId: space.id, body: { kind: 'text', text: 'Conversation source', mediaType: 'text/plain' }, selectedText: null,
      })
    }
    return ok(await host.ctx.spaceController.resolveContentReference(request))
  })
  mock.load({ unary: {
    'space/listSpaces': ok({ spaces: [space] }), 'space/watchMount': ok({ changed: 0 }), 'space/snapshot': ok(snapshot),
    'space/readBody': host.api.readBody, 'space/resolveContentReference': resolve,
  } })
  const client = await start()
  const { chatNavigation, uiWorkspace, layout } = client.ctx
  const openSession = vi.spyOn(uiWorkspace, 'openSession').mockImplementation(() => {})
  onTestFinished(() => { openSession.mockRestore() })
  const screen = getHookSnapshot(mainPanel(client).hooks, 'space')
  await expect.poll(screen).toMatchObject({ status: 'ready', spaceId: space.id })

  expect(chatNavigation.openContentLink('#ordinary-heading')).toBe(false)
  expect(resolve).not.toHaveBeenCalled()
  expect(chatNavigation.openContentLink(contentReferenceLink(conversation))).toBe(true)
  await expect.poll(() => openSession.mock.calls).toEqual([[sessionId]])
  expect(chatNavigation.source(sessionId).getSnapshot()).toBeNull()

  expect(chatNavigation.openContentLink(contentReferenceLink(message))).toBe(true)
  await expect.poll(() => openSession.mock.calls).toEqual([[sessionId], [sessionId]])
  expect(chatNavigation.source(sessionId).getSnapshot()).toEqual({ seq: 17 })

  expect(chatNavigation.openContentLink(contentReferenceLink(pageRef))).toBe(true)
  await expect.poll(screen).toMatchObject({
    contentNavigation: { destination: 'reference' }, contentReference: { kind: 'page', pinned: true, reference: pageRef,
      body: { kind: 'text', text: 'Pinned source text' } },
  })
  expect(layout.panelInfo.getSnapshot().activePanelId).toBe('spaces')
  expect(resolve.mock.calls).toEqual([conversation, message, pageRef].map(reference => [{ actorId: 'owner', reference }]))
}, 60_000)

test('opens a newly created page directly after the Host authorizes its identity', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Signal projects')
  mock.load({ unary: {
    'space/listSpaces': ok({ spaces: [space] }), 'space/watchMount': ok({ changed: 0 }), 'space/snapshot': host.api.snapshot,
    'space/readBody': host.api.readBody, 'space/visitPage': host.api.visitPage, 'space/cite': host.api.cite, 'space/setCursor': host.api.setCursor,
    'space/resolveContentReference': async (request: SpaceResolveContentReferenceRequest) =>
      ok(await host.ctx.spaceController.resolveContentReference(request)),
  } })
  const client = await start()
  const screen = getHookSnapshot(mainPanel(client).hooks, 'space')
  await expect.poll(screen).toMatchObject({ status: 'ready', spaceId: space.id })
  const created = await host.space.createPage({ spaceId: space.id, title: 'Review the signal', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Confirm the event with the team.' })
  expect(client.ctx.uiSpaceSearch.pages().some(page => page.title === created.page.title)).toBe(false)
  const cancelled = AbortSignal.abort(new Error('Story closed'))
  await expect(client.ctx.uiSpaceOpenPage(space.id, created.page.id, cancelled)).rejects.toThrow('Story closed')
  await client.ctx.uiSpaceOpenPage(space.id, created.page.id)
  expect(screen()).toMatchObject({ pageId: created.page.id, spaceId: space.id, contentNavigation: { destination: 'page' } })
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('spaces')
  await client.ctx.uiSpaceOpenPage(space.id, created.page.id, undefined, created.revision.id)
  expect(screen()).toMatchObject({
    contentNavigation: { destination: 'reference' },
    contentReference: { kind: 'page', pinned: true, reference: { revisionId: created.revision.id } },
  })
}, 60_000)

test('refuses aborted and former-reader picker requests and reports a denied content link', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Reference library')
  const member = await host.space.inviteMember(space.id, null, 'Reader', 'guest', 'fixture-reader')
  const snapshot = host.space.snapshot(space.id)
  const sessionRef: SpaceContentReference = { type: 'session', sessionId: 'private-conversation' }
  const messageRef = { ...sessionRef, seq: 23 }
  const url = contentReferenceLink(messageRef)
  const resolved = ok<SpaceResolvedContentReference>({
    kind: 'session', reference: messageRef, url, title: 'Former reader only', spaceId: space.id,
    body: { kind: 'text', text: 'Private evidence', mediaType: 'text/plain' }, selectedText: null,
  })
  const found = ok<SpaceReferenceCandidatesValue>({
    candidates: [{ label: 'Earlier message', url, kind: 'session' }], truncated: false,
  })
  const denied = { ok: false, error: { code: 'gateway/internal', message: 'Source access revoked', details: {} } }
  const candidates = vi.fn().mockResolvedValue(found)
  const resolve = vi.fn().mockResolvedValue(resolved)
  mock.load({ unary: {
    'space/listSpaces': ok({ spaces: [space] }), 'space/watchMount': ok({ changed: 0 }), 'space/snapshot': ok(snapshot),
    'space/login': host.api.login, 'space/referenceCandidates': candidates, 'space/resolveContentReference': resolve,
  } })
  const client = await start()
  const panel = mainPanel(client)
  const { loadContentReferences: load, resolveContentReference: read, openContentReference: open, actions } = panel
  if (typeof load !== 'function' || typeof read !== 'function' || typeof open !== 'function'
    || typeof actions !== 'object' || actions === null || !('login' in actions) || typeof actions.login !== 'function') {
    throw new Error('Space main slot did not inject reference picking and sign-in')
  }
  const screen = getHookSnapshot(panel.hooks, 'space')
  await expect.poll(screen).toMatchObject({ status: 'ready', spaceId: space.id })

  await expect(open('#not-a-content-link')).rejects.toThrow(en['reference.invalid'])
  const stopped = new AbortController()
  stopped.abort(new Error('Picker closed before opening'))
  await expect(read(messageRef, stopped.signal)).rejects.toBe(stopped.signal.reason)
  expect(resolve).not.toHaveBeenCalled()

  await expect(load('earlier', sessionRef, 29)).resolves.toEqual(found.value)
  expect(candidates).toHaveBeenCalledExactlyOnceWith({
    actorId: 'owner', query: 'earlier', parent: sessionRef, beforeSeq: 29,
  })
  candidates.mockResolvedValueOnce(denied)
  await expect(load('revoked')).rejects.toThrow('Source access revoked')

  const stoppedResponse = Promise.withResolvers<typeof resolved>()
  const reading = new AbortController()
  resolve.mockReturnValueOnce(stoppedResponse.promise)
  const stoppedRead = expect(read(messageRef, reading.signal)).rejects.toThrow('Picker closed while reading')
  await expect.poll(() => resolve.mock.calls.length).toBe(1)
  reading.abort(new Error('Picker closed while reading'))
  stoppedResponse.resolve(resolved)
  await stoppedRead

  const oldCandidates = Promise.withResolvers<typeof found>()
  const oldContent = Promise.withResolvers<typeof resolved>()
  candidates.mockReturnValueOnce(oldCandidates.promise)
  resolve.mockReturnValueOnce(oldContent.promise)
  const refusedSearch = expect(load('pending')).rejects.toThrow(en['reference.invalid'])
  const refusedRead = expect(read(messageRef)).rejects.toThrow(en['reference.invalid'])
  await expect.poll(() => candidates.mock.calls.length).toBe(3)
  await expect.poll(() => resolve.mock.calls.length).toBe(2)
  await actions.login(member.name, 'fixture-reader')
  expect(screen()).toMatchObject({ status: 'ready', actorId: member.principalId })
  oldCandidates.resolve(found)
  oldContent.resolve(resolved)
  await Promise.all([refusedSearch, refusedRead])

  const notice = client.ctx.slots.entries('conversation.input.overlay')
    .find(entry => entry.options.id === 'workspace-reference-error')?.inject?.()
  const error = getHookSnapshot(notice?.hooks, 'referenceError')
  resolve.mockResolvedValueOnce(denied)
  expect(client.ctx.chatNavigation.openContentLink(url)).toBe(true)
  await expect.poll(error).toBe('Source access revoked')
  expect(resolve).toHaveBeenLastCalledWith({ actorId: member.principalId, reference: messageRef })
  expect(client.ctx.chatNavigation.source(SessionId(sessionRef.sessionId)).getSnapshot()).toBeNull()
  const dismiss = notice?.dismiss
  if (typeof dismiss !== 'function') throw new Error('Space reference feedback did not inject a dismissal')
  dismiss()
  expect(error()).toBeNull()
  const closed = vi.spyOn(client.ctx.chatNavigation, 'openMessage').mockImplementationOnce(() => { throw 'navigation closed' })
  expect(client.ctx.chatNavigation.openContentLink(url)).toBe(true)
  await expect.poll(error).toBe(en['reference.openFailed'])
  expect(closed).toHaveBeenCalledExactlyOnceWith(SessionId(sessionRef.sessionId), messageRef.seq)
}, 60_000)

test('uses the composed member connection provider and reports an exchange refusal in the Space screen', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Sign-in library')
  const member = await host.space.inviteMember(space.id, 'owner', 'Reader', 'member', 'fixture-reader')
  const loginBarrier: { pending?: Promise<undefined> } = {}
  const loginWaiting = Promise.withResolvers<undefined>()
  const snapshot = vi.fn(host.api.snapshot)
  mock.load({ unary: {
    'space/listSpaces': host.api.listSpaces,
    'space/watchMount': ok({ changed: 0 }),
    'space/snapshot': snapshot,
    'space/login': async (request: Parameters<typeof host.api.login>[0]) => {
      const result = await host.api.login(request)
      if (loginBarrier.pending !== undefined) {
        loginWaiting.resolve(undefined)
        await loginBarrier.pending
      }
      return result
    },
  } })
  const client = await start()
  const panel = mainPanel(client)
  const screen = getHookSnapshot(panel.hooks, 'space')
  await expect.poll(screen).toMatchObject({ status: 'ready', spaceId: space.id })
  const actions = panel.actions
  if (typeof actions !== 'object' || actions === null || !('login' in actions) || typeof actions.login !== 'function'
    || !('signOut' in actions) || typeof actions.signOut !== 'function') throw new Error('Space did not expose sign-in actions')
  const generation = new AbortController()
  const bind = vi.fn(async (token: string, signal: AbortSignal) => {
    expect(host.space.whoami(token)?.principalId).toBe(member.principalId)
    expect(signal.aborted).toBe(false)
    return { signal: AbortSignal.any([signal, generation.signal]), search: async () => new Set<string>() }
  })
  bind.mockRejectedValueOnce(new Error('private exchange error'))
  client.ctx.provide('spaceMemberPeerBinding', { bind })
  await actions.login('Reader', 'fixture-reader')
  expect(screen()).toMatchObject({ actorId: null, error: en['member.peerBindingFailed'] })
  await actions.login('Reader', 'fixture-reader')
  expect(screen()).toMatchObject({ actorId: member.principalId, memberName: 'Reader' })
  const active = bind.mock.calls.at(-1)?.[1]
  snapshot.mockClear()
  client.ctx.emit('connection/reset')
  expect(active?.aborted).toBe(true)
  expect(screen()).toMatchObject({ actorId: null, memberName: null, snapshot: null })
  await expect.poll(screen).toMatchObject({ status: 'ready', actorId: null })
  expect(snapshot).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: null })

  await actions.login('Reader', 'fixture-reader')
  expect(screen()).toMatchObject({ actorId: member.principalId })
  snapshot.mockClear()
  generation.abort()
  expect(screen()).toMatchObject({ actorId: null, memberName: null, snapshot: null })
  await expect.poll(screen).toMatchObject({ status: 'ready', actorId: null })
  expect(snapshot).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: null })

  const resume = Promise.withResolvers<undefined>()
  loginBarrier.pending = resume.promise
  const pending = actions.login('Reader', 'fixture-reader')
  await loginWaiting.promise
  try {
    client.ctx.emit('connection/reset')
  } finally {
    resume.resolve(undefined)
    await pending
  }
  expect(bind).toHaveBeenCalledTimes(3)
  expect(screen()).toMatchObject({ actorId: null })
}, 60_000)
