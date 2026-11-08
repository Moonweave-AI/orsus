/**
 * Slot through which a plugin draws a saved database view that the shipped database page cannot draw
 * (any kind outside `LEGACY_VIEW_KINDS`). The page owns the slot and passes the selected view with the database data.
 */

import type {} from '@moonweaveai/dsh-client-ui-slots'
import type { DatabaseRecord, PageRecord, SpaceSnapshot, ViewRecord } from '@moonweaveai/dsh-space/types'

/** One database row: a page whose parent is the database. */
export type SpaceViewRow = PageRecord & { readonly id: string }

/** Data the database page passes for a saved view it cannot draw itself. */
export interface SpaceViewOwnerProps {
  /** Selected saved view; `kind` names the renderer and `config` is its typed configuration, null for flat-field views. */
  readonly view: ViewRecord & { readonly id: string }
  /** Property definitions of the view's database. */
  readonly properties: DatabaseRecord['properties']
  /** Active rows of the database, before the view applies its own filter and grouping. */
  readonly rows: readonly SpaceViewRow[]
  /** Stored cell values of all rows. */
  readonly values: SpaceSnapshot['propertyValues']
  /** Open a row page. */
  readonly onOpen: (pageId: string) => void
}

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface SlotMap {
    /** Display of the selected saved view of a kind the database page cannot draw. Without an occupant the page shows a notice. */
    'space.database.view': { kind: 'single'; scope: 'root'; owner: SpaceViewOwnerProps }
  }
}
