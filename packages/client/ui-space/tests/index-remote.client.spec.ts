// @vitest-environment jsdom
/** Remote-backed Space commands, creation launches, reference navigation and single sign-on injected by the Space plugin. */
import { beforeEach, expect, onTestFinished, vi } from 'vitest'
import type {} from '@moonweaveai/orsus-client-resources/client'
import type { NavigationDestination } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import { FILES_PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import type { SpaceResolveContentReferenceRequest, SpaceResolvedContentReference } from '@moonweaveai/orsus-api-space-controller/types'
import { RemoteError, usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import { createClientTest, type ClientTestFixtures, type TestClient, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import { SessionId, SessionSeq } from '@moonweaveai/orsus-session/types'
import { contentReferenceLink } from '@moonweaveai/orsus-space/references'
import { en } from '../src/client/locales.ts'
import { teamAddress } from '../src/client/team-resource.ts'
import type { SpaceInjected } from '../src/client/index.ts'
import type { SpaceSessionAccessInjected } from '../src/client/SpaceSessionAccess.tsx'
import type { SpaceActivityTimelineOwnerProps } from '../src/client/SpaceViewSlot.ts'
import { api } from './space-api.ts'
import { getHookSnapshot, injectedActions, injectedFunction } from './space-injection.client.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/orsus-client-ui-space']) })

const ok = <T>(value: T) => ({ ok: true as const, value })
const refusal = (message: string, code: 'gateway/internal' | 'teams/member-description-conflict' = 'gateway/internal') =>
  ({ ok: false as const, error: new RemoteError(code, message, {}) })

async function fixture(mock: ClientTestFixtures['mock']) {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Remote commands')
  const other = await host.space.createSpace('Second Space')
  const owner = await host.space.inviteMember(space.id, 'owner', 'Olive', 'owner', 'fixture-olive')
  const member = await host.space.inviteMember(space.id, 'owner', 'Mia', 'member', 'fixture-mia')
  const reader = await host.space.inviteMember(space.id, 'owner', 'Ada', 'guest', 'fixture-ada')
  const project = await host.space.applyProject({ spaceId: space.id, actorId: 'owner', action: 'create', requestId: 'p', project: { title: 'Project', description: 'D' } })
  const page = await host.space.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  mock.load({ unary: { 'space/listSpaces': host.api.listSpaces, 'space/watchMount': ok({ changed: 0 }),
    'space/snapshot': host.api.snapshot,
    'space/snapshotChanges': host.api.snapshotChanges, 'space/pageRevision': host.api.pageRevision, 'space/readBody': host.api.readBody, 'space/login': host.api.login,
    'space/visitPage': host.api.visitPage, 'space/cite': host.api.cite, 'space/setCursor': host.api.setCursor } })
  return { host, space, other, owner, member, reader, project, page }
}

async function ready(client: TestClient, spaceId: string) {
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  if (panel === undefined) throw new Error('Space panel injection missing')
  const screen = getHookSnapshot((panel as { hooks: unknown }).hooks, 'space')
  await expect.poll(screen, { timeout: 5000 }).toMatchObject({ status: 'ready', spaceId })
  return { panel, screen }
}

// The address names the open page, so each test starts without one.
beforeEach(() => { window.history.replaceState(null, '', '/') })

