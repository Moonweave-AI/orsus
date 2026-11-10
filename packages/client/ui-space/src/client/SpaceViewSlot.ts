/**
 * Slot through which a plugin draws a saved database view. The database page routes a view here when its kind is
 * outside `LEGACY_VIEW_KINDS` or a renderer is registered for the kind; otherwise it draws the view itself.
 * The page owns the slot and passes the selected view with the database data.
 */

import type { ReactNode } from 'react'
import type {} from '@moonweaveai/dsh-client-ui-slots'
import type { ActivityViewConfig, DatabaseRecord, PageRecord, SpaceSnapshot, ViewRecord } from '@moonweaveai/dsh-space/types'

/** A page below the database: a row, or a descendant of a row. */
export type SpaceViewRow = PageRecord & { readonly id: string }

/** Data the database page passes to the renderer of the selected saved view. */
export interface SpaceViewOwnerProps {
  /** Selected saved view; `kind` names the renderer and `config` is its typed configuration, null for flat-field views. */
  readonly view: ViewRecord & { readonly id: string }
  /**
   * Property definitions of the view's database. A configuration may name a property that was removed after the view
   * was saved; a renderer ignores references that match no definition.
   */
  readonly properties: DatabaseRecord['properties']
  /**
   * Active rows of the database and their active descendants in tree order (a row's `parentId` names its parent row),
   * before the view applies its own filter and grouping.
   */
  readonly rows: readonly SpaceViewRow[]
  /** Stored cell values of `rows` only. */
  readonly values: SpaceSnapshot['propertyValues']
  /** Open a row page. */
  readonly onOpen: (pageId: string) => void
  /** Open the Space activity timeline authorized for the current viewer, using the selected view's filters. */
  readonly renderActivity?: ((filters: ActivityViewConfig) => ReactNode) | undefined
}

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface SlotMap {
    /**
     * Display of the selected saved view when the kind has a registered renderer
     * or the page cannot draw it. Without an occupant the page shows a notice.
     */
    'space.database.view': { kind: 'single'; scope: 'root'; owner: SpaceViewOwnerProps }
    /**
     * Renderer of one view kind; the registration `key` is the kind.
     * A kind with no renderer shows an install notice.
     */
    'space.view': { kind: 'keyed'; scope: 'root'; owner: SpaceViewOwnerProps }
  }
}
