/**
 * Re-export the Space saved view slot contract from `@moonweaveai/dsh-client-ui-space/client`.
 * The database page owns `space.database.view` and passes the selected view of a kind it cannot draw;
 * this package occupies it and dispatches to the renderer registered for the view's kind in `space.view`,
 * showing an install notice when none is registered. A renderer registers with
 * `ctx.slots.register({ name: 'space.view', key: <kind> }, Component)`.
 */

import type {} from '@moonweaveai/dsh-client-ui-space/client'

export type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/dsh-client-ui-space/client'
