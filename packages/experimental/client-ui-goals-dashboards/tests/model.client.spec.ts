/** Failure copy and chart geometry. */
import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import { en, zh } from '../src/dashboards/locales.ts'
import { barWidth, failureKey, linePoints, pieShare, taskStatusLabel, withdrawsPage, workforceStateLabel } from '../src/dashboards/model.ts'
import type { DashboardTranslate } from '../src/dashboards/model.ts'

const t: DashboardTranslate = makeTranslate(en)

describe('dashboard presentation model', () => {
  it('keeps locale keys paired and maps failures without using their text', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
    expect(en.panel).not.toBe(zh.panel)
    const cases = [
      ['dashboard/unauthenticated', 'error.unauthenticated'],
      ['dashboard/forbidden', 'error.forbidden'],
      ['dashboard/not-found', 'error.notFound'],
      ['dashboard/invalid-document', 'error.invalidDocument'],
      ['dashboard/conflict', 'error.conflict'],
      ['dashboard/refused', 'error.refused'],
      ['gateway/bad-request', 'error.badRequest'],
      ['gateway/internal', 'error.transport'],
    ] as const
    for (const [code, key] of cases) {
      expect(failureKey(new RemoteError(code, 'secret stack', {} as never) as RemoteFailure)).toBe(key)
      expect(en[key]).not.toContain('secret')
    }
    expect(withdrawsPage('error.unauthenticated')).toBe(true)
    expect(withdrawsPage('error.forbidden')).toBe(true)
    expect(withdrawsPage('error.transport')).toBe(false)
  })

  it.each([NaN, Infinity, -Infinity])('keeps non-finite chart inputs out of CSS and SVG: %s', (value) => {
    expect(barWidth(value, 1)).toBe('0%')
    expect(barWidth(1, value)).toBe('0%')
    expect(pieShare(value, 1)).toBe('0%')
    expect(pieShare(1, value)).toBe('0%')
    expect(linePoints([{ label: 'invalid', value }])).toBe('')
    expect(linePoints([{ label: 'invalid', value }, { label: 'valid', value: 2 }])).toBe('50,4')
  })

  it('formats bars, pies, lines, and unknown status tokens', () => {
    expect(barWidth(1, 0)).toBe('0%')
    expect(barWidth(5, 2)).toBe('100%')
    expect(barWidth(1, 4)).toBe('25%')
    expect(pieShare(1, 0)).toBe('0%')
    expect(pieShare(1, 3)).toBe('33%')
    expect(linePoints([])).toBe('')
    expect(linePoints([{ label: 'A', value: 2 }])).toBe('50,4')
    expect(linePoints([{ label: 'A', value: 0 }, { label: 'B', value: 0 }])).toBe('0,20 100,20')
    expect(linePoints([{ label: 'A', value: 0 }, { label: 'B', value: 4 }])).toBe('0,36 100,4')
    expect(taskStatusLabel('running', t)).toBe('Running')
    expect(taskStatusLabel('custom', t)).toBe('custom')
    expect(workforceStateLabel('active', t)).toBe('Active')
    expect(workforceStateLabel('custom', t)).toBe('custom')
  })
})