test('returns planning, access, archive and task lifecycle results or the Host refusal', async ({ mock, start }) => {
  const f = await fixture(mock)
  const projectPlan = vi.fn().mockResolvedValueOnce(ok({ sessionId: 'p1' })).mockResolvedValue(refusal('No project planning'))
  const taskPlan = vi.fn().mockResolvedValueOnce(ok({ sessionId: 't1' })).mockResolvedValue(refusal('No task planning'))
  const session = vi.fn().mockResolvedValueOnce(ok({ sessionId: 's1' })).mockResolvedValue(refusal('No planning session'))
  const adopt = vi.fn().mockResolvedValueOnce(ok({})).mockResolvedValue(refusal('Plan not adoptable'))
  const archive = vi.fn().mockResolvedValueOnce(refusal('Cannot archive')).mockResolvedValue(ok({}))
  const access = vi.fn().mockResolvedValue(ok({ request: { id: 'r' }, requests: [{ id: 'r' }], pages: [{ id: 'p' }], authors: [{ blockId: 'b' }] }))
  const refused = vi.fn().mockResolvedValue(refusal('Access refused'))
  const trash = vi.fn().mockResolvedValueOnce(refusal('Cannot trash')).mockResolvedValue(ok({ page: { id: 'task', lifecycle: 'trashed', trashedAt: 'x', parentId: null } }))
  const untrash = vi.fn().mockResolvedValueOnce(refusal('Cannot restore')).mockResolvedValue(ok({ page: { id: 'task', lifecycle: 'active', trashedAt: null, parentId: null } }))
  const purge = vi.fn().mockResolvedValueOnce(refusal('Cannot purge')).mockResolvedValueOnce(ok({ deleted: false })).mockResolvedValue(ok({ deleted: true }))
  mock.load({ unary: { 'space/startProjectPlanning': projectPlan, 'space/startTaskPlanning': taskPlan,
    'space/getProjectPlanningSession': session, 'space/adoptProjectPlan': adopt, 'space/archiveProject': archive,
    'space/requestPageAccess': access, 'space/listAccessRequests': access, 'space/decideAccessRequest': access,
    'space/withdrawAccessRequest': refused, 'space/listTemplates': access, 'space/pageBlockAuthors': access,
    'space/trashTask': trash, 'space/untrashTask': untrash, 'space/purgeTask': purge } })
  const client = await start()
  const { panel } = await ready(client, f.space.id)
  const fn = <K extends keyof SpaceInjected>(key: K) => injectedFunction<SpaceInjected, K>(panel, key)
  const request = {} as never
  await expect(fn('startProjectPlanning')(request)).resolves.toEqual({ sessionId: 'p1' })
  await expect(fn('startProjectPlanning')(request)).rejects.toThrow('No project planning')
  await expect(fn('startTaskPlanning')(request)).resolves.toEqual({ sessionId: 't1' })
  await expect(fn('startTaskPlanning')(request)).rejects.toMatchObject({ message: 'No task planning' })
  await expect(fn('getProjectPlanningSession')('project')).resolves.toBe('s1')
  await expect(fn('getProjectPlanningSession')('project')).rejects.toThrow('No planning session')
  await expect(fn('adoptProjectPlan')(request)).resolves.toBeUndefined()
  await expect(fn('adoptProjectPlan')(request)).rejects.toThrow('Plan not adoptable')
  await expect(fn('archiveProject')('missing', true)).rejects.toThrow(en['workbench.unavailableFocus'])
  await expect(fn('archiveProject')(f.project.projectId, true)).rejects.toThrow('Cannot archive')
  await expect(fn('archiveProject')(f.project.projectId, true)).resolves.toBeUndefined()
  const docs = (panel as { docs: NonNullable<SpaceInjected['docs']> }).docs
  await expect(docs.requestAccess(request)).resolves.toEqual({ id: 'r' })
  await expect(docs.listAccessRequests(request)).resolves.toEqual([{ id: 'r' }])
  await expect(docs.decideAccessRequest(request)).resolves.toEqual({ id: 'r' })
  await expect(docs.withdrawAccessRequest(request)).rejects.toThrow('Access refused')
  await expect(docs.listTemplates(request)).resolves.toEqual([{ id: 'p' }])
  await expect(docs.blockAuthors(request)).resolves.toEqual([{ blockId: 'b' }])
  await expect(fn('trashTask')('task')).rejects.toThrow('Cannot trash')
  await expect(fn('trashTask')('task')).resolves.toBeUndefined()
  await expect(fn('untrashTask')('task')).rejects.toThrow('Cannot restore')
  await expect(fn('untrashTask')('task')).resolves.toBeUndefined()
  await expect(fn('purgeTask')('task')).rejects.toThrow('Cannot purge')
  await expect(fn('purgeTask')('task')).rejects.toThrow(en['workbench.unavailableFocus'])
  await expect(fn('purgeTask')('task')).resolves.toBeUndefined()
}, 90_000)

