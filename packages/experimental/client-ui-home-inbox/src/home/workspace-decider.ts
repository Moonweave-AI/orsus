/** Home's decision port over the workspace `inbox` kind. */

import type { WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { InboxPort } from '../inbox/port.ts'
import type { InboxDecisionFailure } from '../inbox/types.ts'

/**
 * Decide Home's items through the workspace store: an approval allows once, a rejection denies.
 * @param store - the workspace store of the signed-in member.
 * @returns the port Home calls to decide an item.
 */
export function workspaceDecider(store: Pick<WorkspaceStore, 'act'>): InboxPort {
  return {
    decide: async ({ ids, decision }) => {
      const settled: string[] = []
      const failed: InboxDecisionFailure[] = []
      for (const id of ids) {
        const approved = decision === 'approved'
        const result = await store.act(approved ? 'allowRequest' : 'denyRequest', approved ? { id, scope: 'once' } : { id })
        if (result.ok) settled.push(id)
        else failed.push({ id, code: 'action-failed' })
      }
      return { ok: true, value: { settled, failed } }
    },
  }
}
