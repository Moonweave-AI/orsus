/** Session agent names supplied by the plugin that assigns agents to Sessions. */

import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { SessionAgentNames, SessionAgentNameSource } from '../contract/agent-names.ts'

/** The agent-name registry (one instance per plugin fiber). */
export class SessionAgentNameRegistry implements SessionAgentNames {
  private readonly sources: SessionAgentNameSource[] = []
  private readonly listeners = new Set<() => void>()
  private release: (() => void) | undefined

  /** @inheritdoc */
  provide(source: SessionAgentNameSource): () => void {
    this.sources.push(source)
    this.follow()
    return () => {
      const index = this.sources.indexOf(source)
      if (index < 0) return
      this.sources.splice(index, 1)
      this.follow()
    }
  }

  /** @inheritdoc */
  observe(sessionId: SessionId): ObservableSnapshot<string | undefined> {
    return {
      getSnapshot: () => this.sources.at(-1)?.nameOf(sessionId),
      subscribe: (listener) => {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
      },
    }
  }

  private follow(): void {
    this.release?.()
    this.release = this.sources.at(-1)?.subscribe(() => { this.notify() })
    this.notify()
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
