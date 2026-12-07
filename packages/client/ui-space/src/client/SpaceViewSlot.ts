/**
 * Slot through which a plugin draws a saved database view. The database page routes a view here when its kind is
 * outside `LEGACY_VIEW_KINDS` or a renderer is registered for the kind; otherwise it draws the view itself.
 * The page owns the slot and passes the selected view with the database data.
 */

import type {} from '@moonweaveai/cantilune-client-ui-slots'
import type { ActivityOrigin, ActivityViewConfig, DatabaseRecord, PageRecord, SpaceSnapshot, TeamMember, ViewRecord } from '@moonweaveai/cantilune-space/types'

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
  /** Current Space actor and view actions for the saved activity timeline. */
  readonly activity?: SpaceActivityContext | undefined
}

/** Data and actions the database page passes to its Activity view. */
export interface SpaceActivityContext {
  readonly spaceId: string
  readonly actorId: string
  readonly members: readonly TeamMember[]
  /** Actor categories already available in the viewer's Space directory, including inactive members. */
  readonly actorKinds: Readonly<Record<string, 'human' | 'agent'>>
  readonly avatars: Readonly<Record<string, string>>
  readonly onRetry: () => void
  readonly saveFilters: (filters: ActivityViewConfig) => Promise<boolean>
  /**
   * Open the resident ledger entry and Session event behind an Agent action. Absent when the host has no ledger opener;
   * the timeline then shows the origin as non-interactive text.
   */
  readonly openOrigin?: ((origin: ActivityOrigin) => void) | undefined
}

/** Saved filters and the current actor passed to the Space timeline. */
export interface SpaceActivityTimelineOwnerProps extends SpaceActivityContext {
  readonly viewId: string
  readonly filters: ActivityViewConfig
  readonly openPage: (pageId: string) => void
}

declare module '@moonweaveai/cantilune-client-ui-slots' {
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
    /** Permission-filtered Space activity for the selected saved view. */
    'space.activity.timeline': { kind: 'single'; scope: 'root'; owner: SpaceActivityTimelineOwnerProps }
  }
}
