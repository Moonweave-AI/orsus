/** Threshold-free diagnostic compiled into a plain-Node worker over real mounted files and JSON-domain storage. */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { cpus, hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import type { DataAccess, DataContent, DataObject, DataResult, DataTarget } from '@moonweaveai/cantilune-data-tree/types'
import { FilesAdapter } from '../src/adapter.ts'
import { fileDomainSpec } from '../src/spec.ts'
import type { Config } from '../src/index.ts'

const SAMPLES = 3
const GROUPS = 10
const SUBDIRECTORIES = 10
const FILES_PER_DIRECTORY = 10
const SMALL_BYTES = 128
const LARGE_BYTES = 8 * 1024 * 1024
const MUTATIONS = 20
const PAGE_SIZE = 25

interface Timing {
  phase: string
  milliseconds: number
  cpuMilliseconds: number
  heapBeforeBytes: number
  heapAfterGcBytes: number
  rssBeforeBytes: number
  rssAfterGcBytes: number
  sampledPeakHeapBytes: number
  sampledPeakRssBytes: number
}
interface MutationTiming { mutationMilliseconds: number; reconcileMilliseconds: number; catchUpMilliseconds: number }

function value<T>(result: DataResult<T>): T {
  if (result.status !== 'resolved') throw new Error(`source result: ${result.status}`)
  return result.value
}
function current(target: DataTarget) { return { target, selection: { mode: 'current' as const } } }
function bytesOf(content: DataContent): Buffer { return Buffer.from(content.content, content.encoding === 'base64' ? 'base64' : 'utf8') }
function requireCondition(condition: boolean, message: string): void { if (!condition) throw new Error(message) }
function collect(): void {
  if (globalThis.gc === undefined) throw new Error('Run the compiled diagnostic with node --expose-gc.')
  globalThis.gc()
}

async function sample(directory: string) {
  const project = join(directory, 'project')
  const ctx = new Context()
  const backend = new JsonStorageBackend(join(directory, 'storage'))
  const facility = new DomainFacility(ctx, { backend: 'json' })
  let adapter: FilesAdapter | undefined
  let activePhase = 'fixture'
  const timings: Timing[] = []
  const mutations: MutationTiming[] = []
  let failureCount = 0
  const failures: string[] = []
  let retainedRead: DataContent | undefined
  let directoriesObserved = 0
  let filesObserved = 0
  let listCalls = 0
  let readCalls = 0
  const measure = async <T>(phase: string, operation: () => Promise<T>): Promise<T> => {
    activePhase = phase
    collect()
    const before = process.memoryUsage()
    let sampledPeakHeapBytes = before.heapUsed, sampledPeakRssBytes = before.rss
    const sampler = setInterval(() => {
      const memory = process.memoryUsage()
      sampledPeakHeapBytes = Math.max(sampledPeakHeapBytes, memory.heapUsed)
      sampledPeakRssBytes = Math.max(sampledPeakRssBytes, memory.rss)
    }, 10)
    const cpuBefore = process.cpuUsage()
    const start = performance.now()
    try {
      const result = await operation()
      const milliseconds = performance.now() - start
      const cpu = process.cpuUsage(cpuBefore)
      const endpoint = process.memoryUsage()
      sampledPeakHeapBytes = Math.max(sampledPeakHeapBytes, endpoint.heapUsed)
      sampledPeakRssBytes = Math.max(sampledPeakRssBytes, endpoint.rss)
      collect()
      const after = process.memoryUsage()
      timings.push({ phase, milliseconds, cpuMilliseconds: (cpu.user + cpu.system) / 1000,
        heapBeforeBytes: before.heapUsed, heapAfterGcBytes: after.heapUsed,
        rssBeforeBytes: before.rss, rssAfterGcBytes: after.rss, sampledPeakHeapBytes, sampledPeakRssBytes })
      return result
    } finally { clearInterval(sampler) }
  }
  try {
    await mkdir(project)
    const payload = 'generated-small-file:'.padEnd(SMALL_BYTES, '#')
    for (let group = 0; group < GROUPS; group += 1) for (let subdirectory = 0; subdirectory < SUBDIRECTORIES; subdirectory += 1) {
      const leaf = join(project, `group-${group}`, `nested-${subdirectory}`)
      await mkdir(leaf, { recursive: true })
      for (let file = 0; file < FILES_PER_DIRECTORY; file += 1) await writeFile(join(leaf, `file-${file}.txt`), payload)
    }
    await writeFile(join(project, 'large.bin'), Buffer.alloc(LARGE_BYTES, 0xa5))
    await ctx.plugin(Storage)
    ctx.storage.backend.register('json', backend)
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(SpaceRegistry)
    const space = await ctx.spaceRegistry.createSpace('Generated performance fixture', 'workspace')
    const mount = await ctx.spaceRegistry.attachMount(space.id, 'workspace', 'Generated files', null, hostname())
    ctx.provide('workspaceRegistry', { get: () => ({ path: project }) })
    const config: Config = { maxIndexBytes: 32 * 1024 * 1024, maxDirectoryEntries: 2000, maxListEntries: PAGE_SIZE,
      maxReadBytes: LARGE_BYTES, maxRetainedFileBytes: LARGE_BYTES, maxRetainedBytes: 16 * 1024 * 1024,
      maxObjects: 5000, maxVersions: 10_000, maxReceipts: 100 }
    const domain = await facility.open(fileDomainSpec)
    const source = new FilesAdapter(ctx, config, domain)
    adapter = source
    const access: DataAccess = { actorId: 'owner', scopes: [{ sourceKind: 'files', scopeId: mount.id }] }
    const root: DataTarget = { sourceKind: 'files', scopeId: mount.id, objectId: 'root' }
    const list = async (target: DataTarget): Promise<DataObject[]> => {
      const children: DataObject[] = []
      let cursor: string | undefined
      do {
        listCalls += 1
        const page = value(await source.list(access, target, { limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) }))
        requireCondition(page.completeness === 'complete', 'directory reconciliation was incomplete')
        children.push(...page.items)
        cursor = page.nextCursor
      } while (cursor !== undefined)
      return children
    }
    const walk = async (): Promise<DataObject[]> => {
      const pending = [root]
      const objects: DataObject[] = []
      for (let offset = 0; offset < pending.length; offset += 1) {
        const target = pending[offset]
        if (target === undefined) throw new Error('missing queued directory')
        const children = await list(target)
        objects.push(...children)
        pending.push(...children.filter(object => object.kind === 'container').map(object => object.target))
      }
      directoriesObserved = pending.length
      filesObserved = objects.filter(object => object.kind === 'file').length
      requireCondition(filesObserved === GROUPS * SUBDIRECTORIES * FILES_PER_DIRECTORY + 1, 'file count did not match the generated corpus')
      return objects
    }
    const indexed = await measure('cold-index-enumeration', walk)
    for (let pass = 0; pass < 3; pass += 1) await measure('warm-tree-enumeration', walk)
    const large = indexed.find(object => object.path === 'large.bin')
    const leaf = indexed.find(object => object.path === 'group-0/nested-0')
    if (large === undefined || leaf === undefined) throw new Error('the generated measurement targets were not indexed')
    for (let pass = 0; pass < 3; pass += 1) {
      readCalls += 1
      retainedRead = await measure('large-file-read', async () => value(await source.read(access, current(large.target), {
        offset: 0, maxBytes: LARGE_BYTES,
      })))
      const actual = bytesOf(retainedRead)
      requireCondition(actual.length === LARGE_BYTES && actual.every(byte => byte === 0xa5), 'large-file bytes did not match')
      requireCondition(retainedRead.object.version.digest === createHash('sha256').update(actual).digest('hex'), 'large-file digest did not match')
    }
    await measure('external-change-reconciliation', async () => {
      let name = 'file-0.txt'
      for (let iteration = 0; iteration < MUTATIONS; iteration += 1) {
        const nextName = name === 'file-0.txt' ? 'externally-renamed.txt' : 'file-0.txt'
        const expected = `external-change-${iteration}:`.padEnd(SMALL_BYTES, '#')
        const start = performance.now()
        await rename(join(project, 'group-0/nested-0', name), join(project, 'group-0/nested-0', nextName))
        await writeFile(join(project, 'group-0/nested-0', nextName), expected)
        const sourceWritten = performance.now()
        const children = await list(leaf.target)
        const changed = children.find(object => object.name === nextName)
        requireCondition(changed !== undefined && !children.some(object => object.name === name), 'the index did not catch up to the external rename')
        if (changed === undefined) throw new Error('the changed source was not indexed')
        readCalls += 1
        const content = value(await source.read(access, current(changed.target), { offset: 0, maxBytes: SMALL_BYTES }))
        requireCondition(bytesOf(content).toString('utf8') === expected, 'the index did not catch up to the external rewrite')
        const complete = performance.now()
        mutations.push({ mutationMilliseconds: sourceWritten - start, reconcileMilliseconds: complete - sourceWritten,
          catchUpMilliseconds: complete - start })
        name = nextName
      }
    })
  } catch (error) {
    failureCount += 1
    failures.push(`${activePhase}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    await adapter?.close()
    await facility.closeAll()
    await ctx.fiber.dispose()
    await backend.close()
  }
  return { failureCount, failures, directoriesObserved, filesObserved, listCalls, readCalls, timings, mutations,
    heldReadBytes: retainedRead?.totalBytes ?? 0, wholeProcessPeakRssBytes: process.resourceUsage().maxRSS * 1024 }
}

function summary(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right)
  return { samples: values.length, minimum: sorted[0] ?? null, median: sorted[Math.floor(sorted.length / 2)] ?? null,
    p95: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? null, maximum: sorted.at(-1) ?? null }
}

if (process.argv[2] === '--sample') {
  const directory = process.argv[3]
  if (directory === undefined) throw new Error('The parent diagnostic must allocate the worker fixture directory.')
  const result = await sample(directory)
  process.stdout.write(`${JSON.stringify(result)}\n`)
  if (result.failureCount > 0) process.exitCode = 1
} else {
  const samples: Awaited<ReturnType<typeof sample>>[] = []
  for (let index = 0; index < SAMPLES; index += 1) {
    const directory = await mkdtemp(join(tmpdir(), 'data-files-perf-'))
    try {
      const child = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), '--sample', directory], {
        encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024,
      })
      if (child.error !== undefined) throw child.error
      if (child.signal !== null || child.status !== 0) throw new Error(`measurement worker failed: ${child.signal ?? child.status}; ${child.stdout}; ${child.stderr}`)
      samples.push(JSON.parse(child.stdout) as Awaited<ReturnType<typeof sample>>)
    } finally { await rm(directory, { recursive: true, force: true }) }
  }
  const phases = ['cold-index-enumeration', 'warm-tree-enumeration', 'large-file-read', 'external-change-reconciliation']
  process.stdout.write(`${JSON.stringify({
    node: process.version, platform: process.platform, architecture: process.arch, cpu: cpus()[0]?.model, logicalCpus: cpus().length,
    workload: { samples: SAMPLES, smallFiles: GROUPS * SUBDIRECTORIES * FILES_PER_DIRECTORY, smallFileBytes: SMALL_BYTES,
      directoryDepth: 3, largeFileBytes: LARGE_BYTES, mutationsPerSample: MUTATIONS, pageSize: PAGE_SIZE },
    measurement: {
      entry: 'compiled real FilesAdapter, real mounted disk, Space authorization and JSON-domain publications',
      cold: 'empty adapter index; filesystem cache may be warm from fixture creation',
      retained: 'adapter index and the final 8 MiB base64 read remain reachable at memory endpoints',
      memory: 'forced GC before/after phases; 10 ms sampled heap/RSS; whole-process maxRSS includes fixture setup',
      catchUp: 'external rename and rewrite through direct listing, source read and byte verification; watcher notifications are not used',
      exclusions: 'fixture setup/teardown, post-read digest assertions, UI, model/network, concurrent sessions, long pages, production performance thresholds',
    },
    failureCount: samples.reduce((total, result) => total + result.failureCount, 0),
    latencyMilliseconds: Object.fromEntries(phases.map(phase => [phase,
      summary(samples.flatMap(result => result.timings.filter(timing => timing.phase === phase).map(timing => timing.milliseconds)))])),
    catchUpMilliseconds: summary(samples.flatMap(result => result.mutations.map(mutation => mutation.catchUpMilliseconds))),
    reconcileMilliseconds: summary(samples.flatMap(result => result.mutations.map(mutation => mutation.reconcileMilliseconds))),
    samples,
  }, null, 2)}\n`)
}