test('saves a member description only while the same Space is selected', async ({ mock, start }) => {
  const f = await fixture(mock)
  const save = vi.fn()
  mock.unary('teams/saveHuman', save)
  const client = await start()
  const { panel, screen } = await ready(client, f.space.id)
  const saveDescription = injectedFunction<SpaceInjected, 'saveMemberDescription'>(panel, 'saveMemberDescription')
  save.mockResolvedValueOnce(refusal('Not allowed'))
  await expect(saveDescription(f.reader.principalId, 'Role', 'Old')).resolves.toEqual({ status: 'failed' })
  save.mockResolvedValueOnce(refusal('Changed', 'teams/member-description-conflict'))
  await expect(saveDescription(f.reader.principalId, 'Role', 'Old')).resolves.toEqual({ status: 'conflict' })
  save.mockResolvedValueOnce(ok({}))
  await expect(saveDescription(f.reader.principalId, 'Role', 'Old')).resolves.toEqual({ status: 'saved' })
  save.mockImplementationOnce(async () => {
    await injectedActions(panel, 'selectSpace').selectSpace(f.other.id)
    return ok({})
  })
  await expect(saveDescription(f.reader.principalId, 'Role', 'Old')).resolves.toEqual({ status: 'failed' })
  expect(screen()).toMatchObject({ spaceId: f.other.id })
}, 90_000)

test('says a member description cannot be saved before a Space is selected', async ({ mock, start }) => {
  mock.load({ unary: { 'space/listSpaces': ok({ spaces: [] }) } })
  const client = await start()
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  await expect(injectedFunction<SpaceInjected, 'saveMemberDescription'>(panel, 'saveMemberDescription')('p', 'R', 'O')).resolves.toEqual({ status: 'failed' })
}, 90_000)

test('offers page links only when the public link service exists and rescopes through the Host', async ({ mock, start }) => {
  const f = await fixture(mock)
  const setAudience = vi.fn().mockResolvedValueOnce(refusal('Audience refused')).mockResolvedValue(ok({}))
  mock.unary('space/setAudience', setAudience)
  const client = await start()
  const { panel } = await ready(client, f.space.id)
  const publicLinks = injectedFunction<SpaceInjected, 'publicLinks'>(panel, 'publicLinks')
  expect(publicLinks(f.page.page.id)).toBeUndefined()
  const getPublicLink = vi.fn().mockResolvedValue(ok({ link: null }))
  const publishPageLink = vi.fn().mockResolvedValue(ok({ link: 'x' }))
  onTestFinished(client.ctx.provide('remote.spacePublicLinks', { getPublicLink, publishPageLink } as never))
  const actions = publicLinks(f.page.page.id)!
  await actions.get()
  expect(getPublicLink).toHaveBeenCalledWith({ pageId: f.page.page.id })
  await actions.publish('rev', 'Title', true)
  expect(publishPageLink).toHaveBeenCalledWith({ pageId: f.page.page.id, expectedRevisionId: 'rev', expectedTitle: 'Title', comments: true })
  await expect(actions.scope({ kind: 'space' } as never)).resolves.toMatchObject({ ok: false })
  await expect(actions.scope({ kind: 'space' } as never)).resolves.toMatchObject({ ok: true })
  expect(getPublicLink).toHaveBeenCalledTimes(2)
}, 90_000)

