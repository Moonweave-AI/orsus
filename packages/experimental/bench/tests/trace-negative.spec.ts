import { afterEach, describe, expect, it } from 'vitest'
import {
  BenchError, Config, exportNegativeTraces, gradeTrace, parseNegativeTraces, resolveTraceSettings, serializeNegativeTraces, toNegativeTrace,
  TraceConfig,
  type TraceFinding,
} from '../src/index.ts'
import { disposeHosts, host } from './support.ts'
import { TraceBuilder, thresholds } from './trace-support.ts'

afterEach(disposeHosts)

function seeded(): TraceFinding[] {
  const b = new TraceBuilder('flagged')
  for (let i = 0; i < 4; i += 1) b.call('bash', { c: 'same' }, { error: 'EXIT' })
  b.assistant(9)
  for (let i = 0; i < 11; i += 1) b.approval('bash')
  for (let i = 0; i < 20; i += 1) b.tick('nothing-to-report')
  b.tick('reported')
  return gradeTrace(b.trace(), thresholds())
}

describe('negative traces', () => {
  it('exports flagged Sessions with grader, finding, and event references, and reads the export back', () => {
    const findings = seeded()
    expect(new Set(findings.map(finding => finding.grader))).toEqual(new Set(['loop', 'repeated-failure', 'cost', 'approvals', 'silent-ticks']))
    const document = exportNegativeTraces([
      { origin: { runId: 'run-1', suite: 'two-task', taskId: 'task-a' }, findings },
      { findings: [] },
      { findings: findings.slice(0, 1) },
    ], 1234)
    expect(document).toMatchObject({ format: 'orsus-negative-traces', version: 1, exportedAt: 1234 })
    expect(document.traces).toHaveLength(findings.length + 1)
    expect(document.traces[0]).toMatchObject({ sessionId: 'flagged', grader: 'loop', origin: { runId: 'run-1' } })
    expect(document.traces.at(-1)).not.toHaveProperty('origin')
    expect(parseNegativeTraces(serializeNegativeTraces(document))).toEqual(document)
  })

  it('keeps the finding fields apart from the session, grader, and references', () => {
    const [loop] = seeded()
    const trace = toNegativeTrace(loop!)
    expect(trace).toMatchObject({ sessionId: 'flagged', grader: 'loop', finding: { kind: 'repeat', repetitions: 4 } })
    expect(trace.finding).not.toHaveProperty('refs')
  })

  it('validates an export that crosses a boundary', () => {
    const good = exportNegativeTraces([{ findings: seeded() }], 1)
    const text = serializeNegativeTraces(good)
    expect(() => parseNegativeTraces('{')).toThrow(BenchError)
    expect(() => parseNegativeTraces('[]')).toThrow('invalid at ""')
    const traces = (value: Record<string, unknown>): Record<string, unknown>[] => value['traces'] as Record<string, unknown>[]
    for (const mutate of [
      (value: Record<string, unknown>) => { value['version'] = 2 },
      (value: Record<string, unknown>) => { value['extra'] = true },
      (value: Record<string, unknown>) => { traces(value)[0]!['grader'] = 'unknown' },
      (value: Record<string, unknown>) => { traces(value)[0]!['refs'] = [{ sessionId: 'a', seq: -1 }] },
      (value: Record<string, unknown>) => { traces(value)[0]!['extra'] = 1 },
      (value: Record<string, unknown>) => { delete (traces(value)[0]!['finding'] as Record<string, unknown>)['summary'] },
    ]) {
      const copy = JSON.parse(text) as Record<string, unknown>
      mutate(copy)
      expect(() => parseNegativeTraces(JSON.stringify(copy))).toThrow(expect.objectContaining({ code: 'BENCH_NEGATIVE_TRACES_INVALID' }))
    }
  })
})

describe('trace configuration', () => {
  it('applies the defaults and validates every threshold', () => {
    expect(TraceConfig({})).toMatchObject({ loopRepeatThreshold: 4, cycleRepetitions: 3, interruptionVerdicts: ['dismiss', 'not-useful'], maxEventRefs: 20 })
    expect(Config({ costCapUsd: 1 }).traces).toEqual(TraceConfig({}))
    for (const bad of [{ loopRepeatThreshold: 1 }, { maxCostUsd: -1 }, { maxSilentTickRatio: 2 }, { cycleMaxLength: 2.5 }, { interruptionVerdicts: ['bogus'] }]) {
      expect(() => TraceConfig(bad as Parameters<typeof TraceConfig>[0])).toThrow()
    }
  })

  it('rejects unusable relations at load', () => {
    expect(() => resolveTraceSettings(TraceConfig({ interruptionVerdicts: [] }))).toThrow('at least one verdict')
    expect(() => resolveTraceSettings(TraceConfig({ interruptionVerdicts: ['dismiss', 'dismiss'] }))).toThrow('repeats "dismiss"')
    expect(() => resolveTraceSettings(TraceConfig({ minSilentTickRatio: 0.9, maxSilentTickRatio: 0.5 }))).toThrow('must not exceed')
  })
})

describe('trace thresholds at load', () => {
  it('stop the plugin from loading when the relations between fields are unusable', async () => {
    await expect(host({ config: { traces: { minSilentTickRatio: 0.9, maxSilentTickRatio: 0.5 } } })).rejects.toThrow('must not exceed')
  })
})
