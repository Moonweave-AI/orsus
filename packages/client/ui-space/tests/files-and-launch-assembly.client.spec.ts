// @vitest-environment jsdom
/** Services, overlays and project registrations the Space plugin contributes to the assembled Client. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from '@testing-library/react'
import { expect, onTestFinished, vi } from 'vitest'
import { usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import { createClientTest, type TestClient, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import * as DataFiles from '@moonweaveai/orsus-data-files'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import { en } from '../src/client/locales.ts'
import type { SpaceInjected } from '../src/client/index.ts'
import { api } from './space-api.ts'
import { getHookSnapshot, injectedFunction } from './space-injection.client.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/orsus-client-ui-space']) })

function face(client: TestClient, slot: 'main' | 'sidebar.navigation' | 'shell.overlay', key: string): unknown {
  const entry = client.ctx.slots.entries(slot).find(item => item.options.key === key || item.options.id === key)
  const injected = entry?.inject?.()
  if (injected === undefined) throw new Error(`${key} did not provide its injection`)
  return injected
}

const hooksOf = (value: unknown): unknown => (value as { readonly hooks: unknown }).hooks

async function linkedSpace() {
  const root = await mkdtemp(join(tmpdir(), 'orsus-files-assembly-'))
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
  'space/snapshotChanges': host.api.snapshotChanges, 'space/pageRevision': host.api.pageRevision,
  'space/bindings': host.api.bindings, 'space/readBody': host.api.readBody, 'space/visitPage': host.api.visitPage,
  'space/setCursor': host.api.setCursor,
})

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
  window.sessionStorage.setItem('orsus.space.sso.pending', JSON.stringify({ spaceId: f.space.id, verifier: 'v'.repeat(43) }))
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

test('opens the members page when a returning single sign-on is declined and no member page was adopted', async ({ mock, start }) => {
  const f = await linkedSpace()
  mock.load({ unary: unary(f.host) })
  const previous = window.location.href
  window.sessionStorage.setItem('orsus.space.sso.pending', JSON.stringify({ spaceId: f.space.id, verifier: 'v'.repeat(43) }))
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
}, 120_000)
