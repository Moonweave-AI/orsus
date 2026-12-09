/**
 * On-disk synthetic memory diagnostic. Compile this file with workspace imports external, then run under plain Node.
 * Each child owns one database and reports raw timings, synthetic retrieval labels, correctness, and GC-retained memory.
 * This is not a calibrated CI gate or an external-model quality benchmark.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import { ResidentId, type FactId, type MemoryWrite } from '@moonweaveai/orsus-experimental-memory'
import SqliteMemory, { type Config, type MemorySqliteOptions, LOCAL_SEMANTIC_MODEL } from '@moonweaveai/orsus-experimental-memory-sqlite'
import { SessionId } from '@moonweaveai/orsus-session'
import { LABELLED_FACTS, RETRIEVAL_CASES } from './backend-evaluation/fixtures.ts'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 20)
const READER = ResidentId('synthetic-reader')
const FOREIGN = ResidentId('synthetic-foreign')
const CHECKER = ResidentId('synthetic-correctness')
const ACTOR = { kind: 'human', principal: 'synthetic-owner' } as const
const SOURCE = { session: SessionId('synthetic-labelled'), seq: 1 }
const WARM_SAMPLES = 30

interface Sample { readonly milliseconds: number; readonly cpuMs: number }
interface Check { readonly name: string; readonly passed: boolean; readonly detail: string }

function argument(name: string, fallback: string): string {
  const index = process.argv.indexOf(name)
  return index < 0 ? fallback : process.argv[index + 1] ?? fallback
}

function summarize(samples: readonly Sample[]): { count: number; p50: number; p95: number; total: number; cpuTotal: number } {
  const sorted = samples.map(sample => sample.milliseconds).sort((a, b) => a - b)
  return {
    count: samples.length,
    p50: sorted[Math.max(0, Math.ceil(sorted.length * 0.5) - 1)] ?? 0,
    p95: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0,
    total: samples.reduce((total, sample) => total + sample.milliseconds, 0),
    cpuTotal: samples.reduce((total, sample) => total + sample.cpuMs, 0),
  }
}

function footprint(): ReturnType<typeof process.memoryUsage> & { peakRssBytes: number } {
  if (globalThis.gc === undefined) throw new Error('Run the worker with --expose-gc for explicit retained-memory measurements')
  globalThis.gc()
  return { ...process.memoryUsage(), peakRssBytes: process.resourceUsage().maxRSS * 1024 }
}

async function worker(): Promise<void> {
  const size = Number(argument('--size', '1000'))
  const mode = argument('--mode', 'local')
  if (![250, 500, 1000, 10000, 100000].includes(size) || !['local', 'fts'].includes(mode)) throw new Error('Unsupported diagnostic workload')
  const world = argument('--world', '')
  const output = argument('--out', '')
  if (world === '' || output === '') throw new Error('The parent must allocate the private world and report file')
  const dbPath = join(world, 'memory.sqlite')
  const phases: Record<string, Sample[]> = {}
  const memory: Record<string, ReturnType<typeof footprint>> = { processStart: footprint() }
  const checks: Check[] = []
  let current = NOW
  let ctx: Context | undefined
  let service!: SqliteMemory
  const clock: NonNullable<MemorySqliteOptions['clock']> = {
    now: () => new Date(current),
    setTimeout: () => { throw new Error('External-consolidation diagnostic must not arm model or maintenance timers') },
    clearTimeout: () => { /* External-consolidation mode owns no scheduled work. */ },
  }
  const config: Config = {
    path: dbPath, dshHome: world, consolidationMode: 'external',
    localSemanticEmbedding: mode === 'local', autoExtractOnTurnEnd: false, injectIntoSystemPrompt: false,
    autoBackfillOnStart: false, realtimeWorkspaceSync: false, llmExtraction: true,
  }
  async function timed<T>(phase: string, run: () => Promise<T>): Promise<T> {
    const cpu = process.cpuUsage()
    const start = performance.now()
    try { return await run() } finally {
      const elapsed = process.cpuUsage(cpu)
      ;(phases[phase] ??= []).push({ milliseconds: performance.now() - start, cpuMs: (elapsed.user + elapsed.system) / 1000 })
    }
  }
  async function open(): Promise<void> {
    ctx = new Context()
    await ctx.plugin(class extends SqliteMemory {
      constructor(context: Context, cfg: Config) { super(context, cfg, { clock }) }
    }, config)
    service = ctx.get('memory') as SqliteMemory
  }
  function check(name: string, passed: boolean, detail = ''): void { checks.push({ name, passed, detail }) }
  async function scenario(name: string, run: () => Promise<boolean>): Promise<void> {
    try { check(name, await run()) } catch (error: unknown) { check(name, false, String(error)) }
  }
  const write = (statement: string, fields: Partial<MemoryWrite> = {}): MemoryWrite => ({
    resident: READER, statement, entities: [], validFrom: new Date(NOW - DAY), source: SOURCE, trust: 'internal', ...fields,
  })
  const labelIds = new Map<string, FactId>()
  const primaryIds = new Set<FactId>()
  const forbiddenIds = new Set<FactId>()
  const quality: Array<{
    key: string
    category: string
    returned: string[]
    relevant: readonly string[]
    recall5: number | null
    recall10: number | null
    reciprocalRank10: number | null
    candidates: number
    pprHops: number
    pprPaths: readonly unknown[]
  }> = []
  try {
    await timed('openCold', open)
    memory.open = footprint()
    for (const fact of LABELLED_FACTS) {
      const id = await timed('remember', () => service.remember(write(fact.statement, {
        entities: fact.entities, ...(fact.relations === undefined ? {} : { relations: fact.relations }),
      })))
      labelIds.set(fact.key, id)
      primaryIds.add(id)
    }
    const subjects = ['warehouse', 'telescope', 'kiln', 'reservoir', 'turbine', 'survey', 'orchard', 'railway']
    for (let index = LABELLED_FACTS.length; index < size; index++) {
      const subject = subjects[index % subjects.length] ?? 'warehouse'
      const group = Math.floor(index / 64)
      const node = `Unit${group}-${index % 64}`
      const next = `Unit${group}-${(index + 1) % 64}`
      const scopeChoice = index % 20
      const fact = write(`${subject} ${index} uses calibration batch ${index % 137}; operating range ${17 + index % 37} units. ${
        index % 7 === 0 ? 'Inspection notes record temperature, capacity, and maintenance intervals for the assigned fixture.' : ''
      }`, {
        resident: scopeChoice === 19 ? FOREIGN : READER,
        ...(scopeChoice === 18 ? { scope: { layer: 'project', id: 'synthetic-other-project' } } : {}),
        entities: [node, next], source: { session: SessionId(`synthetic-source-${Math.floor(index / 50)}`), seq: index % 50 },
        validFrom: new Date(NOW - (1 + index % 30) * DAY), pinned: index % 101 === 0,
        relations: [{ sourceEntity: node, relation: 'connected_to', targetEntity: next, multiValued: true }],
      })
      const id = await timed('remember', () => service.remember(fact))
      if (scopeChoice < 18) primaryIds.add(id)
      else forbiddenIds.add(id)
      if ((index + 1) % 10000 === 0) process.stderr.write(`seeded ${index + 1}/${size}\n`)
    }
    await service.mergeEntities(READER, 'SolarKit', ['Helios Suite'])
    memory.seeded = footprint()
    const idsToLabels = new Map([...labelIds].map(([key, id]) => [id, key]))
    await timed('firstRecallAfterSeed', () => service.recallWithTrace({
      resident: READER, text: 'Zephyr release window', limit: 10, recordUse: false,
    }))
    for (const entry of RETRIEVAL_CASES) {
      const response = await timed(`quality:${entry.category}`, () => service.recallWithTrace({
        resident: READER, text: entry.query, entities: entry.entities, limit: 10, recordUse: false,
      }))
      const returned = response.items.map(item => idsToLabels.get(item.id) ?? `background:${item.statement.slice(0, 50)}`)
      const first = returned.findIndex(key => entry.relevant.includes(key))
      const recallAt = (limit: number): number => returned.slice(0, limit)
        .filter(key => entry.relevant.includes(key)).length / entry.relevant.length
      quality.push({ key: entry.key, category: entry.category, returned, relevant: entry.relevant,
        recall5: entry.relevant.length === 0 ? null : recallAt(5), recall10: entry.relevant.length === 0 ? null : recallAt(10),
        reciprocalRank10: entry.relevant.length === 0 ? null : first < 0 ? 0 : 1 / (first + 1),
        candidates: response.trace.candidatesEvaluated, pprHops: response.trace.pprHops, pprPaths: response.trace.pprPaths ?? [] })
      check(`recall scope isolation: ${entry.key}`, response.items.every(item => !forbiddenIds.has(item.id)))
    }
    const traces: Record<string, number[]> = { lexical: [], graph: [] }
    for (let sample = 0; sample < WARM_SAMPLES; sample++) {
      const lexical = await timed('recallLexicalWarm', () => service.recallWithTrace({ resident: READER,
        text: ['Zephyr release window', 'warehouse calibration', '发布'][sample % 3] ?? '', limit: 10, recordUse: false }))
      traces.lexical?.push(lexical.trace.candidatesEvaluated)
      const graph = await timed('recallMultiHopWarm', () => service.recallWithTrace({ resident: READER,
        text: '', entities: [sample % 2 === 0 ? 'Aster' : `Unit${Math.floor(size / 128)}-4`], limit: 10, recordUse: false }))
      traces.graph?.push(graph.trace.candidatesEvaluated)
      await timed('compileWarm', () => service.compile({ resident: READER, text: 'Meridian PostgreSQL', entities: ['Meridian'], limit: 20, recordUse: false }, { tokenBudget: 1200 }))
      await timed('firstPageWarm', () => service.listFacts({ resident: READER, limit: 150 }))
    }
    const seen = new Set<FactId>()
    let after: FactId | undefined
    let duplicate = false
    do {
      const page = await timed('paginateAll', () => service.listFacts({ resident: READER, limit: 150, ...(after === undefined ? {} : { after }) }))
      for (const item of page.items) { if (seen.has(item.id)) duplicate = true; seen.add(item.id) }
      after = page.next
      if ((phases.paginateAll?.length ?? 0) > Math.ceil(size / 150) + 2) throw new Error('Pagination cursor did not terminate')
    } while (after !== undefined)
    check('full pagination has no duplicates or omissions', !duplicate && seen.size === primaryIds.size && [...primaryIds].every(id => seen.has(id)),
      `expected=${primaryIds.size}, observed=${seen.size}, duplicate=${duplicate}`)
    check('pagination excludes other scopes', [...seen].every(id => !forbiddenIds.has(id)))
    memory.queried = footprint()

    await scenario('LLM enabled without a route records only an episode', async () => {
      const result = await service.extractFromTurn({ resident: CHECKER, scope: { layer: 'agent', id: CHECKER },
        session: SessionId('synthetic-no-model'), seq: 1, userText: 'The synthetic team prefers violet notebooks.', assistantText: 'Preference recorded.' })
      return result.factIds.length === 0 && result.edgeIds.length === 0 && result.episodeRecorded
    })
    await scenario('versioned update and historical knowledge cutoffs', async () => {
      current = NOW - 10 * DAY
      const old = await service.remember(write('Chronos primary database is SQLite.', { resident: CHECKER, entities: ['Chronos'], validFrom: new Date(current) }))
      current = NOW - 5 * DAY
      const newer = await timed('updateFact', () => service.updateFact(CHECKER, old, {
        statement: 'Chronos primary database is PostgreSQL.', at: new Date(current),
      }))
      const past = await service.recall({ resident: CHECKER, text: '', entities: ['Chronos'], asOf: new Date(NOW - 7 * DAY), limit: 10, recordUse: false })
      const present = await service.recall({ resident: CHECKER, text: '', entities: ['Chronos'], asOf: new Date(current), limit: 10, recordUse: false })
      current = NOW
      return past.some(item => item.id === old) && !past.some(item => item.id === newer)
        && present.some(item => item.id === newer) && !present.some(item => item.id === old)
    })
    await scenario('late-recorded facts stay hidden at earlier knowledge cutoff', async () => {
      const id = await service.remember(write('LateSignal was approved ten days ago.', { resident: CHECKER, entities: ['LateSignal'], validFrom: new Date(NOW - 10 * DAY) }))
      const hidden = await service.recall({ resident: CHECKER, text: '', entities: ['LateSignal'], asOf: new Date(NOW - DAY), limit: 10, recordUse: false })
      const known = await service.recall({ resident: CHECKER, text: '', entities: ['LateSignal'], asOf: new Date(NOW - DAY), recordedBy: new Date(NOW), limit: 10, recordUse: false })
      return !hidden.some(item => item.id === id) && known.some(item => item.id === id)
    })
    await scenario('low-trust conflict cannot replace verified memory', async () => {
      const stronger = await service.remember(write('TrustBeacon owner is Ada.', { resident: CHECKER, entity: 'TrustBeacon', predicate: 'owner', entities: ['TrustBeacon'], trust: 'verified', validFrom: new Date(NOW - 2 * DAY) }))
      const weaker = await service.remember(write('TrustBeacon owner is Beto.', { resident: CHECKER, entity: 'TrustBeacon', predicate: 'owner', entities: ['TrustBeacon'], trust: 'untrusted' }))
      const bundle = await service.compile({ resident: CHECKER, text: '', entities: ['TrustBeacon'], limit: 20, recordUse: false }, { tokenBudget: 1200 })
      return bundle.facts.some(item => item.id === stronger) && bundle.facts.some(item => item.id === weaker)
        && bundle.contradictions.length === 1
    })
    await scenario('pause excludes recall and resume restores it', async () => {
      const id = await service.remember(write('PauseSignal uses violet notebooks.', { resident: CHECKER, entities: ['PauseSignal'] }))
      await service.pauseFact(CHECKER, id, true)
      const paused = await service.recall({ resident: CHECKER, text: '', entities: ['PauseSignal'], limit: 10, recordUse: false })
      await service.pauseFact(CHECKER, id, false)
      const resumed = await service.recall({ resident: CHECKER, text: '', entities: ['PauseSignal'], limit: 10, recordUse: false })
      return !paused.some(item => item.id === id) && resumed.some(item => item.id === id)
    })
    await scenario('selective forgetting excludes current recall and preserves history', async () => {
      const id = await service.remember(write('ForgetSignal retains synthetic fixture data.', { resident: CHECKER, entities: ['ForgetSignal'] }))
      current += DAY
      const count = await timed('forgetByFilter', () => service.forgetByFilter(CHECKER, { entity: 'ForgetSignal' }, ACTOR, new Date(current)))
      const recalled = await service.recall({ resident: CHECKER, text: '', entities: ['ForgetSignal'], limit: 10, recordUse: false })
      const history = await service.getFactHistory(CHECKER, id)
      current = NOW
      return count === 1 && !recalled.some(item => item.id === id) && history.versions.some(item => item.id === id)
    })
    await scenario('foreign resident cannot update private fact', async () => {
      const id = [...forbiddenIds].find(fact => fact !== undefined)
      if (id === undefined) return false
      try { await service.updateFact(CHECKER, id, { statement: 'Denied mutation.' }); return false }
      catch (error: unknown) { return error instanceof Error && 'code' in error && error.code === 'MEMORY_FACT_NOT_FOUND' }
    })
    await scenario('client ACL blocks recall and writes', async () => {
      await service.setClientAcl('synthetic-denied', { canRead: false, canWrite: false })
      const recalled = await service.recall({ resident: READER, text: 'Zephyr', limit: 10, clientId: 'synthetic-denied', recordUse: false })
      try { await service.remember(write('This write must be denied.', { clientId: 'synthetic-denied' })); return false }
      catch (error: unknown) { return recalled.length === 0 && error instanceof Error && 'code' in error && error.code === 'MEMORY_FORBIDDEN' }
    })
    await scenario('foreign resident cannot read private fact history', async () => {
      const id = await service.remember(write('ForeignHistoryMarker is private.', { resident: FOREIGN, entities: ['ForeignHistoryMarker'] }))
      try {
        const history = await service.getFactHistory(CHECKER, id)
        return history.versions.length === 0 && history.lifecycleEvents.length === 0
      } catch (error: unknown) {
        return error instanceof Error && 'code' in error && ['MEMORY_FACT_NOT_FOUND', 'MEMORY_FORBIDDEN'].includes(String(error.code))
      }
    })
    await scenario('explicit reconciliation cannot supersede another resident private fact', async () => {
      const id = await service.remember(write('ForeignSupersedeMarker owner is Ada.', {
        resident: FOREIGN, entities: ['ForeignSupersedeMarker'],
      }))
      try {
        await service.recordFact(write('ForeignSupersedeMarker owner is Beto.', {
          resident: CHECKER, entities: ['ForeignSupersedeMarker'], supersedes: id,
        }))
      } catch (error: unknown) {
        if (!(error instanceof Error && 'code' in error
          && ['MEMORY_FACT_NOT_FOUND', 'MEMORY_FORBIDDEN'].includes(String(error.code)))) throw error
      }
      return service.hasCurrentFact(FOREIGN, id)
    })
    for (let sample = 0; sample < 30; sample++) {
      await timed('recordFactDuplicate', () => service.recordFact(write(LABELLED_FACTS[0]!.statement, { entities: ['Zephyr'] })))
      const entity = `ReconciliationFixture${sample}`
      await timed('recordFactAdd', () => service.recordFact(write(`${entity} calibration target is violet.`, {
        entity, predicate: 'calibration_target', entities: [entity],
      })))
      await timed('recordFactUpdate', () => service.recordFact(write(`${entity} calibration target is amber.`, {
        entity, predicate: 'calibration_target', entities: [entity],
      })))
    }
    let historyExperiment: { writtenVersions: number; returnedVersions: number; lifecycleEvents: number } | undefined
    if (process.argv.includes('--history-limits')) {
      let fact = await service.remember(write('LongHistory version 0', { resident: CHECKER }))
      for (let version = 1; version < 40; version++) {
        fact = await service.updateFact(CHECKER, fact, { statement: `LongHistory version ${version}`, at: new Date(NOW + version) })
      }
      const history = await service.getFactHistory(CHECKER, fact)
      historyExperiment = { writtenVersions: 40, returnedVersions: history.versions.length,
        lifecycleEvents: history.lifecycleEvents.length }
    }
    await writeFile(`${output}.progress.json`, `${JSON.stringify({ size, mode, stage: 'retrieval-complete',
      summary: Object.fromEntries(Object.entries(phases).map(([phase, samples]) => [phase, summarize(samples)])), memory, checks, quality }, null, 2)}\n`)
    let maintenanceInput: { activeFacts: number; entities: number } | undefined
    if (process.argv.includes('--maintenance')) {
      const active = await service.listCurrent(READER, { limit: size + 1000 })
      maintenanceInput = { activeFacts: active.items.length, entities: new Set(active.items.flatMap(fact => fact.entities)).size }
      await writeFile(`${output}.maintenance.json`, `${JSON.stringify({ size, mode, maintenanceInput,
        startedAt: new Date().toISOString() }, null, 2)}\n`)
      process.stderr.write(`consolidation starting for ${size} facts\n`)
      await timed('consolidate', () => service.consolidate(READER, { from: new Date(NOW - 40 * DAY), to: new Date(NOW + DAY) }))
      memory.consolidated = footprint()
    }
    const beforeRestart = await service.listFacts({ resident: READER, limit: 150 })
    await ctx?.fiber.dispose()
    ctx = undefined
    await timed('reopen', open)
    memory.reopened = footprint()
    const afterRestart = await timed('firstRecallAfterReopen', () => service.recallWithTrace({ resident: READER, text: 'Zephyr release window', limit: 10, recordUse: false }))
    check('ranked labelled fact persists after reopen', afterRestart.items.some(item => item.id === labelIds.get('release')))
    const reopenedPage = await service.listFacts({ resident: READER, limit: 150 })
    check('first page persists after reopen', JSON.stringify(beforeRestart.items.map(item => item.id)) === JSON.stringify(reopenedPage.items.map(item => item.id)))
    memory.reopenedQueried = footprint()
    const disk: Record<string, number> = {}
    for (const suffix of ['', '-wal', '-shm']) {
      try { disk[`sqlite${suffix}`] = (await stat(`${dbPath}${suffix}`)).size }
      catch (error: unknown) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
    }
    const libraryPath = fileURLToPath(import.meta.resolve('@moonweaveai/orsus-experimental-memory-sqlite'))
    const report = {
      revision: argument('--revision', 'unspecified'), runtime: process.version, platform: process.platform, arch: process.arch,
      cpu: cpus()[0]?.model, logicalCpus: cpus().length, libraryPath,
      librarySha256: createHash('sha256').update(await readFile(libraryPath)).digest('hex'),
      size, mode, embedding: mode === 'local' ? LOCAL_SEMANTIC_MODEL : 'disabled', dimensions: mode === 'local' ? 384 : 0,
      scopeCounts: { primary: primaryIds.size, excluded: forbiddenIds.size },
      llm: { configured: true, routeMounted: false, extractionFallbackMeasured: true, realModelQualityMeasured: false },
      summary: Object.fromEntries(Object.entries(phases).map(([phase, samples]) => [phase, summarize(samples)])),
      phases, memory, disk, checks, quality, traces, historyExperiment, maintenanceInput,
    }
    await writeFile(output, `${JSON.stringify(report, null, 2)}\n`)
    if (checks.some(entry => !entry.passed)) process.exitCode = 1
  } finally { await ctx?.fiber.dispose() }
}

