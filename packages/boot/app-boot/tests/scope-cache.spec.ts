/** The installation package graph kept between computations: reused while its files are unchanged, read again otherwise. */

import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRuntimeResolution } from '../src/profile.ts'

const roots: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function put(root: string, path: string, value: unknown): void {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}

/** An installation `app` depending on `a`, which depends on `b` installed one level above `a`. */
function installation() {
  const root = mkdtempSync(join(tmpdir(), 'orsus-scope-cache-'))
  roots.push(root)
  put(root, 'app/package.json', { name: 'app', version: '1.0.0', dependencies: { a: '*' } })
  put(root, 'app/node_modules/a/package.json', { name: 'a', version: '1.0.0', dependencies: { b: '*' } })
  put(root, 'app/node_modules/b/package.json', { name: 'b', version: '1.0.0' })
  const installAnchor = join(root, 'app/package.json')
  const cacheDir = join(root, 'cache')
  const compute = async () => (await createRuntimeResolution({ installAnchor, home: join(root, 'home'), cacheDir }))
  const versions = async () => Object.fromEntries((await compute()).entries.map(entry => [entry.name, entry.version]))
  const record = () => join(cacheDir, readdirSync(cacheDir)[0] as string)
  return { root, cacheDir, compute, versions, record }
}

/** Run as if the files had been written long before the computation, so the graph may be kept. */
function later(): void {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
}

/** Change a kept version without touching the packages, so a result tells which of the two was used. */
function mark(record: string): void {
  writeFileSync(record, readFileSync(record, 'utf8').replace('"1.0.0"', '"kept"'))
}

describe('installation package graph cache', () => {
  it('answers from the record while nothing it was read from changed', async () => {
    const app = installation()
    later()
    const first = await app.compute()
    expect(first.entries.map(entry => entry.name)).toEqual(['app', 'a', 'b'])
    mark(app.record())
    expect(Object.values(await app.versions())).toContain('kept')
    expect((await (await app.compute()).computeLatestResolution()).entries.map(entry => entry.version)).toContain('kept')
  })

  it('reads again after a manifest changed', async () => {
    const app = installation()
    later()
    await app.compute()
    mark(app.record())
    put(app.root, 'app/node_modules/b/package.json', { name: 'b', version: '2.0.0' })
    expect(await app.versions()).toEqual({ app: '1.0.0', a: '1.0.0', b: '2.0.0' })
  })

  it('reads again after a nearer copy of a package appeared', async () => {
    const app = installation()
    later()
    await app.compute()
    put(app.root, 'app/node_modules/a/node_modules/b/package.json', { name: 'b', version: '3.0.0' })
    expect(await app.versions()).toMatchObject({ b: '3.0.0' })
  })

  it('reads again after a linked package was pointed elsewhere', async () => {
    const app = installation()
    for (const version of ['4.0.0', '5.0.0']) put(app.root, `store/${version}/package.json`, { name: 'b', version })
    rmSync(join(app.root, 'app/node_modules/b'), { recursive: true })
    const link = join(app.root, 'app/node_modules/b')
    symlinkSync(join(app.root, 'store/4.0.0'), link, 'junction')
    later()
    expect(await app.versions()).toMatchObject({ b: '4.0.0' })
    unlinkSync(link)
    symlinkSync(join(app.root, 'store/5.0.0'), link, 'junction')
    expect(await app.versions()).toMatchObject({ b: '5.0.0' })
  })

  it('keeps nothing while a file it read has only just changed', async () => {
    const app = installation()
    const now = new Date()
    utimesSync(join(app.root, 'app/package.json'), now, now)
    await app.compute()
    expect(() => readdirSync(app.cacheDir)).toThrow('ENOENT')
  })

  it.each([
    ['cut short', (file: string) => { writeFileSync(file, '{"format":1,') }],
    ['of another shape', (file: string) => { writeFileSync(file, '{"format":1,"packages":[[1]]}') }],
    ['replaced by a directory', (file: string) => { rmSync(file); mkdirSync(file) }],
  ])('reads the packages when the record is %s', async (_how, damage) => {
    const app = installation()
    later()
    await app.compute()
    damage(app.record())
    expect(await app.versions()).toEqual({ app: '1.0.0', a: '1.0.0', b: '1.0.0' })
  })

  it.skipIf(process.platform === 'win32')('computes the graph when the cache directory is read-only', async () => {
    const app = installation()
    mkdirSync(app.cacheDir)
    chmodSync(app.cacheDir, 0o500)
    later()
    try {
      expect(await app.versions()).toEqual({ app: '1.0.0', a: '1.0.0', b: '1.0.0' })
    } finally {
      chmodSync(app.cacheDir, 0o700)
    }
  })
})
