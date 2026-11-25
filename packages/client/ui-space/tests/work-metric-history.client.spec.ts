/** Work trends preserve the distinction between known zeroes and overwritten states. */
import { expect, it } from 'vitest'
import { workMetricHistory } from '../src/client/work-metric-history.ts'

const at = (day: number): string => new Date(2026, 10, day, 12).toISOString()
const now = Date.parse(at(25))

it('retains zero counts when the authorized roster has no projects or tasks', () => {
  expect(workMetricHistory([], [], now)).toEqual(Array.from({ length: 21 }, () => ({
    active: 0, open: 0, done: 0, risk: 0,
  })))
})

it('retains creation and acceptance dates while leaving overwritten states unavailable', () => {
  const history = workMetricHistory([
    { createdAt: at(21), updatedAt: at(23), revision: 2, status: 'active', health: 'at_risk' },
    { createdAt: at(21), updatedAt: at(24), revision: 2, status: 'archived', health: 'needs_attention' },
  ], [
    { createdAt: at(21), updatedAt: at(25), acceptedAt: at(23), status: 'done' },
    { createdAt: at(20), updatedAt: at(20), acceptedAt: null, status: 'draft' },
  ], now)
  expect(history.slice(-6)).toEqual([
    { active: 0, open: 1, done: 0, risk: 0 },
    { active: null, open: null, done: null, risk: null },
    { active: null, open: null, done: null, risk: null },
    { active: null, open: 1, done: 1, risk: null },
    { active: 1, open: 1, done: 1, risk: 1 },
    { active: 1, open: 1, done: 1, risk: 1 },
  ])
})
