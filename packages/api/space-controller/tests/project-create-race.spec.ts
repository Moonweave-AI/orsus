/** Directory swaps injected between the real filesystem calls of project-file creation. */
import { renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createProjectText, projectCreateTarget } from '../src/mount.ts'

const interference = vi.hoisted((): {
  beforeOpen?: () => void
  beforeWrite?: () => void
  afterLink?: () => void
  linkError?: Error
  closeError?: Error
} => ({}))

// Every call still reaches the real filesystem; the hooks only mutate the tree between calls.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const open: typeof actual.open = async (path, flags, mode) => {
    if (flags === 'wx') interference.beforeOpen?.()
    const handle = await actual.open(path, flags, mode)
    if (flags === 'wx') {
      interference.beforeWrite?.()
      const close = handle.close.bind(handle)
      // The descriptor is really released before the injected failure is reported.
      handle.close = async () => {
        await close()
        if (interference.closeError !== undefined) throw interference.closeError
      }
    }
    return handle
  }
  const link: typeof actual.link = async (from, to) => {
    if (interference.linkError !== undefined) throw interference.linkError
    await actual.link(from, to)
    interference.afterLink?.()
  }
  return { ...actual, open, link }
})

const directories: string[] = []

afterEach(async () => {
  delete interference.beforeOpen
  delete interference.beforeWrite
  delete interference.afterLink
  delete interference.linkError
  delete interference.closeError
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function project() {
  const base = await mkdtemp(join(tmpdir(), 'cantilune-create-race-'))
  directories.push(base)
  const root = join(base, 'root'), outside = join(base, 'outside')
  await mkdir(join(root, 'area'), { recursive: true })
  await mkdir(outside)
  const swap = () => {
    renameSync(join(root, 'area'), join(base, 'moved'))
    symlinkSync(outside, join(root, 'area'))
  }
  const leftovers: string[] = []
  const run = async () => createProjectText(await projectCreateTarget(root, 'area/a.md'), Buffer.from('secret'),
    { authorize: () => {}, leftover: (path) => { leftovers.push(path) } })
  return { base, root, outside, swap, leftovers, run }
}

it('writes no content when the parent is swapped between its check and the staging open', async () => {
  const { outside, swap, run, leftovers } = await project()
  interference.beforeOpen = swap
  await expect(run()).rejects.toMatchObject({ reason: 'invalid-path' })
  expect(await readdir(outside)).toEqual([])
  expect(leftovers).toEqual([])
})

it('writes no content when the parent is swapped after the staging open', async () => {
  const { base, outside, swap, run, leftovers } = await project()
  interference.beforeWrite = swap
  await expect(run()).rejects.toMatchObject({ reason: 'invalid-path' })
  expect(await readdir(outside)).toEqual([])
  const staged = await readdir(join(base, 'moved'))
  expect(staged).toHaveLength(1)
  expect((await stat(join(base, 'moved', staged[0]!))).size).toBe(0)
  expect(leftovers).toHaveLength(1)
})

it('reports an unknown outcome when the published file can no longer be located', async () => {
  const { base, swap, run } = await project()
  interference.afterLink = swap
  await expect(run()).rejects.toMatchObject({ reason: 'unknown' })
  expect(await readFile(join(base, 'moved', 'a.md'), 'utf8')).toBe('secret')
})

it('leaves a replacement in place and reports an unknown outcome', async () => {
  const { root, run } = await project()
  interference.afterLink = () => {
    unlinkSync(join(root, 'area', 'a.md'))
    writeFileSync(join(root, 'area', 'a.md'), 'replacement')
  }
  await expect(run()).rejects.toMatchObject({ reason: 'unknown' })
  expect(await readFile(join(root, 'area', 'a.md'), 'utf8')).toBe('replacement')
})

it('reports a filesystem without hard links as a failure that created nothing', async () => {
  const { root, run } = await project()
  interference.linkError = Object.assign(new Error('unsupported'), { code: 'ENOTSUP', syscall: 'link' })
  await expect(run()).rejects.toMatchObject({ reason: 'failed', cause: { code: 'ENOTSUP' } })
  expect(await readdir(join(root, 'area'))).toEqual([])
})

it('propagates a defect that carries no filesystem code', async () => {
  const { run } = await project()
  const defect = new Error('defect')
  interference.linkError = defect
  await expect(run()).rejects.toBe(defect)
})

it.each(['ENOTDIR', 'ELOOP', 'ENAMETOOLONG', 'EINVAL', 'EILSEQ'])('classifies %s from publication as an invalid path', async (code) => {
  const { root, run } = await project()
  interference.linkError = Object.assign(new Error(code), { code, syscall: 'link' })
  await expect(run()).rejects.toMatchObject({ reason: 'invalid-path' })
  expect(await readdir(join(root, 'area'))).toEqual([])
})

it('still removes the staged file and reports the write failure when closing fails', async () => {
  const { root, run, leftovers } = await project()
  const cause = Object.assign(new Error('delayed write failure'), { code: 'ENOSPC', syscall: 'close' })
  interference.closeError = cause
  await expect(run()).rejects.toMatchObject({ reason: 'failed', cause })
  expect(await readdir(join(root, 'area'))).toEqual([])
  expect(leftovers).toEqual([])
})

it('keeps the primary refusal and cleans up when closing fails on an earlier error path', async () => {
  const { base, run, swap, leftovers } = await project()
  interference.beforeWrite = swap
  interference.closeError = Object.assign(new Error('close failed'), { code: 'EIO', syscall: 'close' })
  await expect(run()).rejects.toMatchObject({ reason: 'invalid-path' })
  expect(await readdir(join(base, 'moved'))).toHaveLength(1)
  expect(leftovers).toHaveLength(1)
})