test('opens Sessions and pages through authorized references and cancels superseded navigation', async ({ mock, start }) => {
  const f = await fixture(mock)
  const sessionId = SessionId('source-conversation')
  const resolve = vi.fn(async (request: SpaceResolveContentReferenceRequest) => {
    if (request.reference.type === 'session') {
      return ok<SpaceResolvedContentReference>({ kind: 'session', reference: request.reference, title: 'Conversation',
        url: contentReferenceLink(request.reference), spaceId: f.space.id,
        body: { kind: 'text', text: 'x', mediaType: 'text/plain' }, selectedText: null })
    }
    return ok(await f.host.ctx.spaceController.resolveContentReference(request))
  })
  mock.unary('space/resolveContentReference', resolve)
  const client = await start()
  const { panel } = await ready(client, f.space.id)
  const { ctx } = client
  const openSession = vi.spyOn(ctx.uiWorkspace, 'openSession').mockImplementation(() => {})
  const openMessage = vi.spyOn(ctx.chatNavigation, 'openMessage').mockImplementation(() => {})
  const open = injectedFunction<SpaceInjected, 'openSession'>(panel, 'openSession')
  const source: NavigationDestination = { id: 'sidebar', label: 'Sidebar', restore: () => {} }
  open(sessionId, undefined, source)
  expect(openSession).toHaveBeenLastCalledWith(sessionId, { source })
  await ctx.uiSpaceOpenSession(sessionId)
  await ctx.uiSpaceOpenSession(sessionId, SessionSeq(4))
  expect(openMessage).toHaveBeenCalledWith(sessionId, SessionSeq(4))
  const pageResolve = resolve.getMockImplementation()!
  resolve.mockImplementationOnce(async (request) => {
    const resolved = await pageResolve(request)
    return resolved.ok ? ok({ ...resolved.value, kind: 'page' }) as never : resolved
  })
  await expect(ctx.uiSpaceOpenSession(sessionId)).rejects.toThrow(en['reference.openFailed'])

  const gate = Promise.withResolvers<undefined>()
  resolve.mockImplementation(async (request) => { await gate.promise; return pageResolve(request) })
  const first = new AbortController()
  const second = new AbortController()
  const link = contentReferenceLink({ type: 'page', spaceId: f.space.id, pageId: f.page.page.id })
  const a = ctx.uiSpaceOpenReference(link, first.signal)
  const b = ctx.uiSpaceOpenPage(f.space.id, f.page.page.id, second.signal)
  const settled = Promise.allSettled([a, b])
  first.abort(new Error('first'))
  second.abort(new Error('second'))
  gate.resolve(undefined)
  expect((await settled).map(item => item.status)).toEqual(['rejected', 'rejected'])
  const third = new AbortController()
  const c = ctx.uiSpaceOpenReference(link, third.signal)
  third.abort(new Error('third'))
  await expect(c).rejects.toThrow('third')
}, 90_000)

test('reads live run metrics through the Teams resource', async ({ mock, start }) => {
  const f = await fixture(mock)
  const metrics = vi.fn().mockResolvedValue(ok(null))
  mock.unary('space/taskRunMetrics', metrics)
  const client = await start()
  await ready(client, f.space.id)
  const source = client.ctx.resources.source(teamAddress(f.space.id, 'owner', 'task-run-metrics', { taskId: 't', runId: 'r' }))
  onTestFinished(source.subscribe(() => {}))
  await expect.poll(() => metrics.mock.calls.length, { timeout: 5000 }).toBeGreaterThan(0)
}, 90_000)

test('hides creation entry points from members who cannot create and reports an unavailable parent', async ({ mock, start }) => {
  const f = await fixture(mock)
  const createPage = vi.fn().mockResolvedValue(refusal('Create refused'))
  mock.unary('space/createPage', createPage)
  const client = await start()
  const { panel, screen } = await ready(client, f.space.id)
  const { ctx } = client
  const providers: (() => readonly { readonly id: string; onSelect(): Promise<void> }[])[] = []
  ctx.provide('commandPalette', { registerProvider: (provider: (typeof providers)[number]) => { providers.push(provider); return () => {} } })
  await expect.poll(() => providers.length, { timeout: 5000 }).toBe(1)
  const item = providers[0]!().find(entry => entry.id === 'create:space-page')!
  const before = screen()
  await item.onSelect()
  expect(screen()).toMatchObject({ pageId: (before as { pageId: unknown }).pageId })
  const actions = injectedActions(panel, 'login', 'createLinkedPage')
  await actions.login('Ada', 'fixture-ada')
  await expect.poll(screen, { timeout: 5000 }).toMatchObject({ actorId: f.reader.principalId, status: 'ready' })
  expect(providers[0]!()).toEqual([])
  await ctx.uiSpaceNewTask()
  expect(await ctx.uiSpaceNewProject()).toBe(false)
  await actions.login('Mia', 'fixture-mia')
  await expect.poll(screen, { timeout: 5000 }).toMatchObject({ actorId: f.member.principalId, status: 'ready' })
  expect(await ctx.uiSpaceNewProject()).toBe(false)
  await expect(actions.createLinkedPage('ghost-parent', 'Child', 'request')).resolves.toBeNull()
  expect(screen()).toMatchObject({ error: en['page.parentUnavailable'] })
}, 90_000)

