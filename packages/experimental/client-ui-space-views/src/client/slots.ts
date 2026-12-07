/**
 * Re-export the Space saved view slot declaration from `@moonweaveai/cantilune-client-ui-space/client`.
 * The database page owns `space.database.view` and passes the selected view when a renderer is registered for its
 * kind or the page cannot draw the kind. This package occupies it and dispatches to the renderer registered for the
 * view's kind in `space.view`, showing an install notice when none is registered. A renderer registers with
 * `ctx.slots.register({ name: 'space.view', key: <kind> }, Component)` and draws its own toolbar, because the page
 * draws only the view tabs above it.
 */

import type {} from '@moonweaveai/cantilune-client-ui-space/client'

export type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/cantilune-client-ui-space/client'
