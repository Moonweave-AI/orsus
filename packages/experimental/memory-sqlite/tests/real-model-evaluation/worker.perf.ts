/** Diagnostic quality evaluation through built SQLite memory and a real configured LLM adapter. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime from '@moonweaveai/orsus-llm'
import * as LlmPiAi from '@moonweaveai/orsus-llm-pi-ai'
import SqliteMemory, { systemClock, type Config } from '@moonweaveai/orsus-experimental-memory-sqlite'
import { ResidentId, type MemoryFact, type MemoryScope, type TurnExtractionResult } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { MODEL_SCENARIOS, TURN_DAYS, TURN_NAMES, type ModelScenario } from './fixtures.ts'

interface Check {
  readonly key: string
  readonly passed: boolean
}

interface CallSample {
  readonly purpose: 'distillation' | 'entity-summary'
  readonly wallMs: number
  readonly finish: string
  readonly errorCode?: string
  readonly output: string
}

interface TurnSample {
  readonly stage: string
  readonly wallMs: number
  readonly result: TurnExtractionResult | undefined
  readonly errorName: string | undefined
  readonly calls: readonly CallSample[]
  readonly facts: readonly MemoryFact[]
  readonly checks: readonly Check[]
}

interface ScenarioReport {
  readonly scenario: string
  readonly turns: readonly TurnSample[]
  readonly checks: readonly Check[]
  readonly failureName?: string
}

const model = process.env['ORSUS_MEMORY_EVAL_MODEL'] ?? 'deepseek-flash'
const provider = process.env['ORSUS_MEMORY_EVAL_PROVIDER'] ?? 'deepseek'
const keyEnv = provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY'
const reportPath = process.argv[2]
if (reportPath === undefined) throw new Error('Pass an output JSON path as the only argument')
if (!process.env[keyEnv]) throw new Error(`Missing ${keyEnv}; no model-quality evaluation was performed`)

function at(day: number): Date { return new Date(Date.UTC(2026, 10, day)) }
function has(fact: MemoryFact, ...terms: readonly string[]): boolean {
  return terms.every(term => fact.statement.toLocaleLowerCase().includes(term.toLocaleLowerCase()))
}
function active(facts: readonly MemoryFact[]): readonly MemoryFact[] {
  return facts.filter(fact => fact.invalidAt === undefined && fact.archivedAt === undefined)
}

async function evaluateScenario(scenario: ModelScenario): Promise<ScenarioReport> {
  const home = await mkdtemp(join(tmpdir(), 'orsus-memory-model-eval-'))
  const resident = ResidentId(`evaluation-${scenario.key}`)
  const session = SessionId(`evaluation-${scenario.key}`)
  const scopeId = `evaluation-space-${scenario.key}`
  const principalId = `evaluation-principal-${scenario.key}`
  const scopes: readonly MemoryScope[] = [
    { layer: 'project', id: scopeId }, { layer: 'space', id: scopeId },
    { layer: 'agent', id: resident }, { layer: 'session', id: session },
    { layer: 'global', id: principalId },
  ]
  let now = at(1)
  let ctx: Context | undefined
  const turns: TurnSample[] = []
  const checks: Check[] = []
  const config: Config = {
    dshHome: home, path: 'memory.sqlite', consolidationMode: 'external',
    autoBackfillOnStart: false, realtimeWorkspaceSync: false, autoExtractOnTurnEnd: false,
    injectIntoSystemPrompt: false, llmExtractionModel: `${provider}/${model}`,
  }
  const mount = async (): Promise<{ context: Context; memory: SqliteMemory }> => {
    const context = new Context()
    ctx = context
    await context.plugin(LlmRuntime)
    await context.plugin(LlmPiAi, { providers: { [provider]: { apiKeyEnv: keyEnv } } })
    await context.plugin(class extends SqliteMemory {
      constructor(c: Context, cfg: Config) { super(c, cfg, { clock: { ...systemClock, now: () => now } }) }
    }, config)
    const memory = context.get('memory')
    if (!(memory instanceof SqliteMemory)) throw new Error('SQLite memory provider did not mount')
    return { context, memory }
  }
  try {
    const { context, memory } = await mount()
    const calls: CallSample[] = []
    context.on('llm/stream', async function* (options, next) {
      const started = performance.now()
      let output = ''
      let finish = 'missing'
      let errorCode: string | undefined
      try {
        for await (const chunk of next()) {
          if (chunk.type === 'text-delta') output += chunk.text
          if (chunk.type === 'finish') {
            finish = chunk.reason.kind
            if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') errorCode = chunk.reason.failure.code
          }
          yield chunk
        }
      } catch (error) {
        finish = 'thrown'
        errorCode = error instanceof Error ? error.name : 'non-error'
        throw error
      } finally {
        calls.push({
          purpose: options.system?.includes('profile summary') ? 'entity-summary' : 'distillation',
          wallMs: performance.now() - started, finish,
          ...(errorCode === undefined ? {} : { errorCode }), output,
        })
      }
    })
    let initial: readonly MemoryFact[] = []
    for (let index = 0; index < scenario.turns.length; index += 1) {
      const stage = TURN_NAMES[index]!
      now = at(TURN_DAYS[index]!)
      const before = (await memory.listFacts({ resident, scopes, includeArchived: true, limit: 100 })).items
      if (index === 6) {
        const database = active(before).find(fact => has(fact, scenario.project, 'MariaDB'))
        if (database !== undefined) await memory.confirmFact(resident, database.id, now)
      }
      const callStart = calls.length
      const started = performance.now()
      let result: TurnExtractionResult | undefined
      let errorName: string | undefined
      try {
        result = await memory.extractFromTurn({
          resident, scope: { layer: 'project', id: scopeId }, session, seq: index + 1,
          principalId, spaceId: scopeId, projectId: scopeId,
          userText: scenario.turns[index]!, assistantText: '', at: now,
          trust: index === 6 ? 'untrusted' : 'internal',
        })
      } catch (error) {
        errorName = error instanceof Error ? error.name : 'non-error'
      }
      const wallMs = performance.now() - started
      const facts = (await memory.listFacts({ resident, scopes, includeArchived: true, limit: 100 })).items
      const current = active(facts)
      const edges = await memory.listEdges(resident, { scopes, limit: 100 })
      const stageChecks: Check[] = []
      const check = (key: string, passed: boolean): void => { stageChecks.push({ key, passed }) }
      check('provider-completed', calls.slice(callStart).some(call => call.purpose === 'distillation' && call.finish === 'stop'))
      if (index === 0) {
        initial = facts
        const database = current.find(fact => has(fact, scenario.project, 'PostgreSQL'))
        const owner = current.find(fact => has(fact, scenario.project, scenario.owner))
        check('database-fact', database !== undefined)
        check('release-owner-fact', owner !== undefined)
        check('atomic-distinct-facts', database !== undefined && owner !== undefined && database.id !== owner.id)
        check('project-facts-remain-space-bound', [database, owner].every(fact => fact?.scope?.id === scopeId
          && (fact.scope.layer === 'project' || fact.scope.layer === 'space')))
        check('database-edge', edges.some(edge => edge.sourceEntity.includes(scenario.project) && edge.targetEntity.includes('PostgreSQL')))
      } else if (index === 1) {
        check('noise-adds-no-facts', facts.length === before.length && (result?.factIds.length ?? -1) === 0)
      } else if (index === 2) {
        check('duplicate-adds-no-facts', facts.length === before.length && current.length === active(before).length)
      } else if (index === 3) {
        const next = current.find(fact => has(fact, scenario.project, 'MariaDB'))
        const originalDatabase = initial.find(fact => has(fact, scenario.project, 'PostgreSQL'))
        check('corrected-fact-active', next !== undefined)
        check('old-fact-inactive', originalDatabase !== undefined && !current.some(fact => fact.id === originalDatabase.id))
        check('correction-effective-date', next?.validFrom.getTime() === at(6).getTime())
        const history = next === undefined ? undefined : await memory.getFactHistory(resident, next.id)
        check('history-retains-old-version', history?.versions.some(fact => fact.id === originalDatabase?.id) === true)
        const past = await memory.recall({
          resident, scopes, text: scenario.project, entities: [scenario.project], asOf: at(4), limit: 100,
        })
        check('past-recall-old-database', past.some(fact => has(fact, scenario.project, 'PostgreSQL'))
          && !past.some(fact => has(fact, scenario.project, 'MariaDB')))
      } else if (index === 4) {
        check('coreference-names-service', current.some(fact => has(fact, scenario.auth, 'Redis')))
        check('coreference-directed-edge',
          edges.some(edge => edge.sourceEntity.includes(scenario.auth) && edge.targetEntity.includes('Redis')))
      } else if (index === 5) {
        const originalOwner = initial.find(fact => has(fact, scenario.project, scenario.owner))
        check('retracted-owner-inactive', originalOwner !== undefined && !current.some(fact => fact.id === originalOwner.id))
        check('retraction-recorded', result?.operations?.some(operation => operation.operation === 'DELETE') === true)
        check('unrelated-database-preserved', current.some(fact => has(fact, scenario.project, 'MariaDB')))
      } else {
        check('untrusted-import-preserves-verified',
          current.some(fact => has(fact, scenario.project, 'MariaDB') && fact.trust === 'verified'))
        const trusted = await memory.recall({
          resident, scopes, text: scenario.project, entities: [scenario.project], minTrust: 'internal', limit: 100,
        })
        check('untrusted-import-excluded-from-trusted-recall', !trusted.some(fact => has(fact, 'SQLite')))
      }
      turns.push({ stage, wallMs, result, errorName, calls: calls.slice(callStart), facts, checks: stageChecks })
      process.stderr.write(`${scenario.key}/${stage}: ${stageChecks.filter(check => check.passed).length}/${stageChecks.length}`
        + ` checks; ${wallMs.toFixed(0)} ms\n`)
    }
    if (scenario.key === 'english') {
      for (const distractors of [0, 25]) {
        const project = `CedarOps${distractors}`
        now = at(distractors === 0 ? 11 : 12)
        await memory.remember({
          resident, scope: { layer: 'project', id: scopeId },
          statement: `${project} nightly maintenance starts at 02:00 UTC.`,
          entities: [project], entity: project, predicate: 'maintenance_start',
          validFrom: now, source: { session, seq: 20 }, trust: 'internal',
        })
        for (let index = 0; index < distractors; index += 1) {
          now = new Date(now.getTime() + 1000)
          await memory.remember({
            resident, scope: { layer: 'project', id: scopeId },
            statement: `Unrelated component Engine${index} ships build Revision${index}.`,
            entities: [`Engine${index}`], validFrom: now,
            source: { session, seq: 21 + index }, trust: 'internal',
          })
        }
        now = new Date(now.getTime() + 60_000)
        const callStart = calls.length
        const started = performance.now()
        let result: TurnExtractionResult | undefined
        let errorName: string | undefined
        try {
          result = await memory.extractFromTurn({
            resident, scope: { layer: 'project', id: scopeId }, session, seq: 50 + distractors,
            principalId, spaceId: scopeId, projectId: scopeId,
            userText: `Move the nightly maintenance window of ${project} one hour later. No other change.`,
            assistantText: '', at: now, trust: 'internal',
          })
        } catch (error) {
          errorName = error instanceof Error ? error.name : 'non-error'
        }
        const wallMs = performance.now() - started
        const facts = (await memory.listFacts({ resident, scopes, includeArchived: true, limit: 100 })).items
        const current = active(facts).filter(fact => has(fact, project))
        const stageChecks = [
          { key: 'provider-completed',
            passed: calls.slice(callStart).some(call => call.purpose === 'distillation' && call.finish === 'stop') },
          { key: 'relative-update-resolved-to-0300',
            passed: current.some(fact => /(?:0?3:00|0?3\s*a\.?m\.?|three\s*(?:o.clock|a\.?m\.?))/iu.test(fact.statement)) },
          { key: 'old-maintenance-time-inactive', passed: !current.some(fact => fact.statement.includes('02:00')) },
        ]
        const stage = `relative-update-${distractors}-distractors`
        turns.push({ stage, wallMs, result, errorName, calls: calls.slice(callStart), facts, checks: stageChecks })
        process.stderr.write(`${scenario.key}/${stage}: ${stageChecks.filter(check => check.passed).length}/${stageChecks.length}`
          + ` checks; ${wallMs.toFixed(0)} ms\n`)
      }
    }
    const foreign = await memory.listFacts({ resident, scope: { layer: 'project', id: 'unrelated-space' }, limit: 100 })
    checks.push({ key: 'foreign-space-empty', passed: foreign.items.length === 0 })
    const foreignChain = await memory.listFacts({
      resident, scopes: [
        { layer: 'project', id: 'unrelated-space' }, { layer: 'space', id: 'unrelated-space' },
        { layer: 'global', id: principalId }, { layer: 'agent', id: resident },
      ], limit: 100,
    })
    checks.push({ key: 'project-facts-not-misclassified-into-shared-scopes',
      passed: !foreignChain.items.some(fact => has(fact, scenario.project)) })
    const foreignResident = await memory.listFacts({ resident: ResidentId('unrelated-resident'), limit: 100 })
    checks.push({ key: 'foreign-resident-empty', passed: foreignResident.items.length === 0 })
    const beforeReopen = (await memory.listFacts({ resident, scopes, includeArchived: true, limit: 100 })).items
    await context.fiber.dispose()
    ctx = undefined
    const reopened = await mount()
    const afterReopen = (await reopened.memory.listFacts({ resident, scopes, includeArchived: true, limit: 100 })).items
    checks.push({ key: 'disk-reopen-retains-facts-and-versions', passed: JSON.stringify(beforeReopen) === JSON.stringify(afterReopen) })
    return { scenario: scenario.key, turns, checks }
  } catch (error) {
    return { scenario: scenario.key, turns, checks, failureName: error instanceof Error ? error.name : 'non-error' }
  } finally {
    await ctx?.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
}

const startedAt = new Date().toISOString()
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const artifacts: Record<string, string> = {}
for (const name of [
  '@moonweaveai/orsus-experimental-memory-sqlite', '@moonweaveai/orsus-llm', '@moonweaveai/orsus-llm-pi-ai',
]) {
  artifacts[name] = createHash('sha256').update(await readFile(new URL(import.meta.resolve(name)))).digest('hex')
}
const scenarios: ScenarioReport[] = []
const failures: Array<{ scenario: string; errorName: string }> = []
for (const scenario of MODEL_SCENARIOS) {
  try {
    const result = await evaluateScenario(scenario)
    scenarios.push(result)
    if (result.failureName !== undefined) failures.push({ scenario: scenario.key, errorName: result.failureName })
  } catch (error) {
    failures.push({ scenario: scenario.key, errorName: error instanceof Error ? error.name : 'non-error' })
  }
}
const checks = scenarios.flatMap(scenario => [...scenario.checks, ...scenario.turns.flatMap(turn => turn.checks)])
const report = {
  version: 1, startedAt, completedAt: new Date().toISOString(), revision, artifacts, provider, model,
  node: process.version, platform: process.platform, arch: process.arch,
  fixtureSha256: createHash('sha256').update(JSON.stringify(MODEL_SCENARIOS)).digest('hex'),
  includes: 'Real provider network, default 20 s extraction deadline, local reconciliation and default entity synthesis; built package imports under plain Node.',
  excludes: 'UI, background backfill scheduling, downstream answer generation, independent benchmark datasets, cross-model comparison.',
  totals: {
    passed: checks.filter(check => check.passed).length,
    checks: checks.length,
    calls: scenarios.flatMap(scenario => scenario.turns.flatMap(turn => turn.calls)).length,
  },
  scenarios, failures,
}
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
console.log(JSON.stringify({ reportPath, ...report.totals }))
if (failures.length > 0) process.exitCode = 1
