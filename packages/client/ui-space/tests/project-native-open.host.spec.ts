/** Native project opening uses real project authorization and the production Session path verifier. */
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import WorkspaceRegistry from '@moonweaveai/cantilune-workspace'
import SessionStore from '@moonweaveai/cantilune-session'
import AgentRegistry from '@moonweaveai/cantilune-agent'
import FsLocal from '@moonweaveai/cantilune-fs-local'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import { createSessionTestController } from '../../../api/session-controller/tests/test-remote.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { projectScope, projectTabKey } from '../src/client/project.ts'
import { api } from './space-api.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function fixture(available = true, large = false) {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-native-project-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'project')
  await mkdir(directory)
  const host = await api()
  cleanups.push(() => host.dispose())
  await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await host.ctx.plugin(WorkspaceRegistry)
  await host.ctx.plugin(SessionStore)
  await host.ctx.plugin(AgentRegistry)
  await host.ctx.plugin(FsLocal)
  const opened = vi.fn(async (_path: string, _signal: AbortSignal) => {})
  const revealed = vi.fn(async (_path: string, _signal: AbortSignal) => {})
  const desktop = createSessionTestController(host.ctx, { cwd: root,
    defaultModelSelection: () => ({ provider: 'unused', model: 'unused' }), canOpenPath: () => available,
    openPath: opened, revealPath: revealed })
  const name = large ? 'large.custom' : 'opaque.custom'
  await writeFile(join(directory, name), large ? Buffer.alloc(1_600_000, 0xaa) : Buffer.from([0, 0xff, 0x80, 1]))
  const workspace = await host.ctx.workspaceRegistry.create(directory, 'Native files')
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Project native opening')
  const spaceId = store.getSnapshot().spaceId
  if (spaceId === null) throw new Error('Missing isolated space')
  const attached = await host.api.attachMount({ spaceId, directoryWorkspaceId: workspace.id, label: 'Native files' })
  if (!attached.ok) throw new Error(attached.error.message)
  const mountId = attached.value.mount.id
  const key = projectTabKey(mountId, name)
  await store.projects.openProjectFile(mountId, name)
  const tab = () => store.getSnapshot().projectWorkspaces?.[projectScope(spaceId, 'owner')]?.tabs[key]
  const digest = tab()?.digest
  if (!digest) throw new Error('Missing source digest')
  return { root, directory, host, store, desktop, opened, revealed, spaceId, mountId, key, name, tab,
    request: { spaceId, actorId: 'owner', mountId, relativePath: name, expectedDigest: digest, action: 'open' as const } }
}

it.each([false, true])('does not launch while reading, then opens the exact authorized source (large=%s)', async (large) => {
  const f = await fixture(true, large)
  const handoff = vi.spyOn(f.desktop, 'openAuthorizedWorkspacePath')
  const original = f.tab()?.body
  expect(f.tab()?.desktopAvailable).toBe(true)
  expect(f.opened).not.toHaveBeenCalled()
  expect(f.revealed).not.toHaveBeenCalled()
  const signal = new AbortController().signal
  const path = await realpath(join(f.directory, f.name))
  await f.store.projects.openProjectPath(f.key, 'open', signal)
  expect(handoff.mock.calls.at(-1)?.[0]).toEqual({ path })
  expect(f.opened).toHaveBeenCalledWith(path, signal)
  expect(f.revealed).not.toHaveBeenCalled()
  expect(f.store.getSnapshot().projectFileNotice?.kind).toBe('opened')
  await f.store.projects.openProjectPath(f.key, 'reveal', signal)
  expect(handoff.mock.calls.at(-1)?.[0]).toEqual({ path, action: 'reveal' })
  expect(f.revealed).toHaveBeenCalledWith(path, signal)
  expect(f.opened).toHaveBeenCalledTimes(1)
  expect(f.store.getSnapshot().projectFileNotice?.kind).toBe('revealed')
  expect(f.tab()?.body).toBe(original)
  expect(f.host.ctx.agents.list()).toEqual([])
  const value = await f.host.api.readProject(f.request)
  expect(JSON.stringify(value)).not.toContain(f.directory)
})

