/**
 * `check` agenda provider over a resident's due commitments.
 * @module @moonweaveai/cantilune-experimental-heartbeat/commitments
 */

import type { AgendaProvider } from '@moonweaveai/cantilune-experimental-duty'
import type { CommitmentLedger } from '@moonweaveai/cantilune-experimental-resident'

/**
 * Build a provider that lists open commitments due within the next 24 hours, overdue ones included.
 * @param ledger - the resident commitment ledger.
 * @returns a provider for `ctx.heartbeat.registerAgenda('check', provider)`.
 */
export function commitmentAgenda(ledger: Pick<CommitmentLedger, 'due'>): AgendaProvider {
  return {
    name: 'commitments',
    collect: (resident, now) => ledger.due(resident, now.getTime()).map(commitment => ({
      kind: commitment.due < now.getTime() ? 'commitment-overdue' : 'commitment-due',
      summary: commitment.what,
      ref: `commitment:${commitment.id}`,
      dueAt: new Date(commitment.due).toISOString(),
    })),
  }
}
