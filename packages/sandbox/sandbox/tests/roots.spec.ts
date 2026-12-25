/**
 * Tests for the writable-root derivation: the mode's meaning as a canonical
 * allow-list. Pinned here so the fs fence and the Seatbelt profile — both
 * deriving from `writableRoots` — cannot drift.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { canonicalPath, grantedFolders, writableRoots } from '@moonweaveai/orsus-sandbox'

/** Every temp root created by this file, removed after each test. */
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('canonicalPath', () => {
  it('resolves symlinks (an existing path realpaths)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-roots-'))
    roots.push(dir)
    expect(canonicalPath(dir)).toBe(realpathSync.native(dir))
  })

  it('returns the spelling as-is when the path cannot be resolved (conservative — matches nothing until it exists)', () => {
    expect(canonicalPath('/does/not/exist/anywhere-xyz')).toBe('/does/not/exist/anywhere-xyz')
  })
})

describe('writableRoots', () => {
  it('read-only grants nothing', () => {
    expect(writableRoots({ mode: 'read-only', workspaceRoot: process.cwd() })).toEqual([])
  })

  it('workspace-write grants the workspace root plus the platform temp areas, canonical and deduplicated', () => {
    const ws = mkdtempSync(join(tmpdir(), 'orsus-ws-'))
    roots.push(ws)
    const writable = writableRoots({ mode: 'workspace-write', workspaceRoot: ws })
    expect(writable).toContain(realpathSync.native(ws))
    expect(writable).toContain(canonicalPath('/tmp'))
    expect(writable).toContain(realpathSync.native(tmpdir()))
    // Deduplicated after canonicalization (/tmp and os.tmpdir() may coincide).
    expect(new Set(writable).size).toBe(writable.length)
  })
})

describe('added folders', () => {
  it('grants a recorded folder until a link replaces it, and never the link target', () => {
    const base = canonicalPath(mkdtempSync(join(tmpdir(), 'orsus-added-')))
    roots.push(base)
    const folder = join(base, 'folder')
    const secret = join(base, 'secret')
    mkdirSync(folder)
    mkdirSync(secret)
    const policy = { mode: 'workspace-write' as const, workspaceRoot: join(base, 'ws'), writableFolders: [folder] }
    expect(grantedFolders(policy)).toEqual([folder])
    expect(writableRoots(policy)).toContain(folder)
    rmSync(folder, { recursive: true })
    symlinkSync(secret, folder)
    expect(grantedFolders(policy)).toEqual([])
    expect(writableRoots(policy)).not.toContain(folder)
    expect(writableRoots(policy)).not.toContain(secret)
  })
})
