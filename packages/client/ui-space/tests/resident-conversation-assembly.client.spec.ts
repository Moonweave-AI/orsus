// @vitest-environment jsdom
/** An existing Space agent conversation retains and releases its real Client Session. */
import { expect, onTestFinished, vi } from 'vitest'
import { act, fireEvent, within } from '@testing-library/react'
import type {} from '@moonweaveai/dsh-api-session-controller/client'
import { assertSessionWireEvent } from '@moonweaveai/dsh-api-session-controller/src/client/session-wire-event.ts'
import type { SessionFollowFrame, SessionSummary } from '@moonweaveai/dsh-api-session-controller/types'
import type {} from '@moonweaveai/dsh-client-ui-workspace/client'
import { RemoteError, usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import { createMessage, createUserMessage } from '@moonweaveai/dsh-llm'
import { Session, SessionId } from '@moonweaveai/dsh-session'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import { contentReferenceMention } from '../src/client/conversation-references.ts'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp }, { mount: true })

test('opens a resident profile from its Session and follows a cited file', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const { space: registry } = host
  const space = await registry.createSpace('Resident research')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Resident Analyst', duty: 'Maintain measurements',
    instructions: '', modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' },
  })
  const document = await registry.createPage({ spaceId: space.id, title: 'Calibration evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The stored calibration result is 3 ms.' })
  const sessionId = SessionId('retained-resident-session')
  await registry.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy: 'owner', runId: null, sessionId,
    purpose: 'conversation', readablePageIds: [document.page.id], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
  await registry.stampAssignment(sessionId, agent.id, 0)

  const formerSpace = await registry.createSpace('Previous evidence location')
  const staleReference = { type: 'page', spaceId: formerSpace.id, pageId: document.page.id, revisionId: document.revision.id } as const
  const label = 'Earlier calibration link'
  const mention = contentReferenceMention(label, contentReferenceLink(staleReference))
  const session = Session.create(sessionId)
  const answer = 'The resident checked the retained calibration evidence.'
  const events = [
    session.append('turn/start', { turn: 1 }),
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `Check the retained calibration evidence ${mention}` }], source: { kind: 'user' },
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
  const catalog = vi.fn(host.api.taskSessions)
  const controller = host.ctx.spaceController
  const resolve = vi.fn(async (request: Parameters<typeof controller.resolveContentReference>[0]) => {
    try { return { ok: true, value: await controller.resolveContentReference(request) } }
    catch (error) {
      if (!(error instanceof RemoteError)) throw error
      return { ok: false, error }
    }
  })
  mock.stream('session/follow', (_args, stream) => { stream.push(frame) })
  mock.stream('job/list', (_args, stream) => { stream.push({ type: 'rows', jobs: [] }) })
  mock.load({ unary: {
    'session/list': { ok: true, value: listed }, 'commands/list': { ok: true, value: [] },
    'skills/list': { ok: true, value: { skills: [] } },
    'schedule/list': { ok: true, value: [] }, 'schedule/catalog': { ok: true, value: [] },
    'space/listSpaces': { ok: true, value: { spaces: [space] } }, 'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': host.api.snapshot, 'space/readBody': host.api.readBody, 'space/bindings': host.api.bindings,
    'space/taskSessions': catalog, 'space/visitPage': host.api.visitPage, 'space/cite': host.api.cite,
    'space/setCursor': host.api.setCursor, 'space/resolveContentReference': resolve,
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
  expect(await web.findByText(failure, {}, { timeout: 5000 })).toBeDefined()
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ actorId: 'owner', reference: staleReference })
  expect(retained.getSnapshot().retainedBy).toMatchObject({ spaceAgentConversation: 1 })

  fireEvent.click(await web.findByRole('button', { name: /^Calibration evidence /u }, { timeout: 5000 }))
  expect(await web.findByText('The stored calibration result is 3 ms.', {}, { timeout: 5000 })).toBeDefined()
  await expect.poll(() => retained.getSnapshot().retainedBy, { timeout: 5000 }).not.toHaveProperty('spaceAgentConversation')
  expect(mock.log.requests('session/prompt')).toEqual([])
}, 60_000)
