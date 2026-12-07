/** A real parent Agent for judge tests, created through the Agent loop test harness. */

import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/cantilune-agent-loop-testkit'
import { SessionId } from '@moonweaveai/cantilune-session'

/** Live parent Agent and the context that owns it. */
export interface ParentAgent {
  readonly agent: Agent
  dispose(): Promise<void>
}

/**
 * Create a parent Agent on a mock model route.
 * @returns the Agent and its disposer.
 */
export async function createParentAgent(): Promise<ParentAgent> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('verify-parent'), { provider: 'mock', model: 'producer-model' })
  return { agent, dispose: () => ctx.fiber.dispose() }
}
