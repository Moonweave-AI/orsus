/** Bounded workspace listing and its before/after comparison. */

import { describe, expect, it } from 'vitest'
import { FsTargetKey, FsVersion, type FileSystem, type FsDirEntry, type FsTarget } from '@moonweaveai/cantilune-fs'
import { diffWorkspace, listWorkspace, type WorkspaceListingLimits } from '../src/workspace-changes.ts'

type Tree = Readonly<Record<string, readonly (string | { dir: string } | { file: string; version: string; size?: number })[] | 'unreadable'>>

/** A filesystem double over a tree keyed by absolute directory path. */
function treeFs(tree: Tree): FileSystem {
  const targetOf = (path: string): FsTarget => ({ targetKey: FsTargetKey(path), displayPath: path })
  const pathOf = (target: FsTarget): string => target.displayPath
  return fakeOf<FileSystem>({
    resolve: (path: string) => Promise.resolve(targetOf(path)),
    listDir: (target: FsTarget): Promise<FsDirEntry[]> => {
      const entries = tree[pathOf(target)]
      if (entries === 'unreadable' || entries === undefined) return Promise.reject(new Error('unreadable'))
      return Promise.resolve(entries.map((entry): FsDirEntry => {
        if (typeof entry === 'string') return { name: entry, type: 'file', target: targetOf(`${pathOf(target)}/${entry}`), version: FsVersion('v1'), size: 1 }
        if ('dir' in entry) return { name: entry.dir, type: 'directory', target: targetOf(`${pathOf(target)}/${entry.dir}`) }
        return { name: entry.file, type: 'file', target: targetOf(`${pathOf(target)}/${entry.file}`), version: FsVersion(entry.version), ...entry.size === undefined ? {} : { size: entry.size } }
      }))
    },
  })
}

/** A double that provides only the members a test reads. */
function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

const LIMITS: WorkspaceListingLimits = { maxEntries: 100, maxDepth: 3, ignoredDirectories: ['node_modules'] }
const signal = new AbortController().signal

describe('listWorkspace', () => {
  it('lists files by relative path and skips ignored directories', async () => {
    const fs = treeFs({ '/w': ['a.txt', { dir: 'src' }, { dir: 'node_modules' }], '/w/src': [{ file: 'b.ts', version: 'v2', size: 5 }], '/w/node_modules': ['x'] })
    const listing = await listWorkspace(fs, '/w', LIMITS, signal)
    expect([...listing.files.keys()].sort()).toEqual(['a.txt', 'src/b.ts'])
    expect(listing.files.get('src/b.ts')).toBe('v2:5')
    expect(listing.truncated).toBe(false)
  })

  it('stops at the entry limit and at the depth limit and says so', async () => {
    const fs = treeFs({ '/w': ['a', 'b', 'c', { dir: 'd' }], '/w/d': ['e'] })
    expect((await listWorkspace(fs, '/w', { ...LIMITS, maxEntries: 2 }, signal))).toMatchObject({ truncated: true })
    const shallow = await listWorkspace(fs, '/w', { ...LIMITS, maxDepth: 0 }, signal)
    expect([...shallow.files.keys()]).toEqual(['a', 'b', 'c'])
    expect(shallow.truncated).toBe(true)
  })

  it('skips a directory it cannot list but keeps the rest, and rethrows a cancellation', async () => {
    const fs = treeFs({ '/w': ['a', { dir: 'locked' }], '/w/locked': 'unreadable' })
    const listing = await listWorkspace(fs, '/w', LIMITS, signal)
    expect([...listing.files.keys()]).toEqual(['a'])
    expect(listing.truncated).toBe(true)
    const abort = new AbortController()
    const cancelling = treeFs({ '/w': ['a'] })
    cancelling.listDir = () => { abort.abort(new Error('stop')); return Promise.reject(new Error('stopped')) }
    await expect(listWorkspace(cancelling, '/w', LIMITS, abort.signal)).rejects.toThrow('stopped')
  })

  it('treats a file without version or size as one comparable token', async () => {
    const fs = treeFs({ '/w': [{ file: 'f', version: 'v9' }] })
    expect((await listWorkspace(fs, '/w', LIMITS, signal)).files.get('f')).toBe('v9:')
  })
})

describe('diffWorkspace', () => {
  it('does not report files removed when their directory becomes unreadable', async () => {
    const root = [{ dir: 'private' }]
    const before = await listWorkspace(treeFs({ '/w': root, '/w/private': ['kept.txt'] }), '/w', LIMITS, signal)
    const after = await listWorkspace(treeFs({ '/w': root, '/w/private': 'unreadable' }), '/w', LIMITS, signal)
    expect(diffWorkspace(before, after)).toEqual({ created: [], changed: [], removed: [], truncated: true })
  })

  it('names confirmed changes in order and reports incomplete comparisons', () => {
    const before = { files: new Map([['b', '1'], ['a', '1'], ['gone', '1']]), truncated: false }
    const after = { files: new Map([['b', '2'], ['a', '1'], ['new2', '1'], ['new1', '1']]), truncated: false }
    expect(diffWorkspace(before, after)).toEqual({ created: ['new1', 'new2'], changed: ['b'], removed: ['gone'], truncated: false })
    expect(diffWorkspace(before, { ...after, truncated: true })).toEqual({
      created: ['new1', 'new2'], changed: ['b'], removed: [], truncated: true,
    })
    expect(diffWorkspace({ ...before, truncated: true }, after)).toEqual({
      created: [], changed: ['b'], removed: ['gone'], truncated: true,
    })
    expect(diffWorkspace(before, before)).toEqual({ created: [], changed: [], removed: [], truncated: false })
  })
})
