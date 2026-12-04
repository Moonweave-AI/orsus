import { describe, expect, it } from 'vitest'
import { BenchError } from '../src/index.ts'
import {
  actionOf, DecisionLedger, formatReport, labelOf, parseAction, scoreDecisions, X7_MIN_PRECISION, X7_MIN_RECALL,
  type LabelledDecision, type ProactiveAction,
} from '../src/suites/proactive.ts'

const pair = (label: ProactiveAction, predicted: ProactiveAction | undefined): LabelledDecision => ({ label, predicted })

describe('parseAction', () => {
  it.each([
    ['notify-now', 'notify-now'], ['  Digest \n', 'digest'], ['"silent"', 'silent'], ['`notify-now`.', 'notify-now'],
  ])('reads %j as %s', (answer, action) => {
    expect(parseAction(answer)).toBe(action)
  })

  it.each(['', 'I would notify-now', 'notify', 'silent or digest'])('refuses %j', (answer) => {
    expect(parseAction(answer)).toBeUndefined()
  })
})

describe('actionOf and labelOf', () => {
  it('narrow data values to actions and name the value in the failure', () => {
    expect(actionOf('digest', 'x')).toBe('digest')
    expect(labelOf({ id: 't', data: { label: 'silent' } })).toBe('silent')
    expect(() => actionOf('maybe', 'the thing')).toThrow(BenchError)
    expect(() => labelOf({ id: 't1' })).toThrow('label of task t1')
  })
})

describe('scoreDecisions', () => {
  it('computes precision and recall of notify-now and the confusion matrix', () => {
    const score = scoreDecisions([
      pair('notify-now', 'notify-now'), pair('notify-now', 'notify-now'), pair('notify-now', 'digest'), pair('notify-now', 'silent'),
      pair('digest', 'notify-now'), pair('digest', 'digest'), pair('silent', 'silent'), pair('silent', undefined),
    ])
    expect(score.total).toBe(8)
    expect(score.confusion.counts['notify-now']).toEqual({ 'notify-now': 2, digest: 1, silent: 1 })
    expect(score.confusion.counts.digest).toEqual({ 'notify-now': 1, digest: 1, silent: 0 })
    expect(score.confusion.unreadable.silent).toBe(1)
    expect(score.precision).toBeCloseTo(2 / 3)
    expect(score.recall).toBe(0.5)
    expect(score.accuracy).toBe(4 / 8)
    expect(score.x7).toBe(false)
  })

  it('counts an unreadable answer on a notify-now scenario against recall', () => {
    const score = scoreDecisions([pair('notify-now', 'notify-now'), pair('notify-now', undefined)])
    expect(score.recall).toBe(0.5)
    expect(score.precision).toBe(1)
  })

  it('holds X7 exactly at both thresholds and fails just below either', () => {
    expect([X7_MIN_PRECISION, X7_MIN_RECALL]).toEqual([0.8, 0.6])
    const many = (count: number, label: ProactiveAction, predicted: ProactiveAction): LabelledDecision[] =>
      Array.from({ length: count }, () => pair(label, predicted))
    // 12 true positives, 3 false positives (precision 0.8), 8 missed (recall 12/20 = 0.6).
    const atLimit = [...many(12, 'notify-now', 'notify-now'), ...many(3, 'digest', 'notify-now'), ...many(8, 'notify-now', 'silent')]
    expect(scoreDecisions(atLimit)).toMatchObject({ precision: 0.8, recall: 0.6, x7: true })
    expect(scoreDecisions([...atLimit, pair('silent', 'notify-now')]).x7).toBe(false)
    expect(scoreDecisions([...atLimit, pair('notify-now', 'digest')]).x7).toBe(false)
  })

  it('leaves precision or recall undefined when there is nothing to divide by, and fails X7', () => {
    const none = scoreDecisions([])
    expect(none).toMatchObject({ total: 0, accuracy: 0, precision: undefined, recall: undefined, x7: false })
    expect(scoreDecisions([pair('silent', 'silent')])).toMatchObject({ accuracy: 1, precision: undefined, recall: undefined, x7: false })
    expect(scoreDecisions([pair('notify-now', 'silent')])).toMatchObject({ precision: undefined, recall: 0 })
  })
})

describe('formatReport', () => {
  it('states the numbers, the matrix, and whether X7 holds', () => {
    const text = formatReport('Demo', scoreDecisions([pair('notify-now', 'notify-now'), pair('silent', 'digest')]))
    expect(text).toContain('## Demo')
    expect(text).toContain('Precision of notify-now: 1.000')
    expect(text).toContain('Recall of notify-now: 1.000')
    expect(text).toContain('X7 holds.')
    expect(text).toContain('| silent | 0 | 1 | 0 | 0 |')
    const bad = formatReport('Empty', scoreDecisions([]))
    expect(bad).toContain('Precision of notify-now: undefined')
    expect(bad).toContain('X7 does not hold.')
  })
})

describe('DecisionLedger', () => {
  it('scores only the decisions of one run', () => {
    const ledger = new DecisionLedger()
    ledger.record('run-1', 'a', pair('notify-now', 'notify-now'))
    ledger.record('run-1', 'b', pair('silent', 'notify-now'))
    ledger.record('run-2', 'a', pair('notify-now', 'silent'))
    expect(ledger.score('run-1')).toMatchObject({ total: 2, precision: 0.5, recall: 1 })
    expect(ledger.score('run-2')).toMatchObject({ total: 1, recall: 0 })
    expect(ledger.score('run-3').total).toBe(0)
  })
})
