/** Scenario credential store: in-memory, holding one made-up Gmail app password so the native mailbox is protected. */

import type { Context } from '@moonweaveai/cordis'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { credentialKey } = await loadFixtureModule('packages/credentials/credentials/src/index.ts') as typeof import('@moonweaveai/orsus-credentials')
const { MemoryCredentials } = await import('../../../packages/credentials/credentials/tests/memory.ts') as typeof import('../../../packages/credentials/credentials/tests/memory.ts')
export const name = 'feed-mailbox-credentials'

export const inject = []

/**
 * Mount an in-memory credential provider and store the made-up mailbox grant the feed collector reads for Gmail, so the
 * scenario does not depend on a mailbox stored on the machine that runs it.
 * @param ctx - the scenario's Host context.
 */
export function apply(ctx: Context): void {
  void ctx.plugin(MemoryCredentials, {})
  ctx.inject(['credentials'], (scope) => {
    void scope.credentials.modifyRecord(credentialKey('feed-collector', 'gmail'), () => Promise.resolve({
      kind: 'grant',
      payload: { version: 1, address: 'owner@example.test', password: 'snapshot-made-up-app-password', revision: 'snapshot-revision' },
    }))
  })
}