test('blocks project creation while a verified member connection is bound', async ({ mock, start }) => {
  const f = await fixture(mock)
  const client = await start()
  const { panel, screen } = await ready(client, f.space.id)
  const lease = new AbortController()
  onTestFinished(client.ctx.provide('spaceMemberPeerBinding', {
    bind: async (_token: string, signal: AbortSignal) => ({ signal: AbortSignal.any([signal, lease.signal]),
      search: async () => new Set<string>() }),
  }))
  await injectedActions(panel, 'login').login('Olive', 'fixture-olive')
  await expect.poll(screen, { timeout: 5000 }).toMatchObject({ actorId: f.owner.principalId, status: 'ready' })
  await expect.poll(async () => client.ctx.uiSpaceNewProject(), { timeout: 5000 }).toBe(false)
}, 90_000)

test('follows a project rename announced by the Host and registers the activity timeline slot', async ({ mock, start }) => {
  const f = await fixture(mock)
  const client = await start()
  await ready(client, f.space.id)
  mock.streams.push('$events', { type: 'emit', event: 'space/changed',
    args: [{ spaceId: f.space.id, reason: 'page-created', rename: { mountId: 'mount', from: 'a', to: 'b' } }] })
  await client.flush()
  const removeHost = client.ctx.slots.register({
    name: 'space.database.view', children: { 'space.activity.timeline': { kind: 'single', scope: 'root' } }, inject: () => ({}),
  }, ({ renderSlot }) => renderSlot('space.activity.timeline', {} as SpaceActivityTimelineOwnerProps))
  onTestFinished(removeHost)
  expect(client.ctx.slots.entries('space.activity.timeline').length).toBeGreaterThan(0)
}, 90_000)

test('rejects an opened page that never appears and stale picker navigation', async ({ mock, start }) => {
  const f = await fixture(mock)
  const resolve = vi.fn((request: SpaceResolveContentReferenceRequest) => {
    const page = request.reference.type === 'page' ? { ...request.reference, pageId: f.page.page.id } : request.reference
    return f.host.ctx.spaceController.resolveContentReference({ ...request, reference: page }).then(ok)
  })
  mock.unary('space/resolveContentReference', resolve)
  const client = await start()
  await ready(client, f.space.id)
  await expect(client.ctx.uiSpaceOpenPage(f.space.id, 'ghost')).rejects.toThrow(en['reference.openFailed'])
  const gate = Promise.withResolvers<undefined>()
  const pass = resolve.getMockImplementation()!
  resolve.mockImplementation(async (request) => { await gate.promise; return pass(request) })
  const older = new AbortController()
  const first = client.ctx.uiSpaceOpenPage(f.space.id, f.page.page.id, older.signal)
  const link = contentReferenceLink({ type: 'page', spaceId: f.space.id, pageId: f.page.page.id })
  const newer = new AbortController()
  const second = client.ctx.uiSpaceOpenReference(link, newer.signal)
  const settled = Promise.allSettled([first, second])
  older.abort(new Error('older'))
  newer.abort(new Error('newer'))
  gate.resolve(undefined)
  expect((await settled).map(item => item.status)).toEqual(['rejected', 'rejected'])
}, 90_000)

test('marks the page another panel shows without switching the main panel', async ({ mock, start }) => {
  const f = await fixture(mock)
  const client = await start()
  const { screen } = await ready(client, f.space.id)
  const select = vi.spyOn(client.ctx.layout, 'selectPanel')
  client.ctx.uiSpaceShowPage(f.page.page.id)
  await vi.waitFor(() => { expect(screen()).toMatchObject({ pageId: f.page.page.id, surface: 'page' }) })
  expect(select).not.toHaveBeenCalled()
}, 90_000)

test('hands a page to the Docs panel when it opens the page and keeps it in the Space panel otherwise', async ({ mock, start }) => {
  const f = await fixture(mock)
  const client = await start()
  const { panel, screen } = await ready(client, f.space.id)
  const opener = vi.fn((pageId: string) => pageId === 'doc-1')
  client.ctx.provide('uiSpaceDocsOpener', opener)
  const select = vi.spyOn(client.ctx.layout, 'selectPanel')
  const open = injectedFunction<SpaceInjected, 'openPage'>(panel, 'openPage')
  open('doc-1')
  expect(opener).toHaveBeenLastCalledWith('doc-1')
  expect(select).not.toHaveBeenCalled()
  open(f.page.page.id)
  expect(opener).toHaveBeenLastCalledWith(f.page.page.id)
  expect(select).toHaveBeenCalledWith('spaces')
  expect(screen()).toMatchObject({ spaceId: f.space.id })
}, 90_000)

