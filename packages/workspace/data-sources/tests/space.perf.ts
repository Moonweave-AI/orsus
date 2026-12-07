/**
 * Reproduce with `node --import tsx/esm packages/workspace/data-sources/tests/space.perf.ts` after build:artifacts.
 * The bootstrap transpiles this diagnostic into a private temporary ESM file and runs a fresh plain-Node child.
 *
 * Measurement card: production SpaceRegistry, spaceAdapter, and DataTree use private on-disk SQLite storage.
 * A fixed synthetic 1 MiB page supplies one initial revision and 20 conditional updates. Timed phases cover exact
 * pinned 64 KiB byte windows, 20 metadata/query pairs, write-to-observation completion, and four concurrent scoped
 * readers in one Host process. Setup and module evaluation are excluded. Full source history remains reachable
 * through each memory endpoint; explicit GC separates retained heap from cumulative whole-process peak RSS.
 * This threshold-free diagnostic measures current costs; it defines no CI budget or optimization comparison.
 * Functional expectations remain in space.spec.ts and data-tree/tests/data-tree.spec.ts.
 * Exclusions: browser/transport/model/network latency, real native Agent Sessions, multiple Hosts, remote stores,
 * constrained-heap runs, and SQLite process-crash recovery. All bytes and identities are synthetic; user data is unused.
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { SqliteStorageBackend } from '@moonweaveai/cantilune-storage-sqlite'
import DataTree from '@moonweaveai/cantilune-data-tree'
import type { DataAccess, DataReference, DataResult, DataTarget } from '@moonweaveai/cantilune-data-tree'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import { spaceAdapter } from '../lib/types/space.js'

const PAGE_BYTES = 1024 * 1024
const WINDOW_BYTES = 64 * 1024
const REVISION_COUNT = 20
const QUERY_PAIRS = 20
const READERS = 4

interface MemorySample {
  readonly heapUsed: number
  readonly rss: number
  readonly cumulativePeakRss: number
}
interface Phase {
  readonly name: string
  readonly samplesMilliseconds: readonly number[]
  readonly wallMilliseconds: number
  readonly memoryBefore: MemorySample
  readonly memoryAfter: MemorySample
}

function memory(): MemorySample {
  if (globalThis.gc === undefined) throw new Error('Measured child requires --expose-gc')
  globalThis.gc()
  return { heapUsed: process.memoryUsage().heapUsed, rss: process.memoryUsage().rss,
    cumulativePeakRss: process.resourceUsage().maxRSS * 1024 }
}
function digest(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex') }
function value<T>(result: DataResult<T>, label: string): T {
  if (result.status !== 'resolved') throw new Error(`${label}: ${result.status}`)
  return result.value
}
function summary(samples: readonly number[]): { mean: number; minimum: number; median: number; maximum: number } | null {
  if (samples.length === 0) return null
  const sorted = [...samples].sort((a, b) => a - b)
  return { mean: samples.reduce((sum, item) => sum + item, 0) / samples.length,
    minimum: Math.min(...samples), median: sorted[Math.floor(sorted.length / 2)] ?? 0, maximum: Math.max(...samples) }
}

async function measure(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-space-data-perf-'))
  const ctx = new Context()
  const phases: Phase[] = []
  const failures: { phase: string; reason: string }[] = []
  const setupAt = performance.now()
  try {
    await ctx.plugin(Storage)
    const backend = new SqliteStorageBackend({ path: join(root, 'data.sqlite'), journalMode: 'wal' })
    ctx.storage.backend.register('diagnostic', backend)
    ctx.effect(() => async () => { await backend.close() })
    const facility = new DomainFacility(ctx, { backend: 'diagnostic' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    ctx.effect(() => async () => { await facility.closeAll() })
    await ctx.plugin(SpaceRegistry)
    await ctx.plugin(DataTree, { maxReadBytes: WINDOW_BYTES, maxResultBytes: 4 * 1024 * 1024 })
    const registry = ctx.spaceRegistry
    const space = await registry.createSpace('Synthetic long-page diagnostic')
    const line = 'Synthetic page row 0123456789 abcdefghijklmnopqrstuvwxyz.\n'
    const original = line.repeat(Math.ceil(PAGE_BYTES / line.length)).slice(0, PAGE_BYTES)
    const expected = Buffer.from(original)
    const page = await registry.createPage({ spaceId: space.id, title: 'Synthetic long page', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: original, actorId: 'owner' })
    const tree = ctx.dataTree
    const remove = tree.register(spaceAdapter(ctx))
    ctx.effect(() => remove)
    const target: DataTarget = { sourceKind: 'space', scopeId: space.id, objectId: page.page.id }
    const rootTarget: DataTarget = { ...target, objectId: 'root' }
    const current: DataReference = { target, selection: { mode: 'current' } }
    const pinned: DataReference = { target, selection: { mode: 'pinned', versionId: page.revision.id } }
    const access: DataAccess = { actorId: 'owner', scopes: [{ sourceKind: 'space', scopeId: space.id }] }
    const setupMilliseconds = performance.now() - setupAt

    const phase = async (name: string, work: (samples: number[]) => Promise<void>): Promise<void> => {
      const memoryBefore = memory()
      const samples: number[] = []
      const start = performance.now()
      try { await work(samples) } catch (error) { failures.push({ phase: name, reason: String(error) }) }
      const wallMilliseconds = performance.now() - start
      phases.push({ name, samplesMilliseconds: samples, wallMilliseconds, memoryBefore, memoryAfter: memory() })
    }
    const exactRead = async (caller: DataAccess): Promise<void> => {
      const observed = createHash('sha256')
      for (let offset = 0; offset < expected.length; offset += WINDOW_BYTES) {
        const read = value(await tree.read(caller, pinned, { offset, maxBytes: WINDOW_BYTES }), 'pinned byte read')
        const bytes = Buffer.from(read.content, read.encoding === 'base64' ? 'base64' : 'utf8')
        if (read.offset !== offset || read.totalBytes !== PAGE_BYTES
          || !bytes.equals(expected.subarray(offset, offset + WINDOW_BYTES))) throw new Error('Exact byte window mismatch')
        observed.update(bytes)
      }
      if (observed.digest('hex') !== digest(expected)) throw new Error('Pinned full-content digest mismatch')
    }

    await phase('initial-exact-pinned-read', async (samples) => {
      const start = performance.now()
      await exactRead(access)
      samples.push(performance.now() - start)
    })
    await phase('metadata-and-root-query', async (samples) => {
      for (let index = 0; index < QUERY_PAIRS; index++) {
        const start = performance.now()
        value(await tree.resolve(access, current), 'metadata resolve')
        const listed = value(await tree.query(access, rootTarget, { limit: 100 }), 'root query')
        if (!listed.items.some(item => item.target.objectId === target.objectId)) throw new Error('Page absent from root query')
        samples.push(performance.now() - start)
      }
    })
    const catchUpSamples: number[] = []
    await phase('conditional-one-mib-edits', async (samples) => {
      let cursor = 0
      for (let index = 1; index <= REVISION_COUNT; index++) {
        const head = value(await tree.resolve(access, current), 'edit precondition')
        const prefix = `Synthetic revision ${String(index).padStart(2, '0')}\n`
        const content = prefix + original.slice(prefix.length)
        const start = performance.now()
        const receipt = value(await tree.apply(access, { requestId: `diagnostic-${index}`, operations: [{
          operationId: 'edit', type: 'edit', target, expectedVersion: head.version.versionId, content,
        }] }), 'conditional edit')
        if (receipt.status !== 'complete') throw new Error(`Edit receipt: ${receipt.status}`)
        samples.push(performance.now() - start)
        const catchUpAt = performance.now()
        const observed = value(await tree.observe(access, rootTarget, { after: cursor, limit: 100 }), 'observation catch-up')
        if (!observed.items.some(item => item.target.objectId === target.objectId && item.kind === 'changed')) {
          throw new Error('Completed edit absent from durable change observation')
        }
        cursor = Number(observed.revision)
        catchUpSamples.push(performance.now() - catchUpAt)
      }
    })
    await phase('four-concurrent-scoped-pinned-readers', async (samples) => {
      const settled = await Promise.allSettled(Array.from({ length: READERS }, async (_, index) => {
        const caller: DataAccess = { ...access, workingSet: [target], sessionId: `synthetic-reader-${index}` }
        const start = performance.now()
        await exactRead(caller)
        return performance.now() - start
      }))
      for (const [index, result] of settled.entries()) {
        if (result.status === 'fulfilled') samples.push(result.value)
        else failures.push({ phase: `scoped-reader-${index}`, reason: String(result.reason) })
      }
    })
    const retainedRevisions = registry.pageRevisions(page.page.id, 'owner', 100, null).items.length
    if (retainedRevisions !== REVISION_COUNT + 1) failures.push({ phase: 'retained-history', reason: 'Revision count mismatch' })
    process.stdout.write(`${JSON.stringify({ node: process.version, platform: process.platform, storage: 'private on-disk SQLite WAL',
      pageBytes: PAGE_BYTES, readWindowBytes: WINDOW_BYTES, newRevisions: REVISION_COUNT, retainedRevisions,
      queryPairs: QUERY_PAIRS, concurrentReaders: READERS, maxResultBytes: 4 * 1024 * 1024, setupMilliseconds,
      phases: phases.map(item => ({ ...item, latencyMilliseconds: summary(item.samplesMilliseconds) })),
      observationCatchUp: { samplesMilliseconds: catchUpSamples, latencyMilliseconds: summary(catchUpSamples) },
      failureCount: failures.length, failures,
      exclusions: ['browser and transport', 'model and network', 'native Agent Session lifecycle', 'multiple Hosts',
        'remote storage', 'constrained heaps', 'process-crash recovery'],
    }, null, 2)}\n`)
    if (failures.length > 0) process.exitCode = 1
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--built-worker')) { await measure(); return }
  const { default: ts } = await import('typescript')
  const path = join(dirname(import.meta.filename), `.space-perf-${randomUUID()}.mjs`)
  const source = await readFile(import.meta.filename, 'utf8')
  let compiled = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true,
  } }).outputText
  const packageRoots = {
    '@moonweaveai/cordis': '../../../../vendor/cordis',
    '@moonweaveai/cantilune-storage': '../../../storage/storage',
    '@moonweaveai/cantilune-storage-domain': '../../../storage/storage-domain',
    '@moonweaveai/cantilune-storage-sqlite': '../../../storage/storage-sqlite',
    '@moonweaveai/cantilune-data-tree': '../../data-tree',
    '@moonweaveai/cantilune-space': '../../space',
  }
  for (const [specifier, location] of Object.entries(packageRoots)) {
    const require = createRequire(join(resolve(dirname(import.meta.filename), location), 'package.json'))
    const builtEntry = pathToFileURL(require.resolve(specifier)).href
    compiled = compiled.replaceAll(`from '${specifier}'`, `from '${builtEntry}'`)
  }
  await writeFile(path, compiled, { flag: 'wx', mode: 0o600 })
  try {
    const child = spawnSync(process.execPath, ['--expose-gc', path, '--built-worker'], {
      encoding: 'utf8', timeout: 180_000, maxBuffer: 2 * 1024 * 1024,
    })
    process.stdout.write(child.stdout)
    process.stderr.write(child.stderr)
    if (child.error !== undefined) throw child.error
    if (child.signal !== null) throw new Error(`Measured child terminated by ${child.signal}`)
    process.exitCode = child.status ?? 1
  } finally { await rm(path) }
}
void main().catch((error: unknown) => { process.stderr.write(`${String(error)}\n`); process.exitCode = 1 })
