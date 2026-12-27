/** Host events carrying client plugin change news to open pages. Types only. */

import type {} from '@moonweaveai/orsus-typert-protocol'

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * The composed client graph changed; subscribers read the current graph again.
     * @mode emit
     */
    'client-hmr/graph-changed'(): void
    /**
     * One client bundle has a new revision.
     * @param id - entry id (package name).
     * @param rev - revision of the rebuilt bundle.
     * @mode emit
     */
    'client-hmr/rebuilt'(id: string, rev: string): void
  }
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface TypertRemoteEventSelection {
    'client-hmr/graph-changed': true
    'client-hmr/rebuilt': true
  }
}
