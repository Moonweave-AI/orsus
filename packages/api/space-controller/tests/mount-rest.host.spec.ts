/**
 * Host SpaceController specs for MountRecord.access read-only enforcement, linked folder directory/file drops, and
 * chosen primary mount promotion.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import DataTree from '@moonweaveai/orsus-data-tree'
import * as DataFiles from '@moonweaveai/orsus-data-files'
import { spaceAdapter } from '@moonweaveai/orsus-data-sources/src/space.ts'
import ProjectGraph from '@moonweaveai/orsus-project-graph'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import SpaceRegistry from '@moonweaveai/orsus-space'
import Storage from '@moonweaveai/orsus-storage'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import OrsusToolRegistry from '@moonweaveai/orsus-workspace-tools'
import * as OrsusAgency from '@moonweaveai/orsus-workspace-tools/agency'
import * as OrsusContent from '@moonweaveai/orsus-workspace-tools/content'
import * as OrsusSpace from '@moonweaveai/orsus-workspace-tools/space'
import * as OrsusWork from '@moonweaveai/orsus-workspace-tools/work'
import SpaceController from '../src/index.ts'

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

async function boot(existingRoot?: string) {
  const root = existingRoot ?? await mkdtemp(join(tmpdir(), 'orsus-mount-rest-'))
  const ctx = new Context()
  if (!existingRoot) resources.push({ ctx, root })
  else resources.push({ ctx, root: await mkdtemp(join(tmpdir(), 'orsus-mount-rest-cleanup-')) })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  ctx.effect(() => ctx.dataTree.register(spaceAdapter(ctx)))
  await ctx.plugin(DataFiles)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(OrsusToolRegistry)
  for (const provider of [OrsusSpace, OrsusContent, OrsusWork, OrsusAgency]) await ctx.plugin(provider)
  await ctx.plugin(SpaceController, { trashSweepIntervalMs: 0 })
  return { root, ctx, space: ctx.spaceRegistry, controller: ctx.spaceController }
}

describe('& 8: MountRecord.access persistence, read-only enforcement, and linked folder drops', () => {
  it('persists access on MountRecord, allows reads with writable=false, and refuses all project writes when read-only', async () => {
    const { root, ctx, space, controller } = await boot()
    const dir = join(root, 'linked-docs')
    await mkdir(dir)
    await writeFile(join(dir, 'guide.md'), '# Guide\n')
    const ws = await ctx.workspaceRegistry.create(dir, 'Linked Docs')
    const created = await controller.createSpace({ title: 'Docs Space', mountWorkspaceId: ws.id })
    const spaceId = created.space.id
    const mount = space.snapshot(spaceId).mounts[0]!
    expect(mount.access).toBeUndefined()

    // Absent access preserves writable behaviour (including createProjectDirectory + uploadProjectFile for folder drops)
    const beforeRead = await controller.readProject({ spaceId, mountId: mount.id, relativePath: 'guide.md', actorId: 'owner' })
    expect(beforeRead.writable).toBe(true)
    await controller.createProjectDirectory({ spaceId, mountId: mount.id, relativePath: 'dropped/sub', actorId: 'owner' })
    await controller.uploadProjectFile({
      spaceId,
      mountId: mount.id,
      relativePath: 'dropped/sub/hello.txt',
      data: Buffer.from('dropped content').toString('base64'),
      actorId: 'owner',
    })
    expect(await readFile(join(dir, 'dropped', 'sub', 'hello.txt'), 'utf8')).toBe('dropped content')

    // Switch mount to read-only on the Host
    const updated = await controller.setMountAccess({ spaceId, mountId: mount.id, actorId: 'owner', access: 'read' })
    expect(updated).toEqual({ mount: { id: mount.id, access: 'read' } })
    expect(space.snapshot(spaceId).mounts[0]?.access).toBe('read')

    // Browsing and reading still succeed on every device, with writable: false
    const browsed = await controller.browseProject({ spaceId, mountId: mount.id, relativePath: '', actorId: 'owner' })
    expect(browsed.entries.map(e => e.name)).toContain('guide.md')
    const roRead = await controller.readProject({ spaceId, mountId: mount.id, relativePath: 'guide.md', actorId: 'owner' })
    expect(roRead.writable).toBe(false)

    // Every write endpoint refuses with space-project/forbidden
    await expect(controller.saveProject({
      spaceId,
      mountId: mount.id,
      relativePath: 'guide.md',
      expectedDigest: roRead.digest,
      text: '# Tampered\n',
      actorId: 'owner',
    })).rejects.toMatchObject({ code: 'space-project/forbidden' })
    await expect(controller.createProjectFile({
      spaceId,
      mountId: mount.id,
      relativePath: 'new.md',
      text: 'no',
      actorId: 'owner',
    })).rejects.toMatchObject({ code: 'space-project/forbidden' })
    await expect(controller.createProjectDirectory({
      spaceId,
      mountId: mount.id,
      relativePath: 'blocked-dir',
      actorId: 'owner',
    })).rejects.toMatchObject({ code: 'space-project/forbidden' })
    await expect(controller.uploadProjectFile({
      spaceId,
      mountId: mount.id,
      relativePath: 'blocked.bin',
      data: Buffer.from('no').toString('base64'),
      actorId: 'owner',
    })).rejects.toMatchObject({ code: 'space-project/forbidden' })
    await expect(controller.renameProjectPath({
      spaceId,
      mountId: mount.id,
      relativePath: 'guide.md',
      to: 'moved.md',
      actorId: 'owner',
    })).rejects.toMatchObject({ code: 'space-project/forbidden' })
    await expect(controller.deleteProjectPath({
      spaceId,
      mountId: mount.id,
      relativePath: 'guide.md',
      actorId: 'owner',
    })).rejects.toMatchObject({ code: 'space-project/forbidden' })

    expect(await readFile(join(dir, 'guide.md'), 'utf8')).toBe('# Guide\n')
  })
})

describe('Main folder role goes to the folder chosen by the person, not the first one left', () => {
  it('promotes the chosen mount on detachMount(nextPrimaryMountId) and setPrimaryMount instead of the first remaining mount', async () => {
    const { root, ctx, space, controller } = await boot()
    const dirA = join(root, 'a'), dirB = join(root, 'b'), dirC = join(root, 'c')
    await mkdir(dirA); await mkdir(dirB); await mkdir(dirC)
    const wsA = await ctx.workspaceRegistry.create(dirA, 'Folder A')
    const wsB = await ctx.workspaceRegistry.create(dirB, 'Folder B')
    const wsC = await ctx.workspaceRegistry.create(dirC, 'Folder C')

    const created = await controller.createSpace({ title: 'Multi Mount', mountWorkspaceId: wsA.id })
    const spaceId = created.space.id
    const mB = (await controller.attachMount({ spaceId, directoryWorkspaceId: wsB.id, label: 'Folder B' })).mount
    const mC = (await controller.attachMount({ spaceId, directoryWorkspaceId: wsC.id, label: 'Folder C' })).mount
    const mA = space.snapshot(spaceId).mounts.find(m => m.directoryWorkspaceId === wsA.id)!
    expect(space.getSpace(spaceId)?.mountWorkspaceId).toBe(wsA.id)

    // Detaching main Folder A while choosing Folder C assigns primary to Folder C, NOT Folder B (the first one left)
    await controller.detachMount({ mountId: mA.id, nextPrimaryMountId: mC.id })
    expect(space.getSpace(spaceId)?.mountWorkspaceId).toBe(wsC.id)

    // Detaching Folder C with nextPrimaryMountId: null leaves mountWorkspaceId null instead of silently promoting Folder B
    await controller.detachMount({ mountId: mC.id, nextPrimaryMountId: null })
    expect(space.getSpace(spaceId)?.mountWorkspaceId).toBeNull()

    // Explicit setPrimaryMount promotes the user's chosen folder
    await controller.setPrimaryMount({ spaceId, mountId: mB.id, actorId: 'owner' })
    expect(space.getSpace(spaceId)?.mountWorkspaceId).toBe(wsB.id)
  })
})
