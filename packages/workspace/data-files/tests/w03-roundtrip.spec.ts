/**
 * W03 25 MiB byte-verified round-trip test for `@moonweaveai/orsus-data-files`.
 */

import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/orsus-storage-json'
import SpaceRegistry from '@moonweaveai/orsus-space'
import type { DataAccess, DataResult, DataTarget } from '@moonweaveai/orsus-data-tree'
import { FilesAdapter } from '../src/adapter.ts'
import { fileDomainSpec } from '../src/spec.ts'
import type { Config } from '../src/index.ts'

const SIZE_25_MIB = 25 * 1024 * 1024
const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

function unwrap<T>(result: DataResult<T>): T {
  if (result.status !== 'resolved') throw new Error(JSON.stringify(result))
  return result.value
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

it('round-trips a 25 MiB binary file with exact SHA-256 verification and rejects stale version edits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'data-files-w03-25m-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const project = join(dir, 'project')
  await mkdir(project)
  const payload = Buffer.alloc(SIZE_25_MIB)
  for (let i = 0; i < payload.length; i += 4096) payload[i] = (i >>> 12) & 0xff
  payload[payload.length - 1] = 0x5a
  const expectedDigest = sha256(payload)
  await writeFile(join(project, 'archive.bin'), payload)

  const ctx = new Context()
  const backend = new JsonStorageBackend(join(dir, 'storage'))
  cleanup.push(() => backend.close())
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  ctx.provide('storageDomain', facility)
  ctx.storage.mount('domain', facility)
  cleanup.push(() => facility.closeAll())
  await ctx.plugin(SpaceRegistry)
  const space = await ctx.spaceRegistry.createSpace('Files25M', 'workspace')
  const mount = await ctx.spaceRegistry.attachMount(space.id, 'workspace', 'Project', null, hostname())
  ctx.provide('workspaceRegistry', { get: () => ({ path: project }) })

  const config: Config = {
    maxIndexBytes: 2 * 1024 * 1024,
    maxDirectoryEntries: 1000,
    maxListEntries: 100,
    maxReadBytes: SIZE_25_MIB,
    maxRetainedFileBytes: SIZE_25_MIB,
    maxRetainedBytes: 2 * SIZE_25_MIB,
    maxObjects: 1000,
    maxVersions: 1000,
    maxReceipts: 100,
  }
  const domain = await facility.open(fileDomainSpec)
  const adapter = new FilesAdapter(ctx, config, domain)
  cleanup.push(() => adapter.close())

  const access: DataAccess = { actorId: 'owner', scopes: [{ sourceKind: 'files', scopeId: mount.id }] }
  const root: DataTarget = { sourceKind: 'files', scopeId: mount.id, objectId: 'root' }
  const listed = unwrap(await adapter.list(access, root, { limit: 10 }))
  const fileObj = listed.items[0]
  if (fileObj === undefined) throw new Error('Expected archive.bin in mounted directory')

  const read = unwrap(await adapter.read(
    access,
    { target: fileObj.target, selection: { mode: 'current' } },
    { offset: 0, maxBytes: SIZE_25_MIB },
  ))
  expect(read.totalBytes).toBe(SIZE_25_MIB)
  expect(read.truncated).toBe(false)
  expect(read.encoding).toBe('base64')
  const roundTripped = Buffer.from(read.content, 'base64')
  expect(roundTripped.length).toBe(SIZE_25_MIB)
  expect(sha256(roundTripped)).toBe(expectedDigest)
  expect(sha256(await readFile(join(project, 'archive.bin')))).toBe(expectedDigest)

  // Stale expectedVersion edit fails cleanly with conflict and leaves all 25 MiB untouched.
  const conflict = await adapter.apply(
    access,
    { operationId: 'stale-edit', type: 'edit', target: fileObj.target, expectedVersion: 'stale-version', content: 'corrupt' },
    'req-stale',
  )
  expect(conflict.status).toBe('failed')
  expect(sha256(await readFile(join(project, 'archive.bin')))).toBe(expectedDigest)
})
