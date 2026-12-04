/** File labels: durable untrusted labels, bounded internal labels, and canonical paths. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { canonicalPath, FileLabels, taintFileDomainSpec } from '../src/files.ts'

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

describe('FileLabels', () => {
  it('keeps an untrusted label through eviction, restart, and a partial edit, and lowers it only for a whole clean write', async () => {
    const domain = await openDomain()
    const failures: unknown[] = []
    const labels = new FileLabels(1, domain, (error) => { failures.push(error) })
    labels.set('/w/a', 'untrusted', true)
    labels.set('/w/b', 'internal', true)
    labels.set('/w/c', 'internal', true)
    expect(labels.get('/w/b')).toBeUndefined()
    expect(labels.get('/w/c')).toBe('internal')
    labels.set('/w/a', 'internal', false)
    expect(labels.get('/w/a')).toBe('untrusted')
    labels.set('/w/a', 'untrusted', true)
    expect(labels.hasUntrusted()).toBe(true)
    await settle()
    expect(new FileLabels(1, domain, () => undefined).get('/w/a')).toBe('untrusted')
    labels.set('/w/a', 'internal', true)
    expect(labels.get('/w/a')).toBe('internal')
    expect(labels.hasUntrusted()).toBe(false)
    await settle()
    expect(new FileLabels(1, domain, () => undefined).get('/w/a')).toBeUndefined()
    expect(failures).toEqual([])
  })

  it('reads the lowest label below a directory', async () => {
    const labels = new FileLabels(4, await openDomain(), () => undefined)
    expect(labels.lowestUnder('/w')).toBeUndefined()
    labels.set('/w/in/a', 'internal', true)
    expect(labels.lowestUnder('/w/')).toBe('internal')
    expect(labels.lowestUnder('/w/in/a/')).toBeUndefined()
    labels.set('/w/in/b', 'untrusted', true)
    expect(labels.lowestUnder('/w')).toBe('untrusted')
    expect(labels.lowestUnder('/other')).toBeUndefined()
  })

  it('reports a durable write that failed and keeps the label in memory', async () => {
    const domain = await openDomain()
    const failures: unknown[] = []
    const labels = new FileLabels(2, domain, (error) => { failures.push(error) })
    labels.set('/w/a', 'untrusted', true)
    await domain.close()
    labels.set('/w/b', 'untrusted', true)
    labels.set('/w/a', 'internal', true)
    await settle()
    expect(failures.length).toBeGreaterThan(0)
    expect(labels.get('/w/b')).toBe('untrusted')
    expect(labels.get('/w/a')).toBe('internal')
  })

  it('ignores a stored entry that is not held', async () => {
    const domain = await openDomain()
    await domain.table('untrusted').put('/w/gone', false)
    expect(new FileLabels(2, domain, () => undefined).get('/w/gone')).toBeUndefined()
  })
})
