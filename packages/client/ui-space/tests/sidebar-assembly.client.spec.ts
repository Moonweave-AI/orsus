// @vitest-environment jsdom
/** Opening a saved Space page through the mounted Web sidebar. */
import { expect, onTestFinished, vi } from 'vitest'
import { act, fireEvent, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, type ClientTestFixtures, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import type {} from '@moonweaveai/dsh-api-session-controller/client'
import type { SessionFollowFrame } from '@moonweaveai/dsh-api-session-controller/types'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar-right/client'
import { SESSION_FORMAT_VERSION, SessionId } from '@moonweaveai/dsh-session/types'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp }, { mount: true })

async function evidenceLibrary(mock: ClientTestFixtures['mock']) {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Evidence library')
  await host.space.createPage({ spaceId: space.id, title: 'First document', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'First stored document' })
  const target = await host.space.createPage({ spaceId: space.id, title: 'Field measurements', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The field readings are retained.' })
  const visit = vi.fn(host.api.visitPage)
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [space] } }, 'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': host.api.snapshot, 'space/readBody': host.api.readBody, 'space/visitPage': visit,
    'space/cite': host.api.cite, 'space/setCursor': host.api.setCursor,
  } })

  return { space, target, visit }
}

test('opens a saved page from the Web sidebar and selects the visible row', async ({ mock, start }) => {
  const { target, visit } = await evidenceLibrary(mock)
  const { container } = await start()
  if (container === undefined) throw new Error('The Web shell did not mount')
  const web = within(container)
  const sidebar = await web.findByRole('navigation', { name: en['nav.label'] }, { timeout: 5000 })
  const row = await within(sidebar).findByRole('button', { name: target.page.title }, { timeout: 5000 })
  expect(row.getAttribute('aria-current')).toBeNull()
  fireEvent.click(row)

  await expect.poll(() => row.getAttribute('aria-current'), { timeout: 5000 }).toBe('page')
  expect(await web.findByText('The field readings are retained.', {}, { timeout: 5000 })).toBeDefined()
  expect(visit).toHaveBeenCalledExactlyOnceWith({ pageId: target.page.id, principalId: 'owner' })
}, 60_000)

test('adds the current page once to a retained assistant draft and dismisses the dock', async ({ mock, start }) => {
  const { space, target } = await evidenceLibrary(mock)
  const sessionId = SessionId('fixture-assistant-session')
  const createdAt = Date.parse('2026-10-01T00:00:00.000Z')
  const frame: SessionFollowFrame = {
    type: 'snapshot', header: { version: SESSION_FORMAT_VERSION, id: sessionId, createdAt, isSeeded: false },
    cursor: -1, records: [], hasMore: false, projections: { asOfSeq: -1, values: {} }, assistantStream: { revision: 0 },
  }
  mock.unary('session/list', { ok: true, value: {
    items: [{ sessionId, agentAvailable: true, updatedAt: createdAt, running: false, blank: true }],
  } })
  mock.stream('session/follow', (_args, stream) => { stream.push(frame) })
  mock.load({ unary: { 'commands/list': { ok: true, value: [] }, 'skills/list': { ok: true, value: { skills: [] } } } })
  const location = { spaceId: space.id, projectId: null, pageId: target.page.id }
  const select = vi.fn().mockResolvedValue({ ok: true, value: location })
  mock.unary('space/selectConversationContext', select)

  const client = await start()
  if (client.container === undefined) throw new Error('The Web shell did not mount')
  const web = within(client.container)
  const sidebar = await web.findByRole('navigation', { name: en['nav.label'] }, { timeout: 5000 })
  fireEvent.click(await within(sidebar).findByRole('button', { name: target.page.title }, { timeout: 5000 }))
  expect(await web.findByText('The field readings are retained.', {}, { timeout: 5000 })).toBeDefined()

  await act(async () => { await client.ctx.sidebarRight.openAssistant(sessionId) })
  expect(select).toHaveBeenCalledExactlyOnceWith({ ...location, sessionId })
  const dock = await web.findByLabelText(en['workbench.scope'], {}, { timeout: 5000 })
  const add = within(dock).getByRole('button', { name: en['workbench.addContext'] })
  const binding = client.ctx.sessions.binding(sessionId)
  if (binding === undefined) throw new Error('The mounted assistant did not retain its Session')
  await expect.poll(() => binding.session.getSnapshot().openState, { timeout: 5000 }).toBe('open')
  const input = client.ctx.conversation.input.for(binding.ctx)
  await act(async () => { input.setDraft('Review this evidence ') })
  const reference = contentReferenceLink({ type: 'page', spaceId: space.id, pageId: target.page.id })
  fireEvent.click(add)
  const draft = input.state.getSnapshot()
  expect(draft).toMatchObject({ phase: 'plain', occurrences: [
    expect.objectContaining({ source: 'workspace-content', ref: reference, label: target.page.title }),
  ] })
  expect(draft.draft).toContain('Review this evidence')
  fireEvent.click(add)
  expect(input.state.getSnapshot()).toEqual(draft)
  fireEvent.click(within(dock).getByRole('button', { name: en['reference.close'] }))
  expect(web.queryByLabelText(en['workbench.scope'])).toBeNull()
  expect(input.state.getSnapshot()).toEqual(draft)
  expect(mock.log.requests('session/prompt')).toEqual([])
}, 60_000)
