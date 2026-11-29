/** Filesystem and creation refusals of linked-project entry moves that a real temporary directory cannot produce. */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectCreateError } from '../src/mount.ts'
import { moveProjectEntry } from '../src/project-files.ts'

const faults = vi.hoisted(() => ({
  parentChain: undefined as Error | undefined,
  rename: undefined as Error | undefined,
  lstat: undefined as { suffix: string; error: Error } | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (faults.rename !== undefined) throw faults.rename
      await actual.rename(from, to)
    },
    lstat: async (path: string) => {
      if (faults.lstat !== undefined && path.endsWith(faults.lstat.suffix)) throw faults.lstat.error
      return actual.lstat(path)
    },
  }
})

vi.mock('../src/mount.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/mount.ts')>()
  return {
    ...actual,
    parentChain: async (target: Parameters<typeof actual.parentChain>[0]) => {
      if (faults.parentChain !== undefined) throw faults.parentChain
      return actual.parentChain(target)
    },
  }
})

const roots: string[] = []
afterEach(async () => {
  faults.parentChain = undefined
  faults.rename = undefined
  faults.lstat = undefined
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function project(): Promise<string> {
  const base = await mkdtemp(join(tmpdir(), 'cantilune-entry-errors-'))
  roots.push(base)
  await mkdir(join(base, 'dir'))
  await writeFile(join(base, 'a.md'), 'alpha')
  return base
}

const fsError = (code: string): Error => Object.assign(new Error(code), { code, syscall: 'test' })

describe('moveProjectEntry refusals', () => {
  it.each([
    ['exists', 'exists'],
    ['missing-parent', 'missing-parent'],
    ['failed', 'failed'],
    ['unknown', 'failed'],
  ] as const)('maps a %s creation refusal to %s', async (creation, entry) => {
    const root = await project()
    faults.parentChain = new ProjectCreateError(creation)
    await expect(moveProjectEntry(root, 'a.md', 'b.md', () => {})).rejects.toMatchObject({ reason: entry })
  })

  it('reports a directory moved across volumes as cross-device', async () => {
    const root = await project()
    faults.rename = fsError('EXDEV')
    await expect(moveProjectEntry(root, 'dir', 'moved', () => {})).rejects.toMatchObject({ reason: 'cross-device' })
  })

  it('does not treat an unreadable destination as absent', async () => {
    const root = await project()
    faults.lstat = { suffix: 'blocked.md', error: fsError('EACCES') }
    await expect(moveProjectEntry(root, 'a.md', 'blocked.md', () => {})).rejects.toMatchObject({ reason: 'failed' })
  })
})
