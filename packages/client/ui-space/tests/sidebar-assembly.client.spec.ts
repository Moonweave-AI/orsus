// @vitest-environment jsdom
/** Space navigation and actions through the mounted Web sidebar. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, vi } from 'vitest'
import { act, fireEvent, within } from '@testing-library/react'
import { RemoteError, usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, type ClientTestFixtures, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import type {} from '@moonweaveai/dsh-api-session-controller/client'
import { assertSessionWireEvent } from '@moonweaveai/dsh-api-session-controller/src/client/session-wire-event.ts'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import type { SessionFollowFrame, SessionPromptRequest } from '@moonweaveai/dsh-api-session-controller/types'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/dsh-client-ui-workspace/client'
import { Session } from '@moonweaveai/dsh-session'
import { SessionId } from '@moonweaveai/dsh-session/types'
import * as Persistence from '@moonweaveai/dsh-session-persistence-jsonl'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import WorkspaceRegistry from '@moonweaveai/dsh-workspace'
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

  return { host, space, target, visit }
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

async function guardedHost() {
  const { dispose, ...host } = await api()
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

  return { ...host, whileOpen, async dispose() {
    closing = true
    await Promise.allSettled(admitted)
    await dispose()
  } }
}

test('invites, promotes, and signs in a Space administrator who removes a guest', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Membership review')
    const observer = await host.space.inviteMember(space.id, null, 'Former observer', 'guest', 'fixture-observer')
    const invite = vi.fn(host.api.inviteMember)
    const login = vi.fn(host.api.login)
    const setRole = vi.fn(host.api.setRole)
    const remove = vi.fn(host.api.removeMember)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/inviteMember': whileOpen(invite), 'space/login': whileOpen(login), 'space/setRole': whileOpen(setRole),
      'space/removeMember': whileOpen(remove),
    } })

    const client = await start()
    if (client.container === undefined) throw new Error('The Web shell did not mount')
    const web = within(client.container)
    const menus = within(document.body)
    const sidebar = await web.findByRole('navigation', { name: en['nav.label'] }, { timeout: 5000 })
    fireEvent.click(within(sidebar).getByRole('button', { name: en['page.menu'] }))
    fireEvent.click(await menus.findByRole('menuitem', { name: en['nav.members'] }, { timeout: 5000 }))
    const dialog = within(await menus.findByRole('dialog', { name: en['page.members'] }, { timeout: 5000 }))
    const inviteButton = dialog.getByRole('button', { name: en['member.invite'] })
    const form = inviteButton.closest('form')
    if (form === null) throw new Error('The member dialog did not render an invite form')
    const fields = within(form)
    const signIn = fields.getByRole('button', { name: en['member.login'] })
    expect(inviteButton).toHaveProperty('disabled', true)
    expect(signIn).toHaveProperty('disabled', true)

    const name = 'New administrator'
    const password = 'fixture-admin'
    fireEvent.change(fields.getByRole('textbox', { name: en['member.name'] }), { target: { value: name } })
    fireEvent.change(fields.getByLabelText(en['member.password']), { target: { value: password } })
    fireEvent.click(fields.getByRole('button', { name: en['member.role'] }))
    fireEvent.click(await menus.findByRole('menuitem', { name: en['role.guest'] }, { timeout: 5000 }))
    fireEvent.click(inviteButton)
    const member = await dialog.findByText(name, { exact: true }, { timeout: 5000 })
    const row = member.parentElement
    if (row === null) throw new Error('The invited member did not render a member row')
    const invited = host.space.snapshot(space.id).principals.find(principal => principal.displayName === name)
    if (invited === undefined) throw new Error('The invite did not create a principal')
    expect(host.space.snapshot(space.id).members.find(item => item.principalId === invited.id)?.role).toBe('guest')
    expect(invite).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: null, name, password, role: 'guest' })

    const role = within(row).getByRole('button', { name: en['member.role'] })
    expect(role.textContent).toContain(en['role.guest'])
    fireEvent.click(role)
    fireEvent.click(await menus.findByRole('menuitem', { name: en['role.admin'] }, { timeout: 5000 }))
    await expect.poll(() => role.textContent, { timeout: 5000 }).toContain(en['role.admin'])
    expect(setRole).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: 'owner', principalId: invited.id, role: 'admin' })
    expect(host.space.snapshot(space.id).members.find(item => item.principalId === invited.id)?.role).toBe('admin')

    fireEvent.click(signIn)
    await menus.findByText(en['member.signed'].replace('{name}', name), {}, { timeout: 5000 })
    expect(login).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, name, password })
    const signedInDialog = within(menus.getByRole('dialog', { name: en['page.members'] }))
    const removeName = `${en['member.remove']} Former observer`
    fireEvent.click(await signedInDialog.findByRole('button', { name: removeName }, { timeout: 5000 }))
    await expect.poll(() => signedInDialog.queryByRole('button', { name: removeName }), { timeout: 5000 }).toBeNull()
    expect(remove).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: invited.id, principalId: observer.principalId })
    expect(host.space.snapshot(space.id).members.find(item => item.principalId === observer.principalId)?.status).toBe('removed')
  } finally {
    await host.dispose()
  }
}, 60_000)

test('previews a mounted image and saves an annotation on its retained revision', async ({ mock, start }) => {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-mounted-preview-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const directory = join(root, 'evidence')
    await mkdir(directory)
    const title = 'specimen.png'
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'
    await writeFile(join(directory, title), Buffer.from(data, 'base64'))
    await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
    await host.ctx.plugin(WorkspaceRegistry)
    const workspace = await host.ctx.workspaceRegistry.create(directory, 'Lab evidence')
    const space = await host.space.createSpace('Specimen analysis')
    const controller = host.ctx.spaceController
    const { mount } = await controller.attachMount({ spaceId: space.id, directoryWorkspaceId: workspace.id, label: 'Lab evidence' })
    const adopted = await controller.adopt({ spaceId: space.id, mountId: mount.id, relativePath: title, title, actorId: 'owner' })
    const addComment = vi.fn(host.api.addComment)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/addComment': whileOpen(addComment),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const sidebar = await web.findByRole('navigation', { name: en['nav.label'] }, { timeout: 5000 })
    fireEvent.click(await within(sidebar).findByRole('button', { name: title }, { timeout: 5000 }))
    const image = await web.findByRole('img', { name: en['file.rect'] }, { timeout: 5000 })
    const src = `data:image/png;base64,${data}`
    expect(image.getAttribute('src')).toBe(src)
    const download = web.getByRole('link', { name: en['file.download'] })
    expect(download.getAttribute('href')).toBe(src)
    expect(download.getAttribute('download')).toBe(title)
    const body = within(document.body)
    fireEvent.click(web.getByRole('button', { name: en['editor.imageExpand'] }))
    const modal = within(await body.findByRole('dialog', { name: title }, { timeout: 5000 }))
    expect(modal.getByRole('img', { name: title }).getAttribute('src')).toBe(src)
    fireEvent.click(modal.getByRole('button', { name: en['confirm.cancel'] }))
    expect(body.queryByRole('dialog', { name: title })).toBeNull()

    const surface = image.parentElement
    if (surface === null) throw new Error('The mounted preview did not render a rectangle selection surface')
    Object.defineProperties(surface, {
      getBoundingClientRect: { value: () => new DOMRect(10, 20, 200, 100) },
      setPointerCapture: { value: vi.fn() },
      releasePointerCapture: { value: vi.fn() },
    })
    const pointer = (type: string, x: number, y: number): void => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })
      Object.defineProperty(event, 'pointerId', { value: 1 })
      fireEvent(surface, event)
    }
    pointer('pointerdown', 30, 30)
    pointer('pointermove', 110, 70)
    pointer('pointerup', 110, 70)
    const comments = within(await web.findByRole('complementary', { name: en['comment.action'] }, { timeout: 5000 }))
    const note = 'The rectangle marks the retained specimen evidence.'
    fireEvent.change(comments.getByRole('textbox', { name: en['comment.placeholder'] }), { target: { value: note } })
    fireEvent.click(comments.getByRole('button', { name: en['comment.send'] }))
    expect(await comments.findByText(note, { exact: true }, { timeout: 5000 })).toBeDefined()
    const expected = { pageId: adopted.page.id, revisionId: adopted.revision.id, anchor: '10.0,10.0,40.0,40.0', anchorUnit: 'rect',
      body: note, authorId: 'owner' }
    expect(addComment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(expected))
    expect(host.space.snapshot(space.id).comments).toContainEqual(expect.objectContaining(expected))
  } finally {
    await host.dispose()
  }
}, 60_000)

test('retries Space Session bindings from the Workspace sidebar', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  mock.unary('space/listSpaces', { ok: true, value: { spaces: [] } })
  const message = 'Space Session bindings are temporarily unavailable'
  const recover = Promise.withResolvers<undefined>()
  let retrying = false
  let closing = false
  const bindings = vi.fn(async (request: Parameters<typeof host.api.bindings>[0]) => {
    if (closing || !retrying) return { ok: false, error: new RemoteError('gateway/internal', message, {}) }
    await recover.promise
    return host.api.bindings(request)
  })
  mock.unary('space/bindings', bindings)

  try {
    const { container, ctx } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const error = await web.findByText(message, {}, { timeout: 5000 })
    const alert = error.closest('[role="alert"]')
    if (!(alert instanceof HTMLElement)) throw new Error('Workspace hierarchy failure did not render an alert')
    bindings.mockClear()
    retrying = true
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await expect.poll(() => bindings.mock.calls, { timeout: 5000 }).toEqual([[{ actorId: 'owner' }]])
    expect(ctx.uiWorkspace.sessionHierarchy.getSnapshot()).toMatchObject({ pending: true, error: null })
    await act(async () => { recover.resolve(undefined) })
    await expect.poll(() => ctx.uiWorkspace.sessionHierarchy.getSnapshot()).toMatchObject({ pending: false, error: null })
    expect(web.queryByText(message)).toBeNull()
  } finally {
    closing = true
    await act(async () => {
      recover.resolve(undefined)
      await Promise.allSettled(bindings.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []))
    })
  }
}, 60_000)

function retainedConversation(mock: ClientTestFixtures['mock'], sessionId: SessionId, title: string, earlier: string): void {
  const session = Session.create(sessionId)
  const events = [
    session.append('turn/start', { turn: 1 }),
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: earlier }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }),
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  const cursor = events.at(-1)?.seq ?? -1
  const records = events.map((event) => {
    const wire: unknown = event
    assertSessionWireEvent(wire)
    return { type: 'event' as const, event: wire }
  })
  const frame: SessionFollowFrame = {
    type: 'snapshot', header: session.header, cursor, records,
    hasMore: false, projections: { asOfSeq: cursor, values: { title } }, assistantStream: { revision: 0 },
  }
  mock.stream('session/follow', (_args, stream) => { stream.push(frame) })
  mock.stream('job/list', (_args, stream) => { stream.push({ type: 'rows', jobs: [] }) })
  mock.load({ unary: {
    'session/list': { ok: true, value: { items: [{
      sessionId, agentAvailable: true, updatedAt: session.header.createdAt, running: false, blank: false,
      projections: { kind: 'sequenced', asOfSeq: cursor, values: { title } },
    }] } },
    'schedule/list': { ok: true, value: [] }, 'schedule/catalog': { ok: true, value: [] },
  } })
}

function installRangeGeometry(): void {
  const geometry = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
  onTestFinished(() => {
    if (geometry === undefined) Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    else Object.defineProperty(Range.prototype, 'getBoundingClientRect', geometry)
  })
}

test('sends an ordinary Work prompt and opens its assistant without a Space', async ({ mock, start }) => {
  const sessionId = SessionId('fixture-work-session')
  const earlier = 'Record the field readings.'
  retainedConversation(mock, sessionId, 'Work without a Space', earlier)
  const message = 'Review the ordinary Work draft.'
  const unavailable = 'The Work Agent is busy.'
  const prompt = vi.fn((_request: SessionPromptRequest) => ({
    ok: false, error: new RemoteError('session/agent-busy', unavailable, { reason: 'busy' }),
  }))
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [] } },
    'space/bindings': { ok: true, value: { bindings: [], managedSessionIds: [], executionSessionIds: [] } },
    'commands/list': { ok: true, value: [] }, 'skills/list': { ok: true, value: { skills: [] } },
    'session/prompt': prompt,
  } })
  const client = await start()
  if (client.container === undefined) throw new Error('The Web shell did not mount')
  const web = within(client.container)
  await act(async () => { client.ctx.uiWorkspace.openSession(sessionId) })
  expect(await web.findByText(earlier, {}, { timeout: 5000 })).toBeDefined()
  await expect.poll(() => client.ctx.sessions.binding(sessionId)?.session.getSnapshot().openState).toBe('open')
  const binding = client.ctx.sessions.binding(sessionId)
  if (binding === undefined) throw new Error('The selected Work Session did not open')
  const input = client.ctx.conversation.input.for(binding.ctx)
  installRangeGeometry()
  await act(async () => { input.setDraft(message) })
  fireEvent.click(await web.findByRole('button', { name: 'Send message' }, { timeout: 5000 }))
  await expect.poll(() => prompt.mock.calls, { timeout: 5000 }).toEqual([[expect.objectContaining({
    sessionId, mode: 'queue', content: [{ type: 'text', text: message }],
  })]])
  await expect.poll(() => input.state.getSnapshot(), { timeout: 5000 }).toMatchObject({ phase: 'plain', draft: message })
  await act(async () => { await client.ctx.sidebarRight.openAssistant(sessionId) })
  expect(await web.findByRole('button', { name: 'Choose an existing conversation' }, { timeout: 5000 })).toBeDefined()
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
  expect(web.queryByLabelText(en['workbench.scope'])).toBeNull()
  expect(prompt).toHaveBeenCalledOnce()
  expect(mock.log.requests('space/selectConversationContext')).toEqual([])
  expect(mock.log.requests('teams/sendMessage')).toEqual([])
}, 60_000)

test('adds context once and reopens the retained assistant from Teams', async ({ mock, start }) => {
  const { host, space, target } = await evidenceLibrary(mock)
  const project = await host.space.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'assistant-project',
    action: 'create', project: { title: 'Measurement audit' } })
  const sessionId = SessionId('fixture-assistant-session')
  retainedConversation(mock, sessionId, 'Field measurement discussion', 'Check the earlier measurements.')
  const plan = { definitionId: '@moonweaveai/dsh-plan-mode', name: 'plan', description: 'Enter or leave plan mode',
    input: { hint: '[off|message]', attachments: true } }
  const completed = { ok: true, value: { commandId: 'fixture-plan-off', result: { kind: 'success', text: 'Plan mode off.' } } } as const
  const command = Promise.withResolvers<typeof completed>()
  const execute = vi.fn((_id: SessionId, _line: string, _attachments: readonly unknown[]) => command.promise)
  mock.load({ unary: {
    'commands/list': { ok: true, value: [plan] }, 'skills/list': { ok: true, value: { skills: [] } },
    'commands/execute': execute,
  } })
  const location = { spaceId: space.id, projectId: null, pageId: target.page.id }
  const select = vi.fn((request: Parameters<typeof host.ctx.spaceController.selectConversationContext>[0]) => ({
    ok: true, value: { spaceId: request.spaceId, projectId: request.projectId, pageId: request.pageId },
  }))
  const { teamController, spaceController } = host.ctx
  mock.load({ unary: {
    'space/selectConversationContext': select,
    'teams/overview': (request: Parameters<typeof teamController.overview>[0]) => ({
      ok: true, value: teamController.overview(request),
    }),
    'space/nativeProjectState': { ok: true, value: { automatic: null, reviewerIds: [], deliveryIds: [], items: [] } },
    'space/verificationTargets': (request: Parameters<typeof spaceController.verificationTargets>[0]) => ({
      ok: true, value: spaceController.verificationTargets(request),
    }),
  } })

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
  installRangeGeometry()
  try {
    await act(async () => { input.setDraft('/plan off') })
    fireEvent.click(await web.findByRole('button', { name: 'Send message' }, { timeout: 5000 }))
    await expect.poll(() => execute.mock.calls, { timeout: 5000 }).toEqual([[sessionId, '/plan off', []]])
    const busy = input.state.getSnapshot()
    expect(busy.phase).toBe('submitting')
    fireEvent.click(add)
    expect(within(dock).getByRole('alert').textContent).toBe(en['workbench.contextBusy'])
    expect(input.state.getSnapshot()).toEqual(busy)
  } finally {
    await act(async () => {
      command.resolve(completed)
      await command.promise
    })
  }
  await expect.poll(() => input.state.getSnapshot(), { timeout: 5000 }).toMatchObject({ phase: 'plain', draft: '' })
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
  fireEvent.click(await web.findByRole('button', { name: en['teams.panel'] }, { timeout: 5000 }))
  fireEvent.click(await web.findByRole('button', { name: en['workbench.openAI'] }, { timeout: 5000 }))
  const projectLocation = { spaceId: space.id, projectId: project.projectId, pageId: project.projectId, sessionId }
  await expect.poll(() => select.mock.calls.at(-1)?.[0], { timeout: 5000 }).toEqual(projectLocation)
  await expect.poll(() => web.queryAllByLabelText(en['workbench.scope'])
    .find(item => within(item).queryByRole('button', { name: en['workbench.addContext'] }) !== null)
    ?.textContent, { timeout: 5000 }).toContain('Measurement audit')
  expect(input.state.getSnapshot()).toEqual(draft)
  expect(mock.log.requests('session/create')).toEqual([])
  expect(mock.log.requests('session/prompt')).toEqual([])
}, 60_000)
