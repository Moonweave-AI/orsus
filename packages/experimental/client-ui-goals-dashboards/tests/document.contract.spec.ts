/** The Host module exposes the Space ledger dashboard parser under the same contract. */
import { describe, expect, it } from 'vitest'
import * as local from '../src/dashboards/document.ts'
import * as ledger from '../../../workspace/space/src/dashboard-page.ts'
import { exerciseDashboardDocument } from '../../../workspace/space/tests/dashboard-document-cases.ts'

describe('dashboard document contract', () => {
  it('parses the same documents in Space and in the client plugin', () => {
    exerciseDashboardDocument(ledger)
    exerciseDashboardDocument(local)
    expect(local.DASHBOARD_MEDIA_TYPE).toBe(ledger.DASHBOARD_MEDIA_TYPE)
    expect(local.DEFAULT_DASHBOARD_LIMITS).toEqual(ledger.DEFAULT_DASHBOARD_LIMITS)
    expect(local.DASHBOARD_TASK_STATUSES).toEqual(ledger.DASHBOARD_TASK_STATUSES)
    const text = local.serializeDashboardDocument({ cards: [{ kind: 'line', id: 'trend', title: 'History', source: 'goal-history' }] })
    expect(ledger.parseDashboardDocument(text)).toEqual(local.parseDashboardDocument(text))
  })
})
