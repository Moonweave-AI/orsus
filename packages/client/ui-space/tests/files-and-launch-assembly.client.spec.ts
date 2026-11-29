// @vitest-environment jsdom
/** Services, overlays and project registrations the Space plugin contributes to the assembled Client. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from '@testing-library/react'
import type { ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type { Crumb, IBreadcrumbs } from '@moonweaveai/dsh-client-ui-layout/client'
import { expect, onTestFinished, vi } from 'vitest'
import { usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, type TestClient, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import type {} from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-workspace/client'
import * as DataFiles from '@moonweaveai/dsh-data-files'
import * as Persistence from '@moonweaveai/dsh-session-persistence-jsonl'
import WorkspaceRegistry from '@moonweaveai/dsh-workspace'
import { en } from '../src/client/locales.ts'
import type { SpaceInjected } from '../src/client/index.ts'
import type { SpaceFilesPageProps } from '../src/client/SpaceFilesPage.tsx'
import type { SpaceFilesSidebarProps } from '../src/client/SpaceFilesSidebar.tsx'
import type { SpaceSignInInjected } from '../src/client/SpaceSignInOverlay.tsx'
import { api } from './space-api.ts'
import { getHookSnapshot, injectedFunction } from './space-injection.client.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/dsh-client-ui-space']) })

function face(client: TestClient, slot: 'main' | 'sidebar.navigation' | 'shell.overlay', key: string): unknown {
  const entry = client.ctx.slots.entries(slot).find(item => item.options.key === key || item.options.id === key)
  const injected = entry?.inject?.()
  if (injected === undefined) throw new Error(`${key} did not provide its injection`)
  return injected
}

/** Read the path the breadcrumb registry currently shows; the registry exposes it beside the `IBreadcrumbs` contract. */
function currentCrumbs(breadcrumbs: IBreadcrumbs): readonly Crumb[] {
  const hasCurrent = (value: IBreadcrumbs): value is IBreadcrumbs & { readonly current: ObservableSnapshot<readonly Crumb[]> } => 'current' in value
  if (!hasCurrent(breadcrumbs)) throw new Error('The breadcrumb registry exposes no current path')
  return breadcrumbs.current.getSnapshot()
}

const hooksOf = (value: unknown): unknown => (value as { readonly hooks: unknown }).hooks

