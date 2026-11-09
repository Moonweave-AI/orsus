/**
 * Checked-in coverage ratchet record: the only per-file exceptions to the
 * 100% coverage gate (docs/testing.md, Coverage gate). Mechanics, validation,
 * and the verifier live in coverage-ratchet.ts.
 */

import type { CoverageRatchetEntry } from './coverage-ratchet.ts'

/**
 * Ratchet entries, sorted by path. A listed file must meet its floors instead
 * of 100% and must never drop below them. Delete an entry as soon as its file
 * reaches 100% on every metric. Only paths in `ratchetEligiblePaths` may be
 * listed.
 *
 * Each lane adds its entry, with the floors printed by
 * `pnpm exec tsx scripts/verify-coverage-ratchet.ts --record <path>`, in the
 * same PR that finishes splitting and deleting unreachable code in that file.
 */
export const coverageRatchetRecord: readonly CoverageRatchetEntry[] = [
  {
    path: 'packages/workspace/space/src/index.ts',
    statements: 99.2,
    branches: 97.16,
    functions: 100,
    lines: 100,
  },
]
