import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** A plugin that knows which agent works in each Session. */
export interface SessionAgentNameSource {
  /**
   * Name the agent working in one Session.
   * @param sessionId - Session to look up.
   * @returns the agent's display name, or undefined when it has none.
   */
  nameOf(sessionId: SessionId): string | undefined
  /**
   * Observe changes to any returned name.
   * @param listener - Called after a name may have changed.
   * @returns Disposer for this subscription.
   */
  subscribe(listener: () => void): () => void
}

/** Agent display names for Conversation copy, reached through `ctx.conversation.agentNames`. */
export interface SessionAgentNames {
  /**
   * Supply the names. The latest source wins until it is disposed.
   * @param source - Owner of the Session-to-agent assignment.
   * @returns Disposer for this source.
   */
  provide(source: SessionAgentNameSource): () => void
  /**
   * Observe the agent name of one Session.
   * @param sessionId - Session to observe.
   * @returns Name observable that follows source changes; undefined without a source.
   */
  observe(sessionId: SessionId): ObservableSnapshot<string | undefined>
}