test('navigates setup project, selects Files panel on mount reference, runs before-send on work panel, and reads project links', async ({ mock, start }) => {
  const f = await fixture(mock)
  const selectContext = vi.fn(() => ok({ selected: false }))
  const resolvedMount: SpaceResolvedContentReference = {
    kind: 'project',
    reference: { type: 'project', kind: 'file', spaceId: f.space.id, mountId: 'm1', path: 'readme.md' },
    title: 'readme.md',
  } as never
  mock.load({ unary: {
    'space/selectConversationContext': selectContext,
    'space/resolveContentReference': () => ok(resolvedMount),
    'space/readProject': () => ok({ content: '', encoding: 'utf8', size: 0, mtimeMs: 0, binary: false, truncated: false }),
  } })
  const client = await start()
  const { panel } = await ready(client, f.space.id)
  const disposeWorkSlot = client.ctx.slots.register({ name: 'main', key: 'work-projects' as never }, () => null)
  const disposeFilesSlot = client.ctx.slots.register({ name: 'main', key: FILES_PANEL_ID }, () => null)
  onTestFinished(() => { disposeWorkSlot(); disposeFilesSlot() })
  const select = vi.spyOn(client.ctx.layout, 'selectPanel')
  client.ctx.uiSpaceNavigateSetup('project')
  expect(select).toHaveBeenCalledWith('work-projects')

  client.ctx.layout.selectPanel('work-projects' as never)
  await (client.ctx.waterfall as (event: string, id: SessionId) => Promise<void>)('conversation/before-send', 'sess-1' as SessionId)

  const openRef = client.ctx.uiSpaceOpenReference
  const link = contentReferenceLink({ type: 'project', kind: 'file', spaceId: f.space.id, mountId: 'm1', path: 'readme.md' })
  await openRef(link)
  expect(select).toHaveBeenCalledWith(FILES_PANEL_ID)

  const loadLinks = injectedFunction<SpaceInjected, 'loadProjectLinks'>(panel, 'loadProjectLinks')
  await expect(loadLinks(new AbortController().signal)).resolves.toBeDefined()
}, 90_000)

test('routes mounts and settings-folders to Space settings without looping to Files, and mounts via directoryBrowserPicker', async ({ mock, start }) => {
  const f = await fixture(mock)
  const createdWorkspaces: string[] = []
  mock.load({ unary: {
    'workspace/list': () => ok({ workspaces: [] }),
    'workspace/create': (req: { path: string }) => {
      createdWorkspaces.push(req.path)
      return ok({ workspace: { workspaceId: 'ws-picked', title: 'Picked Repo', path: req.path } })
    },
    'space/attachMount': () => ok({ mount: { id: 'm-picked', directoryWorkspaceId: 'ws-picked', label: 'Picked Repo', status: 'active' } }),
  } })
  const client = await start()
  const { screen } = await ready(client, f.space.id)
  const disposeFilesSlot = client.ctx.slots.register({ name: 'main', key: FILES_PANEL_ID }, () => null)
  onTestFinished(() => { disposeFilesSlot() })

  const select = vi.spyOn(client.ctx.layout, 'selectPanel')
  client.ctx.uiSpaceNavigateSetup('mounts')
  expect(select).toHaveBeenCalledWith('spaces')
  expect(select).not.toHaveBeenCalledWith(FILES_PANEL_ID)
  expect(screen()).toMatchObject({ surface: 'settings-folders' })

  select.mockClear()
  const browsePick = vi.fn(async () => '/work/picked-repo')
  const removeBrowserPicker = client.ctx.provide('directoryBrowserPicker' as never, { pick: browsePick } as never)
  const mounted = await client.ctx.uiSpaceMountDirectory()
  expect(browsePick).toHaveBeenCalledOnce()
  expect(createdWorkspaces).toEqual(['/work/picked-repo'])
  expect(mounted).toEqual({ id: 'ws-picked', title: 'Picked Repo', path: '/work/picked-repo' })

  // Cancelling is no failure; a folder that cannot be linked says why.
  browsePick.mockResolvedValueOnce(null as never)
  await expect(client.ctx.uiSpaceMountDirectory()).resolves.toBeNull()
  const nativePick = vi.fn(async () => '/work/native')
  vi.stubGlobal('__ORSUS_DIRECTORY_PICKER__', { pick: nativePick })
  try {
    // The in-app browser can reach remote locations, so it takes precedence over the desktop's native picker.
    await expect(client.ctx.uiSpaceMountDirectory()).resolves.toMatchObject({ path: '/work/picked-repo' })
    expect(browsePick).toHaveBeenCalledTimes(3)
    expect(nativePick).not.toHaveBeenCalled()
    removeBrowserPicker()
    await expect(client.ctx.uiSpaceMountDirectory()).resolves.toMatchObject({ path: '/work/native' })
    expect(nativePick).toHaveBeenCalledOnce()
    expect(browsePick).toHaveBeenCalledTimes(3)
  } finally {
    vi.unstubAllGlobals()
  }
  client.ctx.provide('directoryBrowserPicker' as never, { pick: browsePick } as never)
  mock.load({ unary: { 'space/attachMount': () => refusal('Linked to another Space') } })
  await expect(client.ctx.uiSpaceMountDirectory()).rejects.toThrow('Linked to another Space')
  mock.load({ unary: { 'workspace/create': () => ({ ok: false, error: new RemoteError('workspace/invalid-path', 'ENOENT', { path: '/missing' }) }) } })
  await expect(client.ctx.uiSpaceMountDirectory()).rejects.toThrow(en['mount.invalidPath'])
}, 90_000)

