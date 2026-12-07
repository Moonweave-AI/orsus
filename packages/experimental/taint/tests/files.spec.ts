/** File labels: durable untrusted labels, bounded internal labels, and canonical paths. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { canonicalPath, FileLabels, HOST_SCOPE, taintFileDomainSpec } from '../src/files.ts'

async function openDomain() {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: false })
  await mountMemoryStorageDomain(ctx)
  onTestFinished(() => ctx.fiber.dispose())
  return ctx.storageDomain.open(taintFileDomainSpec)
}

const settle = () => new Promise(resolve => setTimeout(resolve, 10))

function scratch() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-taint-files-')))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

describe('canonicalPath', () => {
  it('resolves a symbolic link and keeps the missing tail', () => {
    const dir = scratch()
    mkdirSync(join(dir, 'real'))
    symlinkSync(join(dir, 'real'), join(dir, 'alias'))
    expect(canonicalPath(join(dir, 'alias', 'new', 'file.txt'))).toBe(join(dir, 'real', 'new', 'file.txt'))
  })

  it('keeps the path when an ancestor is a file or cannot be read', () => {
    const dir = scratch()
    writeFileSync(join(dir, 'plain'), 'x')
    expect(canonicalPath(join(dir, 'plain', 'below'))).toBe(join(dir, 'plain', 'below'))
    expect(canonicalPath(`${dir}/bad\0name`)).toBe(`${dir}/bad\0name`)
  })
})

const H = HOST_SCOPE

describe('FileLabels', () => {
  it('keeps an untrusted label through eviction, restart, and a partial edit, and lowers it only for a whole clean write', async () => {
    const domain = await openDomain()
    const failures: unknown[] = []
    const labels = new FileLabels(1, domain, (error) => { failures.push(error) })
    labels.set(H, '/w/a', 'untrusted', true)
    labels.set(H, '/w/b', 'internal', true)
    labels.set(H, '/w/c', 'internal', true)
    expect(labels.get(H, '/w/b')).toBeUndefined()
    expect(labels.get(H, '/w/c')).toBe('internal')
    labels.set(H, '/w/a', 'internal', false)
    expect(labels.get(H, '/w/a')).toBe('untrusted')
    labels.set(H, '/w/a', 'untrusted', true)
    expect(labels.hasUntrusted()).toBe(true)
    await settle()
    expect(new FileLabels(1, domain, () => undefined).get(H, '/w/a')).toBe('untrusted')
    labels.set(H, '/w/a', 'internal', true)
    expect(labels.get(H, '/w/a')).toBe('internal')
    expect(labels.hasUntrusted()).toBe(false)
    await settle()
    expect(new FileLabels(1, domain, () => undefined).get(H, '/w/a')).toBeUndefined()
    expect(failures).toEqual([])
  })

  it('reads the lowest label below a directory', async () => {
    const labels = new FileLabels(4, await openDomain(), () => undefined)
    expect(labels.lowestUnder(H, '/w')).toBeUndefined()
    labels.set(H, '/w/in/a', 'internal', true)
    expect(labels.lowestUnder(H, '/w/')).toBe('internal')
    expect(labels.lowestUnder(H, '/w/in/a/')).toBeUndefined()
    labels.set(H, '/w/in/b', 'untrusted', true)
    expect(labels.lowestUnder(H, '/w')).toBe('untrusted')
    expect(labels.lowestUnder(H, '/other')).toBeUndefined()
  })

  it('reports a durable write that failed and keeps the label in memory', async () => {
    const domain = await openDomain()
    const failures: unknown[] = []
    const labels = new FileLabels(2, domain, (error) => { failures.push(error) })
    labels.set(H, '/w/a', 'untrusted', true)
    await domain.close()
    labels.set(H, '/w/b', 'untrusted', true)
    labels.set(H, '/w/a', 'internal', true)
    await settle()
    expect(failures.length).toBeGreaterThan(0)
    expect(labels.get(H, '/w/b')).toBe('untrusted')
    expect(labels.get(H, '/w/a')).toBe('internal')
  })

  it('ignores a stored entry that is not held', async () => {
    const domain = await openDomain()
    await domain.table('untrusted').put(`f\0${H}\0/w/gone`, false)
    expect(new FileLabels(2, domain, () => undefined).get(H, '/w/gone')).toBeUndefined()
  })

  it('persists directory tree labels across reload, scopes them, handles root and trailing separators, and keeps partial edits untrusted', async () => {
    const domain = await openDomain()
    const labels = new FileLabels(4, domain, () => undefined)
    labels.set(H, '/other/keep.txt', 'internal', true)
    labels.set(H, '/w/sub/a.txt', 'internal', true)
    // Directory ending with separator drops internal entries under it, keeps entries outside it, and is idempotent.
    labels.taintTree(H, '/w/sub/')
    labels.taintTree(H, '/w/sub/')
    expect(labels.get(H, '/other/keep.txt')).toBe('internal')
    expect(labels.get(H, '/w/sub/a.txt')).toBe('untrusted')
    // Tree label under a parent directory lowers lowestUnder for that parent, and does not leak to another scope.
    expect(labels.lowestUnder(H, '/w')).toBe('untrusted')
    expect(labels.get('env-other', '/w/sub/a.txt')).toBeUndefined()
    // Partial edit of a tree-covered file marks that file untrusted.
    labels.set(H, '/w/sub/b.txt', 'internal', false)
    expect(labels.get(H, '/w/sub/b.txt')).toBe('untrusted')
    // Root directory tree label ending with separator covers every path in that scope.
    labels.taintTree('env-root', '/')
    expect(labels.get('env-root', '/any/file.txt')).toBe('untrusted')
    await settle()
    const reloaded = new FileLabels(4, domain, () => undefined)
    expect(reloaded.get(H, '/w/sub/a.txt')).toBe('untrusted')
    expect(reloaded.get('env-root', '/any/file.txt')).toBe('untrusted')
    expect(reloaded.get('env-other', '/any/file.txt')).toBeUndefined()
  })
})