async function linkedSpace() {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-files-assembly-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'project')
  await mkdir(directory)
  await writeFile(join(directory, 'first.txt'), 'First source')
  const host = await api()
  onTestFinished(host.dispose)
  await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await host.ctx.plugin(WorkspaceRegistry)
  await host.ctx.plugin(DataFiles, new DataFiles.Config())
  const workspace = await host.ctx.workspaceRegistry.create(directory, 'Linked source')
  const space = await host.space.createSpace('Field files')
  const attached = await host.api.attachMount({ spaceId: space.id, directoryWorkspaceId: workspace.id, label: 'Linked source' })
  if (!attached.ok) throw new Error(attached.error.message)
  const task = await host.space.createPage({ spaceId: space.id, title: 'Survey the site', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Survey' })
  return { host, space, workspace, mountId: attached.value.mount.id, taskId: task.page.id }
}

const unary = (host: Awaited<ReturnType<typeof linkedSpace>>['host']) => ({
  'space/listSpaces': host.api.listSpaces, 'space/watchMount': host.api.watchMount, 'space/snapshot': host.api.snapshot,
  'space/bindings': host.api.bindings, 'space/readBody': host.api.readBody, 'space/visitPage': host.api.visitPage,
  'space/setCursor': host.api.setCursor,
})

test('opens Work forms, setup destinations, task previews and linked files through the plugin services', async ({ mock, start }) => {
  const f = await linkedSpace()
  mock.load({ unary: unary(f.host) })
  const client = await start()
  const { ctx } = client
  const panel = () => ctx.layout.panelInfo.getSnapshot().activePanelId
  const main = face(client, 'main', 'spaces')
  const screen = getHookSnapshot(hooksOf(main), 'space')
  const work = (selection: object) => ({ teamWorkbenches: { [JSON.stringify([f.space.id, 'owner'])]: selection } })
  await expect.poll(screen, { timeout: 5000 }).toMatchObject({ status: 'ready', spaceId: f.space.id })

  await act(async () => { expect(await ctx.uiSpaceNewTask('  Calibrate  ')).toBe(true) })
  expect(panel()).toBe('teams')
  expect(screen()).toMatchObject(work({ taskCreationRequest: { title: 'Calibrate' } }))
  await act(async () => { expect(await ctx.uiSpaceNewProject()).toBe(true) })
  expect(screen()).toMatchObject(work({ projectCreationRequest: expect.any(Number) as number }))

  await act(async () => { ctx.uiSpaceNavigateSetup('project') })
  expect(screen()).toMatchObject(work({ mode: 'projects' }))
  await act(async () => { ctx.uiSpaceNavigateSetup('mounts') })
  expect(panel()).toBe('space-files')
  await act(async () => { ctx.uiSpaceNavigateSetup('members') })
  expect(panel()).toBe('spaces')
  expect(screen()).toMatchObject({ surface: 'members' })
  const adopted = vi.fn()
  const release = ctx.uiSpaceMembers.adoptPage(adopted)
  await act(async () => { ctx.layout.selectPanel(null) })
  await act(async () => { ctx.uiSpaceNavigateSetup('members') })
  expect(adopted).toHaveBeenCalledTimes(1)
  expect(panel()).toBeNull()
  release()

  const signIn = face(client, 'shell.overlay', 'space.member-sign-in') as SpaceSignInInjected
  const signInOpen = getHookSnapshot(hooksOf(signIn), 'signInOpen')
  ctx.uiSpaceMembers.openSignIn()
  expect(signInOpen()).toBe(true)
  signIn.close()
  expect(signInOpen()).toBe(false)

  const peekTask = injectedFunction<SpaceInjected, 'peekTask'>(main, 'peekTask')
  await act(async () => { peekTask(f.taskId) })
  await act(async () => { await ctx.sidePeek.expand() })
  expect(panel()).toBe('teams')
  expect(screen()).toMatchObject(work({ taskId: f.taskId, trash: false }))
  await act(async () => { peekTask('missing-task') })
  await expect(ctx.sidePeek.expand()).rejects.toThrow(en['work.task.unavailable'])
  await act(async () => { ctx.sidePeek.close() })

  const sidebar = face(client, 'sidebar.navigation', 'space-files') as SpaceFilesSidebarProps
  await act(async () => { ctx.layout.selectPanel(null) })
  await act(async () => { sidebar.openFiles() })
  expect(panel()).toBe('space-files')
  const filesTreeOpen = getHookSnapshot(hooksOf(sidebar), 'filesTreeOpen')
  sidebar.setFilesTreeOpen(false)
  expect(filesTreeOpen()).toBe(false)
  sidebar.setFilesTreeOpen(true)
  await act(async () => { sidebar.manageFolders() })
  expect(panel()).toBe('spaces')
  expect(screen()).toMatchObject({ contentNavigation: { destination: 'settings-folders' } })
  await act(async () => { injectedFunction<SpaceInjected, 'openFiles'>(main, 'openFiles')() })
  expect(panel()).toBe('space-files')

  const files = face(client, 'main', 'space-files') as SpaceFilesPageProps
  const startSession = vi.spyOn(ctx.uiWorkspace, 'startSession').mockImplementation(() => {})
  onTestFinished(() => { startSession.mockRestore() })
  files.openInSession('unlinked', 'first.txt')
  expect(startSession).not.toHaveBeenCalled()
  files.openInSession(f.mountId, 'first.txt')
  expect(startSession).toHaveBeenCalledExactlyOnceWith(f.workspace.id,
    { prompt: en['files.discuss'].replace('{path}', 'first.txt'), fresh: true })
  startSession.mockClear()
  files.openInSession(null, 'second.txt')
  expect(startSession).toHaveBeenCalledExactlyOnceWith(f.workspace.id,
    { prompt: en['files.discuss'].replace('{path}', 'second.txt'), fresh: true })
}, 120_000)

test('refuses new Work records before a Space is readable', async ({ mock, start }) => {
  mock.load({ unary: { 'space/listSpaces': { ok: true, value: { spaces: [] } } } })
  const client = await start()
  const { ctx } = client
  expect(await ctx.uiSpaceNewTask()).toBe(false)
  expect(await ctx.uiSpaceNewProject()).toBe(false)
  const main = face(client, 'main', 'spaces')
  injectedFunction<SpaceInjected, 'peekTask'>(main, 'peekTask')('task')
  injectedFunction<SpaceInjected, 'peekCard'>(main, 'peekCard')('page')
  expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
}, 120_000)

test('opens the adopted member page when a returning single sign-on is declined', async ({ mock, start }) => {
  const f = await linkedSpace()
  mock.load({ unary: unary(f.host) })
  const previous = window.location.href
  window.sessionStorage.setItem('dsh.space.sso.pending', JSON.stringify({ spaceId: f.space.id, verifier: 'v'.repeat(43) }))
  window.history.replaceState(null, '', '/?spaceSaml=failed')
  onTestFinished(() => { window.history.replaceState(null, '', previous); window.sessionStorage.clear() })
  const client = await start()
  const { ctx } = client
  const adopted = vi.fn()
  onTestFinished(ctx.uiSpaceMembers.adoptPage(adopted))
  const unprovide = ctx.provide('spaceMemberPeerBinding', { bind: async () => { throw new Error('not reached') } })
  onTestFinished(unprovide)
  await expect.poll(() => adopted.mock.calls.length, { timeout: 5000 }).toBe(1)
  expect(window.location.search).toBe('')
  const screen = getHookSnapshot(hooksOf(face(client, 'main', 'spaces')), 'space')
  expect(screen()).toMatchObject({ spaceId: f.space.id, error: en['space.loginSsoFailed'] })
}, 120_000)

test('returns the Work selection to its top level from the breadcrumb', async ({ mock, start }) => {
  const f = await linkedSpace()
  mock.load({ unary: unary(f.host) })
  const client = await start()
  const { ctx } = client
  const screen = getHookSnapshot(hooksOf(face(client, 'main', 'spaces')), 'space')
  await expect.poll(screen, { timeout: 5000 }).toMatchObject({ status: 'ready', spaceId: f.space.id })
  await act(async () => { await ctx.uiSpaceNewProject() })
  const crumb = currentCrumbs(ctx.breadcrumbs).find(item => item.id === 'work')
  act(() => { void crumb?.select?.() })
  expect(screen()).toMatchObject({ teamWorkbenches: { [JSON.stringify([f.space.id, 'owner'])]: { projectId: null, taskId: null, trash: false } } })
}, 120_000)

test('opens the members page when a returning single sign-on is declined and no member page was adopted', async ({ mock, start }) => {
  const f = await linkedSpace()
  mock.load({ unary: unary(f.host) })
  const previous = window.location.href
  window.sessionStorage.setItem('dsh.space.sso.pending', JSON.stringify({ spaceId: f.space.id, verifier: 'v'.repeat(43) }))
  window.history.replaceState(null, '', '/?spaceSaml=failed')
  onTestFinished(() => { window.history.replaceState(null, '', previous); window.sessionStorage.clear() })
  const client = await start()
  const { ctx } = client
  onTestFinished(ctx.provide('spaceMemberPeerBinding', { bind: async () => { throw new Error('not reached') } }))
  await expect.poll(() => ctx.layout.panelInfo.getSnapshot().activePanelId, { timeout: 5000 }).toBe('spaces')
  expect(getHookSnapshot(hooksOf(face(client, 'main', 'spaces')), 'space')()).toMatchObject({ spaceId: f.space.id })
}, 120_000)

test('offers New page in the palette and exposes the planner calendar once its plugin provides it', async ({ mock, start }) => {
  const f = await linkedSpace()
  mock.load({ unary: { ...unary(f.host), 'space/createPage': f.host.api.createPage } })
  const client = await start()
  const { ctx } = client
  const main = face(client, 'main', 'spaces')
  const screen = getHookSnapshot(hooksOf(main), 'space')
  await expect.poll(screen, { timeout: 5000 }).toMatchObject({ status: 'ready', spaceId: f.space.id })
  const providers: (() => readonly { readonly id: string; onSelect(): Promise<void> }[])[] = []
  ctx.provide('commandPalette', { registerProvider: (provider: (typeof providers)[number]) => { providers.push(provider); return () => {} } })
  await expect.poll(() => providers.length, { timeout: 5000 }).toBe(1)
  const item = providers[0]!().find(entry => entry.id === 'create:space-page')!
  const pageCount = (): number => (screen() as { snapshot: { pages: readonly unknown[] } }).snapshot.pages.length
  const before = pageCount()
  await act(async () => { await item.onSelect() })
  await expect.poll(pageCount, { timeout: 5000 }).toBe(before + 1)
  expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('spaces')
  const plannerOf = injectedFunction<SpaceInjected, 'plannerCalendar'>(main, 'plannerCalendar')
  expect(plannerOf()).toBeUndefined()
  const Planner = (): null => null
  ctx.provide('uiPlannerCalendar', Planner)
  await expect.poll(plannerOf, { timeout: 5000 }).toBe(Planner)
}, 120_000)
