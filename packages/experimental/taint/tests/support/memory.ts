/** Real memory tools over the in-memory memory provider, mounted into a taint test Host. */

import type { Context } from '@moonweaveai/cordis'
import { ResidentId, type ResidentId as ResidentIdType } from '@moonweaveai/cantilune-experimental-memory'
import { ResidentMemoryLink, type ForgetReceipt, type ForgetRequest } from '@moonweaveai/cantilune-experimental-resident'
import * as ToolMemory from '@moonweaveai/cantilune-experimental-tool-memory'
import type { SessionId } from '@moonweaveai/cantilune-session'
import { InMemoryMemory } from '../../../memory/tests/in-memory-memory.ts'

/** The resident every memory-owning Session of a test belongs to. */
export const ALICE = ResidentId('alice')

class TestMemory extends InMemoryMemory {
  constructor(ctx: Context) {
    super(ctx, () => new Date())
  }
}

/** Link that names the owning resident of each registered Session. */
export class TestLink extends ResidentMemoryLink {
  readonly owners = new Map<SessionId, ResidentIdType>()

  async residentOf(session: SessionId): Promise<ResidentIdType | undefined> {
    return this.owners.get(session)
  }

  requestForget(_request: ForgetRequest): Promise<ForgetReceipt> {
    return Promise.reject(new Error('forgetting is not used by taint tests'))
  }
}

/**
 * Mount `ctx.memory`, the resident link, and the production memory tools.
 * @param ctx - the Host context, before the taint plugin loads.
 * @returns the link; add a Session id to `owners` to give that Session a memory.
 */
export async function mountMemory(ctx: Context): Promise<TestLink> {
  await ctx.plugin(TestMemory)
  await ctx.plugin(TestLink)
  await ctx.plugin(ToolMemory, {})
  return ctx.residentMemory as TestLink
}
