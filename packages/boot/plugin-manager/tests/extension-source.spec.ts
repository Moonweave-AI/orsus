/** Source text checks and skill-file helpers shared by extension installers. */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  hasUnsafePathChars, resolveExtensionHomeDir, splitCommandTokens, writeSkillFileAtomic,
} from '../src/extension-source.ts'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'extension-source-'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it.each([
  ['a plain path', 'plugins/one', false],
  ['a harmless escape', 'plugins/one%20two', false],
  ['a backslash', 'plugins\\one', true],
  ['an encoded dot', 'a/%2e%2e/b', true],
  ['an escaped control character', 'a%00b', true],
  ['an escaped traversal segment', 'a/.%20/../b%20', true],
  ['malformed percent-encoding', 'a%zz', true],
])('judges %s', (_label, path, unsafe) => {
  expect(hasUnsafePathChars(path)).toBe(unsafe)
})

it('splits a command line and unquotes whole tokens', () => {
  expect(splitCommandTokens('npx "my server" \'two words\' --flag=1')).toEqual(['npx', 'my server', 'two words', '--flag=1'])
  expect(splitCommandTokens('   ')).toEqual([])
})

describe('resolveExtensionHomeDir', () => {
  beforeEach(() => {
    vi.stubEnv('HOME', root)
    vi.stubEnv('ORSUS_HOME', undefined)
    vi.stubEnv('DSH_HOME', undefined)
  })

  it('expands a leading tilde against the user home', () => {
    expect(resolveExtensionHomeDir('~')).toBe(homedir())
    expect(resolveExtensionHomeDir('~/data')).toBe(join(homedir(), 'data'))
  })

  it('prefers ~/.orsus and falls back to an existing ~/.dsh', async () => {
    expect(resolveExtensionHomeDir()).toBe(join(root, '.orsus'))
    await mkdir(join(root, '.dsh'))
    expect(resolveExtensionHomeDir()).toBe(join(root, '.dsh'))
    await mkdir(join(root, '.orsus'))
    expect(resolveExtensionHomeDir()).toBe(join(root, '.orsus'))
  })
})

describe('writeSkillFileAtomic', () => {
  it('replaces the file and leaves no temporary sibling', async () => {
    const file = join(root, 'SKILL.md')
    await writeFile(file, 'old')
    await writeSkillFileAtomic(file, 'new')
    expect(await readFile(file, 'utf8')).toBe('new')
    expect(await readdir(root)).toEqual(['SKILL.md'])
  })

  it('reports the write failure even when the temporary file cannot be removed', async () => {
    const notADirectory = join(root, 'file')
    await writeFile(notADirectory, '')
    await expect(writeSkillFileAtomic(join(notADirectory, 'SKILL.md'), 'x')).rejects.toMatchObject({ code: 'ENOTDIR' })
  })
})