async function parent(): Promise<void> {
  const output = resolve(argument('--out', '.artifacts/memory-backend-evaluation'))
  await mkdir(output, { recursive: true })
  const sizes = argument('--sizes', '1000,10000,100000').split(',').map(Number)
  const modes = argument('--modes', 'local').split(',')
  const repetitions = Number(argument('--repetitions', '1'))
  if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 5) throw new Error('Repetitions must be 1–5')
  const runs: object[] = []
  for (const size of sizes) for (const mode of modes) for (let repeat = 0; repeat < repetitions; repeat++) {
    const world = await mkdtemp(join(tmpdir(), 'orsus-memory-evaluation-'))
    const report = join(output, `${size}-${mode}-${repeat}.json`)
    const log = join(output, `${size}-${mode}-${repeat}.log`)
    let diagnostic = ''
    const startedAt = new Date().toISOString()
    const start = performance.now()
    try {
      const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }>((done) => {
        const child = spawn(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), '--worker', '--size', String(size),
          '--mode', mode, '--world', world, '--out', report, '--revision', argument('--revision', 'unspecified'),
          ...(process.argv.includes('--maintenance') ? ['--maintenance'] : []),
          ...(process.argv.includes('--history-limits') ? ['--history-limits'] : [])],
        { stdio: ['ignore', 'pipe', 'pipe'], signal: AbortSignal.timeout(Number(argument('--timeout-ms', '600000'))) })
        let failure: string | undefined
        child.stdout.on('data', (chunk: Buffer) => { diagnostic += chunk.toString() })
        child.stderr.on('data', (chunk: Buffer) => { diagnostic += chunk.toString(); process.stderr.write(chunk) })
        child.once('error', (error: Error) => { failure = error.message })
        child.once('close', (code, signal) => { done({ code, signal, ...(failure === undefined ? {} : { error: failure }) }) })
      })
      runs.push({ size, mode, repeat, ...result, startedAt, endedAt: new Date().toISOString(),
        elapsedMs: performance.now() - start, report })
      await writeFile(log, diagnostic)
      process.stdout.write(`${JSON.stringify(runs.at(-1))}\n`)
      if (result.code !== 0) process.exitCode = 1
    } finally { await rm(world, { recursive: true, force: true }) }
  }
  await writeFile(join(output, 'runs.json'), `${JSON.stringify(runs, null, 2)}\n`)
}

void (process.argv.includes('--worker') ? worker() : parent()).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
  process.exitCode = 1
})
