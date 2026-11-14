/** Dashboard documents stay inside ordinary content-page revision text. */
import { describe, expect, it } from 'vitest'
import * as ledger from '../src/dashboard-page.ts'
import { exerciseDashboardDocument } from './dashboard-document-cases.ts'

describe('dashboard page documents', () => {
  it('accepts every card and rejects malformed text', () => {
    exerciseDashboardDocument(ledger)
    expect(ledger.DEFAULT_DASHBOARD_LIMITS).toEqual({ maxCards: 24, maxTitleLength: 80, maxSummaryLength: 4000, maxSources: 16 })
  })
})
