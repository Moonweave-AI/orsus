/** Test fixture: a real agent loop with scripted model turns, an in-memory `ctx.memory`, and the user model plugin. */

import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/cantilune-agent-loop-testkit'
import { FactId, ResidentId, conflictPart, isCurrentAt, isTrustAtLeast, type MemorySource, type MemoryWrite } from '@moonweaveai/cantilune-experimental-memory'
import { SessionId } from '@moonweaveai/cantilune-session'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as UserModel from '../src/index.ts'
import type { UserModelActor } from '../src/index.ts'

export const alice = ResidentId('alice')
export const NOW = new Date('2026-12-04T12:00:00.000Z')
export const human: UserModelActor = { kind: 'human', principal: 'owner' }
export const source: MemorySource = { session: SessionId('owner-chat'), seq: 3 }

/**
 * In-memory provider on the fake clock that applies the Service Definition's conflict rule on write: a current fact is
 * closed only by a write that states something else.
 */
class ConflictRuleMemory extends InMemoryMemory {
  constructor(ctx: Context) {
    super(ctx, () => new Date())
  }

  override async remember(write: MemoryWrite): Promise<FactId> {
    const now = new Date()
    if (write.entity !== undefined && write.predicate !== undefined) {
      for (const [id, row] of this.rows) {
        const same = row.resident === write.resident && row.fact.entity === write.entity && row.fact.predicate === write.predicate
        const states = conflictPart(row.fact.statement) !== conflictPart(write.statement)
        if (same && states && id !== write.supersedes && isCurrentAt(row.fact, now) && isTrustAtLeast(write.trust, row.fact.trust)) {
          await this.invalidate(id, write.validFrom, 'superseded', { kind: 'system', job: 'supersession' })
        }
      }
    }
    return super.remember(write)
  }
}

export interface Fixture {
  readonly ctx: Context
  readonly memory: InMemoryMemory
  readonly agent: Agent
  readonly model: UserModel.UserModelService
  readonly adapter: MockAdapter
}

const contexts = new Set<Context>()

/**
 * Mount memory, the agent loop, and the user model, and open one agent.
 * @param config - plugin configuration.
 */
export async function setup(config: UserModel.ConfigInput = {}): Promise<Fixture> {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  const ctx = new Context()
  contexts.add(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(ConflictRuleMemory)
  await ctx.plugin(UserModel, config)
  const adapter = new MockAdapter([textResponse('ok'), textResponse('ok')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('assistant-session'), { provider: 'mock', model: 'mock' })
  return { ctx, memory: ctx.memory as InMemoryMemory, agent, model: ctx.userModel, adapter }
}

/** Dispose every context a test mounted. */
export async function teardown(): Promise<void> {
  for (const ctx of contexts) await ctx.fiber.dispose()
  contexts.clear()
  vi.useRealTimers()
}

export { FactId }
