/** Reproducible diagnostic for authorized catalog paging compared with the same native source listing. */
import { performance } from 'node:perf_hooks'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import DataTree from '../src/index.ts'
import type { DataAccess, DataAdapter, DataObject, DataResult, DataTarget } from '../src/types.ts'

async function measure(): Promise<void> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(DataTree)
  const target = (id: string): DataTarget => ({ sourceKind: 'synthetic', scopeId: 'project', objectId: id })
  const objects: DataObject[] = Array.from({ length: 1000 }, (_, index) => ({ target: target(String(index)),
    name: `file-${index}.txt`, kind: 'file', parent: target('root'), version: { target: target(String(index)), versionId: `v-${index}`, createdAt: index, availability: 'metadata-only', retention: 'observed' } }))
  const access: DataAccess = { actorId: 'owner', scopes: [{ sourceKind: 'synthetic', scopeId: 'project' }] }
  const unavailable = async (): Promise<DataResult<never>> => ({ status: 'unsupported', message: 'Listing diagnostic source' })
  const adapter: DataAdapter = {
    sourceKind: 'synthetic',
    capabilities: { read: true, write: false, atomicReplace: false, conditionalWrite: false,
      rename: false, watch: false, historicalRead: false, contentSnapshot: false, stableIdentity: true, streaming: false },
    authorize: async () => true,
    stat: unavailable, read: unavailable, history: unavailable,
    list: async (_access, _target, options) => ({ status: 'resolved', value: { items: objects.slice(Number(options.cursor), Number(options.cursor) + options.limit), revision: 'tree-1', completeness: 'complete' } }),
  }
  const dispose = ctx.dataTree.register(adapter)
  try {
    const phases: {
      phase: string
      milliseconds: number
      heapBefore: number
      heapAfter: number
      peakResidentBytes: number
    }[] = []
    for (const phase of ['native', 'catalog-initial', 'catalog-warm']) {
      globalThis.gc?.()
      const heapBefore = process.memoryUsage().heapUsed
      const start = performance.now()
      for (let pass = 0; pass < 10; pass++) for (let offset = 0; offset < 1000; offset += 100) {
        const options = { limit: 100, cursor: String(offset) }
        if (phase === 'native') await adapter.list(access, target('root'), options)
        else await ctx.dataTree.query(access, target('root'), options)
      }
      const milliseconds = performance.now() - start
      globalThis.gc?.()
      phases.push({ phase, milliseconds, heapBefore, heapAfter: process.memoryUsage().heapUsed,
        peakResidentBytes: process.resourceUsage().maxRSS * 1024 })
    }
    process.stdout.write(`${JSON.stringify({ node: process.version, platform: process.platform, objects: objects.length, pagesPerPhase: 100, pageSize: 100, phases }, null, 2)}\n`)
  } finally {
    await dispose()
    await ctx.fiber.dispose()
  }
}
void measure().catch((error: unknown) => { process.stderr.write(`${String(error)}\n`); process.exitCode = 1 })
