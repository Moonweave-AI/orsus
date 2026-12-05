import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { lockedPinMatches, parsePin } from '../src/pin.ts'

const COMMIT = 'a'.repeat(40)
const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

function profileWith(lock: string | undefined): string {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-pin-'))
  directories.push(dir)
  if (lock !== undefined) writeFileSync(join(dir, 'pnpm-lock.yaml'), lock)
  return dir
}

function lockOf(options: { section?: string; version?: string; resolution: string; key?: string }): string {
  const version = options.version ?? 'git+https://example.test/a/pinned.git#' + COMMIT
  return [
    'importers:', '  .:', `    ${options.section ?? 'dependencies'}:`, '      pinned:', `        specifier: ${version}`, `        version: ${version}`,
    'packages:', `  ${options.key ?? `pinned@${version}`}:`, `    resolution: ${options.resolution}`, '',
  ].join('\n')
}

describe('parsePin', () => {
  it('reads a git commit pin and refuses every other form', () => {
    expect(parsePin(`git:${COMMIT}`)).toBe(COMMIT)
    for (const pin of ['', 'git:', `git:${COMMIT}0`, `git:${COMMIT.slice(1)}`, `GIT:${COMMIT}`, `git:${'A'.repeat(40)}`, `sha256:${'a'.repeat(64)}`, 'sha512-abc']) {
      expect(() => parsePin(pin)).toThrow(expect.objectContaining({ code: 'invalid-spec' }))
    }
  })
})

describe('lockedPinMatches', () => {
  it('matches the commit of a git resolution, whichever dependency section holds the package', () => {
    for (const section of ['dependencies', 'optionalDependencies', 'devDependencies']) {
      const dir = profileWith(lockOf({ section, resolution: `{commit: ${COMMIT}, repo: https://example.test/a/pinned.git, type: git}` }))
      expect(lockedPinMatches(dir, 'pinned', `git:${COMMIT}`)).toBe(true)
      expect(lockedPinMatches(dir, 'pinned', `git:${'b'.repeat(40)}`)).toBe(false)
    }
  })

  it('matches the commit in the last segment of a hosted tarball URL', () => {
    const tarball = `https://codeload.github.com/acme/pinned/tar.gz/${COMMIT}`
    const dir = profileWith(lockOf({ resolution: `{tarball: ${tarball}}` }))
    expect(lockedPinMatches(dir, 'pinned', `git:${COMMIT}`)).toBe(true)
    expect(lockedPinMatches(profileWith(lockOf({ resolution: `{tarball: ${tarball.replace(COMMIT, 'b'.repeat(40))}}` })), 'pinned', `git:${COMMIT}`)).toBe(false)
    expect(lockedPinMatches(profileWith(lockOf({ resolution: `{tarball: ${tarball}?x=1}` })), 'pinned', `git:${COMMIT}`)).toBe(true)
  })

  it('does not match a registry resolution, a missing entry, a missing lockfile, or another dependency', () => {
    const registry = lockOf({ version: '1.0.0', resolution: '{integrity: sha512-AAAA}' })
    expect(lockedPinMatches(profileWith(registry), 'pinned', `git:${COMMIT}`)).toBe(false)
    const dir = profileWith(lockOf({ resolution: `{commit: ${COMMIT}, type: git}` }))
    expect(lockedPinMatches(dir, 'other', `git:${COMMIT}`)).toBe(false)
    expect(lockedPinMatches(profileWith(undefined), 'pinned', `git:${COMMIT}`)).toBe(false)
    expect(lockedPinMatches(profileWith(lockOf({ key: 'pinned@elsewhere', resolution: `{commit: ${COMMIT}, type: git}` })), 'pinned', `git:${COMMIT}`)).toBe(false)
    expect(lockedPinMatches(profileWith('importers: {}\npackages: {}\n'), 'pinned', `git:${COMMIT}`)).toBe(false)
    expect(lockedPinMatches(profileWith('- a\n- b\n'), 'pinned', `git:${COMMIT}`)).toBe(false)
  })

  it('fails on a lockfile that cannot be parsed, so a damaged record never reads as a match', () => {
    expect(() => lockedPinMatches(profileWith('not: [a lockfile'), 'pinned', `git:${COMMIT}`)).toThrow(/flow sequence/i)
  })

  it('refuses an invalid pin before it reads anything', () => {
    expect(() => lockedPinMatches('/nonexistent', 'pinned', 'sha256:abc')).toThrow(expect.objectContaining({ code: 'invalid-spec' }))
  })
})
