/** Rename, move and trash of linked-project entries on a real temporary directory. */
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProjectEntryError, moveProjectEntry, resolveTrashLocation, trashProjectEntry } from '../src/project-files.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await chmod(root, 0o755).catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})

async function project() {
  const base = await mkdtemp(join(tmpdir(), 'orsus-entries-'))
  roots.push(base)
  const root = join(base, 'project')
  await mkdir(join(root, 'guides', 'sub'), { recursive: true })
  await mkdir(join(root, 'empty'))
  await writeFile(join(root, 'guides', 'a.md'), 'alpha')
  await writeFile(join(root, 'guides', 'sub', 'b.md'), 'beta')
  await writeFile(join(root, 'taken.md'), 'taken')
  await symlink(join(root, 'guides'), join(root, 'link'))
  return { base, root }
}

const allow = () => {}
const refusal = (reason: string) => expect.objectContaining({ reason }) as object

describe('moveProjectEntry', () => {
  it('renames and moves files and directories without replacing anything', async () => {
    const { root } = await project()
    await moveProjectEntry(root, 'guides/a.md', 'guides/z.md', allow)
    expect(await readFile(join(root, 'guides', 'z.md'), 'utf8')).toBe('alpha')
    await moveProjectEntry(root, 'guides/z.md', 'empty/z.md', allow)
    await moveProjectEntry(root, 'guides', 'moved', allow)
    expect(await readFile(join(root, 'moved', 'sub', 'b.md'), 'utf8')).toBe('beta')
    expect((await readdir(root)).toSorted()).toEqual(['empty', 'link', 'moved', 'taken.md'])
    await moveProjectEntry(root, 'link', 'link2', allow)
    expect((await readdir(root)).includes('link2')).toBe(true)
  })

  it('refuses invalid, missing, clashing and self-nested moves', async () => {
    const { root } = await project()
    await expect(moveProjectEntry(root, 'guides/a.md', 'taken.md', allow)).rejects.toEqual(refusal('exists'))
    await expect(moveProjectEntry(root, 'guides/a.md', 'guides/a.md', allow)).rejects.toEqual(refusal('invalid-path'))
    await expect(moveProjectEntry(root, 'guides', 'guides/sub/inside', allow)).rejects.toEqual(refusal('into-itself'))
    await expect(moveProjectEntry(root, 'nope.md', 'x.md', allow)).rejects.toEqual(refusal('missing'))
    await expect(moveProjectEntry(root, 'guides/a.md', 'absent/x.md', allow)).rejects.toEqual(refusal('missing-parent'))
    await expect(moveProjectEntry(root, 'absent/a.md', 'x.md', allow)).rejects.toEqual(refusal('missing'))
    await expect(moveProjectEntry(root, 'guides/a.md', '../x.md', allow)).rejects.toEqual(refusal('invalid-path'))
    await expect(moveProjectEntry(root, 'guides/a.md', '.git/x', allow)).rejects.toEqual(refusal('invalid-path'))
    await expect(moveProjectEntry(root, 'link/a.md', 'x.md', allow)).rejects.toEqual(refusal('invalid-path'))
    await expect(moveProjectEntry(root, 'guides/a.md', 'link/x.md', allow)).rejects.toEqual(refusal('invalid-path'))
    await expect(moveProjectEntry(join(root, 'gone'), 'a', 'b', allow)).rejects.toEqual(refusal('invalid-path'))
    expect(await readFile(join(root, 'guides', 'a.md'), 'utf8')).toBe('alpha')
  })

  it('publishes nothing when the final grant check throws', async () => {
    const { root } = await project()
    await expect(moveProjectEntry(root, 'guides/a.md', 'guides/z.md', () => { throw new Error('revoked') })).rejects.toThrow('revoked')
    expect(await readFile(join(root, 'guides', 'a.md'), 'utf8')).toBe('alpha')
  })

  // Windows does not apply POSIX directory modes, so it cannot refuse this move.
  it.skipIf(process.platform === 'win32')('reports permission failures as failed', async () => {
    const { root } = await project()
    await mkdir(join(root, 'locked'))
    await writeFile(join(root, 'locked', 'f.md'), 'f')
    await chmod(join(root, 'locked'), 0o555)
    await expect(moveProjectEntry(root, 'locked/f.md', 'f.md', allow)).rejects.toEqual(refusal('failed'))
    await chmod(join(root, 'locked'), 0o755)
  })
})

