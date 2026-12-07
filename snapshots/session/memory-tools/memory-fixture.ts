/** Scenario provider: an in-memory `ctx.memory` and a `ctx.residentMemory` that makes every Session one resident's. */

import type { Context } from '@moonweaveai/cordis'
import { MemoryError, ResidentId, type FactId } from '@moonweaveai/cantilune-experimental-memory'
import { ForgetRequestId, ResidentMemoryLink, type ForgetReceipt, type ForgetRequest } from '@moonweaveai/cantilune-experimental-resident'
import { InMemoryMemory } from '../../../packages/experimental/memory/tests/in-memory-memory.ts'

export const name = 'memory-tools-fixture'

const RESIDENT = ResidentId('snapshot-resident')

class SnapshotMemory extends InMemoryMemory {
  constructor(ctx: Context) {
    super(ctx, () => new Date())
  }
}

class SnapshotResidentMemory extends ResidentMemoryLink {
  static inject = ['memory']

  private readonly pending = new Map<FactId, ForgetReceipt>()

  async residentOf(): Promise<ResidentId> {
    return RESIDENT
  }

  async requestForget(request: ForgetRequest): Promise<ForgetReceipt> {
    const earlier = this.pending.get(request.fact)
    if (earlier !== undefined) return { id: earlier.id, status: 'already-pending' }
    const memory = this.ctx.memory
    if (!(memory instanceof InMemoryMemory) || !memory.rows.has(request.fact)) {
      throw new MemoryError(`unknown fact ${request.fact}`, 'MEMORY_FACT_NOT_FOUND', { fact: request.fact })
    }
    const receipt: ForgetReceipt = { id: ForgetRequestId(`forget-${this.pending.size + 1}`), status: 'pending' }
    this.pending.set(request.fact, receipt)
    return receipt
  }
}

export const inject = []

/**
 * Provide the scenario's memory and resident link.
 * @param ctx - the plugin context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.plugin(SnapshotMemory)
  await ctx.plugin(SnapshotResidentMemory)
}
