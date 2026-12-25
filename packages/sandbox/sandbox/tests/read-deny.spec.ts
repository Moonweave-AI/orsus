/** Path aliases of a denied file stay denied; re-opened subtrees stay readable. Fixtures are temporary directories. */
import { chmodSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SandboxReadDenyUnenforceableError, assertReadDenyAbsent, isReadDenied, resolveReadDeny } from '../src/index.ts'

let base: string
let home: string
let work: string

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'orsus-read-deny-')))
  home = join(base, 'Home')
  work = join(base, 'work')
  for (const dir of [join(home, 'skills'), join(home, 'sessions'), join(home, 'workspaces', 'own'), work]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(join(home, 'credentials.json'), 'fixture')
  writeFileSync(join(home, 'skills', 'SKILL.md'), 'skill')
  writeFileSync(join(work, '.env'), 'fixture')
})
afterEach(() => { rmSync(base, { recursive: true, force: true }) })

const deny = (extraAllow: readonly string[] = []) => resolveReadDeny({
  roots: [home],
  files: [join(home, 'credentials.json'), join(work, '.env')],
  allow: [join(home, 'skills'), ...extraAllow],
})

describe('isReadDenied', () => {
  it('denies the home, its secrets, absent children, and named files outside it', () => {
    for (const path of [home, join(home, 'credentials.json'), join(home, 'sessions', 'a.jsonl'), join(home, 'later.json'),
      join(work, '.env')]) expect(isReadDenied(path, deny()), path).toBe(true)
  })

  it('keeps the workspace, re-opened entries, and re-opened workspaces inside the home readable', () => {
    const own = join(home, 'workspaces', 'own')
    for (const path of [work, join(work, 'a.txt'), join(home, 'skills', 'SKILL.md'), join(own, 'a.txt'), join(base, 'other')]) {
      expect(isReadDenied(path, deny([own])), path).toBe(false)
    }
  })

  it('follows symlinks and matches case, normalization, and hard-link spellings', () => {
    symlinkSync(join(home, 'credentials.json'), join(work, 'link'))
    symlinkSync(home, join(work, 'dirlink'))
    symlinkSync(join(home, 'credentials.json'), join(home, 'skills', 'escape'))
    linkSync(join(home, 'credentials.json'), join(work, 'hard'))
    copyFileSync(join(work, '.env'), join(work, 'unrelated'))
    for (const path of [join(work, 'link'), join(work, 'dirlink', 'sessions'), join(home, 'skills', 'escape'),
      join(work, 'hard'), join(base, 'home', 'CREDENTIALS.JSON'), join(base, 'HOME', 'sessions'), join(work, '.ENV'),
      join(work, '..', 'Home', 'credentials.json')]) {
      expect(isReadDenied(path, deny()), path).toBe(true)
    }
    const composed = join(base, 'café')
    expect(isReadDenied(join(base, 'café', 'x'), resolveReadDeny({ roots: [composed], files: [], allow: [] }))).toBe(true)
  })

  it('denies the target of a symlinked direct child of the home', () => {
    const external = join(base, 'external-state')
    mkdirSync(external)
    symlinkSync(external, join(home, 'storage'))
    expect(isReadDenied(join(external, 'db'), deny())).toBe(true)
  })

  it('never re-opens the home through a workspace that equals or contains it', () => {
    for (const cwd of [home, base]) {
      const spec = deny([cwd])
      expect(spec.allow).toEqual([join(home, 'skills')])
      expect(isReadDenied(join(home, 'sessions'), spec)).toBe(true)
    }
  })
})

it('refuses an unenforcing route only when a denial is present', () => {
  expect(() => { assertReadDenyAbsent({ mode: 'danger-full-access', workspaceRoot: work, readDeny: deny() }, 'a route') })
    .toThrow(SandboxReadDenyUnenforceableError)
  expect(() => { assertReadDenyAbsent({ mode: 'danger-full-access', workspaceRoot: work }, 'a route') }).not.toThrow()
})

