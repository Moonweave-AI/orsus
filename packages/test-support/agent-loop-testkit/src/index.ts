/**
 * Shared service mounting, real AgentLoop drivers, structural Inbox stubs,
 * a fake clock, a fake trigger source, and an in-memory storage domain for
 * agent-loop and resident-agent tests. Callers retain ownership of their
 * contexts, adapters, optional plugins, agents, and teardown.
 * @module @moonweaveai/cantilune-agent-loop-testkit
 */

import type { Context } from '@moonweaveai/cordis'
import AgentRegistry from '@moonweaveai/cantilune-agent'
import type { Agent, AgentOptions, Inbox, InboxTarget } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import LlmRuntime from '@moonweaveai/cantilune-llm'
import SessionStore from '@moonweaveai/cantilune-session'
import type { SessionHeader, SessionId, UserMessage } from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import type { Config as SystemPromptConfig } from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import type { Config as ToolRuntimeConfig } from '@moonweaveai/cantilune-tools'
import FsLocal from '@moonweaveai/cantilune-fs-local'
import WorkingDirectory from '@moonweaveai/cantilune-working-directory'

export { createInboxStub, unsupportedInbox } from './inbox.ts'
export { provideWorkingDirectoryFixture } from './working-directory-fixture.ts'
export { createFakeClock, FakeClockError, MAX_FAKE_TIMER_DELAY_MS } from './fake-clock.ts'
export type {
  FakeClock,
  FakeClockErrorCode,
  FakeClockOptions,
  FakeTimerCallback,
  FakeTimerHandle,
} from './fake-clock.ts'
export { createFakeTriggerSource, FakeTriggerSourceError } from './fake-trigger-source.ts'
export type {
  FakeTriggerSource,
  FakeTriggerSourceErrorCode,
  FakeTriggerSourceOptions,
  ResidentId,
  TriggerEvent,
  TriggerSource,
  TriggerTrust,
} from './fake-trigger-source.ts'
export { createMemoryStorageBackend, MemoryStorageMedia, mountMemoryStorageDomain } from './memory-storage.ts'
export type { MemoryStorageBackend, MemoryStorageDomain, MemoryStorageDomainOptions } from './memory-storage.ts'

interface DriverInbox extends Inbox {
  claim(target: InboxTarget, turn: number): UserMessage[]
}

/** Test driver for production Agents created by a mounted AgentLoop. */
export interface AgentLoopTestHarness {
  /**
   * Create a production Agent and fresh Session owned by the harness context.
   * @param id - shared Agent and Session identity.
   * @param options - concrete loop options.
   * @param meta - optional fresh-session workspace metadata.
   * @returns the published production Agent after creation completes.
   */
  create(id: SessionId, options?: AgentOptions, meta?: Pick<SessionHeader, 'cwd'>): Promise<Agent>
  /**
   * Admit pending messages through the production loop driver's claim operation.
   * @param agent - Agent returned by this harness's `create` method.
   * @param target - boundary whose pending input is admitted.
   * @param turn - turn that owns the admitted messages.
   * @returns next-step messages followed by one next-turn message when requested.
   */
  claim(agent: Agent, target: InboxTarget, turn: number): UserMessage[]
}

/** Configuration forwarded to the prerequisite service plugins. */
export interface AgentLoopTestDependenciesOptions {
  /** Mount the real directory owner and a local filesystem for directory-aware tests. */
  readonly workingDirectory?: boolean
  /** Configuration for the system-prompt registry. */
  readonly systemPrompt?: SystemPromptConfig
  /** Configuration for the tool registry. */
  readonly tools?: ToolRuntimeConfig
}

/**
 * Mount the standard prerequisite services for an AgentLoop test.
 *
 * The function deliberately does not mount AgentLoop or register an adapter,
 * so tests retain control of load order and the topology under test. The
 * context owns every mounted service and remains responsible for disposal. A
 * plugin-load failure rejects the promise; services activated earlier in the
 * sequence remain context-owned and unwind with that context.
 * @param ctx - test context that owns the mounted services.
 * @param options - optional service configuration forwarded without mutation.
 * @returns after every prerequisite service has activated.
 */
export async function mountAgentLoopTestDependencies(
  ctx: Context,
  options: AgentLoopTestDependenciesOptions = {},
): Promise<void> {
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, options.systemPrompt ?? {})
  if (options.workingDirectory) {
    if (ctx.get('fs') === undefined) await ctx.plugin(FsLocal)
    await ctx.plugin(WorkingDirectory)
  }
  await ctx.plugin(ToolRuntime, options.tools ?? {})
  await ctx.plugin(AgentRegistry)
}

/**
 * Mount the production AgentLoop and expose its narrow test-driver operations.
 * Mount {@link mountAgentLoopTestDependencies} and any load-order-sensitive
 * consumers before calling this helper. The context owns the loop and every
 * Agent returned by the harness.
 * @param ctx - test context with the AgentLoop prerequisite services active.
 * @returns a driver that creates production Agents and claims their real Inbox.
 */
export async function mountAgentLoopTestHarness(ctx: Context): Promise<AgentLoopTestHarness> {
  await ctx.plugin(AgentLoop, { agents: [] })
  return {
    create: async (id, options = {}, meta = {}) => ctx.agentLoop.create(id, options, meta),
    claim: (agent, target, turn) => (agent.inbox as DriverInbox).claim(target, turn),
  }
}