describe('trashProjectEntry', () => {
  it('moves entries into a flat trash and into a freedesktop trash with its information file', async () => {
    const { base, root } = await project()
    const flat = { files: join(base, 'trash'), info: null }
    const name = await trashProjectEntry(root, 'guides/a.md', flat, allow, new Date('2026-11-28T10:00:00Z'))
    expect(name.endsWith('-a.md')).toBe(true)
    expect(await readFile(join(flat.files, name), 'utf8')).toBe('alpha')
    const desktop = { files: join(base, 'xdg', 'files'), info: join(base, 'xdg', 'info') }
    const folder = await trashProjectEntry(root, 'guides', desktop, allow, new Date('2026-11-28T10:00:00Z'))
    expect(await readFile(join(desktop.info, `${folder}.trashinfo`), 'utf8')).toContain('DeletionDate=2026-11-28T10:00:00')
    expect(await readFile(join(desktop.files, folder, 'sub', 'b.md'), 'utf8')).toBe('beta')
    await expect(readdir(join(root, 'guides'))).rejects.toThrow()
  })

  it('refuses without a trash, for a missing entry, and rolls the information file back when the move fails', async () => {
    const { base, root } = await project()
    await expect(trashProjectEntry(root, 'taken.md', null, allow, new Date())).rejects.toEqual(refusal('trash-unavailable'))
    const trash = { files: join(base, 'trash'), info: join(base, 'info') }
    await expect(trashProjectEntry(root, 'missing.md', trash, allow, new Date())).rejects.toEqual(refusal('missing'))
    await expect(trashProjectEntry(root, 'taken.md', trash, () => { throw new Error('revoked') }, new Date())).rejects.toThrow('revoked')
    await writeFile(join(base, 'blocker'), 'x')
    const blocked = { files: join(base, 'trash2'), info: join(base, 'blocker', 'sub') }
    await expect(trashProjectEntry(root, 'taken.md', blocked, allow, new Date())).rejects.toBeInstanceOf(ProjectEntryError)
    expect(await readFile(join(root, 'taken.md'), 'utf8')).toBe('taken')
    await mkdir(trash.info, { recursive: true })
    await mkdir(join(trash.files), { recursive: true })
    await writeFile(join(base, 'other'), 'x')
    const crossed = { files: join(base, 'other'), info: trash.info }
    await expect(trashProjectEntry(root, 'taken.md', crossed, allow, new Date())).rejects.toBeInstanceOf(ProjectEntryError)
    expect(await readdir(trash.info)).toEqual([])
  })
})

describe('resolveTrashLocation', () => {
  it('selects the configured directory or the platform trash', () => {
    expect(resolveTrashLocation('/custom', 'win32', '/home/u', '')).toEqual({ files: '/custom', info: null })
    expect(resolveTrashLocation('', 'darwin', '/Users/u', '')).toEqual({ files: join('/Users/u', '.Trash'), info: null })
    expect(resolveTrashLocation('', 'linux', '/home/u', '')).toEqual({ files: join('/home/u/.local/share/Trash', 'files'), info: join('/home/u/.local/share/Trash', 'info') })
    expect(resolveTrashLocation('', 'linux', '/home/u', '/data')).toEqual({ files: join('/data', 'Trash', 'files'), info: join('/data', 'Trash', 'info') })
    expect(resolveTrashLocation('', 'win32', 'C:/u', '')).toBeNull()
  })
})
