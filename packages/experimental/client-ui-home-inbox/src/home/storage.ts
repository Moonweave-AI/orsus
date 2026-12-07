/**
 * Storage domain for per-member Home onboarding checklist dismissal state.
 * @module @moonweaveai/cantilune-experimental-client-ui-home-inbox/home/storage
 */

import { z } from 'zod'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/cantilune-storage-domain'

/** Storage domain of the Home checklist state. */
export const homeChecklistDomain = defineDomain({
  name: 'home_checklists',
  version: 1,
  tables: {
    home_checklists: domainTable<string, boolean>(z.boolean()),
  },
})

/** Open storage domain for Home checklist state. */
export type HomeChecklistDomain = Domain<typeof homeChecklistDomain>
