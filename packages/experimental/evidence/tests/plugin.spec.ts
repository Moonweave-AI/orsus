/** Plugin wiring: the module as a plugin, restart recovery of runs, and a ledger whose run row has vanished. */

import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain, createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { afterEach, describe, expect, it } from 'vitest'
import * as evidencePlugin from '../src/index.ts'
import { Config, EvidenceServiceImpl, hashContent, openEvidenceDomain } from '../src/index.ts'
import { bootEvidence, claimInput, completeRun, rejectedWith, type BootedEvidence } from './support/harness.ts'

let booted: BootedEvidence | undefined
let context: Context | undefined

afterEach(async () => {
  await booted?.dispose()
  await context?.fiber.dispose()
  booted = undefined
  context = undefined
})

describe('evidence plugin', () => {
  it('mounts from the module over the production clock and run ids', async () => {
    context = new Context()
    await mountMemoryStorageDomain(context)
    await context.plugin(evidencePlugin, Config({}))

    const run = await context.evidence.recordRun({ command: 'make eval' })
    expect(run.id).toMatch(/^run-[0-9a-f-]{36}$/)
    expect(context.evidence.getRun(run.id)).toEqual(run)
    expect(evidencePlugin.name).toBe('evidence')
    expect(evidencePlugin.inject).toEqual(['storageDomain'])
  })

  it('fails at load when the default query limit exceeds the maximum, a limit is not positive, or rerunMetricsPath is invalid', async () => {
    context = new Context()
    await mountMemoryStorageDomain(context)
    await expect(context.plugin(evidencePlugin, Config({ defaultQueryLimit: 10, maxQueryLimit: 5 }))).rejects.toThrow('defaultQueryLimit must not exceed maxQueryLimit')
    await expect(context.plugin(evidencePlugin, Config({ rerunMetricsPath: '../escape.json' }))).rejects.toThrow('rerunMetricsPath')
    await expect(context.plugin(evidencePlugin, Config({ rerunMetricsPath: '   ' }))).rejects.toThrow('rerunMetricsPath')
    expect(() => Config({ maxToolSources: 0 })).toThrow('maxToolSources')
    expect(context.get('evidence')).toBeUndefined()
  })

  it('closes the acquired evidence domain if disposed while openEvidenceDomain is still pending (finding 6)', async () => {
    context = new Context()
    const { facility } = await mountMemoryStorageDomain(context)
    const realOpen = facility.open.bind(facility)
    const gate = Promise.withResolvers<undefined>()
    let intercepted = false
    facility.open = (async (spec) => {
      const opened = await realOpen(spec)
      if (!intercepted) {
        intercepted = true
        await gate.promise
      }
      return opened
    })

    const fiber = context.plugin(evidencePlugin, Config({}))
    // Let openEvidenceDomain acquire the domain and pause on the gate.
    await Promise.resolve()
    await Promise.resolve()
    const disposing = fiber.dispose()
    gate.resolve(undefined)
    await disposing
    facility.open = realOpen

    // Reopening the `evidence` domain on the same live storage facility must succeed without `already-open`.
    await context.plugin(evidencePlugin, Config({}))
    expect(context.get('evidence')).toBeDefined()
    const run = await context.evidence.recordRun({ command: 'make eval' })
    expect(context.evidence.getRun(run.id)).toEqual(run)
  })

  it('provides the claim descriptions that present shows, and withdraws them with the ledger', async () => {
    booted = await bootEvidence()
    const claim = await booted.evidence.addClaim(claimInput('Shown with a report.'))
    expect(booted.ctx.claimReports.describe([claim.id])).toEqual([{ id: claim.id, text: 'Shown with a report.', status: 'unverified', sources: [] }])
    const { ctx } = booted
    await booted.dispose()
    expect(ctx.get('claimReports')).toBeUndefined()
  })

  it('keeps runs and result claims across a restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await bootEvidence({ media })
    const run = await first.evidence.recordRun(completeRun())
    const source = await first.evidence.addSource({ kind: 'experiment-run', locator: run.id, contentHash: hashContent('run') })
    const claim = await first.evidence.addClaim(claimInput('Result survives.', { kind: 'result', sources: [{ sourceId: source.id }] }))
    await first.dispose()

    booted = await bootEvidence({ media })
    expect(booted.evidence.getRun(run.id)).toEqual(run)
    expect(booted.evidence.exportProvJsonLd({ claimIds: [claim.id] })['@graph']).toHaveLength(4)
  })

  it('fails loudly when a stored run source names a missing run row', async () => {
    context = new Context()
    const { facility } = await mountMemoryStorageDomain(context)
    const domain = await openEvidenceDomain(facility)
    const service = new EvidenceServiceImpl({
      domain,
      limits: {
        maxClaimTextChars: 100,
        maxExcerptChars: 100,
        maxLocatorChars: 100,
        maxFieldChars: 100,
        agentPathPrefixes: [],
        sensitiveParams: [],
      },
      clock: createFakeClock(new Date(1_700_000_000_000)),
    })
    const run = await service.recordRun(completeRun())
    const source = await service.addSource({ kind: 'experiment-run', locator: run.id, contentHash: hashContent('run') })
    const claim = await service.addClaim(claimInput('Backed by a run.', { kind: 'hypothesis', sources: [{ sourceId: source.id }] }))
    await domain.table('runs').delete(run.id)

    const draft = claimInput('Needs the lost run.', { kind: 'result', sources: [{ sourceId: source.id }] })
    const error = await rejectedWith(service.addClaim(draft), 'EVIDENCE_RUN_NOT_FOUND')
    expect(error.runId).toBe(run.id)
    expect(() => service.exportProvJsonLd({ claimIds: [claim.id] })).toThrow(expect.objectContaining({ code: 'EVIDENCE_RUN_NOT_FOUND' }))
    expect(error.message).not.toContain(run.id)
    await domain.table('sources').delete(source.id)
    expect(() => service.exportBibTeX({ claimIds: [claim.id] })).toThrow(expect.objectContaining({ code: 'EVIDENCE_SOURCE_NOT_FOUND' }))
    await service.dispose()
    await domain.close()
  })
})