test('opens a page in Docs where Docs is installed, and reports and requests Session access through the Host', async ({ mock, start }) => {
  const f = await fixture(mock)
  const state = vi.fn().mockResolvedValueOnce(ok({ level: 'read' })).mockResolvedValue(refusal('No access record'))
  const requested = vi.fn().mockResolvedValueOnce(ok({ request: {} })).mockResolvedValue(refusal('Refused'))
  mock.load({ unary: { 'space/accessState': state, 'space/requestPageAccess': requested } })
  const client = await start()
  const { panel } = await ready(client, f.space.id)
  const openDocument = injectedFunction<SpaceInjected, 'openDocument'>(panel, 'openDocument')
  expect(openDocument('a page')).toBe(false)
  // Docs opens the page itself, also when the address already names it.
  const opened = vi.fn(() => true)
  client.ctx.provide('uiSpaceDocsOpener', opened)
  expect([openDocument('a page'), openDocument('a page')]).toEqual([true, true])
  expect(opened.mock.calls).toEqual([['a page'], ['a page']])

  await expect.poll(() => client.ctx.slots.entries('conversation.session.notice').map(entry => entry.options.id), { timeout: 5000 })
    .toContain('session-view-only')
  const notice = client.ctx.slots.entries('conversation.session.notice').find(entry => entry.options.id === 'session-view-only')!
  expect(client.ctx.slots.entries('conversation.session.viewerActions').map(entry => entry.options.id)).toContain('session-request-edit')
  const access = notice.inject!() as object as SpaceSessionAccessInjected
  const who = { spaceId: f.space.id, sessionId: 's1', actorId: 'owner' } as never
  await expect(access.accessState(who)).resolves.toEqual({ level: 'read' })
  await expect(access.accessState(who)).resolves.toBeUndefined()
  await expect(access.requestAccess(who)).resolves.toBe(true)
  await expect(access.requestAccess(who)).resolves.toBe(false)

  const before = access.hooks.accessChanges.getSnapshot()
  mock.streams.push('$events', { type: 'emit', event: 'space/changed', args: [{ spaceId: f.space.id, reason: 'access-changed' }] })
  await expect.poll(() => access.hooks.accessChanges.getSnapshot()).toBe(before + 1)

  const refusedSignIn = injectedActions(panel, 'login')
  await refusedSignIn.login('Olive', 'not the password')
  const screen = getHookSnapshot((panel as { hooks: unknown }).hooks, 'space')
  expect(screen()).toMatchObject({ error: en['space.joinFailed'] })
}, 90_000)
