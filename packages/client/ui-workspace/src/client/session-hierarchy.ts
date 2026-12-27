/** Optional domain-owned session paths keep the sidebar independent of each domain's data model. */
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** One authorized ancestor in a contributed session path. */
export interface SessionHierarchyGroup {
  readonly id: string
  readonly label: string
  readonly kind: 'workspace' | 'directory' | 'page' | 'agent'
  readonly purpose?: 'conversation' | 'mention' | 'task' | 'legacy'
  readonly avatar?: { readonly kind: 'image'; readonly src: string } | { readonly kind: 'emoji'; readonly text: string }
}

/** A provider publishes visible paths and the complete IDs it owns, including inaccessible sessions. */
export interface SessionHierarchyContribution {
  readonly ready: boolean
  readonly error: string | null
  readonly managedSessionIds: readonly SessionId[]
  /** Authorized executions can appear as independent work even when launched by another Session. */
  readonly executionSessionIds?: readonly SessionId[]
  readonly entries: readonly { readonly sessionId: SessionId; readonly path: readonly SessionHierarchyGroup[] }[]
}

/** Merged paths and inaccessible managed IDs consumed by the ordinary sidebar renderer. */
export interface SessionHierarchyState {
  readonly pending: boolean
  readonly error: string | null
  readonly paths: ReadonlyMap<SessionId, readonly SessionHierarchyGroup[]>
  readonly hidden: ReadonlySet<SessionId>
  readonly executions: ReadonlySet<SessionId>
}

/** Reactive contributions are registered for the contributing plugin's lifetime. */
export class SessionHierarchyRegistry {
  private readonly sources = new Map<string, HostObservable<SessionHierarchyContribution>>()
  private readonly retries = new Map<string, () => void>()
  private readonly state = createSnapshotStore<SessionHierarchyState>({
    pending: false, error: null, paths: new Map(), hidden: new Set(), executions: new Set(),
  })
  /** Read the current authorized hierarchy projection. @returns the current snapshot. */
  getSnapshot: () => SessionHierarchyState = () => this.state.getSnapshot()
  /** Observe provider changes. @param listener - notified after a provider changes. @returns observer disposer. */
  subscribe: (listener: () => void) => () => void = listener => this.state.subscribe(listener)

  /**
   * Register a namespaced provider without retaining or opening any Session.
   * @param id - unique plugin contribution identity.
   * @param source - live authorized paths and managed session IDs.
   * @param retry - restart a failed authorization lookup.
   * @returns removal of both the provider and its subscription.
   */
  register(id: string, source: HostObservable<SessionHierarchyContribution>, retry: () => void): () => void {
    if (this.sources.has(id)) throw new Error(`Session hierarchy provider already registered: ${id}`)
    this.sources.set(id, source)
    this.retries.set(id, retry)
    const stop = source.subscribe(() => { this.publish() })
    this.publish()
    return () => { stop(); this.sources.delete(id); this.retries.delete(id); this.publish() }
  }

  /** Retry the providers whose first authorized snapshot has not arrived. */
  retry(): void {
    for (const [id, source] of this.sources) if (!source.getSnapshot().ready) this.retries.get(id)?.()
  }

  private publish(): void {
    const paths = new Map<SessionId, readonly SessionHierarchyGroup[]>(), hidden = new Set<SessionId>(), executions = new Set<SessionId>()
    let pending = false, error: string | null = null
    for (const [providerId, source] of this.sources) {
      const value = source.getSnapshot()
      pending ||= !value.ready && value.error === null
      error ??= value.error
      for (const sessionId of value.executionSessionIds ?? []) executions.add(sessionId)
      for (const sessionId of value.managedSessionIds) hidden.add(sessionId)
      for (const entry of value.entries) {
        paths.set(entry.sessionId, entry.path.map(group => ({ ...group, id: `${providerId}:${group.id}` })))
      }
    }
    for (const sessionId of paths.keys()) hidden.delete(sessionId)
    this.state.set({ paths, hidden, executions, pending, error })
  }
}
