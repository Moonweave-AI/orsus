// @vitest-environment jsdom
/** An existing Space agent conversation retains and releases its real Client Session. */
import { expect, onTestFinished, vi } from 'vitest'
import { act, fireEvent, within } from '@testing-library/react'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import { assertSessionWireEvent } from '@moonweaveai/orsus-api-session-controller/src/client/session-wire-event.ts'
import type { SessionFollowFrame, SessionSummary } from '@moonweaveai/orsus-api-session-controller/types'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import { RemoteError, usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import { createClientTest, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import { createMessage, createUserMessage } from '@moonweaveai/orsus-llm'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import { contentReferenceLink } from '@moonweaveai/orsus-space/references'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import { contentReferenceMention } from '../src/client/conversation-references.ts'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp }, { mount: true })

test('follows resident evidence and preserves newer navigation over pending authored links', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const { space: registry } = host
  const space = await registry.createSpace('Resident research')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Resident Analyst', duty: 'Maintain measurements',
    instructions: '', modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' },
  })
  const document = await registry.createPage({ spaceId: space.id, title: 'Calibration evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The stored calibration result is 3 ms.' })
  const delayed = await registry.createPage({ spaceId: space.id, title: 'Pending evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'An older click must not open this evidence.' })
  const sessionId = SessionId('retained-resident-session')
  await registry.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy: 'owner', runId: null, sessionId,
    purpose: 'conversation', readablePageIds: [document.page.id], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
  await registry.stampAssignment(sessionId, agent.id, 0)

  const formerSpace = await registry.createSpace('Previous evidence location')
  const staleReference = { type: 'page', spaceId: formerSpace.id, pageId: document.page.id, revisionId: document.revision.id } as const
  const label = 'Earlier calibration link'
  const mention = contentReferenceMention(label, contentReferenceLink(staleReference))
  const liveReference = { type: 'page', spaceId: space.id, pageId: delayed.page.id } as const
  const pinnedReference = { ...liveReference, revisionId: delayed.revision.id }
  const pinnedLabel = 'Open saved evidence'
  const liveLabel = 'Open current evidence'
  const links = [mention, contentReferenceMention(pinnedLabel, contentReferenceLink(pinnedReference)),
    contentReferenceMention(liveLabel, contentReferenceLink(liveReference))].join(' ')
  const session = Session.create(sessionId)
  const answer = 'The resident checked the retained calibration evidence.'
  const events = [
    session.append('turn/start', { turn: 1 }),
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `Check the retained calibration evidence ${links}` }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }),
    session.append('step/start', { turn: 1, step: 1 }),
    session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createMessage({
      role: 'assistant', content: [{ type: 'text', text: answer }], source: { kind: 'model', provider: 'fixture', model: 'model' },
    }) }, { surfaceOp: 'append' }),
    session.append('step/end', { turn: 1, step: 1 }),
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  const cursor = events.at(-1)?.seq ?? -1
  await registry.cite({ spaceId: space.id, sessionId, sessionSeq: events[1]?.seq ?? null, pageId: document.page.id,
    revisionId: document.revision.id, relativePath: null, purpose: 'read', includedInPrompt: true })
  const title = 'Retained calibration discussion'
  const summary: SessionSummary = { sessionId, agentAvailable: true, updatedAt: session.header.createdAt,
    running: false, blank: false, projections: { kind: 'sequenced', asOfSeq: cursor, values: { title } } }
  const listed = { items: [summary] }
  host.ctx.provide('sessionController', { list: async () => listed })
  const records = events.map((event) => {
    const wire: unknown = event
    assertSessionWireEvent(wire)
    return { type: 'event' as const, event: wire }
  })
  const frame: SessionFollowFrame = {
    type: 'snapshot', header: session.header, cursor, records,
    hasMore: false, projections: { asOfSeq: cursor, values: { title } }, assistantStream: { revision: 0 },
  }
  let closing = false
  const admitted: Promise<unknown>[] = []
  const closed = { ok: false, error: new RemoteError('gateway/internal', 'The test Host is closing', {}) } as const
  function whileOpen<Request, Result>(handle: (request: Request) => Promise<RemoteResult<Result>>) {
    return (request: Request): Promise<RemoteResult<Result>> => {
      if (closing) return Promise.resolve(closed)
      const call = handle(request)
      admitted.push(call)
      return call
    }
  }
  const catalog = vi.fn(host.api.taskSessions)
  const controller = host.ctx.spaceController
  const resolve = vi.fn(async (request: Parameters<typeof controller.resolveContentReference>[0]) => {
    try { return { ok: true, value: await controller.resolveContentReference(request) } as const }
    catch (error) {
      if (!(error instanceof RemoteError)) throw error
      return { ok: false, error } as const
    }
  })
  const readBody = vi.fn(host.api.readBody)
  const visit = vi.fn(host.api.visitPage)
  mock.stream('session/follow', (_args, stream) => { stream.push(frame) })
  mock.stream('job/list', (_args, stream) => { stream.push({ type: 'rows', jobs: [] }) })
  mock.load({ unary: {
    'session/list': { ok: true, value: listed }, 'session/openIssue': { ok: true, value: { issue: null } },
    'commands/list': { ok: true, value: [] },
    'skills/list': { ok: true, value: { skills: [] } },
    'schedule/list': { ok: true, value: [] }, 'schedule/catalog': { ok: true, value: [] },
    'space/listSpaces': { ok: true, value: { spaces: [space] } }, 'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': whileOpen(host.api.snapshot),
    'space/snapshotChanges': whileOpen(host.api.snapshotChanges), 'space/pageRevision': whileOpen(host.api.pageRevision), 'space/readBody': whileOpen(readBody), 'space/bindings': whileOpen(host.api.bindings),
    'space/taskSessions': whileOpen(catalog), 'space/visitPage': whileOpen(visit), 'space/cite': whileOpen(host.api.cite),
    'space/setCursor': whileOpen(host.api.setCursor), 'space/resolveContentReference': whileOpen(resolve),
  } })

  const client = await start()
  if (client.container === undefined) throw new Error('The Web shell did not mount')
  const web = within(client.container)
  await act(async () => { client.ctx.uiWorkspace.openSession(sessionId) })
  const badge = en['agent.badge'].replace('{name}', agent.name)
  fireEvent.click(await web.findByRole('button', { name: badge }, { timeout: 5000 }))
  const sessions = await web.findByRole('navigation', { name: en['agent.workspace.sessions'] }, { timeout: 5000 })
  expect(within(sessions).getByRole('button', { name: new RegExp(title) }).getAttribute('aria-pressed')).toBe('true')
  expect(catalog).toHaveBeenCalledWith({ actorId: 'owner', agentId: agent.id })
  expect(await web.findByText(answer, {}, { timeout: 5000 })).toBeDefined()
  const retained = client.ctx.sessions.retainInfo(sessionId)
  expect(retained.getSnapshot().retainedBy).toMatchObject({ spaceAgentConversation: 1 })

  fireEvent.click(await web.findByRole('button', { name: label }, { timeout: 5000 }))
  const failure = 'The referenced content is unavailable, changed, or no longer authorized.'
  expect(await web.findByText(failure, { exact: false }, { timeout: 5000 })).toBeDefined()
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ actorId: 'owner', reference: staleReference })
  expect(retained.getSnapshot().retainedBy).toMatchObject({ spaceAgentConversation: 1 })

  fireEvent.click(await web.findByRole('button', { name: /^Calibration evidence /u }, { timeout: 5000 }))
  expect(await web.findByText('The stored calibration result is 3 ms.', {}, { timeout: 5000 })).toBeDefined()
  await expect.poll(() => retained.getSnapshot().retainedBy, { timeout: 5000 }).not.toHaveProperty('spaceAgentConversation')
  await act(async () => { client.ctx.uiWorkspace.openSession(sessionId) })
  visit.mockClear()
  const pinned = await controller.resolveContentReference({ actorId: 'owner', reference: pinnedReference })
  const lookup = Promise.withResolvers<Awaited<ReturnType<typeof resolve>>>()
  const pinnedReply = { ok: true, value: pinned } as const
  const completeRead = Promise.withResolvers<undefined>()
  let readPending = false
  try {
    resolve.mockReturnValueOnce(lookup.promise)
    const pinnedChip = await web.findByRole('button', { name: pinnedLabel }, { timeout: 5000 })
    fireEvent.click(pinnedChip)
    await expect.poll(() => resolve.mock.calls.at(-1)?.[0].reference).toEqual(pinnedReference)

    readBody.mockImplementation(async (request) => {
      const result = await host.api.readBody(request)
      if (request.pageId === delayed.page.id) {
        readPending = true
        await completeRead.promise
      }
      return result
    })
    fireEvent.click(web.getByRole('button', { name: liveLabel }))
    await expect.poll(() => readPending, { timeout: 5000 }).toBe(true)
    await act(async () => { lookup.resolve(pinnedReply) })
    expect(pinnedChip.closest('[aria-busy]')?.getAttribute('aria-busy')).toBe('false')
    expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()

    const sections = web.queryByRole('group', { name: 'Sidebar content' })
    if (sections !== null) {
      const pages = within(sections).getByRole('button', { name: 'Pages' })
      if (pages.getAttribute('aria-pressed') !== 'true') fireEvent.click(pages)
    }
    const sidebar = web.getByRole('navigation', { name: en['nav.label'] })
    const section = sidebar.querySelector(':scope > section[aria-label]')
    if (!(section instanceof HTMLElement)) throw new Error('The Space section did not mount')
    const toggle = within(section).getByRole('button', { name: `Space · ${section.getAttribute('aria-label') ?? ''}` })
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
    const newest = within(sidebar).getByRole('button', { name: document.page.title })
    fireEvent.click(newest)
    expect(await web.findByText('The stored calibration result is 3 ms.', {}, { timeout: 5000 })).toBeDefined()
    expect(newest.getAttribute('aria-current')).toBe('true')
    const [newSession] = web.getAllByRole('button', { name: 'New session' })
    if (newSession === undefined) throw new Error('The Web sidebar did not render a New session button')
    fireEvent.click(newSession)
    expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
    await act(async () => { completeRead.resolve(undefined) })
    expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
    expect(web.queryByText('An older click must not open this evidence.')).toBeNull()
    expect(visit).toHaveBeenCalledExactlyOnceWith({ pageId: document.page.id, principalId: 'owner' })
  } finally {
    closing = true
    await act(async () => {
      lookup.resolve(pinnedReply)
      completeRead.resolve(undefined)
      await Promise.allSettled(admitted)
    })
  }
  expect(mock.log.requests('session/prompt')).toEqual([])
}, 120_000)