it('keeps preview bytes and downloads after a missing system association or unavailable desktop', async () => {
  const f = await fixture()
  const original = f.tab()?.body
  f.opened.mockRejectedValueOnce(new Error('No associated application'))
  await f.store.projects.openProjectPath(f.key, 'open', new AbortController().signal)
  expect(f.store.getSnapshot().projectFileNotice?.kind).toBe('failed')
  expect(f.tab()?.body).toBe(original)
  const frames = []
  for await (const frame of f.store.projects.downloadProjectFile(f.key, new AbortController().signal)) frames.push(frame)
  expect(frames.at(-1)?.kind).toBe('complete')
  const headless = await fixture(false)
  expect(headless.tab()?.desktopAvailable).toBe(false)
  await headless.store.projects.openProjectPath(headless.key, 'open', new AbortController().signal)
  expect(headless.store.getSnapshot().projectFileNotice?.kind).toBe('unavailable')
  expect(headless.opened).not.toHaveBeenCalled()
  const result = await headless.host.api.openProjectPath(headless.request, new AbortController().signal)
  if (result.ok) throw new Error('Headless file opening unexpectedly succeeded')
  expect(result.error.code).toBe('space-project/desktop-unavailable')
})

it('rejects an outside path and a changed source while retaining the original view', async () => {
  const f = await fixture()
  const original = f.tab()?.body
  await writeFile(join(f.root, 'outside.bin'), Buffer.from([0, 255]))
  const outside = await f.host.api.openProjectPath({ ...f.request, relativePath: '../outside.bin' }, new AbortController().signal)
  if (outside.ok) throw new Error('Outside project opening unexpectedly succeeded')
  expect(outside.error.code).toBe('space-project/invalid-path')
  await writeFile(join(f.directory, f.name), Buffer.from([0, 255, 1, 2]))
  await f.store.projects.openProjectPath(f.key, 'open', new AbortController().signal)
  expect(f.store.getSnapshot().projectFileNotice?.kind).toBe('changed')
  expect(f.tab()?.body).toBe(original)
  expect(f.opened).not.toHaveBeenCalled()
})

it.each(['mount', 'role', 'file', 'cancel'] as const)('rejects %s changes while native path verification is paused', async (change) => {
  const f = await fixture()
  if (change === 'role') {
    await f.store.invite('Native file administrator', 'isolated-test-password', 'admin')
    await f.store.login('Native file administrator', 'isolated-test-password')
    await f.store.projects.openProjectFile(f.mountId, f.name)
  }
  const tab = () => f.store.getSnapshot().projectWorkspaces?.[projectScope(f.spaceId, f.store.getSnapshot().actorId)]?.tabs[f.key]
  const original = tab()?.body
  const entered = Promise.withResolvers<undefined>()
  const released = Promise.withResolvers<undefined>()
  const resolve = f.host.ctx.fs.resolve.bind(f.host.ctx.fs)
  const pause = vi.spyOn(f.host.ctx.fs, 'resolve').mockImplementation(async (...args) => {
    entered.resolve(undefined)
    await released.promise
    return resolve(...args)
  })
  const abort = new AbortController()
  const pending = f.store.projects.openProjectPath(f.key, 'open', abort.signal)
  try {
    await entered.promise
    if (change === 'mount') await f.host.api.detachMount({ mountId: f.mountId })
    else if (change === 'role') {
      const principalId = f.store.getSnapshot().actorId
      if (principalId === null) throw new Error('Missing isolated administrator')
      await f.host.api.setRole({ spaceId: f.spaceId, actorId: 'owner', principalId, role: 'member' })
    } else if (change === 'file') await writeFile(join(f.directory, f.name), Buffer.from([0, 0xff, 0xaa]))
    else abort.abort()
    released.resolve(undefined)
    await pending
    expect(f.opened).not.toHaveBeenCalled()
    expect(tab()?.body).toBe(original)
    if (change === 'mount' || change === 'role') expect(f.store.getSnapshot().projectFileNotice?.kind).toBe('denied')
    else if (change === 'file') expect(f.store.getSnapshot().projectFileNotice?.kind).toBe('changed')
  } finally { released.resolve(undefined); await pending; pause.mockRestore() }
})
