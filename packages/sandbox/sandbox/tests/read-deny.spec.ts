/** Path aliases of a denied file stay denied; re-opened subtrees stay readable. Fixtures are temporary directories. */
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SandboxReadDenyUnenforceableError, assertReadDenyAbsent, isReadDenied, resolveReadDeny } from '../src/index.ts'

let base: string
let home: string
let work: string

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-read-deny-')))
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
