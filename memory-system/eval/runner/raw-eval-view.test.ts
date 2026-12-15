/** Synthetic source-time and withdrawal cases for the independent Raw view. */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { selectRawView } from './raw-eval-view.ts'

test('Raw ranks only eligible source rows and keeps unaffected turns on a historical revisit', () => {
  const scope = 'project:one'
  const secondScope = 'project:two'
  const early = '2026-01-01T01:00:00Z'
  const afterWithdrawal = '2026-01-01T03:00:00Z'
  const lateValid = '2026-01-01T05:00:00Z'
  const source = (obs_id: string, owner = scope, occurred_at = early, recorded_at = early) => ({
    obs_id, scope: owner, source_kind: 'direct_statement', occurred_at, recorded_at, target_ids: [],
  })
  const rows = [
    source('sibling-of-withdrawn'),
    source('withdrawn'),
    source('withdrawn', secondScope),
    source('future-valid-high-score', scope, lateValid),
    source('not-yet-recorded', scope, early, lateValid),
    source('out-of-scope-high-score', 'project:hidden'),
    {
      obs_id: 'withdrawal', scope, source_kind: 'deletion_request', occurred_at: lateValid,
      recorded_at: afterWithdrawal, target_ids: ['withdrawn'],
    },
  ]
  const ids = (recorded: string, valid: string) => selectRawView(rows, [scope, secondScope], recorded, valid)
    .map(row => [row.scope, row.obs_id])

  assert.deepEqual(ids(early, early), [[scope, 'sibling-of-withdrawn'], [scope, 'withdrawn'], [secondScope, 'withdrawn']])
  assert.deepEqual(ids(afterWithdrawal, lateValid), [
    [scope, 'sibling-of-withdrawn'], [secondScope, 'withdrawn'], [scope, 'future-valid-high-score'],
  ])
  assert.deepEqual(ids(afterWithdrawal, early), [[scope, 'sibling-of-withdrawn'], [secondScope, 'withdrawn']])
})
