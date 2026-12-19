/**
 * Workspace entity types used by the Inbox surface: `inbox` and `person`.
 * Importing this module merges both kinds into `WorkspaceKinds` using the shared
 * field definitions from `@moonweaveai/orsus-experimental-workspace-comms/types`.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/inbox/kinds
 */

import type { EntityBase } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { InboxFields, PersonFields } from '@moonweaveai/orsus-experimental-workspace-comms/types'

/** One `inbox` entity projected for the viewing member. */
export interface InboxEntity extends EntityBase, InboxFields {}

/** One `person` entity representing a human member or agent. */
export interface PersonEntity extends EntityBase, PersonFields {}

declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    inbox: InboxEntity
    person: PersonEntity
  }
}
