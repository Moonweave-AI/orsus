/** The compile cache under the Orsus home, exercised in a real Node process, and the profile start that enables it. */

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const order: string[] = []
vi.mock('../src/compile-cache.ts', () => ({ enableOrsusCompileCache: () => { order.push('compile cache') } }))
vi.mock('../src/profile-boot.ts', () => {
  order.push('profile modules')
  return { loadProfileEnvironment: async () => ({}), runProfile: async () => { order.push('profile') } }
})

const source = pathToFileURL(fileURLToPath(new URL('../src/compile-cache.ts', import.meta.url))).href
const roots: string[] = []

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

/** A home plus a program that enables the cache and then loads one module. */
function program(): { home: string; run: () => { status: number | null; stdout: string; stderr: string } } {
  const root = mkdtempSync(join(tmpdir(), 'orsus-compile-cache-'))
  roots.push(root)
  const home = join(root, 'home')
  mkdirSync(home)
  writeFileSync(join(root, 'loaded.mjs'), 'export const answer = 42\n')
  writeFileSync(join(root, 'main.mjs'), [
    `const { enableOrsusCompileCache } = await import(${JSON.stringify(source)})`,
    'const directory = enableOrsusCompileCache()',
    'const { answer } = await import(\'./loaded.mjs\')',
    'console.log(JSON.stringify({ directory: directory ?? null, answer }))',
    '',
  ].join('\n'))
  // Either variable would override the directory under test.
  const { NODE_COMPILE_CACHE: _directory, NODE_DISABLE_COMPILE_CACHE: _disabled, ...env } = process.env
  return {
    home,
    run: () => spawnSync(process.execPath, ['--import', 'tsx/esm', join(root, 'main.mjs')], {
      encoding: 'utf8', env: { ...env, ORSUS_HOME: home },
    }),
  }
}

const files = (directory: string): string[] => readdirSync(directory, { recursive: true, encoding: 'utf8' })
  .map(name => join(directory, name)).filter(path => statSync(path).isFile())

describe('compile cache', () => {
  it('keeps the compiled modules under the home and survives a damaged entry', { timeout: 60_000 }, () => {
    const { home, run } = program()
    const directory = join(home, 'cache', 'node-compile-cache')
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    expect(JSON.parse(first.stdout)).toEqual({ directory: expect.stringContaining(directory) as string, answer: 42 })
    const written = files(directory)
    expect(written.length).toBeGreaterThan(0)
    for (const file of written) writeFileSync(file, readFileSync(file).fill(0, statSync(file).size >> 1))
    const second = run()
    expect(second.status, second.stderr).toBe(0)
    expect(JSON.parse(second.stdout)).toMatchObject({ answer: 42 })
  })

  it('runs uncached when the directory cannot be created', { timeout: 60_000 }, () => {
    const { home, run } = program()
    writeFileSync(join(home, 'cache'), 'a file where the directory belongs')
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ directory: null, answer: 42 })
  })
})

it('enables the cache before a profile start loads its modules', { timeout: 60_000 }, async () => {
  const argv = process.argv
  process.argv = [argv[0]!, 'orsus', 'web']
  try {
    const { runCli } = await import('../src/bin.ts')
    await runCli()
  } finally {
    process.argv = argv
  }
  expect(order).toEqual(['compile cache', 'profile modules', 'profile'])
})
