/** Opt-in migration audit of a copied product ledger; never opens the live Desktop home. */
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import { expect, it } from 'vitest'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import SpaceRegistry from '../src/index.ts'

const auditRoot = process.env['CANTILUNE_RELATION_AUDIT_ROOT']
const ledger = z.object({ unit: z.object({ version: z.number() }), tables: z.record(z.string(), z.record(z.string(), z.unknown())) })
const nativeRun = z.object({ id: z.string(), projectId: z.string(), spaceId: z.string(), authorizer: z.string(),
  phase: z.string(), createdAt: z.string(), planVersion: z.number(), milestoneTasks: z.record(z.string(), z.string()),
  deliveryTaskId: z.string().nullable(), limits: z.object({ maxAttemptsPerTask: z.number() }) })
const nativeLedger = z.object({ tables: z.object({ runs: z.record(z.string(), nativeRun) }) })

it.skipIf(auditRoot === undefined)('preserves immutable delivery facts and is idempotent across retained verification adoption and restart', async () => {
  if (auditRoot === undefined) throw new Error('An isolated audit directory is required')
  const directory = await mkdtemp(join(tmpdir(), 'cantilune-retained-relations-'))
  const original = await readFile(join(auditRoot, 'before', 'space.json'), 'utf8')
  const before = ledger.parse(JSON.parse(original))
  const runs = Object.values(nativeLedger.parse(JSON.parse(await readFile(join(auditRoot, 'before', 'native_project_runs.json'), 'utf8'))).tables.runs)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  const contexts: Context[] = [], backends: JsonStorageBackend[] = []
  const open = async () => {
    const backend = new JsonStorageBackend(directory); backends.push(backend)
    const ctx = new Context(); contexts.push(ctx)
    await ctx.plugin(Storage)
    ctx.storage.backend.register('json', backend)
    const facility = new DomainFacility(ctx, { backend: 'json', routes: {} })
    ctx.storage.mount('domain', facility); ctx.provide('storageDomain', facility)
    await ctx.plugin(SpaceRegistry)
    return ctx.spaceRegistry
  }
  const adopt = async (registry: SpaceRegistry) => {
    for (const run of runs) {
      const values = [...Object.entries(run.milestoneTasks).map(([milestoneId, taskId]) => ({ milestoneId, taskId })),
        ...(run.deliveryTaskId === null ? [] : [{ milestoneId: null, taskId: run.deliveryTaskId }])]
      for (const item of values) await registry.adoptLegacyVerification({ projectId: run.projectId, projectRunId: run.id,
        taskId: item.taskId, milestoneId: item.milestoneId, planVersion: run.planVersion,
        maxAttempts: run.limits.maxAttemptsPerTask, actorId: run.authorizer,
        state: run.phase === 'completed' ? 'completed' : run.phase === 'cancelled' ? 'cancelled' : 'active' })
    }
  }
  try {
    await copyFile(join(auditRoot, 'before', 'space.json'), join(directory, 'space.json'))
    const registry = await open()
    await adopt(registry)
    const first = ledger.parse(JSON.parse(await readFile(join(directory, 'space.json'), 'utf8')))
    for (const table of ['pages', 'revisions', 'task_meta', 'acceptances', 'task_evidence_candidates', 'delivery_acceptances', 'structured_plans']) {
      expect(first.tables[table], `${table} must retain its exact original values`).toEqual(before.tables[table])
    }
    const projects = [...new Map(runs.map(run => [run.projectId, run])).values()].map((run) => {
      const overview = registry.projectOverview(run.projectId, run.authorizer)
      const navigation = new Set(registry.ordinaryNavigationPageIds(run.spaceId, run.authorizer))
      const snapshot = registry.snapshot(run.spaceId, run.authorizer)
      return { projectId: run.projectId, taskCount: overview.taskIds.length,
        visibleChildren: snapshot.pages.filter(page => page.parentId === run.projectId && navigation.has(page.id))
          .map(page => ({ id: page.id, kind: page.kind })),
        targets: registry.verificationTargets(run.projectId, run.authorizer)
          .map(target => ({ id: target.id, pageId: target.pageId, kind: target.kind, currentCase: target.currentCase })),
        canonicalRelations: snapshot.references.length, historicalRegistrations: Object.keys(before.tables['references'] ?? {}).length }
    })
    await adopt(registry)
    expect(ledger.parse(JSON.parse(await readFile(join(directory, 'space.json'), 'utf8')))).toEqual(first)
    await contexts[0]!.fiber.dispose(); await backends[0]!.close()
    const reopened = await open()
    await adopt(reopened)
    expect(ledger.parse(JSON.parse(await readFile(join(directory, 'space.json'), 'utf8')))).toEqual(first)
    await writeFile(join(auditRoot, 'dry-run-report.json'), `${JSON.stringify({ migratedVersion: first.unit.version,
      sourceSha256: createHash('sha256').update(original).digest('hex'), immutableTablesUnchanged: true,
      repeatAdoptionUnchanged: true, restartUnchanged: true, projects }, null, 2)}\n`)
    await copyFile(join(directory, 'space.json'), join(auditRoot, 'migrated-space.json'))
  } finally {
    for (const ctx of contexts.reverse()) await ctx.fiber.dispose()
    for (const backend of backends.reverse()) await backend.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 60_000)
