/**
 * Conversion of workspace store cache views into what the Ambient Status Dot and Proactive Activity Panel read.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/outcome
 */

import type { EntityOf, KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { ProactiveSnapshot } from './types.ts'

declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Real-time proactive heartbeat, reservoir, Dreamer, async-task, and presence aggregate. */
    proactive: ProactiveSnapshot
  }
}

/** What the Ambient UI reads from the workspace store. */
export type ProactiveView =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly snapshot: EntityOf<'proactive'> }

/**
 * Convert the cache of the `proactive` kind to the Ambient UI view.
 * @param view - cache of the kind; absent before the first load starts.
 * @returns loading until the first read settles, error when it failed with nothing cached, otherwise the member's snapshot.
 */
export function proactiveViewOf(view: KindView<EntityOf<'proactive'>> | undefined): ProactiveView {
  const [snapshot] = view?.items ?? []
  if (snapshot !== undefined) return { status: 'ready', snapshot }
  if (view === undefined || view.status === 'idle') return { status: 'loading' }
  return view.status === 'loading' ? { status: 'loading' } : { status: 'error' }
}
