import { unzipSync, strFromU8 } from 'fflate'
import { describe, expect, it } from 'vitest'
import { fileArchive } from '../src/client/archive.ts'
import type { FNode } from '../src/client/data.ts'

const node = (id: string, name: string, kind: FNode['kind'], parent: string | null): FNode => ({ id, name, kind, parent, size: 1, mod: 0 }) as FNode
const fs = [node('d', 'notes', 'folder', null), node('a', 'a.md', 'md', 'd'), node('b', 'b.txt', 'text', null)]

describe('fileArchive', () => {
  it('keeps relative paths of selected files and folder contents', async () => {
    const archive = await fileArchive(fs, ['d', 'b'], file => Promise.resolve(`body ${file.id}`))
    const entries = unzipSync(new Uint8Array(await archive!.blob.arrayBuffer()))
    expect(archive!.files).toBe(2)
    expect(strFromU8(entries['notes/a.md']!)).toBe('body a')
    expect(strFromU8(entries['b.txt']!)).toBe('body b')
  })

  it('builds nothing when one file cannot be read', async () => {
    const read = (file: FNode): Promise<string | undefined> => Promise.resolve(file.id === 'a' ? undefined : 'x')
    expect(await fileArchive(fs, ['d', 'b'], read)).toBeNull()
  })

  it('packs a file once when it is selected beside its folder, and refuses a name that is not a path part', async () => {
    const archive = await fileArchive(fs, ['a', 'd'], () => Promise.resolve('x'))
    expect(archive!.files).toBe(1)
    expect(await fileArchive([node('s', 'a/b.md', 'md', null)], ['s'], () => Promise.resolve('x'))).toBeNull()
  })
})