describe('process state', () => {
  const none = () => resolveReadDeny({ roots: [], files: [], allow: [] })

  it.skipIf(process.platform === 'win32')('denies process state in every spelling, including through a workspace link', () => {
    symlinkSync('/proc/self/environ', join(work, 'environ'))
    symlinkSync('/proc/self', join(work, 'self'))
    symlinkSync('/proc/self/fd/3', join(work, 'descriptor'))
    for (const path of ['/proc', '/proc/self/environ', '/proc/1/cmdline', '/proc/thread-self/mem', '/dev/fd/0', '/dev/stdin',
      join(work, 'environ'), join(work, 'self', 'environ'), join(work, 'descriptor')]) {
      expect(isReadDenied(path, none()), path).toBe(true)
    }
    for (const path of ['/dev/null', join(work, 'proc'), join(work, 'src', 'proc', 'a')]) {
      expect(isReadDenied(path, none()), path).toBe(false)
    }
  })

  it('follows a dangling link into the denied home, which a write would create', () => {
    symlinkSync(join(home, 'sessions', 'not-yet'), join(work, 'dangling'))
    expect(isReadDenied(join(work, 'dangling'), deny())).toBe(true)
  })
})

describe('unusual filesystem layouts', () => {
  it.skipIf(process.platform === 'win32')('stops following a symlink cycle and keeps the spelled path', () => {
    symlinkSync(join(work, 'loop-b'), join(work, 'loop-a'))
    symlinkSync(join(work, 'loop-a'), join(work, 'loop-b'))
    const spec = resolveReadDeny({ roots: [], files: [join(work, 'loop-a')], allow: [] })
    expect(spec.files).toHaveLength(1)
    expect(isReadDenied(join(work, 'a.txt'), spec)).toBe(false)
  })

  it('denies every path when the filesystem root is a denied file', () => {
    const spec = resolveReadDeny({ roots: [home], files: [parse(base).root], allow: [join(home, 'skills')] })
    expect(spec.allow).toEqual([join(home, 'skills')])
    expect(isReadDenied(join(work, 'a.txt'), spec)).toBe(true)
  })

  // A listable but unsearchable directory names its children while refusing to describe them.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps the home denied when its children cannot be examined', () => {
      chmodSync(home, 0o444)
      try {
        const spec = resolveReadDeny({ roots: [home], files: [], allow: [] })
        expect(spec.roots).toEqual([home])
      } finally {
        chmodSync(home, 0o755)
      }
    })
})

describe('replaced secret files', () => {
  it('denies the temporaries and locks beside a replaced file without denying its neighbors', () => {
    const store = join(work, 'store.yaml')
    writeFileSync(store, 'fixture')
    const spec = resolveReadDeny({ roots: [], files: [], allow: [], replaced: [store] })
    for (const path of [store, `${store}.0a1b2c3d4e5f.tmp`, `${store}.lock`, join(work, 'STORE.yaml.0a1b2c3d4e5f.tmp')]) {
      expect(isReadDenied(path, spec), path).toBe(true)
    }
    for (const path of [join(work, 'store.yml'), join(work, 'store'), join(work, 'other.tmp')]) {
      expect(isReadDenied(path, spec), path).toBe(false)
    }
  })

  it('covers the temporary beside a linked store as well as its target', () => {
    writeFileSync(join(home, 'target'), 'fixture')
    symlinkSync(join(home, 'target'), join(work, 'linked-store'))
    const spec = resolveReadDeny({ roots: [], files: [], allow: [], replaced: [join(work, 'linked-store')] })
    expect(isReadDenied(join(work, 'linked-store.0a1b2c3d4e5f.tmp'), spec)).toBe(true)
    expect(isReadDenied(join(home, 'target'), spec)).toBe(true)
  })
})
