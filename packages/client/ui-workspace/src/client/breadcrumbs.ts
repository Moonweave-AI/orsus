/** Hierarchical paths of the native Conversation and the work-session manager. */

import type { Crumb } from '@moonweaveai/dsh-client-ui-layout/client'
import type { ISessions } from '@moonweaveai/dsh-api-session-controller/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type { MainConversation } from './navigation.ts'

/** Everything both paths are derived from. */
export interface WorkSessionBreadcrumbInputs {
  readonly conversation: ObservableSnapshot<MainConversation>
  readonly sessions: Pick<ISessions, 'list'>
  /** Read the localized collection, new-session, and untitled names. */
  readonly labels: () => { readonly root: string; readonly newSession: string; readonly untitled: string }
  /** Observe locale changes. */
  readonly subscribeLocale: (listener: () => void) => () => void
  readonly openSessionManager: () => void
}

/**
 * Derive `Work sessions > title` for the Conversation and the single manager level.
 * @param inputs - the shown Session, the catalog, copy, and the manager command.
 * @returns both path sources and the disposer of their subscriptions.
 */
export function workSessionBreadcrumbs(inputs: WorkSessionBreadcrumbInputs): {
  readonly conversation: ObservableSnapshot<readonly Crumb[]>
  readonly manager: ObservableSnapshot<readonly Crumb[]>
  readonly dispose: () => void
} {
  const root = (): Crumb => ({ id: 'work-sessions', label: inputs.labels().root, select: inputs.openSessionManager })
  const derive = (): readonly Crumb[] => {
    const { sessionId, label } = inputs.conversation.getSnapshot()
    const summary = sessionId === undefined ? undefined : inputs.sessions.list.getSnapshot().byId[sessionId]
    const copy = inputs.labels()
    const title = label ?? (sessionId === undefined || summary?.blank === true
      ? copy.newSession
      : summary?.displayTitle || copy.untitled)
    return [root(), { id: `session:${sessionId ?? 'new'}`, label: title }]
  }
  const conversation = createSnapshotStore<readonly Crumb[]>(derive())
  const manager = createSnapshotStore<readonly Crumb[]>([root()])
  const signature = (path: readonly Crumb[]): string => JSON.stringify(path.map(crumb => [crumb.id, crumb.label]))
  // Catalog snapshots change far more often than the shown title.
  const refresh = (): void => {
    const next = derive()
    if (signature(next) !== signature(conversation.getSnapshot())) conversation.set(next)
  }
  const offs = [
    inputs.conversation.subscribe(refresh),
    inputs.sessions.list.subscribe(refresh),
    inputs.subscribeLocale(() => {
      refresh()
      manager.set([root()])
    }),
  ]
  return { conversation, manager, dispose: () => { for (const off of offs) off() } }
}
